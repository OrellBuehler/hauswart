package ch.orellbuehler.hauswart.feature.push

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.core.Store
import kotlinx.coroutines.launch

/** [HauswartApp.push] for the settings screen, which closes its store when it goes away. */
class PhonePushStore(
    private val app: HauswartApp,
) : Store<PhonePushState>(app.push.state.value) {
    init {
        scope.launch { app.push.state.collect { push -> update { push } } }
        app.push.load()
    }

    fun consumeNotice() {
        app.push.consumeNotice()
    }
}
