package ch.orellbuehler.hauswart.android.ui.floorplan

import androidx.compose.foundation.clickable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Map
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import ch.orellbuehler.hauswart.android.ui.collect
import ch.orellbuehler.hauswart.android.ui.components.ListRow
import ch.orellbuehler.hauswart.android.ui.components.RowIcon
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.nav.LocalNav
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.android.ui.rememberStore
import ch.orellbuehler.hauswart.feature.floorplan.FloorPlanSpotStore
import ch.orellbuehler.hauswart.i18n.tr

/** The room on its floor plan, for the room's page; nothing while it is on none. */
@Composable
internal fun FloorPlanCard(roomId: String) {
    val nav = LocalNav.current
    val store = rememberStore(key = roomId) { FloorPlanSpotStore(it, roomId, null) }
    val state = store.collect()
    val picture = state.picture ?: return
    val shapeId = state.shapeId ?: return
    SectionCard(
        Modifier.clip(CardDefaults.shape).clickable(onClickLabel = tr("floorplan_show")) {
            nav.navigate(Routes.floorPlan(shapeId = shapeId))
        },
        title = tr("floorplan_title"),
    ) {
        PlanCanvas(picture, description = tr("floorplan_title"))
    }
}

/** The way from a device's page to where it is on the floor plan; nothing while it is on none. */
@Composable
internal fun FloorPlanRow(assetId: String) {
    val nav = LocalNav.current
    val store = rememberStore(key = assetId) { FloorPlanSpotStore(it, null, assetId) }
    if (store.collect().shapeId == null) return
    SectionCard {
        ListRow(
            title = tr("floorplan_show"),
            titleLines = 2,
            leading = { RowIcon(Icons.Outlined.Map) },
            trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null) },
            onClick = { nav.navigate(Routes.floorPlan(assetId = assetId)) },
        )
    }
}
