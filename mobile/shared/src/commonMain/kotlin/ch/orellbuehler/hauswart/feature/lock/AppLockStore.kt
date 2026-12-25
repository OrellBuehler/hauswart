package ch.orellbuehler.hauswart.feature.lock

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.feature.files.nowMillis
import kotlinx.coroutines.launch

data class AppLockState(
    /** The person switched the lock on; the content is also covered while the app is not in front. */
    val enabled: Boolean,
    /** Nothing may be seen until the person has unlocked the app. */
    val locked: Boolean,
)

/**
 * The lock of the app on this device: locked when the app starts and when it comes back after more than [LOCK_AFTER_MILLIS] in the
 * background. The platform asks for the face, the finger or the passcode and reports back with [unlocked]. One per process.
 */
class AppLockStore internal constructor(
    private val app: HauswartApp,
    private val now: () -> Long,
) : Store<AppLockState>(
        run {
            val enabled = app.settings.load(ENABLED) != null
            AppLockState(enabled, locked = enabled && app.session.state.value.signedIn)
        },
    ) {
    constructor(app: HauswartApp) : this(app, ::nowMillis)

    private var leftAt: Long? = null

    init {
        // A session that ended leaves nothing to protect, and the sign-in must be reachable.
        scope.launch {
            app.session.state.collect { session -> if (!session.signedIn) update { it.copy(locked = false) } }
        }
    }

    fun setEnabled(on: Boolean) {
        if (on) app.settings.save(ENABLED, "1") else app.settings.delete(ENABLED)
        update { AppLockState(enabled = on, locked = false) }
    }

    fun appWentToBackground() {
        leftAt = now()
    }

    fun appCameBack() {
        val away = now() - (leftAt ?: return)
        leftAt = null
        if (!current.enabled || !app.session.state.value.signedIn) return
        // A clock that was set back must not keep the app open.
        if (away !in 0..LOCK_AFTER_MILLIS) update { it.copy(locked = true) }
    }

    fun unlocked() {
        update { it.copy(locked = false) }
    }

    internal companion object {
        const val LOCK_AFTER_MILLIS = 60_000L
        private const val ENABLED = "app_lock"
    }
}
