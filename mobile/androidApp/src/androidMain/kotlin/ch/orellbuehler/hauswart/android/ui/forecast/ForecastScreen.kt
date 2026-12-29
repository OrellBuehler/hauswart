package ch.orellbuehler.hauswart.android.ui.forecast

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.automirrored.outlined.TrendingUp
import androidx.compose.material.icons.outlined.Autorenew
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Payments
import androidx.compose.material.icons.outlined.Repeat
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material3.AssistChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ChipRow
import ch.orellbuehler.hauswart.android.ui.components.EmptyState
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.PullToRefresh
import ch.orellbuehler.hauswart.android.ui.components.ReloadErrorEffect
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.costbooks.ActionMenu
import ch.orellbuehler.hauswart.android.ui.costbooks.MenuAction
import ch.orellbuehler.hauswart.android.ui.inventory.openAssetEdit
import ch.orellbuehler.hauswart.android.ui.nav.open
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.feature.forecast.CERTAINTY_CERTAIN
import ch.orellbuehler.hauswart.feature.forecast.CERTAINTY_ESTIMATED
import ch.orellbuehler.hauswart.feature.forecast.ForecastDevice
import ch.orellbuehler.hauswart.feature.forecast.ForecastLine
import ch.orellbuehler.hauswart.feature.forecast.ForecastMonthView
import ch.orellbuehler.hauswart.feature.forecast.ForecastPaymentView
import ch.orellbuehler.hauswart.feature.forecast.ForecastState
import ch.orellbuehler.hauswart.feature.forecast.ForecastStore
import ch.orellbuehler.hauswart.i18n.tr

private fun areaIcon(area: String): ImageVector =
    when (area) {
        "insurance" -> Icons.Outlined.Shield
        "regular" -> Icons.Outlined.Repeat
        "maintenance" -> Icons.Outlined.Build
        "replacement" -> Icons.Outlined.Autorenew
        "bills" -> Icons.AutoMirrored.Outlined.ReceiptLong
        else -> Icons.Outlined.Payments
    }

/** What the next 12 months will cost: the total, the months, where it comes from, and what is not counted and why. */
@Composable
fun ForecastScreen(nav: NavController) {
    val store = rememberStore { ForecastStore(it) }
    val state = store.collect()
    val snackbar = remember { SnackbarHostState() }
    var editing by remember { mutableStateOf<ForecastLine?>(null) }
    var leftOutOpen by rememberSaveable { mutableStateOf(false) }
    val error = state.error

    ReloadErrorEffect(error, state.loaded, snackbar)
    LaunchedEffect(state.notice) {
        state.notice?.let {
            snackbar.showSnackbar(it)
            store.dismissNotice()
        }
    }
    LaunchedEffect(state.actionError) {
        state.actionError?.let {
            snackbar.showSnackbar(it.message)
            store.dismissActionError()
        }
    }

    val line: @Composable (ForecastLine) -> Unit = { row ->
        LineRow(
            row,
            busy = state.busyKey != null,
            onOpen = row.link?.let { link -> { nav.open(link) } },
            onEdit = { editing = row },
            onExclude = { store.exclude(row.key) },
            onCount = { store.count(row.key) },
        )
    }

    AppScaffold(title = tr("forecast_title"), onBack = { nav.popBackStack() }, snackbarHostState = snackbar) { padding ->
        when {
            state.loading -> LoadingBox(Modifier.padding(padding))
            error != null && !state.loaded -> ErrorBox(error, Modifier.padding(padding), onRetry = store::refresh)
            state.empty ->
                EmptyState(
                    title = tr("forecast_empty_title"),
                    body = tr("forecast_empty_body"),
                    icon = Icons.AutoMirrored.Outlined.TrendingUp,
                    modifier = Modifier.padding(padding),
                )
            else ->
                PullToRefresh(onRefresh = store::refresh, modifier = Modifier.padding(padding)) {
                    LazyColumn(
                        contentPadding = PaddingValues(start = ScreenPadding, end = ScreenPadding, bottom = 32.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        state.offlineText?.let { text -> item(key = "offline") { OfflineNote(text) } }
                        item(key = "total") { TotalCard(state) }
                        state.month?.let { month ->
                            item(key = "months") {
                                SectionCard(title = tr("forecast_by_month")) {
                                    Column(Modifier.padding(horizontal = 16.dp)) {
                                        ForecastChart(state.columns, state.chartTop, month.month, store::selectMonth)
                                    }
                                    MonthPayments(month, store) { it.link?.let(nav::open) }
                                }
                            }
                        }
                        if (state.areas.isNotEmpty()) {
                            item(key = "areas") { CardTitle(tr("forecast_areas_title")) }
                        }
                        items(state.areas, key = { "area-" + it.area }) { area ->
                            SectionCard {
                                AreaHeader(areaIcon(area.area), area.label, area.total)
                                Lines(area.lines, line)
                            }
                        }
                        if (state.noAmount.isNotEmpty()) {
                            item(key = "no-amount") {
                                SectionCard(title = tr("forecast_no_amount_title")) {
                                    CardHint(tr("forecast_no_amount_hint"))
                                    Lines(state.noAmount, line)
                                }
                            }
                        }
                        if (state.possible.isNotEmpty()) {
                            item(key = "possible") {
                                SectionCard(title = tr("forecast_possible_title")) {
                                    CardHint(tr("forecast_possible_hint"))
                                    Lines(state.possible, line)
                                }
                            }
                        }
                        if (state.undated.isNotEmpty()) {
                            item(key = "undated") { UndatedCard(state.undated) { nav.openAssetEdit(it.id) } }
                        }
                        if (state.leftOut.isNotEmpty()) {
                            item(key = "left-out") {
                                SectionCard {
                                    LeftOutHeader(state.leftOutCount, leftOutOpen) { leftOutOpen = !leftOutOpen }
                                    if (leftOutOpen) {
                                        CardHint(tr("forecast_left_out_hint"))
                                        Lines(state.leftOut, line)
                                    }
                                }
                            }
                        }
                        item(key = "tasks-hint") {
                            Text(
                                tr("forecast_tasks_hint"),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
        }
    }

    editing?.let { row ->
        ForecastValuesDialog(
            row,
            onDismiss = { editing = null },
            onSaved = {
                editing = null
                store.valuesSaved(row.title)
            },
        )
    }
}

@Composable
private fun TotalCard(state: ForecastState) {
    SectionCard {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Column {
                Text(state.period, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(state.total, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.SemiBold)
                Text(state.perMonth, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            LegendRow(CERTAINTY_CERTAIN, tr("forecast_certain"), tr("forecast_certain_hint"), state.certain)
            LegendRow(CERTAINTY_ESTIMATED, tr("forecast_estimated"), tr("forecast_estimated_hint"), state.estimated)
            state.possibleNote?.let {
                HorizontalDivider()
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun LegendRow(
    certainty: String,
    label: String,
    hint: String,
    amount: String,
) {
    Row(Modifier.semantics(mergeDescendants = true) { }, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        ForecastSwatch(certainty, Modifier.padding(top = 4.dp))
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            Text(hint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(amount, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, maxLines = 1)
    }
}

@Composable
private fun ColumnScope.MonthPayments(
    month: ForecastMonthView,
    store: ForecastStore,
    onOpen: (ForecastPaymentView) -> Unit,
) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = store::previousMonth, enabled = month.canPrevious) {
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, contentDescription = tr("budgets_prev_month"))
        }
        Column(
            Modifier.weight(1f).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                if (month.part.isEmpty()) month.title else "${month.title} (${month.part})",
                style = MaterialTheme.typography.titleSmall,
                textAlign = TextAlign.Center,
            )
            Text(month.total, style = MaterialTheme.typography.bodyMedium, maxLines = 1)
        }
        IconButton(onClick = store::nextMonth, enabled = month.canNext) {
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = tr("budgets_next_month"))
        }
    }
    if (month.payments.isEmpty()) {
        Text(
            tr("forecast_month_empty"),
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
    }
    month.payments.forEach { payment ->
        Row(
            Modifier
                .fillMaxWidth()
                .let { if (payment.link == null) it else it.clickable { onOpen(payment) } }
                .heightIn(min = 48.dp)
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                payment.date,
                Modifier.width(48.dp),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
            Text(payment.title, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
            ForecastSwatch(payment.certainty, Modifier.semantics { contentDescription = payment.certaintyLabel })
            Text(payment.amount, style = MaterialTheme.typography.bodyMedium, maxLines = 1)
        }
    }
}

@Composable
private fun CardTitle(text: String) {
    Text(text, Modifier.padding(top = 8.dp).semantics { heading() }, style = MaterialTheme.typography.titleMedium)
}

@Composable
private fun CardHint(text: String) {
    Text(
        text,
        Modifier.padding(horizontal = 16.dp),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun AreaHeader(
    icon: ImageVector,
    label: String,
    total: String,
) {
    Row(
        Modifier.padding(horizontal = 16.dp, vertical = 8.dp).semantics(mergeDescendants = true) { heading() },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(icon, contentDescription = null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(label, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
        Text(total, style = MaterialTheme.typography.titleSmall, maxLines = 1)
    }
}

@Composable
private fun Lines(
    lines: List<ForecastLine>,
    line: @Composable (ForecastLine) -> Unit,
) {
    lines.forEach { row ->
        HorizontalDivider(Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
        line(row)
    }
}

/** One thing that costs: where the amount comes from under its title, the amount and a menu at the end; a tap opens what it is about. */
@Composable
private fun LineRow(
    line: ForecastLine,
    busy: Boolean,
    onOpen: (() -> Unit)?,
    onEdit: () -> Unit,
    onExclude: () -> Unit,
    onCount: () -> Unit,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val small = MaterialTheme.typography.bodySmall
    val actions =
        listOfNotNull(
            line.editLabel?.let { MenuAction(it, onEdit) },
            if (line.canExclude) MenuAction(tr("forecast_exclude"), onExclude, enabled = !busy) else null,
        )
    Row(
        Modifier
            .fillMaxWidth()
            .let { if (onOpen == null) it else it.clickable(onClick = onOpen) }
            .padding(start = 16.dp, end = if (actions.isEmpty()) 16.dp else 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(Modifier.weight(1f).padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(line.title, style = MaterialTheme.typography.bodyLarge, maxLines = 3, overflow = TextOverflow.Ellipsis)
            if (line.reason.isNotEmpty()) Text(line.reason, style = small, color = muted)
            if (line.basis.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    ForecastSwatch(line.certainty, Modifier.padding(top = 2.dp))
                    Text(line.basis, style = small, color = muted)
                }
            }
            if (line.life.isNotEmpty()) Text(line.life, style = small, color = muted)
            if (line.rhythm.isNotEmpty()) Text(line.rhythm, style = small, color = muted)
            line.countLabel?.let { OutlinedButton(onClick = onCount, enabled = !busy) { Text(it, maxLines = 1) } }
            if (line.asksPrice) OutlinedButton(onClick = onEdit) { Text(tr("forecast_enter_price"), maxLines = 1) }
        }
        Text(
            line.amount,
            Modifier.padding(top = 12.dp),
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = if (line.strong) FontWeight.SemiBold else null,
            color = if (line.strong) MaterialTheme.colorScheme.onSurface else muted,
            maxLines = 1,
        )
        if (actions.isNotEmpty()) ActionMenu(tr("forecast_actions", "name" to line.title), actions)
    }
}

@Composable
private fun UndatedCard(
    devices: List<ForecastDevice>,
    onOpen: (ForecastDevice) -> Unit,
) {
    SectionCard(title = tr("forecast_undated_title")) {
        CardHint(tr("forecast_undated_hint"))
        ChipRow(Modifier.padding(horizontal = 16.dp)) {
            devices.forEach { device ->
                AssistChip(onClick = { onOpen(device) }, label = { Text(device.name, maxLines = 1, overflow = TextOverflow.Ellipsis) })
            }
        }
    }
}

@Composable
private fun LeftOutHeader(
    count: String,
    open: Boolean,
    onClick: () -> Unit,
) {
    val status = tr(if (open) "m_form_more_open" else "m_form_more_closed")
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { stateDescription = status }
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(tr("forecast_left_out_title"), style = MaterialTheme.typography.titleSmall)
        Text(count, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Icon(
            Icons.Outlined.ExpandMore,
            contentDescription = null,
            modifier = Modifier.rotate(if (open) 180f else 0f),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
