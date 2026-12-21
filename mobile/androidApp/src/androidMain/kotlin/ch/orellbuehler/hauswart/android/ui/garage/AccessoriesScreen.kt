package ch.orellbuehler.hauswart.android.ui.garage

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.EmptyState
import ch.orellbuehler.hauswart.android.ui.components.ErrorBox
import ch.orellbuehler.hauswart.android.ui.components.InlineError
import ch.orellbuehler.hauswart.android.ui.components.ListRow
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.OfflineNote
import ch.orellbuehler.hauswart.android.ui.components.PullToRefresh
import ch.orellbuehler.hauswart.android.ui.components.RowIcon
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.StatusChip
import ch.orellbuehler.hauswart.android.ui.components.TextField
import ch.orellbuehler.hauswart.android.ui.inventory.ErrorEffect
import ch.orellbuehler.hauswart.android.ui.inventory.FormDialog
import ch.orellbuehler.hauswart.android.ui.inventory.NoticeEffect
import ch.orellbuehler.hauswart.android.ui.inventory.assetKindIcon
import ch.orellbuehler.hauswart.android.ui.inventory.openAssetEdit
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.feature.garage.AccessoriesStore
import ch.orellbuehler.hauswart.feature.garage.AccessoryRow
import ch.orellbuehler.hauswart.feature.garage.LinkCandidate
import ch.orellbuehler.hauswart.i18n.tr

private const val SEARCH_FROM = 7

/** The accessories of a car: devices linked to it. Add one, link an existing one, unlink. */
@Composable
fun AccessoriesScreen(
    nav: NavController,
    carId: String,
) {
    val store = rememberStore(key = carId) { AccessoriesStore(it, carId) }
    val state = store.collect()
    val error = state.error
    val snackbar = remember { SnackbarHostState() }
    var picking by remember { mutableStateOf(false) }
    NoticeEffect(state.notice, snackbar, store::dismissNotice, onUndo = store::undo)
    ErrorEffect(state.actionError, snackbar, store::dismissActionError)
    LaunchedEffect(state.linkedId) { if (state.linkedId != null) picking = false }
    AppScaffold(
        title = tr("garage_part_accessories"),
        onBack = { nav.popBackStack() },
        snackbarHostState = snackbar,
    ) { padding ->
        when {
            state.loading -> LoadingBox(Modifier.padding(padding))
            error != null && state.carName.isEmpty() -> ErrorBox(error, Modifier.padding(padding), onRetry = store::refresh)
            else ->
                PullToRefresh(onRefresh = store::refresh, modifier = Modifier.padding(padding)) {
                    LazyColumn(contentPadding = PaddingValues(bottom = 24.dp)) {
                        state.offlineText?.let { text ->
                            item(key = "offline") { OfflineNote(text, Modifier.padding(horizontal = ScreenPadding, vertical = 4.dp)) }
                        }
                        error?.let {
                            item { InlineError(it.message, Modifier.padding(horizontal = ScreenPadding, vertical = 8.dp)) }
                        }
                        item {
                            Column(
                                Modifier.fillMaxWidth().padding(horizontal = ScreenPadding, vertical = 8.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Button(
                                    onClick = { nav.navigate(Routes.assetNew("device", parentId = carId)) },
                                    Modifier.fillMaxWidth(),
                                ) {
                                    Icon(Icons.Outlined.Add, contentDescription = null)
                                    Text(tr("garage_accessories_add"), maxLines = 1)
                                }
                                OutlinedButton(
                                    onClick = {
                                        store.openLinker()
                                        picking = true
                                    },
                                    Modifier.fillMaxWidth(),
                                ) {
                                    Icon(Icons.Outlined.Link, contentDescription = null)
                                    Text(tr("garage_accessories_link"), maxLines = 1)
                                }
                            }
                        }
                        if (state.total == 0) {
                            item {
                                EmptyState(
                                    title = tr("garage_accessories_empty_title"),
                                    body = tr("garage_accessories_empty_body"),
                                    icon = Icons.Outlined.Inventory2,
                                )
                            }
                        } else {
                            if (state.hasArchived) {
                                item {
                                    Row(
                                        Modifier.fillMaxWidth().padding(horizontal = ScreenPadding, vertical = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    ) {
                                        Switch(checked = state.showArchived, onCheckedChange = store::setShowArchived)
                                        Text(tr("garage_show_archived"), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                                    }
                                }
                            }
                            item {
                                Text(
                                    tr("garage_accessories_count", "count" to state.rows.size),
                                    Modifier.padding(horizontal = ScreenPadding, vertical = 4.dp),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            if (state.onlyArchived) {
                                item {
                                    Text(
                                        tr("garage_accessories_all_archived"),
                                        Modifier.padding(horizontal = ScreenPadding, vertical = 8.dp),
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                        items(state.rows, key = { it.id }) { row ->
                            AccessoryListRow(
                                row,
                                busy = state.busyId == row.id,
                                onOpen = { nav.navigate(Routes.asset(row.id)) },
                                onEdit = { nav.openAssetEdit(row.id) },
                                onUnlink = { store.unlink(row.id) },
                            )
                        }
                    }
                }
        }
    }
    if (picking) {
        LinkAccessoryDialog(
            carName = state.carName,
            candidates = state.candidates,
            loading = state.candidatesLoading,
            loadError = state.candidatesError?.message,
            linking = state.linking,
            linkError = state.linkError?.message,
            onLink = store::link,
            onDismiss = { picking = false },
        )
    }
}

@Composable
private fun AccessoryListRow(
    row: AccessoryRow,
    busy: Boolean,
    onOpen: () -> Unit,
    onEdit: () -> Unit,
    onUnlink: () -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    Column(Modifier.alpha(if (busy || row.archived) 0.6f else 1f)) {
        ListRow(
            title = row.name,
            subtitle = listOfNotNull(row.subtitle.takeIf { it.isNotBlank() }, row.purchased).joinToString(" · "),
            subtitleLines = 2,
            leading = { RowIcon(assetKindIcon(row.kind)) },
            trailing = {
                IconButton(onClick = { menu = true }, enabled = !busy) {
                    Icon(Icons.Outlined.MoreVert, contentDescription = tr("garage_accessory_actions", "name" to row.name))
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    DropdownMenuItem(
                        text = { Text(tr("common_edit")) },
                        onClick = {
                            menu = false
                            onEdit()
                        },
                    )
                    DropdownMenuItem(
                        text = { Text(tr("garage_accessory_unlink")) },
                        onClick = {
                            menu = false
                            onUnlink()
                        },
                    )
                }
            },
            onClick = onOpen,
        )
        if (row.warranty != null || row.archived) {
            Row(Modifier.padding(start = 72.dp, bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.warranty?.let { StatusChip(it.label, tone = it.tone) }
                if (row.archived) StatusChip(tr("asset_archived"), icon = Icons.Outlined.Archive)
            }
        }
    }
}

@Composable
private fun LinkAccessoryDialog(
    carName: String,
    candidates: List<LinkCandidate>,
    loading: Boolean,
    loadError: String?,
    linking: Boolean,
    linkError: String?,
    onLink: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf<String?>(null) }
    var chooseHint by remember { mutableStateOf(false) }
    val shown =
        candidates.filter {
            query.isBlank() || it.name.contains(query.trim(), ignoreCase = true) || it.detail.contains(query.trim(), ignoreCase = true)
        }
    FormDialog(
        title = tr("garage_accessory_link_title"),
        onDismiss = onDismiss,
        onSave = {
            val id = selected
            if (id == null) chooseHint = true else onLink(id)
        },
        pending = linking,
        saveLabel = tr("garage_accessory_link_submit"),
        dirty = selected != null,
    ) {
        Text(
            tr("garage_accessory_link_description", "vehicle" to carName),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        when {
            loading -> Text(tr("common_loading"), style = MaterialTheme.typography.bodyMedium)
            loadError != null -> InlineError(loadError)
            candidates.isEmpty() ->
                Text(
                    tr("garage_accessory_link_empty"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            else -> {
                if (candidates.size >= SEARCH_FROM) {
                    TextField(
                        label = tr("picker_search"),
                        value = query,
                        onChange = { query = it },
                        hint = null,
                        leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
                        imeAction = ImeAction.Search,
                    )
                }
                shown.forEach { candidate ->
                    ListRow(
                        title = candidate.name,
                        subtitle = listOfNotNull(candidate.detail.takeIf { it.isNotBlank() }, candidate.moveHint).joinToString("\n"),
                        subtitleLines = 3,
                        trailing = { RadioButton(selected = selected == candidate.id, onClick = null) },
                        onClick = {
                            selected = candidate.id
                            chooseHint = false
                        },
                    )
                }
                if (chooseHint) InlineError(tr("garage_accessory_link_choose"))
            }
        }
        linkError?.let { InlineError(it) }
    }
}
