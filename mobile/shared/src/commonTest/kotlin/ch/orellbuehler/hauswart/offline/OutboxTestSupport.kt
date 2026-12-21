package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.HauswartApp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlin.time.Duration.Companion.seconds

/** Every topic [app] tells its screens from now on, in order, one by one. */
internal fun CoroutineScope.collectTopics(app: HauswartApp): Pair<Job, MutableStateFlow<List<String>>> {
    val seen = MutableStateFlow(emptyList<String>())
    return launch(Dispatchers.Unconfined) { app.changes.collect { t -> seen.update { it + t } } } to seen
}

/**
 * Sends what waits until [done] holds: one `sendNow` can meet a send that is already under way (for the item that was just kept) and that
 * ends in a miss, so the call is repeated, as the connection coming back does in the app.
 */
internal suspend fun Outbox.sendUntil(done: (OutboxState) -> Boolean) {
    withContext(Dispatchers.Default) {
        withTimeout(30.seconds) {
            while (!done(state.value)) {
                sendNow()
                delay(50)
            }
        }
    }
}
