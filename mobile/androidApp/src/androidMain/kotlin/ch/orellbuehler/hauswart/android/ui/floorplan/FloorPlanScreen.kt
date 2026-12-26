package ch.orellbuehler.hauswart.android.ui.floorplan

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Map
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ChipRow
import ch.orellbuehler.hauswart.android.ui.components.ChoiceField
import ch.orellbuehler.hauswart.android.ui.components.ConfirmDialog
import ch.orellbuehler.hauswart.android.ui.components.EmptyState
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.ListRow
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.PendingHints
import ch.orellbuehler.hauswart.android.ui.components.PullToRefresh
import ch.orellbuehler.hauswart.android.ui.components.ReloadErrorEffect
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.android.ui.inventory.ErrorEffect
import ch.orellbuehler.hauswart.android.ui.inventory.FormDialog
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.feature.floorplan.FloorPlanState
import ch.orellbuehler.hauswart.feature.floorplan.FloorPlanStore
import ch.orellbuehler.hauswart.feature.floorplan.PlanDevice
import ch.orellbuehler.hauswart.feature.floorplan.PlanRoomDetail
import ch.orellbuehler.hauswart.feature.floorplan.planSteps
import ch.orellbuehler.hauswart.i18n.tr

/** The floor plans; opens on the shape [shapeId], on the room [roomId] or where the device [assetId] stands. */
@Composable
fun FloorPlanScreen(
    nav: NavController,
    shapeId: String?,
    roomId: String?,
    assetId: String?,
) {
    val store = rememberStore { FloorPlanStore(it, shapeId, roomId, assetId) }
    val state = store.collect()
    val error = state.error
    val room = state.room
    val snackbar = remember { SnackbarHostState() }
    var menu by remember { mutableStateOf(false) }
    var renaming by rememberSaveable { mutableStateOf(false) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    // Whether the screen started inside one room: back then leaves it instead of going to the whole plan.
    var startedInRoom by rememberSaveable { mutableStateOf<Boolean?>(null) }
    LaunchedEffect(state.loading) {
        if (!state.loading && startedInRoom == null) {
            startedInRoom = (shapeId != null || roomId != null || assetId != null) && state.room != null
        }
    }
    val closesRoom = room != null && startedInRoom == false
    BackHandler(enabled = closesRoom, onBack = store::closeRoom)
    BackHandler(enabled = state.arranging, onBack = store::stopArranging)
    BackHandler(enabled = state.placingId != null, onBack = store::cancelPlacing)
    ErrorEffect(state.actionError, snackbar, store::dismissActionError)
    ReloadErrorEffect(error, state.plans.isNotEmpty(), snackbar)
    LaunchedEffect(state.notice) {
        state.notice?.let {
            snackbar.showSnackbar(it)
            store.dismissNotice()
        }
    }
    AppScaffold(
        title = tr("floorplan_title"),
        onBack = {
            when {
                state.placingId != null -> store.cancelPlacing()
                state.arranging -> store.stopArranging()
                closesRoom -> store.closeRoom()
                else -> nav.popBackStack()
            }
        },
        snackbarHostState = snackbar,
        actions = {
            if (room == null && !state.arranging && state.planId != null) {
                IconButton(onClick = { menu = true }, enabled = !state.busy) {
                    Icon(Icons.Outlined.MoreVert, contentDescription = tr("floorplan_actions"))
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(
                        text = { Text(tr("floorplan_arrange")) },
                        onClick = {
                            menu = false
                            store.startArranging()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(tr("floorplan_rename")) },
                        onClick = {
                            menu = false
                            renaming = true
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(tr("floorplan_delete"), color = MaterialTheme.colorScheme.error) },
                        onClick = {
                            menu = false
                            deleting = true
                        },
                    )
                }
            }
        },
    ) { padding ->
        when {
            state.loading -> LoadingBox(Modifier.padding(padding))
            error != null && state.plans.isEmpty() -> ErrorBox(error, Modifier.padding(padding), onRetry = store::refresh)
            else ->
                PullToRefresh(onRefresh = store::refresh, modifier = Modifier.padding(padding)) {
                    val scroll = key(room?.id) { rememberScrollState() }
                    Column(
                        Modifier.fillMaxSize().verticalScroll(scroll).padding(ScreenPadding),
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        state.offlineText?.let { OfflineNote(it) }
                        PendingHints(state.waitingText?.let { tr("m_floorplan_waiting") }, state.refusedText, nav)
                        when {
                            state.unsupported ->
                                EmptyState(
                                    title = tr("m_floorplan_unsupported_title"),
                                    body = tr("m_floorplan_unsupported_body"),
                                    icon = Icons.Outlined.Map,
                                )
                            state.empty ->
                                EmptyState(
                                    title = tr("floorplan_empty_title"),
                                    body = tr("floorplan_empty_body"),
                                    icon = Icons.Outlined.Map,
                                )
                            room != null -> RoomPlan(nav, state, room, store)
                            else -> WholePlan(state, store)
                        }
                    }
                }
        }
    }

    if (renaming) {
        var name by rememberSaveable { mutableStateOf(state.planName) }
        FormDialog(
            title = tr("floorplan_rename"),
            onDismiss = { renaming = false },
            onSave = {
                store.rename(name)
                renaming = false
            },
            pending = false,
            dirty = name != state.planName,
        ) {
            TextField(label = tr("floorplan_name"), value = name, onChange = { name = it })
        }
    }
    if (deleting) {
        ConfirmDialog(
            title = tr("floorplan_delete"),
            text = tr("floorplan_delete_body", "name" to state.planName),
            confirmLabel = tr("common_delete"),
            destructive = true,
            onConfirm = {
                deleting = false
                store.deletePlan()
            },
            onDismiss = { deleting = false },
        )
    }
}

@Composable
private fun WholePlan(
    state: FloorPlanState,
    store: FloorPlanStore,
) {
    var assigning by rememberSaveable { mutableStateOf<String?>(null) }
    var removing by rememberSaveable { mutableStateOf<String?>(null) }
    val selectedId = state.selectedId
    if (state.plans.size > 1) {
        PlanChoice(state, store)
    }
    Text(state.summary, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    if (state.arranging) Text(tr("floorplan_arrange_hint"), style = MaterialTheme.typography.bodyMedium)
    val picture = state.picture
    if (picture == null) {
        EmptyState(title = tr("floorplan_empty_title"), body = tr("floorplan_empty_body"), icon = Icons.Outlined.Map)
        return
    }
    PlanCanvas(
        picture,
        description = tr("floorplan_picture", "name" to state.planName),
        selectedId = selectedId,
        labels = true,
        onTap = store::tap,
        onDrop = if (state.arranging) store::moveSelected else null,
    )
    if (state.arranging) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (selectedId != null) {
                Text(state.selectedName.orEmpty(), style = MaterialTheme.typography.titleMedium)
                ChipRow {
                    OutlinedButton(onClick = store::turnSelected) { Text(tr("floorplan_turn")) }
                    OutlinedButton(onClick = { assigning = selectedId }, enabled = !state.busy) { Text(tr("floorplan_assign")) }
                    OutlinedButton(onClick = { removing = selectedId }, enabled = !state.busy) {
                        Text(tr("floorplan_remove_room"), color = MaterialTheme.colorScheme.error)
                    }
                }
            }
            Button(onClick = store::stopArranging) { Text(tr("floorplan_arrange_done")) }
        }
    }
    SectionCard {
        picture.shapes.forEach { shape ->
            ListRow(
                title = shape.name,
                modifier = if (state.arranging && shape.id == selectedId) Modifier.steps(store::moveSelected) else Modifier,
                titleLines = 2,
                subtitle = shape.area,
                trailing =
                    if (shape.id == selectedId) {
                        { Icon(Icons.Outlined.Check, contentDescription = null) }
                    } else {
                        null
                    },
                onClick = { if (state.arranging) store.select(shape.id) else store.openRoom(shape.id) },
            )
        }
    }

    assigning?.let { id ->
        AssignRoomDialog(
            state,
            onChoose = {
                assigning = null
                store.assignRoom(id, it)
            },
            onDismiss = { assigning = null },
        )
    }
    removing?.let { id ->
        ConfirmDialog(
            title = tr("floorplan_remove_room"),
            text = tr("floorplan_remove_room_body", "name" to state.selectedName.orEmpty()),
            confirmLabel = tr("common_delete"),
            destructive = true,
            onConfirm = {
                removing = null
                store.removeRoom(id)
            },
            onDismiss = { removing = null },
        )
    }
}

@Composable
private fun PlanChoice(
    state: FloorPlanState,
    store: FloorPlanStore,
) {
    ChoiceField(
        label = tr("floorplan_plan_choice"),
        value = state.planId.orEmpty(),
        options = state.plans.map { it.value to it.label },
        onChange = store::choosePlan,
    )
}

@Composable
private fun AssignRoomDialog(
    state: FloorPlanState,
    onChoose: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(tr("floorplan_assign")) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(tr("floorplan_assign_hint"), Modifier.padding(bottom = 8.dp))
                RoomOption(
                    tr("floorplan_no_room"),
                    taken = false,
                    chosen = state.roomChoices.none { it.chosen },
                    onClick = { onChoose("") },
                )
                state.roomChoices.forEach { choice ->
                    RoomOption(choice.name, choice.taken, choice.chosen, onClick = { onChoose(choice.id) })
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text(tr("common_cancel"), maxLines = 1) } },
    )
}

@Composable
private fun RoomOption(
    name: String,
    taken: Boolean,
    chosen: Boolean,
    onClick: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .selectable(selected = chosen, enabled = !taken, role = Role.RadioButton, onClick = onClick)
            .padding(vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = chosen, onClick = null, enabled = !taken)
        Column {
            Text(
                name,
                color = if (taken) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
            )
            if (taken) {
                Text(
                    tr("floorplan_room_taken"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun RoomPlan(
    nav: NavController,
    state: FloorPlanState,
    room: PlanRoomDetail,
    store: FloorPlanStore,
) {
    val canvas = remember { BringIntoViewRequester() }
    LaunchedEffect(state.placingId) {
        if (state.placingId != null) {
            // The hint has to be laid out before it can be scrolled to.
            withFrameNanos {}
            canvas.bringIntoView()
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(room.name, style = MaterialTheme.typography.headlineSmall)
        Text(room.facts, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        room.roomId?.let { id ->
            TextButton(onClick = { nav.navigate(Routes.room(id)) }) { Text(tr("floorplan_open_room")) }
        }
    }
    Column(Modifier.bringIntoViewRequester(canvas), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        state.placingText?.let { text ->
            SectionCard {
                Column(Modifier.padding(horizontal = 16.dp)) {
                    Text(text, style = MaterialTheme.typography.bodyMedium)
                    TextButton(onClick = store::cancelPlacing, Modifier.align(Alignment.End)) { Text(tr("common_cancel")) }
                }
            }
        }
        state.picture?.let {
            PlanCanvas(
                it,
                description = tr("floorplan_picture", "name" to room.name),
                numbers = true,
                onTap = store::tap,
            )
        }
    }
    if (room.placed.isEmpty() && room.unplaced.isEmpty()) {
        EmptyState(tr("floorplan_no_devices"), body = null)
    }
    if (room.placed.isNotEmpty()) {
        SectionCard(title = tr("floorplan_placed")) {
            room.placed.forEach { device -> PlacedRow(nav, device, state.busy, store) }
        }
    }
    if (room.unplaced.isNotEmpty()) {
        SectionCard(title = tr("floorplan_not_placed")) {
            room.unplaced.forEach { device ->
                ListRow(
                    title = device.name,
                    titleLines = 2,
                    subtitle = device.detail,
                    trailing = {
                        TextButton(
                            onClick = { store.startPlacing(device.assetId) },
                            modifier =
                                Modifier.semantics {
                                    customActions =
                                        listOf(
                                            CustomAccessibilityAction(tr("m_floorplan_place_middle")) {
                                                store.placeInMiddle(device.assetId)
                                                true
                                            },
                                        )
                                },
                            enabled = !state.busy,
                        ) {
                            Text(tr("floorplan_place"), maxLines = 1)
                        }
                    },
                    onClick = { nav.navigate(Routes.asset(device.assetId)) },
                )
            }
        }
    }
}

@Composable
private fun PlacedRow(
    nav: NavController,
    device: PlanDevice,
    busy: Boolean,
    store: FloorPlanStore,
) {
    var menu by remember { mutableStateOf(false) }
    ListRow(
        title = device.name,
        modifier = Modifier.steps { dx, dy -> store.stepDevice(device.assetId, dx, dy) },
        titleLines = 2,
        subtitle = device.detail,
        leading = { Number(device) },
        trailing = {
            IconButton(onClick = { menu = true }, enabled = !busy) {
                Icon(Icons.Outlined.MoreVert, contentDescription = tr("floorplan_device_actions", "name" to device.name))
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(
                    text = { Text(tr("floorplan_move")) },
                    onClick = {
                        menu = false
                        store.startPlacing(device.assetId)
                    },
                )
                DropdownMenuItem(
                    text = { Text(tr("floorplan_take_off")) },
                    onClick = {
                        menu = false
                        store.takeOff(device.assetId)
                    },
                )
            }
        },
        onClick = { nav.navigate(Routes.asset(device.assetId)) },
    )
}

/** Steps in the four directions as actions of a screen reader. */
private fun Modifier.steps(onStep: (Double, Double) -> Unit) =
    semantics {
        customActions =
            planSteps().map { step ->
                CustomAccessibilityAction(step.label) {
                    onStep(step.dx, step.dy)
                    true
                }
            }
    }

@Composable
private fun Number(device: PlanDevice) {
    val scheme = MaterialTheme.colorScheme
    Box(
        Modifier.size(28.dp).background(if (device.highlighted) scheme.primary else scheme.onSurfaceVariant, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            device.number.toString(),
            style = MaterialTheme.typography.labelMedium,
            color = if (device.highlighted) scheme.onPrimary else scheme.surface,
        )
    }
}
