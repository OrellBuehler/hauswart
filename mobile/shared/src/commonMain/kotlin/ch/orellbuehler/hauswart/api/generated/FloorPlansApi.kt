// Generated from docs/openapi.json by `bun run mobile:api`. Do not edit.
@file:OptIn(ExperimentalSerializationApi::class)

package ch.orellbuehler.hauswart.api.generated

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.BinaryBody
import ch.orellbuehler.hauswart.api.Patch
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

class FloorPlansApi internal constructor(
    private val http: ApiHttp,
) {
    /**
     * List floor plans
     *
     * Every plan (a level of the home) whole: its rooms with their shapes and the assets that stand in them. An asset is listed where it was placed only while it belongs to that room and is not archived.
     */
    suspend fun floorPlansList(
        cursor: String? = null,
        limit: Long? = null,
    ): FloorPlansListResponse =
        http.json("GET", "/api/v1/floor-plans", listOf("cursor" to cursor, "limit" to limit), FloorPlansListResponse.serializer())

    /**
     * Get a floor plan
     */
    suspend fun floorPlansGet(
        id: String,
    ): FloorPlan =
        http.json("GET", "/api/v1/floor-plans/${ApiHttp.segment(id)}", emptyList(), FloorPlan.serializer())

    /**
     * Rename or sort a floor plan
     */
    suspend fun floorPlansUpdate(
        id: String,
        body: FloorPlansUpdateRequest,
    ): FloorPlan =
        http.json("PATCH", "/api/v1/floor-plans/${ApiHttp.segment(id)}", emptyList(), FloorPlansUpdateRequest.serializer(), body, FloorPlan.serializer())

    /**
     * Delete a floor plan
     *
     * The shapes and the places of the assets go with it; rooms and assets stay.
     */
    suspend fun floorPlansDelete(
        id: String,
    ) =
        http.empty("DELETE", "/api/v1/floor-plans/${ApiHttp.segment(id)}", emptyList())

    /**
     * Store scanned rooms
     *
     * Adds the rooms a scan measured to a plan (`planId`), or to a new one (`name`), in one transaction. Per room: `roomId` or `newRoom` says which room it is (neither: a shape without a room). A room that is on a plan already gets the new shape and moves to this plan; assets that stood in it keep their places, brought back onto the floor when the new shape is smaller. `assets` are the devices to place, existing ones or new ones to create; a placed asset moves to the room it stands in. Places off the floor are moved to its edge. Unknown rooms and assets, and vehicles, are a 400 and nothing is stored.
     */
    suspend fun floorPlansSaveScan(
        body: FloorPlansSaveScanRequest,
    ): FloorPlan =
        http.json("POST", "/api/v1/floor-plans/scan", emptyList(), FloorPlansSaveScanRequest.serializer(), body, FloorPlan.serializer())

    /**
     * Move, turn or assign a room on a floor plan
     *
     * `x`, `y` and `rotation` move the shape with everything in it. `roomId` says which room the shape stands for (null: none); the assets that stand in it move to that room. 409 `conflict` with `details.code` `room_on_plan` when the room has a shape already.
     */
    suspend fun floorPlanRoomsUpdate(
        id: String,
        planRoomId: String,
        body: FloorPlanRoomsUpdateRequest,
    ): FloorPlanRoom =
        http.json("PATCH", "/api/v1/floor-plans/${ApiHttp.segment(id)}/rooms/${ApiHttp.segment(planRoomId)}", emptyList(), FloorPlanRoomsUpdateRequest.serializer(), body, FloorPlanRoom.serializer())

    /**
     * Take a room off a floor plan
     *
     * The shape and the places in it are deleted; the room and its assets stay.
     */
    suspend fun floorPlanRoomsDelete(
        id: String,
        planRoomId: String,
    ) =
        http.empty("DELETE", "/api/v1/floor-plans/${ApiHttp.segment(id)}/rooms/${ApiHttp.segment(planRoomId)}", emptyList())

    /**
     * Place an asset on a floor plan
     *
     * `x` and `y` are in the system of the shape (`planRoomId`); a point off the floor is moved to its edge. The asset leaves the place it had and moves to the room the shape stands for. A vehicle is a 400.
     */
    suspend fun floorPlanAssetsPlace(
        id: String,
        body: FloorPlanAssetsPlaceRequest,
    ): FloorPlanAsset =
        http.json("PUT", "/api/v1/assets/${ApiHttp.segment(id)}/floor-plan-place", emptyList(), FloorPlanAssetsPlaceRequest.serializer(), body, FloorPlanAsset.serializer())

    /**
     * Take an asset off the floor plan
     *
     * The asset stays in its room.
     */
    suspend fun floorPlanAssetsRemove(
        id: String,
    ) =
        http.empty("DELETE", "/api/v1/assets/${ApiHttp.segment(id)}/floor-plan-place", emptyList())
}

@Serializable
data class FloorPlansListResponse(
    val items: List<FloorPlan>,
    val nextCursor: String?,
)

@Serializable
data class FloorPlansUpdateRequest(
    val name: String? = null,
    val sortOrder: Long? = null,
)

@Serializable
data class FloorPlansSaveScanRequestRoomsItemNewRoom(
    val name: String,
    val icon: String? = null,
)

@Serializable
data class FloorPlansSaveScanRequestRoomsItemAssetsItemNewAsset(
    val name: String,
    val category: String? = null,
)

@Serializable
data class FloorPlansSaveScanRequestRoomsItemAssetsItem(
    val assetId: String? = null,
    val newAsset: FloorPlansSaveScanRequestRoomsItemAssetsItemNewAsset? = null,
    val x: Long,
    val y: Long,
)

@Serializable
data class FloorPlansSaveScanRequestRoomsItem(
    val roomId: String? = null,
    val newRoom: FloorPlansSaveScanRequestRoomsItemNewRoom? = null,
    val x: Long,
    val y: Long,
    val rotation: Long? = null,
    val geometry: FloorPlanGeometry,
    val assets: List<FloorPlansSaveScanRequestRoomsItemAssetsItem>? = null,
)

@Serializable
data class FloorPlansSaveScanRequest(
    val planId: String? = null,
    val name: String? = null,
    val rooms: List<FloorPlansSaveScanRequestRoomsItem>,
)

@Serializable
data class FloorPlanRoomsUpdateRequest(
    val roomId: Patch<String> = Patch.Keep,
    val x: Long? = null,
    val y: Long? = null,
    val rotation: Long? = null,
)

@Serializable
data class FloorPlanAssetsPlaceRequest(
    val planRoomId: String,
    val x: Long,
    val y: Long,
)
