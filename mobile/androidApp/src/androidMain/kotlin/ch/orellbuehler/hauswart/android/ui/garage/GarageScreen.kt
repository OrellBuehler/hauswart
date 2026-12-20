package ch.orellbuehler.hauswart.android.ui.garage

import androidx.compose.foundation.clickable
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
import androidx.compose.material.icons.outlined.DirectionsCar
import androidx.compose.material3.Button
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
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
import ch.orellbuehler.hauswart.android.ui.components.toneColor
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.feature.garage.CarRow
import ch.orellbuehler.hauswart.feature.garage.GarageListStore
import ch.orellbuehler.hauswart.i18n.tr

/** The household's cars: plate, odometer, mounted tires and the next task of each; a car opens its screen. */
@Composable
fun GarageScreen(nav: NavController) {
    val store = rememberStore { GarageListStore(it) }
    val state = store.collect()
    val error = state.error
    AppScaffold(
        title = tr("nav_garage"),
        onBack = { nav.popBackStack() },
        floatingActionButton = {
            FloatingActionButton(onClick = { nav.navigate(Routes.assetNew("vehicle")) }) {
                Icon(Icons.Outlined.Add, contentDescription = tr("vehicle_create"))
            }
        },
    ) { padding ->
        when {
            state.loading -> LoadingBox(Modifier.padding(padding))
            error != null && state.carCount == 0 -> ErrorBox(error, Modifier.padding(padding), onRetry = store::refresh)
            else ->
                PullToRefresh(onRefresh = store::refresh, modifier = Modifier.padding(padding)) {
                    LazyColumn(contentPadding = PaddingValues(bottom = 88.dp)) {
                        state.offlineText?.let { text ->
                            item(key = "offline") { OfflineNote(text, Modifier.padding(horizontal = ScreenPadding, vertical = 4.dp)) }
                        }
                        error?.let {
                            item { InlineError(it.message, Modifier.padding(horizontal = ScreenPadding, vertical = 8.dp)) }
                        }
                        if (state.carCount == 0) {
                            item {
                                EmptyState(
                                    title = tr("garage_empty_title"),
                                    body = tr("garage_empty_body"),
                                    icon = Icons.Outlined.DirectionsCar,
                                    action = {
                                        Button(
                                            onClick = { nav.navigate(Routes.assetNew("vehicle")) },
                                        ) { Text(tr("vehicle_create"), maxLines = 1) }
                                    },
                                )
                            }
                            return@LazyColumn
                        }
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
                                state.countText,
                                Modifier.padding(horizontal = ScreenPadding),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        if (state.onlyArchived) {
                            item {
                                EmptyState(
                                    title = tr("garage_archived_only_title"),
                                    body = tr("garage_archived_only_body"),
                                    icon = Icons.Outlined.Archive,
                                )
                            }
                        }
                        items(state.cars, key = { it.id }) { car ->
                            CarListRow(car, onClick = { nav.navigate(Routes.car(car.id)) })
                        }
                    }
                }
        }
    }
}

@Composable
private fun CarListRow(
    car: CarRow,
    onClick: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().clickable(onClick = onClick)) {
        ListRow(
            title = car.name,
            subtitle = listOfNotNull(car.plate, car.odometer, car.tire).joinToString(" · "),
            subtitleLines = 2,
            leading = { RowIcon(Icons.Outlined.DirectionsCar) },
            trailing =
                if (car.archived) {
                    { StatusChip(tr("asset_archived"), icon = Icons.Outlined.Archive) }
                } else {
                    null
                },
        )
        car.nextTask?.let {
            Text(
                it,
                Modifier.padding(start = 72.dp, end = ScreenPadding, bottom = 8.dp),
                style = MaterialTheme.typography.bodySmall,
                color = toneColor(car.nextTaskTone ?: ""),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (car.statsFailed) {
            Text(
                tr("m_garage_stats_failed"),
                Modifier.padding(start = 72.dp, end = ScreenPadding, bottom = 8.dp),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
