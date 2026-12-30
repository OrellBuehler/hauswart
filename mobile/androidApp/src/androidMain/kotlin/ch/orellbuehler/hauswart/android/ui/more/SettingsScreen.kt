package ch.orellbuehler.hauswart.android.ui.more

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.BuildConfig
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ChoiceField
import ch.orellbuehler.hauswart.android.ui.components.ConfirmDialog
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.LabeledValue
import ch.orellbuehler.hauswart.android.ui.components.ListRow
import ch.orellbuehler.hauswart.android.ui.components.PrimaryButton
import ch.orellbuehler.hauswart.android.ui.components.RowIcon
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.android.ui.settings.OpenInBrowserRow
import ch.orellbuehler.hauswart.android.ui.settings.settingsRoute
import ch.orellbuehler.hauswart.feature.settings.SettingsStore
import ch.orellbuehler.hauswart.i18n.tr

/** A list of sections; later features add their own cards to the column. */
@Composable
fun SettingsScreen(nav: NavController) {
    val store = rememberStore { SettingsStore(it, BuildConfig.VERSION_NAME) }
    val state = store.collect()
    var confirmSignOut by remember { mutableStateOf(false) }
    AppScaffold(title = tr("settings_title"), onBack = { nav.popBackStack() }) { padding ->
        Column(
            Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(ScreenPadding),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            state.versionHint?.let { VersionHint(it) }
            SectionCard(title = tr("account_title")) {
                LabeledValue(tr("auth_display_name"), state.userName)
                LabeledValue(tr("account_username"), state.username)
            }
            SectionCard {
                ChoiceField(
                    label = tr("language_label"),
                    value = state.language,
                    options = state.languages.map { it.code to it.label },
                    onChange = store::setLanguage,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                )
            }
            SectionCard(title = tr("m_settings_section_system")) {
                state.entries.forEach { entry ->
                    settingsRoute(entry.id)?.let { route ->
                        ListRow(
                            title = entry.title,
                            trailing = { RowIcon(Icons.AutoMirrored.Outlined.KeyboardArrowRight) },
                            onClick = { nav.navigate(route) },
                        )
                    }
                }
            }
            SectionCard(title = tr("m_replica_title")) {
                ListRow(title = state.replicaText, subtitle = tr("m_replica_hint"), subtitleLines = 3, titleLines = 3)
                ListRow(
                    title = tr("m_replica_sync_now"),
                    trailing = { RowIcon(Icons.Outlined.Refresh) },
                    onClick = if (state.replicaCanSync) store::syncReplica else null,
                )
            }
            if (state.browserLinks.isNotEmpty()) {
                SectionCard(title = tr("m_settings_section_browser")) {
                    state.browserLinks.forEach { OpenInBrowserRow(it.title, it.url) }
                }
            }
            SectionCard(title = tr("m_settings_server")) {
                LabeledValue(tr("m_settings_server_address"), state.serverUrl)
                state.signedInUntil?.let { LabeledValue(tr("m_settings_signed_in_until"), it) }
            }
            SectionCard(title = tr("m_settings_about")) {
                LabeledValue(tr("m_settings_app_version"), state.appVersion)
                LabeledValue(tr("m_settings_server_version"), state.serverVersion)
                state.aboutLinks.forEach { OpenInBrowserRow(it.title, it.url) }
                ListRow(
                    title = tr("m_settings_licenses"),
                    trailing = { RowIcon(Icons.AutoMirrored.Outlined.KeyboardArrowRight) },
                    onClick = { nav.navigate(Routes.SETTINGS_LICENSES) },
                )
            }
            state.error?.let { InlineError(it.message) }
            PrimaryButton(
                text = tr("auth_logout"),
                onClick = { confirmSignOut = true },
                pending = state.signingOut,
            )
        }
    }
    if (confirmSignOut) {
        ConfirmDialog(
            title = tr("m_settings_signout_title"),
            text = tr("m_settings_signout_text"),
            confirmLabel = tr("auth_logout"),
            destructive = true,
            onConfirm = {
                confirmSignOut = false
                store.signOut()
            },
            onDismiss = { confirmSignOut = false },
        )
    }
    state.unsentWarning?.let { warning ->
        ConfirmDialog(
            title = tr("m_settings_signout_title"),
            text = warning,
            confirmLabel = tr("m_settings_signout_discard"),
            destructive = true,
            onConfirm = store::signOutAnyway,
            onDismiss = store::keepSignedIn,
        )
    }
}

@Composable
private fun VersionHint(text: String) {
    Surface(Modifier.fillMaxWidth(), shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.secondaryContainer) {
        Text(
            text,
            modifier = Modifier.padding(12.dp),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSecondaryContainer,
        )
    }
}
