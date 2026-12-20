package ch.orellbuehler.hauswart.android.ui.vehicles

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.LabeledValue
import ch.orellbuehler.hauswart.android.ui.components.ListRow
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.RowIcon
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.feature.vehicles.VehicleSectionStore
import ch.orellbuehler.hauswart.i18n.tr

/** The vehicle's facts (plate, VIN, registration, fuel, tire sizes, location, cost book, notes) and the way to the form that edits them. */
@Composable
fun VehicleDetailsCard(
    nav: NavController,
    assetId: String,
) {
    val store = rememberStore(key = assetId) { VehicleSectionStore(it, assetId) }
    val state = store.collect()
    if (state.notVehicle) return
    SectionCard(title = tr("vehicle_card_title")) {
        val error = state.error
        when {
            state.loading -> CircularProgressIndicator(Modifier.padding(ScreenPadding).align(Alignment.CenterHorizontally))
            error != null -> {
                InlineError(error.message, Modifier.padding(horizontal = ScreenPadding))
                TextButton(onClick = store::refresh, Modifier.padding(horizontal = 8.dp)) { Text(tr("common_retry")) }
            }
            else -> {
                OfflineNote(state.offlineText, Modifier.padding(horizontal = ScreenPadding))
                if (state.facts.isEmpty()) {
                    Text(
                        tr("vehicle_facts_empty"),
                        Modifier.padding(horizontal = ScreenPadding, vertical = 4.dp),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Column(verticalArrangement = Arrangement.spacedBy(0.dp)) {
                    state.plate?.let { LabeledValue(tr("vehicle_plate"), it) }
                    state.facts.forEach { LabeledValue(it.label, it.value) }
                    state.notes?.let { LabeledValue(tr("vehicle_notes"), it, markdown = true) }
                }
                ListRow(
                    title = tr("m_vehicle_edit_action"),
                    leading = { RowIcon(Icons.Outlined.Edit) },
                    trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null) },
                    onClick = { nav.openVehicleEdit(assetId) },
                )
            }
        }
    }
}
