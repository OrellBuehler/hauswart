package ch.orellbuehler.hauswart.android.ui.more

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudDone
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.AppScaffold
import ch.orellbuehler.hauswart.android.ui.components.EmptyState
import ch.orellbuehler.hauswart.android.ui.components.LoadingBox
import ch.orellbuehler.hauswart.android.ui.components.PullToRefresh
import ch.orellbuehler.hauswart.android.ui.components.pendingItems
import ch.orellbuehler.hauswart.android.ui.costs.openOutboxEdit
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.feature.outbox.PendingStore
import ch.orellbuehler.hauswart.i18n.tr

/** Everything that was made without the server and waits to be sent: entries, receipts and changes. */
@Composable
fun PendingScreen(nav: NavController) {
    val store = rememberStore { PendingStore(it) }
    val state = store.collect()
    val snackbar = remember { SnackbarHostState() }

    LaunchedEffect(state.notice) {
        state.notice?.let {
            snackbar.showSnackbar(it)
            store.consumeNotice()
        }
    }

    AppScaffold(title = tr("m_outbox_title"), onBack = { nav.popBackStack() }, snackbarHostState = snackbar) { padding ->
        when {
            state.loading -> LoadingBox(Modifier.padding(padding))
            state.rows.isEmpty() && state.warning == null ->
                EmptyState(
                    title = tr("m_outbox_title"),
                    body = tr("m_outbox_empty"),
                    modifier = Modifier.padding(padding),
                    icon = Icons.Outlined.CloudDone,
                )
            else ->
                // a pull sends what waits, as the pull of the costs list does
                PullToRefresh(onRefresh = store::sendNow, modifier = Modifier.padding(padding)) {
                    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
                        pendingItems(
                            state.rows,
                            state.note,
                            state.warning,
                            state.canSendNow,
                            store::sendNow,
                            store::retry,
                            store::discard,
                            nav::openOutboxEdit,
                        )
                    }
                }
        }
    }
}
