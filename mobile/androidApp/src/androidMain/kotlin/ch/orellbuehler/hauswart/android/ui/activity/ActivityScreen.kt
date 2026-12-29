package ch.orellbuehler.hauswart.android.ui.activity

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Unarchive
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.ChipRow
import ch.orellbuehler.hauswart.android.ui.components.ChoiceField
import ch.orellbuehler.hauswart.android.ui.components.DateField
import ch.orellbuehler.hauswart.android.ui.components.EmptyState
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.FilterAction
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.PullToRefresh
import ch.orellbuehler.hauswart.android.ui.components.ReloadErrorEffect
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.android.ui.components.toneColor
import ch.orellbuehler.hauswart.android.ui.nav.open
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.feature.activity.ActivityChangeView
import ch.orellbuehler.hauswart.feature.activity.ActivityRow
import ch.orellbuehler.hauswart.feature.activity.ActivityState
import ch.orellbuehler.hauswart.feature.activity.ActivityStore
import ch.orellbuehler.hauswart.feature.activity.activityActionOptions
import ch.orellbuehler.hauswart.feature.activity.activityAreaOptions
import ch.orellbuehler.hauswart.feature.activity.activitySourceOptions
import ch.orellbuehler.hauswart.feature.dashboard.TONE_MUTED
import ch.orellbuehler.hauswart.feature.dashboard.TONE_OK
import ch.orellbuehler.hauswart.feature.dashboard.TONE_OVERDUE
import ch.orellbuehler.hauswart.feature.tasks.ChoiceOption
import ch.orellbuehler.hauswart.i18n.tr

/** Who added, changed or deleted what; with [entityType] and [entityId] the history of one record. */
@Composable
fun ActivityScreen(
    nav: NavController,
    entityType: String,
    entityId: String,
) {
    val store = rememberStore { ActivityStore(it, entityType, entityId) }
    val state = store.collect()
    val snackbar = remember { SnackbarHostState() }
    var filtersOpen by rememberSaveable { mutableStateOf(false) }
    val error = state.error

    ReloadErrorEffect(error, state.days.isNotEmpty(), snackbar)
    LaunchedEffect(state.actionError) {
        state.actionError?.let {
            snackbar.showSnackbar(it.message)
            store.dismissActionError()
        }
    }

    AppScaffold(
        title = tr("nav_activity"),
        onBack = { nav.popBackStack() },
        snackbarHostState = snackbar,
        actions = { FilterAction(state.filter.count, onClick = { filtersOpen = !filtersOpen }) },
    ) { padding ->
        PullToRefresh(onRefresh = store::refresh, modifier = Modifier.padding(padding)) {
            LazyColumn(Modifier.fillMaxWidth(), contentPadding = PaddingValues(bottom = 24.dp)) {
                item(key = "filters") { Filters(state, store, filtersOpen) }
                when {
                    state.loading ->
                        item(key = "loading") {
                            Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                        }
                    error != null && state.days.isEmpty() -> item(key = "error") { ErrorBox(error, onRetry = store::refresh) }
                    state.days.isEmpty() ->
                        item(key = "empty") {
                            EmptyState(
                                title = tr(if (state.filtered) "activity_empty_filtered_title" else "activity_empty_title"),
                                body = tr(if (state.filtered) "activity_empty_filtered_body" else "activity_empty_body"),
                                icon = Icons.Outlined.History,
                            )
                        }
                }
                state.days.forEach { day ->
                    item(key = "day-${day.date}") {
                        Text(
                            day.title,
                            Modifier.padding(horizontal = ScreenPadding, vertical = 8.dp).semantics { heading() },
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    items(day.rows, key = { it.id }) { row ->
                        EntryItem(row, store, nav)
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    }
                }
                if (state.hasMore) {
                    item(key = "more") {
                        Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                            if (state.loadingMore) {
                                CircularProgressIndicator()
                            } else {
                                OutlinedButton(onClick = store::loadMore) { Text(tr("common_load_more"), maxLines = 1) }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Filters(
    state: ActivityState,
    store: ActivityStore,
    open: Boolean,
) {
    Column(Modifier.padding(horizontal = ScreenPadding, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OfflineNote(state.offlineText)
        TextField(
            label = tr("activity_search_label"),
            value = state.query,
            onChange = store::search,
            leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
            imeAction = ImeAction.Search,
        )
        if (state.recordText.isNotEmpty() || state.filtered) {
            ChipRow {
                if (state.recordText.isNotEmpty()) {
                    InputChip(
                        selected = true,
                        onClick = store::clearRecord,
                        label = { Text(state.recordText) },
                        trailingIcon = { Icon(Icons.Outlined.Close, contentDescription = tr("activity_of_clear"), Modifier.size(18.dp)) },
                    )
                }
                if (state.filter.count > 0 || state.query.isNotBlank()) {
                    TextButton(onClick = store::resetFilters) { Text(tr("activity_filter_reset"), maxLines = 1) }
                }
            }
        }
        if (open) {
            SectionCard(title = tr("tasks_filters")) {
                Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    ChoiceField(tr("activity_filter_person"), state.filter.person, state.people.pairs(), store::setPerson)
                    ChoiceField(tr("activity_filter_area"), state.filter.area, activityAreaOptions().pairs(), store::setArea)
                    ChoiceField(tr("activity_filter_action"), state.filter.action, activityActionOptions().pairs(), store::setAction)
                    ChoiceField(tr("activity_filter_source"), state.filter.source, activitySourceOptions().pairs(), store::setSource)
                    DateField(tr("activity_filter_from"), state.filter.from, store::setFrom)
                    DateField(tr("activity_filter_to"), state.filter.to, store::setTo)
                }
            }
        }
    }
}

private fun List<ChoiceOption>.pairs() = map { it.value to it.label }

private fun iconOf(action: String): ImageVector =
    when (action) {
        "created" -> Icons.Outlined.Add
        "archived" -> Icons.Outlined.Archive
        "restored" -> Icons.Outlined.Unarchive
        "undone" -> Icons.AutoMirrored.Outlined.Undo
        "deleted" -> Icons.Outlined.Delete
        else -> Icons.Outlined.Edit
    }

private fun toneOf(action: String): String =
    when (action) {
        "created" -> TONE_OK
        "deleted" -> TONE_OVERDUE
        else -> TONE_MUTED
    }

/** One action; [nested] is another record of an action that is shown above it. */
@Composable
private fun EntryItem(
    row: ActivityRow,
    store: ActivityStore,
    nav: NavController,
    nested: Boolean = false,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val tone = toneColor(toneOf(row.action))
    val link = row.link
    Row(
        (if (link != null) Modifier.clickable { nav.open(link) } else Modifier)
            .fillMaxWidth()
            .padding(horizontal = if (nested) 0.dp else ScreenPadding, vertical = if (nested) 8.dp else 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Surface(shape = RoundedCornerShape(8.dp), color = tone.copy(alpha = 0.14f), contentColor = tone) {
            Icon(
                iconOf(row.action),
                contentDescription = null,
                modifier = Modifier.padding(if (nested) 4.dp else 7.dp).size(if (nested) 16.dp else 18.dp),
            )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(row.title, Modifier.weight(1f).alignByBaseline(), style = MaterialTheme.typography.titleSmall)
                if (row.time.isNotEmpty()) {
                    Text(row.time, Modifier.alignByBaseline(), style = MaterialTheme.typography.labelMedium, color = muted)
                }
            }
            Text(row.meta, style = MaterialTheme.typography.bodySmall, color = muted)
            row.onlyYou?.let { text ->
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.Lock, contentDescription = null, modifier = Modifier.size(14.dp), tint = muted)
                    Text(text, style = MaterialTheme.typography.bodySmall, color = muted)
                }
            }
            row.changes.forEach { ChangeLine(it, row.crossed) }
            if (row.cut) InlineAction(tr("activity_full_text"), row.busy) { store.showWhole(row.id) }
            ChipRow {
                row.detailsLabel?.let { InlineAction(it, false, open = row.detailsOpen) { store.toggleDetails(row.id) } }
                row.relatedLabel?.let { InlineAction(it, row.busy, open = row.relatedOpen) { store.toggleRelated(row.id) } }
            }
            row.related.forEach { EntryItem(it, store, nav, nested = true) }
            if (row.relatedMore) InlineAction(tr("common_load_more"), row.busy) { store.loadRelated(row.id) }
        }
    }
}

/** A quiet button in the line of an entry; [open] adds the arrow of something that unfolds. */
@Composable
private fun InlineAction(
    label: String,
    busy: Boolean,
    open: Boolean? = null,
    onClick: () -> Unit,
) {
    TextButton(onClick = onClick, enabled = !busy, contentPadding = PaddingValues(end = 4.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium)
        if (busy) {
            CircularProgressIndicator(Modifier.padding(start = 6.dp).size(14.dp), strokeWidth = 2.dp)
        } else if (open != null) {
            Icon(
                if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

/** One field: what it held, crossed out, and what it holds now. */
@Composable
private fun ChangeLine(
    change: ActivityChangeView,
    crossed: Boolean,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val style = MaterialTheme.typography.bodyMedium
    Column(
        Modifier.clearAndSetSemantics { contentDescription = change.spoken },
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (change.block) {
            Text(change.field, style = style, color = muted)
            if (change.before.isNotEmpty()) TextBlock(change.before, toneColor(TONE_OVERDUE), muted)
            if (change.after.isNotEmpty()) TextBlock(change.after, toneColor(TONE_OK), MaterialTheme.colorScheme.onSurface)
        } else {
            Text(
                buildAnnotatedString {
                    withStyle(SpanStyle(color = muted)) { append(change.field + ": ") }
                    val gone = if (crossed) SpanStyle(color = muted, textDecoration = TextDecoration.LineThrough) else SpanStyle()
                    withStyle(gone) { append(change.before) }
                    if (change.before.isNotEmpty() && change.after.isNotEmpty()) append(" → ")
                    append(change.after)
                },
                style = style,
            )
        }
    }
}

@Composable
private fun TextBlock(
    text: String,
    line: Color,
    color: Color,
) {
    Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.width(2.dp).fillMaxHeight().background(line.copy(alpha = 0.5f)))
        Text(text, style = MaterialTheme.typography.bodyMedium, color = color)
    }
}
