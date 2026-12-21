package ch.orellbuehler.hauswart.android.reminders

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import ch.orellbuehler.hauswart.android.HauswartApplication
import java.util.concurrent.TimeUnit

/**
 * Sends what waits in the outbox while the app is closed. It runs once the device has a network; as long as items still wait
 * afterwards (the server cannot be reached, or answered with an error of its own that may pass) it asks to be run again later
 * (WorkManager's exponential backoff), else it is done. The send runs in the app's background scope and is only awaited here, so a
 * stopped worker leaves nothing half done; a worker that finds nothing to send succeeds, which is why nothing cancels it when the
 * outbox runs empty. It does not run the copy of the server's data (the replica): that can take minutes, and this unique work is kept
 * (policy KEEP) for as long as it runs, so a long run would hold up the retry that the next failed send needs. The periodic
 * `ReminderWorker`, the app's start, the connection coming back and the app's own writes keep the copy current.
 */
class OutboxWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val outbox = (applicationContext as HauswartApplication).app.outbox
        val left = outbox.sendAndCount()
        return if (left > 0) Result.retry() else Result.success()
    }
}

object OutboxWork {
    private const val ONCE = "hauswart_outbox"
    private const val FIRST_BACKOFF_SECONDS = 30L

    private val needsNetwork = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    /** Plans a run when the network is there; one that is planned already stays (a send that fails backs off by itself). */
    fun ensure(context: Context) {
        val request =
            OneTimeWorkRequestBuilder<OutboxWorker>()
                .setConstraints(needsNetwork)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, FIRST_BACKOFF_SECONDS, TimeUnit.SECONDS)
                .build()
        WorkManager.getInstance(context).enqueueUniqueWork(ONCE, ExistingWorkPolicy.KEEP, request)
    }

    /** Only for a person who is signed out: what waited is gone or is theirs to find again after signing in. */
    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(ONCE)
    }
}
