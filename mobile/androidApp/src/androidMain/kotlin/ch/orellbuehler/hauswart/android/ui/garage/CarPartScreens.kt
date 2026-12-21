package ch.orellbuehler.hauswart.android.ui.garage

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.Umbrella
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.ListRow
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.RowIcon
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.inventory.AssetContactsSection
import ch.orellbuehler.hauswart.android.ui.inventory.AssetHintsSection
import ch.orellbuehler.hauswart.android.ui.inventory.AssetNotesSection
import ch.orellbuehler.hauswart.android.ui.inventory.AssetPartsSection
import ch.orellbuehler.hauswart.android.ui.inventory.AssetServiceLogSection
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.android.ui.sections.AttachmentsSection
import ch.orellbuehler.hauswart.android.ui.sections.CommentsSection
import ch.orellbuehler.hauswart.android.ui.sections.DocumentLinksSection
import ch.orellbuehler.hauswart.android.ui.vehicles.VehicleDetailsCard
import ch.orellbuehler.hauswart.android.ui.vehicles.openOdometer
import ch.orellbuehler.hauswart.feature.garage.AssetPoliciesStore
import ch.orellbuehler.hauswart.i18n.tr

/** Engine and service: the odometer history, the service log and the notes for the next appointment. */
@Composable
fun CarServiceScreen(
    nav: NavController,
    id: String,
) {
    val snackbar = remember { SnackbarHostState() }
    AppScaffold(title = tr("garage_part_service"), onBack = { nav.popBackStack() }, snackbarHostState = snackbar) { padding ->
        Column(
            Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(ScreenPadding),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            SectionCard {
                ListRow(
                    title = tr("m_vehicle_link_odometer"),
                    leading = { RowIcon(Icons.Outlined.Speed) },
                    trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null) },
                    onClick = { nav.openOdometer(id) },
                )
            }
            AssetServiceLogSection(nav, id, snackbar)
            AssetNotesSection(nav, id, snackbar)
        }
    }
}

/** Body and papers: the vehicle's details, its insurance policies, files, linked documents, care hints, contacts, parts and comments. */
@Composable
fun CarPapersScreen(
    nav: NavController,
    id: String,
) {
    val snackbar = remember { SnackbarHostState() }
    AppScaffold(title = tr("garage_part_papers"), onBack = { nav.popBackStack() }, snackbarHostState = snackbar) { padding ->
        Column(
            Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(ScreenPadding),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            VehicleDetailsCard(nav, id)
            CarPoliciesCard(nav, id)
            AttachmentsSection(ownerType = "asset", ownerId = id)
            DocumentLinksSection(ownerType = "asset", ownerId = id)
            AssetHintsSection(nav, id, snackbar)
            AssetContactsSection(nav, id, snackbar)
            AssetPartsSection(nav, id, snackbar)
            CommentsSection(ownerType = "asset", ownerId = id)
        }
    }
}

@Composable
private fun CarPoliciesCard(
    nav: NavController,
    id: String,
) {
    val store = rememberStore(key = id) { AssetPoliciesStore(it, id) }
    val state = store.collect()
    SectionCard(title = tr("insurance_title")) {
        OfflineNote(state.offlineText, Modifier.padding(horizontal = ScreenPadding))
        val error = state.error
        if (error != null) {
            InlineError(error.message, Modifier.padding(horizontal = ScreenPadding))
            TextButton(onClick = store::refresh, Modifier.padding(horizontal = 8.dp)) { Text(tr("common_retry")) }
        } else if (!state.loading && state.rows.isEmpty()) {
            Text(
                tr("garage_status_policies_none"),
                Modifier.padding(horizontal = ScreenPadding, vertical = 4.dp),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        state.rows.forEach { row ->
            ListRow(
                title = row.title,
                subtitle = listOfNotNull(row.subtitle, row.deadline, row.premium).filter { it.isNotBlank() }.joinToString(" · "),
                subtitleLines = 2,
                leading = { RowIcon(Icons.Outlined.Umbrella) },
                trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null) },
                onClick = { nav.navigate(Routes.insurance(row.id)) },
            )
        }
    }
}
