package ch.orellbuehler.hauswart.feature.parts

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.OrderNowItem
import ch.orellbuehler.hauswart.api.generated.Part
import ch.orellbuehler.hauswart.api.generated.PartDetail
import ch.orellbuehler.hauswart.api.generated.PartsMovementsResponse
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.Detail
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineCache
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the screens of spare parts keep for reading without a connection (see `OfflineReads` and `offline/Replica.kt`):
 *
 * - `parts.all`: every part, archived ones too (the screens filter); `parts.order-now`: what the tasks need ordered.
 * - `parts.detail.<id>` (with the assets and tasks it is linked to) and `parts.movements.<id>` (the first page of the stock movements).
 */
internal object PartKeys : KeyGroup() {
    val ALL = key("parts.all", ListSerializer(Part.serializer()))
    val ORDER_NOW = key("parts.order-now", ListSerializer(OrderNowItem.serializer()))
    val DETAIL = family("parts.detail.", PartDetail.serializer())
    val MOVEMENTS = family("parts.movements.", PartsMovementsResponse.serializer())
}

internal const val MOVEMENTS_PAGE = 20L

/** How many parts the rolling revalidation of a full pass fetches again (one or two requests each). */
internal const val PART_QUOTA = 3

internal fun partDetailKey(id: String) = PartKeys.DETAIL.of(id)

internal fun partMovementsKey(id: String) = PartKeys.MOVEMENTS.of(id)

internal suspend fun fetchAllParts(app: HauswartApp): List<Part> =
    fetchAll { cursor ->
        val page = app.api.parts.partsList(cursor = cursor, limit = 200, includeArchived = true)
        page.items to page.nextCursor
    }

/** The first page of a part's movements: the detail's `recentMovements` when they are fewer than a page, else one request. */
internal suspend fun movementsOf(
    app: HauswartApp,
    id: String,
    detail: PartDetail,
): PartsMovementsResponse =
    if (detail.recentMovements.size < MOVEMENTS_PAGE) {
        PartsMovementsResponse(items = detail.recentMovements, nextCursor = null)
    } else {
        app.api.parts.partsMovements(id, limit = MOVEMENTS_PAGE)
    }

internal suspend fun OfflineReads.parts(app: HauswartApp): List<Part> = read(PartKeys.ALL) { fetchAllParts(app) }

internal suspend fun OfflineReads.orderNow(app: HauswartApp): List<OrderNowItem> =
    read(PartKeys.ORDER_NOW) {
        app.api.parts
            .partsOrderNow()
            .items
    }

internal suspend fun OfflineReads.partDetail(
    app: HauswartApp,
    id: String,
): PartDetail = read(partDetailKey(id)) { app.api.parts.partsGet(id) }

internal suspend fun OfflineReads.partMovements(
    app: HauswartApp,
    id: String,
): PartsMovementsResponse = read(partMovementsKey(id)) { app.api.parts.partsMovements(id, limit = MOVEMENTS_PAGE) }

private fun partStamp(part: Part): String = OfflineCache.hashOf(ApiHttp.JSON.encodeToString(Part.serializer(), part))

/**
 * The spare parts: the list and the order list (two requests; the order list names the date its task is due and the stock a task
 * needs, so it is fetched on every run of the source) and, per part, its detail and its first page of movements (one request: the
 * detail's `recentMovements` is the page when it is not full). **The detail rule:** a part's details are fetched when it has none
 * and when its row changed (stock, ordered, every edit move it), plus [PART_QUOTA] parts that are not archived and were fetched
 * longest ago on every full run (the links to devices and tasks do not change the row: seen after at most (parts / quota) runs).
 */
internal val PARTS_SOURCE =
    ReplicaSource(
        name = "parts",
        topics = setOf("parts"),
        keys = keysOf(PartKeys.ALL, PartKeys.ORDER_NOW, PartKeys.DETAIL, PartKeys.MOVEMENTS),
    ) {
        val all = fetchAllParts(app)
        keep(PartKeys.ALL, all)
        keep(
            PartKeys.ORDER_NOW,
            app.api.parts
                .partsOrderNow()
                .items,
        )
        details(
            "parts",
            all.map {
                Detail(
                    it.id,
                    partStamp(it),
                    if (it.archivedAt ==
                        null
                    ) {
                        0
                    } else {
                        1
                    },
                    rolling = it.archivedAt == null,
                )
            },
            minOf(rollingQuota(), PART_QUOTA),
        ) { id ->
            val detail = app.api.parts.partsGet(id)
            keep(partDetailKey(id), detail)
            keep(partMovementsKey(id), movementsOf(app, id, detail))
        }
    }
