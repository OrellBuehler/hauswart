package ch.orellbuehler.hauswart.feature.push

import ch.orellbuehler.hauswart.FEATURE_APP_PUSH
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.AppPush
import ch.orellbuehler.hauswart.api.generated.AppPushCreateRequest
import ch.orellbuehler.hauswart.api.generated.AppPushRenewRequest
import ch.orellbuehler.hauswart.core.uiErrorOf
import ch.orellbuehler.hauswart.feature.reminders.ReminderPrefs
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class PhonePushState(
    /** An iPhone, and a server that said whether it has a key for Apple's push service; the settings show nothing about it otherwise. */
    val supported: Boolean = false,
    /** The server has that key. Without one nothing arrives, also when push is switched on. */
    val available: Boolean = false,
    val enabled: Boolean = false,
    /** Being switched on or off, or a test is on its way. */
    val busy: Boolean = false,
    /** What the person has just asked for, while that is on its way. */
    val turning: Boolean? = null,
    val error: String? = null,
    /** The system does not allow the app to show notifications. */
    val blocked: Boolean = false,
    /** What to say once, after a test; the screen calls [PhonePushStore.consumeNotice]. */
    val notice: String? = null,
) {
    /** What the switch shows. */
    val on: Boolean get() = turning ?: enabled
}

/**
 * Push on this phone, sent by the household's server through Apple. One per process, because Apple's address comes to the app and
 * not to a screen: the platform code asks for it ([wanted]) and hands it over ([address]), at every start and whenever the person
 * switches push on. The server forgets the phone when the person signs out or removes it from their devices.
 */
class PhonePush internal constructor(
    private val app: HauswartApp,
) {
    private data class Address(
        val token: String,
        val environment: String,
    )

    private val _state =
        MutableStateFlow(
            PhonePushState(available = app.settings.load(AVAILABLE) == "1", enabled = app.settings.load(ENABLED) == "1"),
        )
    val state: StateFlow<PhonePushState> = _state.asStateFlow()

    /** The server's notifications reach this phone by push, so the app does not show them a second time by itself. */
    val active: Boolean get() = state.value.enabled && state.value.available

    /** The platform code should ask Apple for this phone's address: push is on, or the person is switching it on. */
    val wanted: Boolean get() = state.value.enabled || switchingOn

    private var switchingOn = false
    private var address: Address? = null

    /** Counts what the person did (switched, tested, signed out): an answer from before the last of these changes nothing. */
    private var round = 0

    /** Asks the server whether it can push and whether it still knows this phone. */
    fun load() =
        run(busy = false) {
            val possible = app.device.platform == PLATFORM && app.household.supports(FEATURE_APP_PUSH)
            _state.update { it.copy(supported = possible && app.settings.load(AVAILABLE) != null) }
            if (possible) ask() else null
        }

    private suspend fun ask(): AppPush {
        val answer = app.api.notifications.appPushGet()
        _state.update { it.copy(supported = true) }
        // On there and off here: the answer to switching on was lost, or the app was installed again. What the person sees counts.
        if (!answer.enabled || wanted || state.value.busy) return answer
        app.api.notifications.appPushDelete()
        return answer.copy(enabled = false)
    }

    /** The person switches push on. The platform code asks the system for permission and then Apple for the address. */
    fun switchOn() {
        round++
        switchingOn = true
        _state.update { it.copy(busy = true, turning = true, error = null, blocked = false) }
    }

    /** What the system says about notifications of this app; a refusal ends switching on. */
    fun allowed(value: Boolean) {
        _state.update { it.copy(blocked = !value && (wanted || it.blocked)) }
        if (!switchingOn) return
        if (!value) {
            switchingOn = false
            _state.update { it.copy(busy = false, turning = null) }
            return
        }
        // Without a connection Apple may say nothing at all.
        val started = round
        app.background.launch {
            delay(ADDRESS_TIMEOUT_MS)
            if (round == started) failed()
        }
    }

    /** Apple gave no address, for example without a connection. */
    fun failed() {
        if (!switchingOn) return
        switchingOn = false
        _state.update { it.copy(busy = false, turning = null, error = tr("m_push_no_address")) }
    }

    /** This phone's address ([token] in hex digits), and whether the build gets it from Apple's `sandbox` or from `production`. */
    fun address(
        token: String,
        environment: String,
    ) {
        val next = Address(token, environment)
        address = next
        when {
            switchingOn -> {
                switchingOn = false
                run { app.api.notifications.appPushCreate(AppPushCreateRequest(next.token, next.environment, remindsItself())) }
            }
            state.value.enabled -> renew(next)
        }
    }

    /** The reminders of this phone were switched on or off: the server leaves out what they say. */
    internal fun remindersChanged() {
        if (state.value.enabled) address?.let(::renew)
    }

    private fun renew(to: Address) =
        run(busy = false) {
            try {
                app.api.notifications.appPushRenew(AppPushRenewRequest(to.token, to.environment, remindsItself()))
            } catch (e: ApiException) {
                if (e.status != NOT_FOUND || !e.fromServer) throw e
                // Removed from the person's devices in the web app: it stays off until they switch it on here.
                AppPush(available = state.value.available, enabled = false, remindsItself = false, lastSentAt = null)
            }
        }

    fun switchOff() {
        _state.update { it.copy(turning = false) }
        run {
            app.api.notifications.appPushDelete()
            AppPush(available = state.value.available, enabled = false, remindsItself = false, lastSentAt = null)
        }
    }

    /** Sends a message to this phone at once, whatever the person chose to receive. */
    fun test() =
        run {
            val answer = app.api.notifications.appPushTest()
            val text =
                when (answer.status) {
                    "sent" -> tr("push_test_sent")
                    "gone" -> tr("push_test_gone")
                    else -> tr("push_test_failed", "code" to answer.error.orEmpty())
                }
            _state.update { it.copy(notice = text) }
            null
        }

    internal fun consumeNotice() {
        _state.update { it.copy(notice = null) }
    }

    /** A push came while the app is open: what it is about is on the server already. */
    fun arrived() {
        app.changed("notifications")
    }

    internal fun forget() {
        round++
        switchingOn = false
        app.settings.delete(ENABLED)
        app.settings.delete(AVAILABLE)
        _state.value = PhonePushState()
    }

    private fun remindsItself() = ReminderPrefs(app.settings).settings().enabled

    /** One request about this phone. [block] returns what the server says about it now, or null when that did not change. */
    private fun run(
        busy: Boolean = true,
        block: suspend () -> AppPush?,
    ) {
        if (busy) {
            round++
            _state.update { it.copy(busy = true, error = null) }
        }
        val started = round
        app.background.launch {
            var error: String? = null
            try {
                val answer = block()
                if (answer != null && round == started) adopt(answer, on = busy)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = uiErrorOf(e).message
            }
            if (busy && round == started) _state.update { it.copy(busy = false, turning = null, error = error) }
        }
    }

    /**
     * The server may say that push ended, but not that it is on, unless the person has just asked for it ([on]): after the app was
     * installed again the server still knows an address that has ended.
     */
    private fun adopt(
        answer: AppPush,
        on: Boolean,
    ) {
        val enabled = answer.enabled && (on || state.value.enabled)
        app.settings.save(ENABLED, if (enabled) "1" else "0")
        app.settings.save(AVAILABLE, if (answer.available) "1" else "0")
        _state.update { it.copy(available = answer.available, enabled = enabled) }
    }

    private companion object {
        const val PLATFORM = "ios"
        const val NOT_FOUND = 404
        const val ADDRESS_TIMEOUT_MS = 20_000L
        const val ENABLED = "push_enabled"
        const val AVAILABLE = "push_available"
    }
}
