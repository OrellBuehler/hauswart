package ch.orellbuehler.hauswart.android.ui.costs

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ch.orellbuehler.hauswart.android.ui.components.ConfirmDialog
import ch.orellbuehler.hauswart.android.ui.components.PrimaryButton
import ch.orellbuehler.hauswart.android.ui.components.ScreenPadding
import ch.orellbuehler.hauswart.android.ui.components.SectionTitle
import ch.orellbuehler.hauswart.feature.costs.CostsListState
import ch.orellbuehler.hauswart.feature.costs.CostsListStore
import ch.orellbuehler.hauswart.feature.costs.PendingRowView
import ch.orellbuehler.hauswart.i18n.tr

/**
 * The entries and receipts that were made without the server and wait to be sent, at the top of the costs list: a note, a
 * "send now" button and one row each. [onEdit] opens the form of an entry (a receipt cannot be changed).
 */
internal fun LazyListScope.pendingItems(
    state: CostsListState,
    store: CostsListStore,
    onEdit: (String) -> Unit,
) {
    if (state.pending.isEmpty() && state.pendingWarning == null) return
    item(key = "pending-head") {
        Column(Modifier.padding(horizontal = ScreenPadding), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SectionTitle(tr("m_outbox_title"))
            state.pendingWarning?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
            state.pendingNote?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (state.canSendNow) PrimaryButton(text = tr("m_outbox_send_now"), onClick = store::sendPending)
        }
    }
    items(state.pending, key = { "pending-${it.id}" }) { row ->
        PendingRowItem(row, store, onEdit)
    }
}

@Composable
private fun PendingRowItem(
    row: PendingRowView,
    store: CostsListStore,
    onEdit: (String) -> Unit,
) {
    var menu by remember { mutableStateOf(false) }
    var discarding by remember { mutableStateOf(false) }
    ListItem(
        headlineContent = { Text(row.title, maxLines = 2, overflow = TextOverflow.Ellipsis) },
        modifier = if (row.canEdit) Modifier.clickable { onEdit(row.id) } else Modifier,
        supportingContent = {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                if (row.meta.isNotEmpty()) Text(row.meta, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    row.status,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (row.rejected) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        },
        trailingContent = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (row.amount.isNotEmpty()) Text(row.amount, style = MaterialTheme.typography.bodyLarge, maxLines = 1)
                if (row.canEdit || row.canRetry || row.canDiscard) {
                    IconButton(onClick = { menu = true }) {
                        Icon(Icons.Outlined.MoreVert, contentDescription = tr("m_outbox_actions"))
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        if (row.canEdit) {
                            DropdownMenuItem(
                                text = { Text(tr("common_edit"), maxLines = 1) },
                                onClick = {
                                    menu = false
                                    onEdit(row.id)
                                },
                            )
                        }
                        if (row.canRetry) {
                            DropdownMenuItem(
                                text = { Text(tr("m_outbox_retry"), maxLines = 1) },
                                onClick = {
                                    menu = false
                                    store.retryPending(row.id)
                                },
                            )
                        }
                        if (row.canDiscard) {
                            DropdownMenuItem(
                                text = { Text(tr("m_outbox_discard"), maxLines = 1, color = MaterialTheme.colorScheme.error) },
                                onClick = {
                                    menu = false
                                    discarding = true
                                },
                            )
                        }
                    }
                }
            }
        },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
    )
    if (discarding) {
        ConfirmDialog(
            title = tr("m_outbox_discard_title"),
            text = tr("m_outbox_discard_text"),
            confirmLabel = tr("m_outbox_discard"),
            onConfirm = {
                discarding = false
                store.discardPending(row.id)
            },
            onDismiss = { discarding = false },
            destructive = true,
        )
    }
}
