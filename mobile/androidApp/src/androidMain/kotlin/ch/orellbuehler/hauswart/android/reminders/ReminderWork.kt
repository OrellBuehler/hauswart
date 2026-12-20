package ch.orellbuehler.hauswart.android.reminders

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import ch.orellbuehler.hauswart.android.HauswartApplication
import java.util.concurrent.TimeUnit

/**
 * Plans the reminders in the background and keeps the copy on the device current: every six hours while there is a network. The copy
 * gets [ReminderWork.REPLICA_SECONDS] and then stops cleanly (the next run goes on where it was); WorkManager would end the worker at 10 minutes.
 */
class ReminderWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val application = applicationContext as HauswartApplication
        application.reminders.syncNow()
        application.app.replica.syncAndAwait(ReminderWork.REPLICA_SECONDS)
        return Result.success()
    }
}

object ReminderWork {
    /** How long a background run may spend on the copy of the server's data. */
    const val REPLICA_SECONDS = 240L

    private const val PERIODIC = "hauswart_reminders"
    private const val ONCE = "hauswart_reminders_once"

    private val needsNetwork = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    fun ensure(context: Context) {
        val request = PeriodicWorkRequestBuilder<ReminderWorker>(6, TimeUnit.HOURS).setConstraints(needsNetwork).build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    /** One run soon, e.g. after the time zone changed. */
    fun once(context: Context) {
        val request = OneTimeWorkRequestBuilder<ReminderWorker>().setConstraints(needsNetwork).build()
        WorkManager.getInstance(context).enqueueUniqueWork(ONCE, ExistingWorkPolicy.REPLACE, request)
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
        WorkManager.getInstance(context).cancelUniqueWork(ONCE)
    }
}
