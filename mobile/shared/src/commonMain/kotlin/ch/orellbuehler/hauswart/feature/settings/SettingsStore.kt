package ch.orellbuehler.hauswart.feature.settings

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.connect.sessionExpiryOf
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.files.relativeInstant
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.OutboxWarning
import ch.orellbuehler.hauswart.offline.ReplicaState
import kotlinx.coroutines.launch
import kotlin.time.ExperimentalTime
import kotlin.time.Instant

data class LanguageOption(
    val code: String,
    val label: String,
)

data class SettingsState(
    /** Display name, else the user name. */
    val userName: String,
    val username: String,
    val serverUrl: String,
    val appVersion: String,
    val serverVersion: String? = null,
    /** The newest version of this platform's app the server knows of; null from a server that does not say. */
    val latestApp: String? = null,
    /** The day the device token ends, written out; null when it is not known. */
    val signedInUntil: String? = null,
    val loading: Boolean = true,
    val error: UiError? = null,
    val language: String,
    val languages: List<LanguageOption>,
    val signingOut: Boolean = false,
    /** "2 entries are not sent yet. Signing out discards them." once sending them did not work; the screen asks whether to sign out anyway. */
    val unsentWarning: String? = null,
    /** The sub-screens: notifications, reminders, household, integrations, calendar. */
    val entries: List<SettingsEntry> = emptyList(),
    /** What only the web app can do, as rows that open the browser. */
    val browserLinks: List<SettingsBrowserLink> = emptyList(),
    /** Privacy policy and support, on the project's website. */
    val aboutLinks: List<SettingsBrowserLink> = emptyList(),
    /** What the copy of the household's data on the device says of itself: "Aktuell, zuletzt abgeglichen: vor 5 Minuten", "Wird geladen …". */
    val replicaText: String = "",
    /** "Jetzt abgleichen" can be asked for: the server can say what changed and no pass is running. */
    val replicaCanSync: Boolean = false,
) {
    /** "The server is older than this app …" or "This app is outdated …", shown on top; null when both are recent enough. */
    val versionHint: String? get() = versionHint(appVersion, serverVersion, latestApp)
}

class SettingsStore(
    private val app: HauswartApp,
    appVersion: String,
) : Store<SettingsState>(
        run {
            val user = app.session.user
            SettingsState(
                userName = user?.displayName?.ifBlank { null } ?: user?.username ?: "",
                username = user?.username ?: "",
                serverUrl = app.session.serverUrl ?: "",
                appVersion = appVersion,
                signedInUntil = signedInUntil(app),
                language = app.locale,
                languages = I18n.locales.map { LanguageOption(it, tr("locale_name_$it")) },
                entries = settingsEntries(app.device.platform),
                browserLinks = settingsBrowserLinks(app.session.serverUrl ?: ""),
                aboutLinks = aboutLinks(),
            )
        },
    ) {
    init {
        scope.launch {
            app.replica.ensureLoaded()
            app.replica.state.collect { replica ->
                update { it.copy(replicaText = replicaText(app, replica), replicaCanSync = replica.supported != false && !replica.running) }
            }
        }
        load()
    }

    /** "Jetzt abgleichen": fetches every part of the copy on the device again. */
    fun syncReplica() {
        app.replica.syncAll()
    }

    fun refresh() {
        load()
    }

    fun setLanguage(code: String) {
        if (code == current.language || code !in I18n.locales) return
        app.locale = code
        update {
            it.copy(
                language = code,
                signedInUntil = signedInUntil(app),
                languages = I18n.locales.map { l -> LanguageOption(l, tr("locale_name_$l")) },
                entries = settingsEntries(app.device.platform),
                browserLinks = settingsBrowserLinks(app.session.serverUrl ?: ""),
                aboutLinks = aboutLinks(),
            )
        }
    }

    /**
     * Sends what waits in the outbox, then revokes the device token and returns to the sign-in; the app switches screens by itself.
     * When entries are still not sent, nothing happens but [SettingsState.unsentWarning]: the screen asks, and [signOutAnyway] goes on.
     */
    fun signOut() {
        if (current.signingOut) return
        update { it.copy(signingOut = true, unsentWarning = null, error = null) }
        launch({ e -> update { it.copy(signingOut = false, error = e) } }) {
            app.outbox.flush()
            val outbox = app.outbox.state.value
            val unsent = outbox.items.size
            if (unsent > 0 || outbox.warning == OutboxWarning.ReadFailed) {
                val text = if (unsent > 0) tr("m_settings_signout_unsent", "count" to unsent) else tr("m_settings_signout_unsent_unknown")
                update { it.copy(signingOut = false, unsentWarning = text) }
                return@launch
            }
            app.signOut()
        }
    }

    /** Signs out although entries are not sent yet: they are deleted. */
    fun signOutAnyway() {
        if (current.signingOut) return
        update { it.copy(signingOut = true, unsentWarning = null) }
        launch({ e -> update { it.copy(signingOut = false, error = e) } }) {
            app.signOut()
        }
    }

    /** The person decided to stay signed in. */
    fun keepSignedIn() {
        update { it.copy(unsentWarning = null) }
    }

    private fun load() {
        update { it.copy(loading = it.serverVersion == null, error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            val health = app.api.system.health()
            val latest = health.latestApps?.let { if (app.device.platform == "ios") it.ios else it.android }
            update {
                it.copy(
                    loading = false,
                    serverVersion = health.version,
                    latestApp = latest,
                    signedInUntil = signedInUntil(app),
                )
            }
        }
    }
}

private fun signedInUntil(app: HauswartApp): String? =
    sessionExpiryOf(app.session.state.value.tokenExpiresAt, app.household.today(), app.household.timezone)?.dateText

/** The line of the settings row "Offline-Kopie": what the copy on the device is doing, or when it was last found up to date. */
@OptIn(ExperimentalTime::class)
internal fun replicaText(
    app: HauswartApp,
    state: ReplicaState,
): String {
    val last =
        state.lastSuccessAt?.let {
            relativeInstant(
                Instant.fromEpochMilliseconds(it).toString(),
                app.household.timezone,
                nowMillis(),
            )
        }
    return when {
        state.supported == false -> tr("m_replica_unsupported")
        state.running -> tr(if (state.firstCopyDone) "m_replica_running" else "m_replica_loading")
        state.problems > 0 -> tr("m_replica_incomplete", "count" to state.problems)
        last != null -> tr("m_replica_current", "when" to last)
        else -> tr("m_replica_none")
    }
}
