package ch.orellbuehler.hauswart.android.ui.costs

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Checklist
import androidx.compose.material.icons.outlined.ChevronLeft
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.FilterList
import androidx.compose.material.icons.outlined.Payments
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ChipRow
import ch.orellbuehler.hauswart.android.ui.components.ChoiceField
import ch.orellbuehler.hauswart.android.ui.components.EmptyState
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.PrimaryButton
import ch.orellbuehler.hauswart.android.ui.components.PullToRefresh
import ch.orellbuehler.hauswart.android.ui.components.ReloadErrorEffect
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.components.SectionTitle
import ch.orellbuehler.hauswart.android.ui.components.SwitchField
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.android.ui.components.pendingItems
import ch.orellbuehler.hauswart.android.ui.components.toneColor
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.feature.costs.CostSummaryView
import ch.orellbuehler.hauswart.feature.costs.CostsListState
import ch.orellbuehler.hauswart.feature.costs.CostsListStore
import ch.orellbuehler.hauswart.feature.costs.MovePick
import ch.orellbuehler.hauswart.feature.costs.ToneText
import ch.orellbuehler.hauswart.feature.costs.bookArgOf
import ch.orellbuehler.hauswart.i18n.tr

/** The costs tab: the entries of the book on screen, the year's totals and where the person stands. */
@Composable
fun CostsScreen(
    nav: NavController,
    reviewAll: Boolean = false,
) {
    val store = rememberStore(key = if (reviewAll) "review" else "") { CostsListStore(it, reviewAll) }
    val state = store.collect()
    val error = state.error
    val bookArg = bookArgOf(state.bookId)
    val snackbar = remember { SnackbarHostState() }
    ReloadErrorEffect(error, state.ready, snackbar)
    var moving by remember { mutableStateOf<MovePick?>(null) }
    var filtersOpen by remember { mutableStateOf(false) }
    // The quick entry knows household members only; an entry for a group book is made in the full form.
    val add = { nav.navigate(if (state.groupBook) Routes.costNew(bookArg) else Routes.costsQuick(bookArg)) }
    LaunchedEffect(state.notice) {
        state.notice?.let {
            snackbar.showSnackbar(it)
            store.consumeNotice()
        }
    }
    AppScaffold(
        title = tr(if (reviewAll) "dashboard_review_title" else "nav_costs"),
        onBack = if (reviewAll) ({ nav.popBackStack() }) else null,
        snackbarHostState = snackbar,
        actions = {
            when {
                state.selecting -> TextButton(onClick = store::stopSelecting) { Text(tr("costs_select_done"), maxLines = 1) }
                else -> {
                    FilterButton(state) { filtersOpen = !filtersOpen }
                    val select = if (state.shown > 0) store::startSelecting else null
                    if (!reviewAll) {
                        CostsMoreMenu(nav, bookArg, state.year, select)
                    } else if (select != null) {
                        IconButton(onClick = select) {
                            Icon(Icons.Outlined.Checklist, contentDescription = tr("costs_select_entries"))
                        }
                    }
                }
            }
        },
        bottomBar = { if (state.selecting) SelectionBar(state, store) { moving = store.movePick() } },
        floatingActionButton = {
            if (!reviewAll && !state.selecting) {
                FloatingActionButton(onClick = add) {
                    Icon(Icons.Outlined.Add, contentDescription = tr("cost_new"))
                }
            }
        },
    ) { padding ->
        when {
            state.loading -> LoadingBox(Modifier.padding(padding))
            error != null && !state.ready -> ErrorBox(error, Modifier.padding(padding), onRetry = store::refresh)
            else ->
                PullToRefresh(onRefresh = store::refresh, modifier = Modifier.padding(padding)) {
                    CostsList(nav, state, store, bookArg, filtersOpen, add)
                }
        }
    }
    moving?.let { pick ->
        MoveCostsDialog(
            pick = pick,
            onDismiss = { moving = null },
            onDone = { text ->
                moving = null
                store.stopSelecting()
                store.announce(text)
            },
        )
    }
}

/** Opens the filters; the number of those that are set stands on it. */
@Composable
private fun FilterButton(
    state: CostsListState,
    onClick: () -> Unit,
) {
    val label = listOf(tr("tasks_filters"), state.filterCountText).filter { it.isNotEmpty() }.joinToString(", ")
    IconButton(onClick = onClick) {
        BadgedBox(
            badge = {
                if (state.filterChips.isNotEmpty()) {
                    Badge(Modifier.clearAndSetSemantics {}) { Text(state.filterChips.size.toString()) }
                }
            },
        ) {
            Icon(Icons.Outlined.FilterList, contentDescription = label)
        }
    }
}

@Composable
private fun SelectionBar(
    state: CostsListState,
    store: CostsListStore,
    onMove: () -> Unit,
) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
        Column(Modifier.padding(horizontal = ScreenPadding, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            state.selectionNote?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(state.selectionText, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                TextButton(onClick = store::toggleSelectAll) {
                    Text(tr(if (state.allSelected) "costs_select_none" else "costs_select_all"), maxLines = 1)
                }
            }
            PrimaryButton(text = tr("costs_move"), onClick = onMove, enabled = state.selectedCount > 0)
        }
    }
}

@Composable
private fun CostsList(
    nav: NavController,
    state: CostsListState,
    store: CostsListStore,
    bookArg: String,
    filtersOpen: Boolean,
    onAdd: () -> Unit,
) {
    LazyColumn(contentPadding = PaddingValues(bottom = 96.dp)) {
        state.offlineText?.let { text ->
            item(key = "offline") { OfflineNote(text, Modifier.padding(horizontal = ScreenPadding, vertical = 4.dp)) }
        }
        pendingItems(
            state.pending,
            state.pendingNote,
            state.pendingWarning,
            state.canSendNow,
            store::sendPending,
            store::retryPending,
            store::discardPending,
            nav::openOutboxEdit,
        )
        if (state.showSwitcher && !state.reviewAll) {
            item(key = "books") {
                BookSwitcher(state.books, state.bookId, store::selectBook, Modifier.padding(top = 8.dp))
            }
        }
        state.summary?.let { summary ->
            item(key = "summary") {
                SummaryCard(summary, state.balanceLine, store) { nav.navigate(Routes.costsBalances(bookArg)) }
            }
        }
        item(key = "search") {
            Column(Modifier.padding(horizontal = ScreenPadding, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                TextField(
                    label = tr("costs_search_label"),
                    value = state.query,
                    onChange = store::search,
                    leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
                    imeAction = ImeAction.Search,
                )
                if (filtersOpen) {
                    FilterFields(state, store)
                } else if (state.filterChips.isNotEmpty()) {
                    ChipRow {
                        state.filterChips.forEach { chip ->
                            InputChip(
                                selected = false,
                                onClick = { store.clearFilter(chip.key) },
                                label = { Text(chip.text, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                trailingIcon = {
                                    Icon(
                                        Icons.Outlined.Close,
                                        contentDescription = tr("costs_filter_remove", "filter" to chip.text),
                                        Modifier.size(18.dp),
                                    )
                                },
                            )
                        }
                    }
                }
            }
        }
        when {
            state.total == 0 && state.reviewAll ->
                item(key = "empty") {
                    EmptyState(
                        title = tr("costs_empty_review_title"),
                        body = tr("costs_empty_review_body"),
                        icon = Icons.Outlined.Visibility,
                    )
                }
            state.total == 0 ->
                item(key = "empty") {
                    EmptyState(
                        title = tr("costs_empty_title", "year" to state.yearLabel),
                        body = tr("costs_empty_body"),
                        icon = Icons.Outlined.Payments,
                        action = { TextButton(onClick = onAdd) { Text(tr("cost_new"), maxLines = 1) } },
                    )
                }
            state.shown == 0 ->
                item(key = "none") {
                    EmptyState(
                        title = tr("costs_empty_filtered_title"),
                        body = tr("costs_empty_filtered_body"),
                        icon = Icons.Outlined.Search,
                        action = { TextButton(onClick = store::resetFilters) { Text(tr("tasks_filter_reset"), maxLines = 1) } },
                    )
                }
            // Without a filter the year's count above says the same.
            state.filtered || state.reviewAll ->
                item(key = "count") {
                    Text(
                        state.countText,
                        Modifier.padding(horizontal = ScreenPadding),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
        }
        state.groups.forEach { group ->
            item(key = "month-${group.key}") {
                SectionTitle(group.title, Modifier.padding(horizontal = ScreenPadding), trailing = group.total)
            }
            items(group.rows, key = { it.id }) { row ->
                CostRowItem(
                    row,
                    onClick = { if (state.selecting) store.toggleSelected(row.id) else nav.navigate(Routes.cost(row.id)) },
                    selecting = state.selecting,
                )
            }
        }
    }
}

@Composable
private fun FilterFields(
    state: CostsListState,
    store: CostsListStore,
) {
    SectionCard(title = tr("tasks_filters")) {
        Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!state.reviewAll && (state.reviewCount > 0 || state.reviewOnly)) {
                SwitchField(state.reviewLabel, state.reviewOnly, store::setReviewOnly)
            }
            ChoiceField(
                label = tr("costs_filter_category"),
                value = state.category,
                options = listOf("" to tr("costs_filter_all")) + state.categories.map { it.value to it.label },
                onChange = store::setCategory,
            )
            ChoiceField(
                label = tr("costs_filter_paid_by"),
                value = state.paidBy,
                options = listOf("" to tr("costs_filter_all")) + state.payers.map { it.value to it.label },
                onChange = store::setPaidBy,
            )
            if (state.filtered) {
                TextButton(onClick = store::resetFilters) { Text(tr("tasks_filter_reset"), maxLines = 1) }
            }
        }
    }
}

/** The year with its total between the arrows to the years beside it, and one line that leads to the balances. */
@Composable
private fun SummaryCard(
    summary: CostSummaryView,
    balance: ToneText,
    store: CostsListStore,
    onBalances: () -> Unit,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    SectionCard(Modifier.padding(horizontal = ScreenPadding, vertical = 8.dp)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = store::previousYear) { Icon(Icons.Outlined.ChevronLeft, contentDescription = tr("costs_year_prev")) }
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    summary.title + " · " + summary.count,
                    style = MaterialTheme.typography.labelLarge,
                    color = muted,
                    textAlign = TextAlign.Center,
                )
                Text(summary.total, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
                summary.equity?.let {
                    Text(
                        tr("costs_equity_label") + ": " + it,
                        style = MaterialTheme.typography.bodySmall,
                        color = muted,
                        textAlign = TextAlign.Center,
                    )
                }
            }
            IconButton(onClick = store::nextYear) { Icon(Icons.Outlined.ChevronRight, contentDescription = tr("costs_year_next")) }
        }
        summary.otherCurrency?.let {
            Text(
                it,
                Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                style = MaterialTheme.typography.bodySmall,
                color = muted,
            )
        }
        HorizontalDivider(Modifier.padding(top = 4.dp), color = MaterialTheme.colorScheme.outlineVariant)
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(onClick = onBalances)
                .heightIn(min = 48.dp)
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(tr("balances_teaser_title"), style = MaterialTheme.typography.titleSmall)
            Text(
                balance.text,
                Modifier.weight(1f),
                style = MaterialTheme.typography.titleSmall,
                color = toneColor(balance.tone),
                textAlign = TextAlign.End,
            )
            Icon(Icons.Outlined.ChevronRight, contentDescription = null, tint = muted)
        }
    }
}
