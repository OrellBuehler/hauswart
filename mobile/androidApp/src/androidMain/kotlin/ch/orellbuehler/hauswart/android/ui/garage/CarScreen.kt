package ch.orellbuehler.hauswart.android.ui.garage

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.BatteryChargingFull
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.Dashboard
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Insights
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.LocalGasStation
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.TireRepair
import androidx.compose.material.icons.outlined.Unarchive
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.appointments.AppointmentsSection
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ConfirmDialog
import ch.orellbuehler.hauswart.android.ui.components.DeleteMenuItem
import ch.orellbuehler.hauswart.android.ui.components.EmptyState
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.ListRow
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.PendingHints
import ch.orellbuehler.hauswart.android.ui.components.PullToRefresh
import ch.orellbuehler.hauswart.android.ui.components.RowIcon
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.components.StatusChip
import ch.orellbuehler.hauswart.android.ui.components.toneColor
import ch.orellbuehler.hauswart.android.ui.inventory.AddSection
import ch.orellbuehler.hauswart.android.ui.inventory.AssetNotesSection
import ch.orellbuehler.hauswart.android.ui.inventory.ErrorEffect
import ch.orellbuehler.hauswart.android.ui.inventory.NoticeEffect
import ch.orellbuehler.hauswart.android.ui.inventory.TaskLineRow
import ch.orellbuehler.hauswart.android.ui.inventory.openAssetEdit
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.android.ui.vehicles.OdometerRecordDialog
import ch.orellbuehler.hauswart.android.ui.vehicles.openVehicleSetup
import ch.orellbuehler.hauswart.android.ui.vehicles.openVehicleStats
import ch.orellbuehler.hauswart.feature.garage.CarBill
import ch.orellbuehler.hauswart.feature.garage.CarHeader
import ch.orellbuehler.hauswart.feature.garage.CarModelState
import ch.orellbuehler.hauswart.feature.garage.CarModelStore
import ch.orellbuehler.hauswart.feature.garage.GarageCarStore
import ch.orellbuehler.hauswart.feature.garage.GaragePartRow
import ch.orellbuehler.hauswart.feature.garage.hasBattery
import ch.orellbuehler.hauswart.i18n.tr

/** One car: header, the part menu and, below it, what is due on the overview. */
@Composable
fun CarScreen(
    nav: NavController,
    id: String,
) {
    val store = rememberStore(key = id) { GarageCarStore(it, id) }
    val state = store.collect()
    val modelStore = rememberStore(key = id) { CarModelStore(it, id) }
    val model = modelStore.collect()
    val car = state.car
    val error = state.error
    val snackbar = remember { SnackbarHostState() }
    var menu by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var recording by remember { mutableStateOf(false) }
    LaunchedEffect(car?.model) { if (car != null) modelStore.setModel(car.model) }
    DisposableEffect(Unit) { onDispose { modelStore.clearSelection() } }
    LaunchedEffect(state.left) { if (state.left) nav.popBackStack() }
    LaunchedEffect(state.notVehicle) {
        if (state.notVehicle) nav.navigate(Routes.asset(id)) { popUpTo(Routes.CAR_ROUTE) { inclusive = true } }
    }
    NoticeEffect(state.notice.takeUnless { state.left }, snackbar, store::dismissNotice)
    ErrorEffect(state.actionError, snackbar, store::dismissActionError)
    AppScaffold(
        title = car?.name ?: tr("nav_garage"),
        onBack = { nav.popBackStack() },
        snackbarHostState = snackbar,
        actions = {
            if (car != null) {
                IconButton(onClick = { nav.openAssetEdit(id) }) { Icon(Icons.Outlined.Edit, contentDescription = tr("common_edit")) }
                IconButton(onClick = { menu = true }) { Icon(Icons.Outlined.MoreVert, contentDescription = tr("asset_actions")) }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(
                        text = { Text(tr(if (car.archived) "asset_restore" else "asset_archive")) },
                        leadingIcon = {
                            Icon(if (car.archived) Icons.Outlined.Unarchive else Icons.Outlined.Archive, contentDescription = null)
                        },
                        enabled = !state.busy,
                        onClick = {
                            menu = false
                            store.toggleArchive()
                        },
                    )
                    DeleteMenuItem(
                        enabled = !state.busy,
                        onClick = {
                            menu = false
                            confirmDelete = true
                        },
                    )
                }
            }
        },
    ) { padding ->
        when {
            car != null ->
                PullToRefresh(onRefresh = store::refresh, modifier = Modifier.padding(padding)) {
                    Column(
                        Modifier.verticalScroll(rememberScrollState()).padding(ScreenPadding),
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        error?.let { InlineError(it.message) }
                        OfflineNote(state.offlineText)
                        PendingHints(state.waitingText, state.refusedText, nav)
                        CarHeaderCard(car, modelStore, model, onRecord = { recording = true })
                        SectionCard {
                            state.parts.forEach { row ->
                                PartRow(
                                    row,
                                    battery = hasBattery(car.fuelType),
                                    selected = model.selectedMenuPart == row.part,
                                    onClick = if (row.part == "overview") null else ({ nav.navigate(partRoute(row.part, id)) }),
                                )
                            }
                        }
                        AppointmentsSection(nav, assetId = id)
                        AddSection(tr("asset_tasks_title"), tr("asset_add_task"), onAdd = { nav.navigate(Routes.taskNew(id)) }) {
                            if (state.tasks.isEmpty()) EmptyState(tr("asset_tasks_empty_title"), tr("asset_tasks_empty_body"))
                            state.tasks.forEach { line -> TaskLineRow(line, onClick = { nav.navigate(Routes.task(line.id)) }) }
                            ListRow(
                                title = tr("vehicle_setup_open"),
                                leading = { RowIcon(Icons.Outlined.CalendarMonth) },
                                trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null) },
                                onClick = { nav.openVehicleSetup(id) },
                            )
                        }
                        AssetNotesSection(nav, id, snackbar)
                        BillsCard(state.bills, state.billsUnavailable, onOpen = { nav.navigate(Routes.cost(it)) })
                        SectionCard {
                            ListRow(
                                title = tr("m_vehicle_link_stats"),
                                leading = { RowIcon(Icons.Outlined.Insights) },
                                trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null) },
                                onClick = { nav.openVehicleStats(id) },
                            )
                        }
                    }
                }
            error != null -> ErrorBox(error, Modifier.padding(padding), onRetry = store::refresh)
            else -> LoadingBox(Modifier.padding(padding))
        }
    }

    if (recording) OdometerRecordDialog(id, onDismiss = { recording = false })
    if (confirmDelete && car != null) {
        ConfirmDialog(
            title = tr("asset_delete_title"),
            text = tr("asset_delete_description", "name" to car.name),
            confirmLabel = tr("common_delete"),
            destructive = true,
            onConfirm = {
                confirmDelete = false
                store.delete()
            },
            onDismiss = { confirmDelete = false },
        )
    }
}

internal fun partRoute(
    part: String?,
    id: String,
): String =
    when (part) {
        "tires" -> Routes.carTires(id)
        "service" -> Routes.carService(id)
        "energy" -> Routes.carEnergy(id)
        "papers" -> Routes.carPapers(id)
        "accessories" -> Routes.carAccessories(id)
        else -> Routes.car(id)
    }

private fun partIcon(
    part: String,
    battery: Boolean,
): ImageVector =
    when (part) {
        "tires" -> Icons.Outlined.TireRepair
        "service" -> Icons.Outlined.Build
        "energy" -> if (battery) Icons.Outlined.BatteryChargingFull else Icons.Outlined.LocalGasStation
        "papers" -> Icons.Outlined.Description
        "accessories" -> Icons.Outlined.Inventory2
        else -> Icons.Outlined.Dashboard
    }

/** The top of the car screen: the 3D view when the car has a model, then name, plate, odometer and the way to record a reading. */
@Composable
private fun CarHeaderCard(
    car: CarHeader,
    modelStore: CarModelStore,
    model: CarModelState,
    onRecord: () -> Unit,
) {
    SectionCard {
        Column(Modifier.padding(horizontal = ScreenPadding, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            CarModelView(modelStore, model, car.name)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(car.name, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.headlineSmall, maxLines = 2)
                car.plate?.let { StatusChip(it) }
                if (car.archived) StatusChip(tr("asset_archived"), icon = Icons.Outlined.Archive)
            }
            Text(
                tr("vehicle_odometer_title"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (car.odometer != null) {
                Text(car.odometer!!, style = MaterialTheme.typography.headlineMedium)
                car.odometerDate?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            } else {
                Text(tr("vehicle_odometer_none"), style = MaterialTheme.typography.titleMedium)
                Text(
                    tr("vehicle_odometer_none_hint"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Button(onClick = onRecord, Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(Icons.Outlined.Speed, contentDescription = null)
                    Text(tr("vehicle_record_odometer"), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

@Composable
private fun PartRow(
    row: GaragePartRow,
    battery: Boolean,
    selected: Boolean,
    onClick: (() -> Unit)?,
) {
    val requester = remember { BringIntoViewRequester() }
    LaunchedEffect(selected) { if (selected) requester.bringIntoView() }
    ListItem(
        headlineContent = { Text(row.label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        modifier = (if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).bringIntoViewRequester(requester),
        supportingContent = {
            Text(row.status, maxLines = 2, overflow = TextOverflow.Ellipsis, color = toneColor(row.tone))
        },
        leadingContent = { RowIcon(partIcon(row.part, battery)) },
        trailingContent =
            if (onClick != null) {
                { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null) }
            } else {
                null
            },
        colors =
            ListItemDefaults.colors(
                containerColor = if (selected) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent,
            ),
    )
}

@Composable
private fun BillsCard(
    bills: List<CarBill>,
    unavailable: String?,
    onOpen: (String) -> Unit,
) {
    SectionCard(title = tr("garage_bills_title")) {
        if (unavailable != null) {
            Text(
                unavailable,
                Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else if (bills.isEmpty()) {
            EmptyState(tr("garage_bills_empty_title"), tr("garage_bills_empty_body"))
        }
        bills.forEach { bill ->
            ListRow(
                title = bill.title,
                subtitle = bill.meta,
                trailing = {
                    Text(
                        bill.amount,
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (bill.refund) toneColor("ok") else MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                    )
                },
                onClick = { onOpen(bill.id) },
            )
        }
    }
}
