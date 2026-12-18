package ch.orellbuehler.hauswart.android.ui.vehicles

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ChoiceField
import ch.orellbuehler.hauswart.android.ui.components.DateField
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.MoreFields
import ch.orellbuehler.hauswart.android.ui.components.SaveBar
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.android.ui.components.rememberFormLeave
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.feature.vehicles.VEHICLE_MORE_FIELDS
import ch.orellbuehler.hauswart.feature.vehicles.VehicleEditStore
import ch.orellbuehler.hauswart.feature.vehicles.vehicleMoreFilled
import ch.orellbuehler.hauswart.feature.vehicles.vehicleMoreSummary
import ch.orellbuehler.hauswart.i18n.tr

/** Plate and fuel type, and in "Weitere Angaben" the registration data, tire sizes, location, odometer unit, cost book and notes of a vehicle. */
@Composable
fun VehicleEditScreen(
    nav: NavController,
    assetId: String,
) {
    val store = rememberStore(key = assetId) { VehicleEditStore(it, assetId) }
    val state = store.collect()
    val initial = state.initial
    val loadError = state.loadError
    var form by remember(initial) { mutableStateOf(initial) }
    LaunchedEffect(state.saved) { if (state.saved) nav.popBackStack() }
    val leave = rememberFormLeave(dirty = form != null && form != initial, onLeave = { nav.popBackStack() })
    AppScaffold(
        title = tr("m_vehicle_edit_title"),
        onBack = leave,
        bottomBar = { if (form != null) SaveBar(onSave = { form?.let(store::save) }, pending = state.saving) },
    ) { padding ->
        val current = form
        when {
            current != null ->
                Column(
                    Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(ScreenPadding),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    val errors = state.fieldErrors
                    TextField(
                        tr("vehicle_plate"),
                        current.plate,
                        { form = current.copy(plate = it) },
                        error = errors["plate"],
                        hint = tr("vehicle_plate_placeholder"),
                        capitalization = KeyboardCapitalization.Characters,
                    )
                    ChoiceField(tr("vehicle_fuel"), current.fuelType, state.fuelTypes.pairs(), {
                        form = current.copy(fuelType = it)
                    }, error = errors["fuelType"])
                    MoreFields(
                        filled = vehicleMoreFilled(current),
                        summary = vehicleMoreSummary(current, state.books.firstOrNull { it.value == current.costBookId }?.label),
                        invalid = anyErrorIn(errors, VEHICLE_MORE_FIELDS),
                    ) {
                        Text(tr("m_vehicle_edit_group_papers"), style = MaterialTheme.typography.titleSmall)
                        DateField(tr("vehicle_first_registration"), current.firstRegistration, {
                            form = current.copy(firstRegistration = it)
                        }, error = errors["firstRegistration"])
                        TextField(tr("vehicle_vin"), current.vin, {
                            form = current.copy(vin = it)
                        }, error = errors["vin"], capitalization = KeyboardCapitalization.Characters)
                        TextField(tr("vehicle_registration_number"), current.registrationNumber, {
                            form = current.copy(registrationNumber = it)
                        }, error = errors["registrationNumber"])
                        Text(tr("m_vehicle_edit_group_tires"), style = MaterialTheme.typography.titleSmall)
                        TextField(tr("vehicle_tire_summer"), current.tireSizeSummer, {
                            form = current.copy(tireSizeSummer = it)
                        }, error = errors["tireSizeSummer"], hint = tr("vehicle_tire_placeholder"))
                        TextField(tr("vehicle_tire_winter"), current.tireSizeWinter, {
                            form = current.copy(tireSizeWinter = it)
                        }, error = errors["tireSizeWinter"], hint = tr("vehicle_tire_placeholder"))
                        TextField(tr("vehicle_location"), current.location, {
                            form = current.copy(location = it)
                        }, error = errors["location"], hint = tr("vehicle_location_placeholder"))
                        Text(tr("m_vehicle_edit_group_units"), style = MaterialTheme.typography.titleSmall)
                        ChoiceField(tr("vehicle_odometer_unit"), current.odometerUnit, state.units.pairs(), {
                            form = current.copy(odometerUnit = it)
                        }, error = errors["odometerUnit"])
                        Hint(tr("vehicle_odometer_unit_hint"))
                        ChoiceField(tr("vehicle_cost_book"), current.costBookId, state.books.pairs(), {
                            form = current.copy(costBookId = it)
                        }, error = errors["costBookId"])
                        Hint(tr("vehicle_cost_book_hint"))
                        TextField(
                            tr("vehicle_notes"),
                            current.notes,
                            { form = current.copy(notes = it) },
                            error = errors["notes"],
                            hint = tr("vehicle_notes_placeholder"),
                            singleLine = false,
                            minLines = 3,
                            capitalization = KeyboardCapitalization.Sentences,
                        )
                    }
                    state.error?.let { InlineError(it.message) }
                }
            loadError != null -> ErrorBox(loadError, Modifier.padding(padding), onRetry = store::retry)
            else -> LoadingBox(Modifier.padding(padding))
        }
    }
}

@Composable
private fun Hint(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}
