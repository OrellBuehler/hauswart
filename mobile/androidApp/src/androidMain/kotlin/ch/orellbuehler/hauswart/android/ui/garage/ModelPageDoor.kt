package ch.orellbuehler.hauswart.android.ui.garage

import android.webkit.JavascriptInterface
import ch.orellbuehler.hauswart.feature.garage.MODEL_MAX_PAGE_MESSAGE
import ch.orellbuehler.hauswart.feature.garage.MODEL_PAGE_PICK
import ch.orellbuehler.hauswart.feature.garage.MODEL_PAGE_READY
import ch.orellbuehler.hauswart.feature.garage.decodePageMessage
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The only door from the page to the app: one method that takes a string. The web view calls it on a thread of its own and the
 * page is untrusted, so what is not worth the main thread's time is dropped here: a message over the protocol's cap, one that is
 * no message of the protocol, a second `ready` of the same page load, and a `pick` while the one before has not been handled
 * yet (a flood of taps queues nothing). What passes goes to [post] (the main thread) and then to [onMessage]. One door per page
 * load. A public class on purpose: the web view finds the method by reflection.
 */
class ModelPageDoor(
    private val post: (() -> Unit) -> Unit,
    private val onMessage: (String) -> Unit,
) {
    private val readySeen = AtomicBoolean(false)
    private val pickPending = AtomicBoolean(false)

    @JavascriptInterface
    fun postMessage(message: String) {
        if (message.length > MODEL_MAX_PAGE_MESSAGE) return
        val kind = decodePageMessage(message)?.kind ?: return
        when (kind) {
            MODEL_PAGE_READY -> if (!readySeen.compareAndSet(false, true)) return
            MODEL_PAGE_PICK -> if (!pickPending.compareAndSet(false, true)) return
        }
        post {
            if (kind == MODEL_PAGE_PICK) pickPending.set(false)
            onMessage(message)
        }
    }
}
