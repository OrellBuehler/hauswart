package ch.orellbuehler.hauswart.api

import kotlinx.coroutines.flow.MutableStateFlow

/**
 * Whether the last request got no answer from the server ([ApiException.isUnreachable]). [ApiHttp] reports every request:
 * the first answer of the server after a request that got none calls [onReconnected] once. The network being available
 * proves nothing (the server may be reachable only at home or through a VPN); only an answer of the server does.
 */
class ConnectionWatch(
    private val onReconnected: () -> Unit,
) {
    private val down = MutableStateFlow(false)

    /** The last request got no answer, and none has come since. */
    val unreachable: Boolean get() = down.value

    internal fun lost() {
        down.value = true
    }

    internal fun reached() {
        if (down.compareAndSet(expect = true, update = false)) onReconnected()
    }

    /** An error answer: the server's own (with its envelope) proves it can be reached; a proxy's or firewall's page proves nothing either way. */
    internal fun seen(failure: ApiException) {
        if (failure.isUnreachable) {
            lost()
        } else if (failure.fromServer) {
            reached()
        }
    }
}
