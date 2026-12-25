package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.FEATURE_FLOOR_PLANS
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.FloorPlan
import ch.orellbuehler.hauswart.api.generated.FloorPlansSaveScanRequest
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.outbox.requestOf
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import ch.orellbuehler.hauswart.offline.sendOrQueue
import kotlinx.serialization.builtins.ListSerializer

/** The floor plans as the device keeps them: all of them whole in one answer (a home has one to three). */
internal object FloorPlanKeys : KeyGroup() {
    val ALL = key("floorplans.all", ListSerializer(FloorPlan.serializer()))
}

internal suspend fun fetchFloorPlans(app: HauswartApp): List<FloorPlan> =
    fetchAll { cursor ->
        val page = app.api.floorPlans.floorPlansList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/** The floor plans in their order; none from a server that does not know them. */
internal suspend fun OfflineReads.floorPlans(app: HauswartApp): List<FloorPlan> =
    if (!app.household.supports(FEATURE_FLOOR_PLANS)) {
        emptyList()
    } else {
        read(FloorPlanKeys.ALL) { fetchFloorPlans(app) }
    }

internal val FLOOR_PLANS_SOURCE =
    ReplicaSource("floor-plans", setOf("floorPlans"), keysOf(FloorPlanKeys.ALL)) {
        keep(FloorPlanKeys.ALL, if (app.household.supports(FEATURE_FLOOR_PLANS)) fetchFloorPlans(app) else emptyList())
    }

/** The scan that waits in the outbox is the list's own (no plan of it has an id yet that a screen shows). */
internal const val FLOOR_PLAN_SCAN = "floor-plans/scan"

/** What a stored scan, a moved device or another room of a shape changes: the plan, and the devices and rooms it names. */
internal val PLAN_TOPICS = listOf("floorPlans", "assets", "rooms")

/** Stores a scan; without the server it is kept on the device and sent later, under the same key. */
internal suspend fun scanDelivery(
    app: HauswartApp,
    body: FloorPlansSaveScanRequest,
    /** The rooms as the person calls them, for the row of a scan that waits. */
    names: String,
    key: String,
): Delivery<FloorPlan> {
    val request =
        requestOf(
            "/api/v1/floor-plans/scan",
            FloorPlansSaveScanRequest.serializer(),
            body,
            PLAN_TOPICS,
            OutboxLabel("m_outbox_label_scan", mapOf("rooms" to names)),
            FLOOR_PLAN_SCAN,
            key,
        )
    return sendOrQueue(app, request, FloorPlan.serializer()) { app.api.floorPlans.floorPlansSaveScan(body) }
}
