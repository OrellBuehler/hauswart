package ch.orellbuehler.hauswart.android.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ListRow
import ch.orellbuehler.hauswart.android.ui.components.RowIcon
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.feature.settings.LicenseNotice
import ch.orellbuehler.hauswart.feature.settings.licenseNotices
import ch.orellbuehler.hauswart.i18n.tr

/** The notices of the libraries in the app. */
@Composable
fun LicensesScreen(nav: NavController) {
    AppScaffold(title = tr("m_settings_licenses"), onBack = { nav.popBackStack() }) { padding ->
        LazyColumn(
            Modifier.padding(padding),
            contentPadding = PaddingValues(ScreenPadding),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item { Text(tr("m_settings_licenses_intro"), style = MaterialTheme.typography.bodyMedium) }
            items(licenseNotices("android"), key = { it.name }) { Notice(it) }
        }
    }
}

@Composable
private fun Notice(notice: LicenseNotice) {
    var open by rememberSaveable { mutableStateOf(false) }
    SectionCard {
        ListRow(
            title = notice.name,
            subtitle = notice.libraries,
            subtitleLines = 8,
            trailing = { RowIcon(if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore) },
            onClick = { open = !open },
        )
        if (open) {
            Text(
                notice.text,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}
