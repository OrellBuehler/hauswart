package ch.orellbuehler.hauswart.android

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.util.Log
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.android.reminders.OutboxWork
import ch.orellbuehler.hauswart.android.reminders.RemindersController
import ch.orellbuehler.hauswart.android.ui.LocaleTracker
import ch.orellbuehler.hauswart.android.ui.StoreRegistry
import ch.orellbuehler.hauswart.android.ui.sections.deleteLeftoverFiles
import ch.orellbuehler.hauswart.platform.DeviceInfo
import ch.orellbuehler.hauswart.platform.PlainStorage
import ch.orellbuehler.hauswart.platform.SecureStorage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import java.io.File
import java.util.Locale

class HauswartApplication : Application() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    val app: HauswartApp by lazy {
        HauswartApp(
            secure = SecureStorage(this),
            settings = PlainStorage(this),
            device =
                DeviceInfo(
                    name = "${Build.MANUFACTURER} ${Build.MODEL}".trim(),
                    platform = "android",
                    language = Locale.getDefault().language,
                ),
            modelDirectory = File(cacheDir, "car-models").path,
            offlineDirectory = File(filesDir, "offline").path,
        )
    }

    val reminders: RemindersController by lazy { RemindersController(this, app) }

    override fun onCreate() {
        super.onCreate()
        Thread { deleteLeftoverFiles() }.start()
        LocaleTracker.install(app)
        scope.launch {
            app.session.state
                .map { it.signedIn }
                .distinctUntilChanged()
                .collect { signedIn ->
                    if (!signedIn) {
                        StoreRegistry.closeAll()
                        OutboxWork.cancel(this@HauswartApplication)
                    }
                }
        }
        scope.launch {
            // Items that wait for a later run (kept without sending, or no answer): a worker sends them when there is a network.
            // An action that goes through online, or an outbox that runs empty, plans and cancels nothing; a worker that finds
            // nothing to send succeeds, and one that is running is never cancelled under its own send.
            app.outbox.waitingForLater.collect { waiting ->
                if (waiting > 0) OutboxWork.ensure(this@HauswartApplication)
            }
        }
        reminders.start()
        sendWhenConnected()
    }

    /** What waits in the outbox is sent, and screens that could not reach the server are asked to load again, whenever the device gets a connection (and once now, if it has one). */
    private fun sendWhenConnected() {
        val manager = getSystemService(ConnectivityManager::class.java) ?: return
        try {
            manager.registerDefaultNetworkCallback(
                object : ConnectivityManager.NetworkCallback() {
                    override fun onAvailable(network: Network) {
                        scope.launch {
                            app.outbox.sendNow()
                            app.connectionMayBeBack()
                            app.replica.sync()
                        }
                    }
                },
            )
        } catch (e: RuntimeException) {
            // Some devices refuse the callback (a missing permission, too many callbacks): the app still sends when it comes forward and on its timer.
            Log.w(TAG, "No connectivity callback: ${e.javaClass.simpleName}")
        }
    }

    private companion object {
        const val TAG = "Hauswart"
    }
}
