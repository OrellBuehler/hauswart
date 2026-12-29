package ch.orellbuehler.hauswart.feature.activity

import ch.orellbuehler.hauswart.FEATURE_ACTIVITY
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.ActivityListResponse
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.Replica
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf

/** What the activity log keeps for reading without a connection: its newest page. Filters, the history of one record and "more" need the server. */
internal object ActivityKeys : KeyGroup() {
    val LIST = key("activity.list", ActivityListResponse.serializer())
}

/** How many entries a page holds. */
internal const val ACTIVITY_PAGE = 30L

/** Every write ends up in the log, whatever it is about; notifications are not in it. */
internal val ACTIVITY_TOPICS = Replica.SYNC_TOPICS - "notifications"

internal suspend fun fetchActivityPage(app: HauswartApp): ActivityListResponse = app.api.activity.activityList(limit = ACTIVITY_PAGE)

internal val ACTIVITY_SOURCE =
    ReplicaSource("activity", ACTIVITY_TOPICS, keysOf(ActivityKeys.LIST)) {
        keep(
            ActivityKeys.LIST,
            if (app.household.supports(FEATURE_ACTIVITY)) fetchActivityPage(app) else ActivityListResponse(emptyList(), null),
        )
    }
