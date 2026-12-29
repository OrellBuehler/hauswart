package ch.orellbuehler.hauswart.android.ui.inventory

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ChoiceField
import ch.orellbuehler.hauswart.android.ui.components.DateField
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.MoneyField
import ch.orellbuehler.hauswart.android.ui.components.MoreFields
import ch.orellbuehler.hauswart.android.ui.components.QueuedNotice
import ch.orellbuehler.hauswart.android.ui.components.SaveBar
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SwitchField
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.android.ui.components.rememberFormLeave
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.feature.inventory.AssetEditStore
import ch.orellbuehler.hauswart.feature.inventory.assetMoreFields
import ch.orellbuehler.hauswart.feature.inventory.assetMoreFilled
import ch.orellbuehler.hauswart.feature.inventory.assetMoreSummary
import ch.orellbuehler.hauswart.i18n.tr

/** Creates an asset ([id] null, starting as [kind] in [roomId]) or edits one. */
@Composable
fun AssetEditScreen(
    nav: NavController,
    id: String?,
    kind: String?,
    roomId: String?,
    parentId: String?,
) {
    val store = rememberStore(key = id ?: "new-$kind-$roomId-$parentId") { AssetEditStore(it, id, kind ?: "device", roomId, parentId) }
    val state = store.collect()
    val initial = state.initial
    val loadError = state.loadError
    var form by remember(initial) { mutableStateOf(initial) }
    val errors = state.fieldErrors

    LaunchedEffect(state.savedId) {
        val saved = state.savedId
        if (saved != null) {
            if (state.returnToVehicle) {
                nav.popBackStack()
            } else if (state.isNew) {
                nav.navigate(Routes.asset(saved)) {
                    popUpTo(Routes.ASSET_NEW_ROUTE) { inclusive = true }
                }
            } else {
                nav.popBackStack()
            }
        }
    }

    val current = form
    val leave = rememberFormLeave(dirty = current != null && current != initial && !state.queued, onLeave = { nav.popBackStack() })
    AppScaffold(
        title =
            tr(
                when {
                    !state.isNew -> "common_edit"
                    parentId != null -> "garage_accessories_add"
                    else -> "inventory_create"
                },
            ),
        onBack = leave,
        bottomBar = { if (current != null && !state.queued) SaveBar(onSave = { form?.let(store::save) }, pending = state.saving) },
    ) { padding ->
        when {
            state.queued ->
                QueuedNotice(
                    tr("m_outbox_queued_change"),
                    onClose = { nav.popBackStack() },
                    modifier = Modifier.padding(padding),
                )
            current != null -> {
                val isPlant = current.kind == "plant"
                val isVehicle = current.kind == "vehicle"
                Column(
                    Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(ScreenPadding),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    TextField(
                        label = tr("asset_name"),
                        value = current.name,
                        onChange = { form = current.copy(name = it) },
                        error = errors["name"],
                        capitalization = KeyboardCapitalization.Words,
                    )
                    if (state.isNew && parentId != null && state.parentName != null) {
                        Text(
                            tr("garage_accessories_create_description", "vehicle" to state.parentName!!),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (isVehicle) {
                        TextField(
                            tr("vehicle_make"),
                            current.manufacturer,
                            { form = current.copy(manufacturer = it) },
                            error = errors["manufacturer"],
                            capitalization = KeyboardCapitalization.Words,
                        )
                        TextField(tr("asset_model"), current.model, { form = current.copy(model = it) }, error = errors["model"])
                    } else if (!isPlant) {
                        TextField(
                            label = tr("asset_category"),
                            value = current.category,
                            onChange = { form = current.copy(category = it) },
                            error = errors["category"],
                            hint = tr("asset_category_placeholder"),
                            capitalization = KeyboardCapitalization.Sentences,
                        )
                    }
                    if (!isVehicle || current.roomId.isNotEmpty()) {
                        ChoiceField(tr("asset_room"), current.roomId, state.roomOptions.map { it.value to it.label }, {
                            form = current.copy(roomId = it)
                        }, error = errors["roomId"])
                    }
                    if (isPlant && state.isNew) {
                        SwitchField(
                            tr("asset_form_plan_enable"),
                            current.makePlan,
                            { form = current.copy(makePlan = it) },
                            hint = tr("asset_form_plan_description"),
                        )
                        if (current.makePlan) {
                            TextField(
                                tr("asset_form_plan_every"),
                                current.everyDays,
                                { form = current.copy(everyDays = it) },
                                error = errors["everyDays"],
                                hint = if (current.seasonal) tr("asset_form_plan_every_winter") else null,
                                keyboardType = KeyboardType.Number,
                            )
                        }
                    }
                    MoreFields(
                        filled = assetMoreFilled(current, state.kindFixed, state.isNew),
                        summary = assetMoreSummary(current, state.kindFixed, state.isNew),
                        invalid = anyErrorIn(errors, assetMoreFields(current.kind)),
                    ) {
                        if (!state.kindFixed) {
                            ChoiceField(tr("asset_kind"), current.kind, state.kindOptions.map { it.value to it.label }, {
                                form = current.copy(kind = it)
                            }, error = errors["kind"])
                        }
                        if (!isVehicle && state.canChooseParent) {
                            ChoiceField(
                                tr("asset_parent"),
                                current.parentAssetId,
                                state.parentOptions.map { it.value to it.label },
                                { form = current.copy(parentAssetId = it) },
                                error = errors["parentAssetId"],
                            )
                            Text(
                                tr("asset_parent_hint"),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        } else if (!isVehicle && state.parentUnavailable) {
                            Text(
                                tr("m_asset_parent_unavailable"),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        if (isVehicle) {
                            state.parentName?.takeIf { !state.isNew }?.let {
                                Text(
                                    tr("asset_parent_cleared_hint", "name" to it),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            TextField(
                                label = tr("asset_category"),
                                value = current.category,
                                onChange = { form = current.copy(category = it) },
                                error = errors["category"],
                                hint = tr("asset_category_placeholder"),
                                capitalization = KeyboardCapitalization.Sentences,
                            )
                        }
                        if (isPlant) {
                            Text(tr("asset_form_care"), style = MaterialTheme.typography.titleSmall)
                            TextField(
                                tr("asset_species"),
                                current.species,
                                { form = current.copy(species = it) },
                                error = errors["species"],
                            )
                            TextField(
                                tr("asset_light"),
                                current.light,
                                { form = current.copy(light = it) },
                                error = errors["light"],
                                hint = tr("asset_light_placeholder"),
                            )
                            TextField(
                                tr("asset_water_notes"),
                                current.waterNotes,
                                { form = current.copy(waterNotes = it) },
                                error = errors["waterNotes"],
                                singleLine = false,
                                minLines = 2,
                                capitalization = KeyboardCapitalization.Sentences,
                            )
                            if (state.isNew && current.makePlan) {
                                SwitchField(tr("asset_form_plan_seasonal"), current.seasonal, { form = current.copy(seasonal = it) })
                                if (current.seasonal) {
                                    TextField(
                                        tr("asset_form_plan_summer"),
                                        current.summerEveryDays,
                                        { form = current.copy(summerEveryDays = it) },
                                        error = errors["summerEveryDays"],
                                        hint = tr("asset_form_plan_summer_hint"),
                                        keyboardType = KeyboardType.Number,
                                    )
                                }
                            }
                        } else {
                            if (!isVehicle) {
                                Text(tr("asset_form_device"), style = MaterialTheme.typography.titleSmall)
                                TextField(
                                    tr("asset_manufacturer"),
                                    current.manufacturer,
                                    { form = current.copy(manufacturer = it) },
                                    error = errors["manufacturer"],
                                    capitalization = KeyboardCapitalization.Words,
                                )
                                TextField(tr("asset_model"), current.model, { form = current.copy(model = it) }, error = errors["model"])
                                TextField(
                                    tr("asset_serial"),
                                    current.serialNumber,
                                    { form = current.copy(serialNumber = it) },
                                    error = errors["serialNumber"],
                                )
                                if (state.barcodeSupported) {
                                    TextField(
                                        tr("asset_barcode"),
                                        current.barcode,
                                        { form = current.copy(barcode = it) },
                                        error = errors["barcode"],
                                    )
                                }
                            }
                            Text(tr("asset_form_purchase"), style = MaterialTheme.typography.titleSmall)
                            DateField(
                                tr("asset_purchase_date"),
                                current.purchaseDate,
                                { form = current.copy(purchaseDate = it) },
                                error = errors["purchaseDate"],
                            )
                            if (!isVehicle) {
                                DateField(
                                    tr("asset_installed_date"),
                                    current.installedDate,
                                    { form = current.copy(installedDate = it) },
                                    error = errors["installedDate"],
                                )
                            }
                            DateField(
                                tr("asset_warranty_until"),
                                current.warrantyUntil,
                                { form = current.copy(warrantyUntil = it) },
                                error = errors["warrantyUntil"],
                            )
                            DateField(
                                tr("asset_warranty_extended"),
                                current.warrantyExtendedUntil,
                                { form = current.copy(warrantyExtendedUntil = it) },
                                error = errors["warrantyExtendedUntil"],
                            )
                            Text(
                                tr("asset_warranty_extended_hint"),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            if (state.forecastSupported) {
                                TextField(
                                    tr("asset_expected_life"),
                                    current.expectedLifeYears,
                                    { form = current.copy(expectedLifeYears = it) },
                                    error = errors["expectedLifeYears"],
                                    hint = state.lifeYearsHint,
                                    keyboardType = KeyboardType.Number,
                                )
                                MoneyField(
                                    tr("asset_replacement_cost_label"),
                                    current.replacementCost,
                                    { form = current.copy(replacementCost = it) },
                                    currency = state.priceCurrency,
                                    error = errors["replacementCostMinor"],
                                    hint = tr("asset_replacement_cost_hint"),
                                )
                            }
                        }
                        if (!isVehicle || current.notes.isNotEmpty()) {
                            TextField(
                                tr("asset_notes"),
                                current.notes,
                                { form = current.copy(notes = it) },
                                error = errors["notes"],
                                singleLine = false,
                                minLines = 3,
                                capitalization = KeyboardCapitalization.Sentences,
                            )
                        }
                        SwitchField(
                            tr("asset_emergency"),
                            current.showOnEmergency,
                            { form = current.copy(showOnEmergency = it) },
                            hint = tr("asset_emergency_hint"),
                        )
                        if (isVehicle) {
                            Text(
                                tr("m_asset_vehicle_hint"),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    state.error?.let { InlineError(it.message) }
                    if (state.planNeedsConnection) {
                        Text(
                            tr("m_asset_plan_needs_connection"),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.error,
                        )
                        OutlinedButton(onClick = { form?.let(store::saveWithoutPlan) }) { Text(tr("m_asset_plan_save_without")) }
                    }
                }
            }
            loadError != null -> ErrorBox(loadError, Modifier.padding(padding), onRetry = store::retry)
            else -> LoadingBox(Modifier.padding(padding))
        }
    }
}
