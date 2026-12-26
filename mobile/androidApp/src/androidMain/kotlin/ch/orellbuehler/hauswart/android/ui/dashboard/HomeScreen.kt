package ch.orellbuehler.hauswart.android.ui.dashboard

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ListAlt
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Payments
import androidx.compose.material.icons.outlined.Receipt
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ChipRow
import ch.orellbuehler.hauswart.android.ui.components.EmptyState
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.ListRow
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.PullToRefresh
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.components.StatusChip
import ch.orellbuehler.hauswart.android.ui.components.toneColor
import ch.orellbuehler.hauswart.android.ui.connect.SessionExpiryNotice
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.receipts.openReceiptSubmit
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.android.ui.tasks.AppointmentBadge
import ch.orellbuehler.hauswart.android.ui.tasks.NoticeEffect
import ch.orellbuehler.hauswart.android.ui.tasks.TaskActionDialog
import ch.orellbuehler.hauswart.android.ui.tasks.TaskActionRequest
import ch.orellbuehler.hauswart.android.ui.tasks.TaskRowActions
import ch.orellbuehler.hauswart.android.ui.vehicles.OdometerRecordDialog
import ch.orellbuehler.hauswart.feature.dashboard.ADD_COST
import ch.orellbuehler.hauswart.feature.dashboard.ADD_DEFECT
import ch.orellbuehler.hauswart.feature.dashboard.ADD_RECEIPT
import ch.orellbuehler.hauswart.feature.dashboard.ADD_TASK
import ch.orellbuehler.hauswart.feature.dashboard.ATTENTION_FINANCE
import ch.orellbuehler.hauswart.feature.dashboard.ATTENTION_RECEIPTS
import ch.orellbuehler.hauswart.feature.dashboard.AddAction
import ch.orellbuehler.hauswart.feature.dashboard.CostsCard
import ch.orellbuehler.hauswart.feature.dashboard.DashboardStore
import ch.orellbuehler.hauswart.feature.dashboard.DashboardView
import ch.orellbuehler.hauswart.feature.dashboard.SECTION_LATER
import ch.orellbuehler.hauswart.feature.dashboard.TaskItem
import ch.orellbuehler.hauswart.feature.dashboard.TaskSection
import ch.orellbuehler.hauswart.feature.tasks.ACTION_COMPLETE
import ch.orellbuehler.hauswart.feature.tasks.ACTION_SKIP
import ch.orellbuehler.hauswart.feature.tasks.ACTION_SNOOZE
import ch.orellbuehler.hauswart.i18n.tr

@Composable
fun HomeScreen(nav: NavController) {
    val store = rememberStore { DashboardStore(it) }
    val state = store.collect()
    val unread = state.unreadNotifications
    val snackbar = remember { SnackbarHostState() }
    var action by remember { mutableStateOf<TaskActionRequest?>(null) }
    var odometerCar by remember { mutableStateOf<String?>(null) }
    NoticeEffect(state.notice, snackbar, onUndo = store::undo, onConsumed = store::consumeNotice)
    LaunchedEffect(state.actionError) {
        state.actionError?.let {
            snackbar.showSnackbar(it.message)
            store.dismissActionError()
        }
    }
    AppScaffold(
        title = tr("dashboard_title"),
        snackbarHostState = snackbar,
        actions = {
            IconButton(onClick = { nav.navigate(Routes.SEARCH) }) {
                Icon(Icons.Outlined.Search, contentDescription = tr("search_open"))
            }
            IconButton(onClick = { nav.navigate(Routes.NOTIFICATIONS) }) {
                BadgedBox(
                    badge = { if (unread > 0) Badge { Text(unread.toString()) } },
                ) {
                    Icon(
                        Icons.Outlined.Notifications,
                        contentDescription =
                            if (unread > 0) tr("notifications_bell_unread", "count" to unread) else tr("notifications_bell"),
                    )
                }
            }
        },
        floatingActionButton = { AddButton(nav, state.addActions, onOdometer = { odometerCar = it }) },
    ) { padding ->
        val view = state.view
        val error = state.error
        when {
            view != null ->
                PullToRefresh(onRefresh = store::refresh, modifier = Modifier.padding(padding)) {
                    LazyColumn(
                        contentPadding = PaddingValues(ScreenPadding, ScreenPadding, ScreenPadding, 88.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        state.offlineText?.let { text ->
                            item(key = "offline") { OfflineNote(text) }
                        }
                        item {
                            Column {
                                Text(
                                    state.greeting,
                                    style = MaterialTheme.typography.headlineSmall,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (state.householdName.isNotBlank()) {
                                    Text(
                                        state.householdName,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                SessionExpiryNotice(Modifier.padding(top = 12.dp))
                            }
                        }
                        dashboardContent(
                            nav = nav,
                            view = view,
                            busyId = state.busyId,
                            onToggleLater = store::toggleLater,
                            onComplete = { item ->
                                if (item.needsReading) action = TaskActionRequest(item.id, ACTION_COMPLETE) else store.complete(item.id)
                            },
                            onAction = { item, mode -> action = TaskActionRequest(item.id, mode) },
                        )
                    }
                }
            error != null -> ErrorBox(error, Modifier.padding(padding), onRetry = store::refresh)
            else -> LoadingBox(Modifier.padding(padding))
        }
    }

    action?.let { open ->
        TaskActionDialog(open.taskId, open.mode, onDismiss = { action = null }, onDone = store::announce)
    }
    odometerCar?.let { car -> OdometerRecordDialog(car, onDismiss = { odometerCar = null }) }
}

/** The one button to add something: a menu with the forms. */
@Composable
private fun AddButton(
    nav: NavController,
    actions: List<AddAction>,
    onOdometer: (String) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    Box {
        FloatingActionButton(onClick = { open = true }) {
            Icon(Icons.Outlined.Add, contentDescription = tr("common_add"))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            actions.forEach { action ->
                DropdownMenuItem(
                    text = { Text(action.label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    leadingIcon = { Icon(addIcon(action.kind), contentDescription = null) },
                    onClick = {
                        open = false
                        when (action.kind) {
                            ADD_COST -> nav.navigate(Routes.costsQuick())
                            ADD_RECEIPT -> nav.openReceiptSubmit()
                            ADD_DEFECT -> nav.navigate(Routes.defectNew())
                            ADD_TASK -> nav.navigate(Routes.taskNew())
                            else -> action.carId?.let(onOdometer)
                        }
                    },
                )
            }
        }
    }
}

private fun addIcon(kind: String): ImageVector =
    when (kind) {
        ADD_COST -> Icons.Outlined.Payments
        ADD_RECEIPT -> Icons.Outlined.Receipt
        ADD_DEFECT -> Icons.Outlined.Build
        ADD_TASK -> Icons.AutoMirrored.Outlined.ListAlt
        else -> Icons.Outlined.Speed
    }

private fun LazyListScope.dashboardContent(
    nav: NavController,
    view: DashboardView,
    busyId: String?,
    onToggleLater: () -> Unit,
    onComplete: (TaskItem) -> Unit,
    onAction: (TaskItem, String) -> Unit,
) {
    item {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            view.tiles.forEach { tile ->
                Card(
                    onClick = { nav.navigate(Routes.tasksDue(tile.due)) },
                    modifier = Modifier.weight(1f),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
                ) {
                    Column(Modifier.padding(12.dp)) {
                        Text(
                            tile.label,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            tile.value.toString(),
                            style = MaterialTheme.typography.headlineMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = toneColor(tile.tone),
                        )
                    }
                }
            }
        }
    }
    if (view.nothingToDo) {
        item {
            EmptyState(
                title = tr("dashboard_empty_title"),
                body = tr("dashboard_empty_body"),
                icon = Icons.Outlined.CheckCircle,
            )
        }
    }
    view.sections.forEach { section ->
        item(key = "section-${section.id}") { TaskSectionCard(nav, section, busyId, onToggleLater, onComplete, onAction) }
    }
    view.attention.forEach { card ->
        item(key = "attention-${card.id}") {
            SectionCard(title = card.title + " (" + card.count + ")") {
                Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        card.description,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(card.text, style = MaterialTheme.typography.bodyMedium, color = toneColor(card.tone))
                }
                TextButton(onClick = { nav.navigate(attentionRoute(card.id)) }, modifier = Modifier.padding(horizontal = 8.dp)) {
                    Text(card.linkLabel, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
    view.defects?.let { card ->
        item(key = "defects") {
            SectionCard(title = tr("dashboard_open_defects") + " (" + card.total + ")") {
                card.items.forEach { d ->
                    ListRow(
                        title = "#${d.number} ${d.title}",
                        subtitle =
                            listOf(
                                d.place,
                                d.statusLabel + " · " + d.severityLabel,
                                d.deadlineText,
                            ).filter { it.isNotBlank() }.joinToString("\n"),
                        subtitleLines = 3,
                        onClick = { nav.navigate(Routes.defect(d.id)) },
                    )
                }
                TextButton(onClick = { nav.navigate(Routes.DEFECTS) }, modifier = Modifier.padding(horizontal = 8.dp)) {
                    Text(card.moreLabel, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
    if (view.warranties.isNotEmpty()) {
        item(key = "warranties") {
            SectionCard(title = tr("dashboard_expiring_warranties") + " (" + view.warranties.size + ")") {
                view.warranties.forEach { w ->
                    ListRow(
                        title = w.title,
                        subtitle = w.date,
                        trailing = { StatusChip(w.wording, tone = w.tone) },
                        onClick = { nav.navigate(Routes.asset(w.assetId)) },
                    )
                }
                TextButton(onClick = { nav.navigate(Routes.WARRANTIES) }, modifier = Modifier.padding(horizontal = 8.dp)) {
                    Text(tr("dashboard_to_warranties"), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
    if (view.orderNow.isNotEmpty()) {
        item(key = "order") {
            SectionCard(title = tr("dashboard_order_now") + " (" + view.orderNow.size + ")") {
                view.orderNow.forEach { o ->
                    ListRow(
                        title = o.quantity + " " + o.partName,
                        subtitle = listOf(o.neededBy, o.taskTitle).joinToString("\n"),
                        subtitleLines = 2,
                        trailing = o.lateLabel?.let { label -> { StatusChip(label, tone = "overdue") } },
                        onClick = { nav.navigate(Routes.part(o.partId)) },
                    )
                }
                TextButton(onClick = { nav.navigate(Routes.PARTS) }, modifier = Modifier.padding(horizontal = 8.dp)) {
                    Text(tr("dashboard_to_parts"), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
    view.costs?.let { card -> item(key = "costs") { CostsSummary(nav, card) } }
    if (view.recent.isNotEmpty()) {
        item(key = "recent") {
            SectionCard(title = tr("dashboard_recent_title")) {
                view.recent.forEach { r ->
                    ListRow(title = r.title, subtitle = r.detail, onClick = { nav.navigate(Routes.task(r.taskId)) })
                }
            }
        }
    }
}

/** Where a card that asks for something leads: the finance inbox, the pending receipts or the entries to review. */
private fun attentionRoute(id: String): String =
    when (id) {
        ATTENTION_FINANCE -> Routes.COSTS_INBOX
        ATTENTION_RECEIPTS -> Routes.costsReceipts("pending")
        else -> Routes.COSTS_REVIEW
    }

@Composable
private fun TaskSectionCard(
    nav: NavController,
    section: TaskSection,
    busyId: String?,
    onToggleLater: () -> Unit,
    onComplete: (TaskItem) -> Unit,
    onAction: (TaskItem, String) -> Unit,
) {
    SectionCard(title = section.title + " (" + section.total + ")") {
        section.items.forEach { task ->
            DashboardTaskRow(
                task = task,
                busy = busyId == task.id,
                onOpen = { nav.navigate(Routes.task(task.id)) },
                onOpenAppointment = { nav.navigate(Routes.appointment(it)) },
                onComplete = { onComplete(task) },
                onSkip = { onAction(task, ACTION_SKIP) },
                onSnooze = { onAction(task, ACTION_SNOOZE) },
            )
        }
        if (section.id == SECTION_LATER && section.collapsible) {
            TextButton(onClick = onToggleLater, modifier = Modifier.padding(horizontal = 8.dp)) {
                Text(
                    if (section.expanded) tr("dashboard_show_less") else tr("dashboard_show_all", "count" to section.total),
                    maxLines = 1,
                )
            }
        }
    }
}

/** A task of a section: what the list row shows, with the check and the menu of a task that can be acted on. */
@Composable
private fun DashboardTaskRow(
    task: TaskItem,
    busy: Boolean,
    onOpen: () -> Unit,
    onOpenAppointment: (String) -> Unit,
    onComplete: () -> Unit,
    onSkip: () -> Unit,
    onSnooze: () -> Unit,
) {
    val appointment = task.appointment
    ListItem(
        headlineContent = { Text(task.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        modifier = Modifier.clickable(onClick = onOpen),
        supportingContent = {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                val text =
                    listOf(
                        task.place,
                        listOfNotNull(task.whenText.ifBlank { null }, task.assignee).joinToString(" · "),
                    ).filter { it.isNotBlank() }.joinToString("\n")
                if (text.isNotBlank()) Text(text, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (task.statusLabel.isNotBlank() || appointment != null) {
                    ChipRow {
                        if (task.statusLabel.isNotBlank()) StatusChip(task.statusLabel, tone = task.tone)
                        if (appointment != null) AppointmentBadge(appointment, onClick = { onOpenAppointment(appointment.id) })
                    }
                }
                task.waitingText?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                }
                task.refusedText?.let {
                    Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error, maxLines = 1)
                }
            }
        },
        trailingContent =
            if (task.actionable && task.waitingText == null) {
                { TaskRowActions(task.title, busy, snoozed = false, onComplete, onSkip, onSnooze, onUnsnooze = {}) }
            } else {
                null
            },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
    )
}

@Composable
private fun CostsSummary(
    nav: NavController,
    card: CostsCard,
) {
    SectionCard(title = tr("costs_title")) {
        Column(
            Modifier.clickable { nav.navigate(Routes.COSTS) }.padding(horizontal = 16.dp, vertical = 4.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            card.youLine?.let { line ->
                Text(line, style = MaterialTheme.typography.titleLarge, color = toneColor(card.youTone))
                Text(
                    tr("dashboard_costs_balance_hint"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (card.balancesUnavailable) Text(tr("balances_unavailable"), style = MaterialTheme.typography.bodyMedium)
            card.squareText?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            card.payments.forEach { Text(it, style = MaterialTheme.typography.bodyMedium) }
            card.morePayments?.let {
                Text(
                    it,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            card.budgetText?.let {
                Text(it, style = MaterialTheme.typography.bodyMedium, color = toneColor(if (card.budgetExceeded) "overdue" else "due"))
            }
        }
        ListRow(title = card.yearLabel, trailing = { Text(card.yearTotal, style = MaterialTheme.typography.bodyMedium) })
        card.books.forEach { ListRow(title = it.name, trailing = { Text(it.total, style = MaterialTheme.typography.bodyMedium) }) }
        card.moreBooks?.let { Text(it, Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall) }
    }
}
