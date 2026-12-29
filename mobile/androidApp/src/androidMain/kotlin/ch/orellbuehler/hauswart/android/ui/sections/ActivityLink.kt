package ch.orellbuehler.hauswart.android.ui.sections

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.History
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ch.orellbuehler.hauswart.FEATURE_ACTIVITY
import ch.orellbuehler.hauswart.android.ui.LocalApp
import ch.orellbuehler.hauswart.android.ui.components.ListRow
import ch.orellbuehler.hauswart.android.ui.components.RowIcon
import ch.orellbuehler.hauswart.android.ui.components.SectionCard
import ch.orellbuehler.hauswart.android.ui.nav.LocalNav
import ch.orellbuehler.hauswart.android.ui.nav.Routes
import ch.orellbuehler.hauswart.i18n.tr

/** At the end of a detail screen: who changed this entry and what belongs to it. A server from before the activity log has no such row. */
@Composable
fun ActivityLink(
    entityType: String,
    entityId: String,
) {
    val household by LocalApp.current.household.info
        .collectAsStateWithLifecycle()
    if (FEATURE_ACTIVITY !in household?.features.orEmpty()) return
    val nav = LocalNav.current
    SectionCard {
        ListRow(
            title = tr("activity_show"),
            leading = { RowIcon(Icons.Outlined.History) },
            trailing = { Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, contentDescription = null) },
            onClick = { nav.navigate(Routes.activity(entityType, entityId)) },
        )
    }
}
