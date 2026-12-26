package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.FloorPlan
import ch.orellbuehler.hauswart.api.generated.FloorPlanAsset
import ch.orellbuehler.hauswart.api.generated.FloorPlanGeometry
import ch.orellbuehler.hauswart.api.generated.FloorPlanObject
import ch.orellbuehler.hauswart.api.generated.FloorPlanOpening
import ch.orellbuehler.hauswart.api.generated.FloorPlanPoint
import ch.orellbuehler.hauswart.api.generated.FloorPlanRoom
import ch.orellbuehler.hauswart.api.generated.FloorPlanWall

internal const val AT = "2026-01-01T00:00:00.000Z"

/** A room of [width] x [depth] millimetres around the origin of its system, with a door in the middle of its lower wall. */
internal fun boxGeometry(
    width: Long,
    depth: Long,
    objects: List<FloorPlanObject> = emptyList(),
    openings: List<FloorPlanOpening> = listOf(FloorPlanOpening("door", -450, depth / 2, 450, depth / 2)),
): FloorPlanGeometry {
    val w = width / 2
    val d = depth / 2
    return FloorPlanGeometry(
        floor = listOf(FloorPlanPoint(-w, -d), FloorPlanPoint(w, -d), FloorPlanPoint(w, d), FloorPlanPoint(-w, d)),
        walls =
            listOf(
                FloorPlanWall(-w, -d, w, -d),
                FloorPlanWall(w, -d, w, d),
                FloorPlanWall(w, d, -w, d),
                FloorPlanWall(-w, d, -w, -d),
            ),
        openings = openings,
        objects = objects,
        height = 2_400,
    )
}

internal fun shape(
    id: String,
    roomId: String?,
    name: String?,
    x: Long = 0,
    y: Long = 0,
    rotation: Long = 0,
    geometry: FloorPlanGeometry = boxGeometry(4_000, 3_000),
    assets: List<FloorPlanAsset> = emptyList(),
) = FloorPlanRoom(
    id = id,
    roomId = roomId,
    roomName = name,
    x = x,
    y = y,
    rotation = rotation,
    geometry = geometry,
    areaSqm = 12.0,
    assets = assets,
    createdAt = AT,
    updatedAt = AT,
)

internal fun place(
    assetId: String,
    name: String,
    x: Long = 0,
    y: Long = 0,
) = FloorPlanAsset(assetId, name, "device", null, x, y)

internal fun plan(
    id: String = "p1",
    name: String = "Wohnung",
    vararg rooms: FloorPlanRoom,
) = FloorPlan(id = id, name = name, sortOrder = 0, rooms = rooms.toList(), createdAt = AT, updatedAt = AT)

internal fun FloorPlan.json(): String = ApiHttp.JSON.encodeToString(FloorPlan.serializer(), this)

internal fun FloorPlanRoom.json(): String = ApiHttp.JSON.encodeToString(FloorPlanRoom.serializer(), this)

/** Where the scanner's system lies in the home: turned by [turn] degrees and moved by [dx], [dy] metres. */
internal class Scanner(
    private val turn: Double = 0.0,
    private val dx: Double = 0.0,
    private val dy: Double = 0.0,
) {
    private fun seen(
        x: Double,
        y: Double,
    ) = rotate(PlanPoint(x, y), turn).let { PlanPoint(it.x + dx, it.y + dy) }

    /**
     * A room of [width] x [depth] metres whose upper left corner is at [left], [top] of the home, as the scanner gives it. The door is
     * in the lower wall, [door] metres from its left end; [things] are kind, x and y in the home.
     */
    fun room(
        left: Double,
        top: Double,
        width: Double,
        depth: Double,
        group: Int = 0,
        door: Double = 0.5,
        section: String? = null,
        things: List<Triple<String, Double, Double>> = emptyList(),
        measuredFloor: Boolean = true,
    ): RoomRecording {
        val recording = RoomRecording(group)
        val corners = listOf(left to top, left + width to top, left + width to top + depth, left to top + depth)
        if (measuredFloor) {
            recording.floor()
            corners.forEach { (x, y) -> seen(x, y).let { recording.corner(it.x, it.y) } }
        }

        fun surface(
            kind: String,
            a: Pair<Double, Double>,
            b: Pair<Double, Double>,
        ) {
            val from = seen(a.first, a.second)
            val to = seen(b.first, b.second)
            recording.surface(kind, from.x, from.y, to.x, to.y, 2.4)
        }
        corners.indices.forEach { surface(SCAN_WALL, corners[it], corners[(it + 1) % 4]) }
        surface(SCAN_DOOR, left + door to top + depth, left + door + 0.9 to top + depth)
        things.forEach { (kind, x, y) -> seen(x, y).let { recording.thing(kind, it.x, it.y, 0.6, 0.6, turn) } }
        section?.let { seen(left + width / 2, top + depth / 2).let { at -> recording.section(it, at.x, at.y) } }
        return recording
    }
}
