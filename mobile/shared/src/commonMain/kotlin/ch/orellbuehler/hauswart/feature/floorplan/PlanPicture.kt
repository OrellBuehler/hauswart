package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.api.generated.FloorPlanGeometry
import ch.orellbuehler.hauswart.api.generated.FloorPlanRoom
import ch.orellbuehler.hauswart.i18n.tr
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong
import kotlin.math.sin

/*
 * A plan as lines and points in plan millimetres. The apps only scale them to the screen ([PlanFit]) and paint: what a door looks
 * like, where a wall has a gap and where a name fits is decided here, so both apps draw the same plan.
 */

data class PlanLine(
    val x1: Double,
    val y1: Double,
    val x2: Double,
    val y2: Double,
)

/** Points joined by lines; [closed] joins the last one to the first. */
data class PlanPath(
    val points: List<PlanPoint>,
    val closed: Boolean,
)

/** A device where it stands. */
data class PlanMarker(
    val assetId: String,
    val name: String,
    val x: Double,
    val y: Double,
    /** 1, 2, 3 ... in the order of the list below the room. */
    val number: Int,
    val highlighted: Boolean,
)

data class PlanShape(
    /** The id of the shape on its plan (`FloorPlanRoom.id`), or what stands for it while it is not stored yet. */
    val id: String,
    /** The room, or "Kein Raum". */
    val name: String,
    /** "12.4 m²". */
    val area: String,
    val floor: PlanPath,
    /** The walls without their doors, windows and openings. */
    val walls: List<PlanLine>,
    /** Thin lines: windows and door leaves. */
    val fine: List<PlanLine>,
    /** The quarter circles doors swing on, and the outlines of the furniture. */
    val outlines: List<PlanPath>,
    val label: PlanPoint,
    /** How wide the name may be at [label], in millimetres. */
    val labelWidth: Double,
    val markers: List<PlanMarker>,
)

/** What a screen draws: a whole plan or one room of it, and the box it fills. */
data class PlanPicture(
    /** In the order they were scanned, as the lists show them. */
    val shapes: List<PlanShape>,
    val minX: Double,
    val minY: Double,
    val width: Double,
    val height: Double,
) {
    /** In the order they are painted: a small room lies on top of a large one, so it can still be seen and dragged away. */
    val painted: List<PlanShape> = shapes.sortedByDescending { polygonArea(it.floor.points) }

    /** The shape under a point of the plan; the last one drawn lies on top. */
    fun shapeAt(
        x: Double,
        y: Double,
    ): PlanShape? = painted.lastOrNull { contains(it.floor.points, PlanPoint(x, y)) }

    /** The room a drag that starts at a point takes along: the chosen one if it lies there, also below another, else the one on top. */
    fun shapeToDrag(
        x: Double,
        y: Double,
        selectedId: String?,
    ): PlanShape? = shapes.firstOrNull { it.id == selectedId && contains(it.floor.points, PlanPoint(x, y)) } ?: shapeAt(x, y)
}

/** How a picture lies on a view: from millimetres of the plan to points of the screen and back. */
data class PlanFit(
    val scale: Double,
    val left: Double,
    val top: Double,
) {
    fun x(plan: Double): Double = left + plan * scale

    fun y(plan: Double): Double = top + plan * scale

    fun planX(screen: Double): Double = (screen - left) / scale

    fun planY(screen: Double): Double = (screen - top) / scale
}

/** [picture] centred in a view of [width] x [height] with [padding] around it, never larger than [MAX_SCALE]. */
fun fitPlan(
    picture: PlanPicture,
    width: Double,
    height: Double,
    padding: Double,
): PlanFit {
    val scale =
        min(
            MAX_SCALE,
            min(
                max(1.0, width - 2 * padding) / max(1.0, picture.width),
                max(1.0, height - 2 * padding) / max(1.0, picture.height),
            ),
        )
    return PlanFit(
        scale = scale,
        left = width / 2 - (picture.minX + picture.width / 2) * scale,
        top = height / 2 - (picture.minY + picture.height / 2) * scale,
    )
}

/** Points of the screen per millimetre at most: a small room does not fill the screen with a few huge lines. */
private const val MAX_SCALE = 0.2

/** How far an opening may lie beside the wall it belongs to. */
private const val OPENING_REACH = 300.0
private const val WINDOW_HALF = 45.0
private const val DOUBLE_DOOR = 1_400.0
private const val SWING_STEPS = 10
private const val MIN_WALL = 20.0

/** The outline of furniture smaller than this in both directions is left out: it would be a speck. */
private const val MIN_THING = 150.0

/** The space around the plan while its rooms are arranged, as a part of its longer side. */
private const val ARRANGE_MARGIN = 0.12

private data class Cut(
    val from: Double,
    val to: Double,
)

internal fun wallPieces(
    wall: PlanLine,
    openings: List<PlanLine>,
): List<PlanLine> {
    val length = hypot(wall.x2 - wall.x1, wall.y2 - wall.y1)
    if (length < MIN_WALL) return emptyList()
    val ux = (wall.x2 - wall.x1) / length
    val uy = (wall.y2 - wall.y1) / length

    fun along(
        x: Double,
        y: Double,
    ) = (x - wall.x1) * ux + (y - wall.y1) * uy

    fun beside(
        x: Double,
        y: Double,
    ) = kotlin.math.abs((y - wall.y1) * ux - (x - wall.x1) * uy)
    val cuts =
        openings
            .filter { beside(it.x1, it.y1) < OPENING_REACH && beside(it.x2, it.y2) < OPENING_REACH }
            .map {
                val a = along(it.x1, it.y1)
                val b = along(it.x2, it.y2)
                Cut(max(0.0, min(a, b)), min(length, max(a, b)))
            }.filter { it.to - it.from > MIN_WALL }
            .sortedBy { it.from }
    val pieces = mutableListOf<PlanLine>()
    var at = 0.0

    fun piece(to: Double) {
        if (to - at >= MIN_WALL) {
            pieces += PlanLine(wall.x1 + ux * at, wall.y1 + uy * at, wall.x1 + ux * to, wall.y1 + uy * to)
        }
    }
    cuts.forEach { cut ->
        piece(cut.from)
        at = max(at, cut.to)
    }
    piece(length)
    return pieces
}

/** Two thin lines beside each other, as a window is drawn. */
private fun windowLines(line: PlanLine): List<PlanLine> {
    val length = hypot(line.x2 - line.x1, line.y2 - line.y1)
    if (length < MIN_WALL) return emptyList()
    val nx = -(line.y2 - line.y1) / length * WINDOW_HALF
    val ny = (line.x2 - line.x1) / length * WINDOW_HALF
    return listOf(
        PlanLine(line.x1 + nx, line.y1 + ny, line.x2 + nx, line.y2 + ny),
        PlanLine(line.x1 - nx, line.y1 - ny, line.x2 - nx, line.y2 - ny),
        PlanLine(line.x1 + nx, line.y1 + ny, line.x1 - nx, line.y1 - ny),
        PlanLine(line.x2 + nx, line.y2 + ny, line.x2 - nx, line.y2 - ny),
    )
}

private class Door(
    val leaves: List<PlanLine>,
    val swings: List<PlanPath>,
)

/** A leaf that stands open into the room and the quarter circle it swings on; a wide door has two leaves. */
private fun doorOf(
    line: PlanLine,
    floor: List<PlanPoint>,
): Door {
    val length = hypot(line.x2 - line.x1, line.y2 - line.y1)
    if (length < MIN_WALL) return Door(emptyList(), emptyList())
    val ux = (line.x2 - line.x1) / length
    val uy = (line.y2 - line.y1) / length
    val middle = PlanPoint((line.x1 + line.x2) / 2, (line.y1 + line.y2) / 2)
    val inward = if (contains(floor, PlanPoint(middle.x - uy * OPENING_REACH, middle.y + ux * OPENING_REACH))) 1.0 else -1.0

    fun leaf(
        hx: Double,
        hy: Double,
        direction: Double,
        radius: Double,
    ): Pair<PlanLine, PlanPath> {
        val points =
            (0..SWING_STEPS).map { step ->
                val a = PI / 2 * step / SWING_STEPS
                val side = sin(a) * radius * inward
                val along = cos(a) * radius * direction
                PlanPoint(hx + ux * along - uy * side, hy + uy * along + ux * side)
            }
        return PlanLine(hx, hy, points.last().x, points.last().y) to PlanPath(points, closed = false)
    }
    val parts =
        if (length > DOUBLE_DOOR) {
            listOf(leaf(line.x1, line.y1, 1.0, length / 2), leaf(line.x2, line.y2, -1.0, length / 2))
        } else {
            listOf(leaf(line.x1, line.y1, 1.0, length))
        }
    return Door(parts.map { it.first }, parts.map { it.second })
}

private fun Placement.line(
    x1: Long,
    y1: Long,
    x2: Long,
    y2: Long,
): PlanLine {
    val a = apply(PlanPoint(x1.toDouble(), y1.toDouble()))
    val b = apply(PlanPoint(x2.toDouble(), y2.toDouble()))
    return PlanLine(a.x, a.y, b.x, b.y)
}

internal fun placementOf(room: FloorPlanRoom) = Placement(room.x.toDouble(), room.y.toDouble(), room.rotation.toDouble())

internal fun floorOf(geometry: FloorPlanGeometry): List<PlanPoint> = geometry.floor.map { it.toPoint() }

/** "12.4 m²". */
internal fun areaText(squareMillimetres: Double): String = tr("floorplan_area", "area" to oneDecimal(squareMillimetres / 1_000_000))

/** "4.1 × 3 m": the sides of the box around the floor. */
internal fun sizeText(floor: List<PlanPoint>): String {
    val box = boxOf(floor)
    return tr("floorplan_size", "width" to oneDecimal(box.width / 1_000), "depth" to oneDecimal(box.height / 1_000))
}

/** One decimal at most, with the decimal sign of the language ("4.1" in both: German here is Swiss). */
internal fun oneDecimal(value: Double): String {
    val tenths = (value * 10).roundToLong()
    return if (tenths % 10 == 0L) "${tenths / 10}" else "${tenths / 10}.${tenths % 10}"
}

/** A room that is to be drawn. */
internal class RoomToDraw(
    val id: String,
    val name: String,
    val geometry: FloorPlanGeometry,
    val placement: Placement,
    val markers: List<PlanMarker> = emptyList(),
) {
    val floor = floorOf(geometry).map(placement::apply)
    val openings = geometry.openings.map { it.kind to placement.line(it.x1, it.y1, it.x2, it.y2) }
}

/** One door, seen from the rooms on either side of it. */
private fun sameDoor(
    a: PlanLine,
    b: PlanLine,
): Boolean = hypot((a.x1 + a.x2 - b.x1 - b.x2) / 2, (a.y1 + a.y2 - b.y1 - b.y2) / 2) <= OPENING_REACH

/**
 * The rooms as they are drawn beside each other: a door or passage cuts the wall of the room next to it too, and a door both rooms have is
 * drawn once, in the smaller one.
 */
internal fun shapesOf(rooms: List<RoomToDraw>): List<PlanShape> {
    val drawn = mutableListOf<PlanLine>()
    val doors =
        rooms
            .sortedBy { polygonArea(it.floor) }
            .associateWith { room ->
                room.openings
                    .filter { (kind, line) -> kind == "door" && drawn.none { sameDoor(it, line) } }
                    .map { it.second }
                    .also { drawn += it }
            }
    return rooms.map { room ->
        val beside = rooms.filter { it !== room }.flatMap { it.openings }.filter { it.first != "window" }
        draw(room, (room.openings + beside).map { it.second }, doors.getValue(room))
    }
}

private fun draw(
    room: RoomToDraw,
    gaps: List<PlanLine>,
    ownDoors: List<PlanLine>,
): PlanShape {
    val floor = room.floor
    val geometry = room.geometry
    val placement = room.placement
    val walls = geometry.walls.map { placement.line(it.x1, it.y1, it.x2, it.y2) }
    val windows = room.openings.filter { it.first == "window" }.flatMap { windowLines(it.second) }
    val doors = ownDoors.map { doorOf(it, floor) }
    val furniture =
        geometry.objects.filter { it.width >= MIN_THING || it.depth >= MIN_THING }.map { thing ->
            val own = Placement(thing.x.toDouble(), thing.y.toDouble(), thing.rotation.toDouble())
            val w = thing.width / 2.0
            val d = thing.depth / 2.0
            PlanPath(
                listOf(PlanPoint(-w, -d), PlanPoint(w, -d), PlanPoint(w, d), PlanPoint(-w, d)).map { placement.apply(own.apply(it)) },
                closed = true,
            )
        }
    val label = labelPoint(floor)
    return PlanShape(
        id = room.id,
        name = room.name,
        area = areaText(polygonArea(floor)),
        floor = PlanPath(floor, closed = true),
        walls = walls.flatMap { wallPieces(it, gaps) },
        fine = windows + doors.flatMap { it.leaves },
        outlines = doors.flatMap { it.swings } + furniture,
        label = label,
        labelWidth = freeWidth(floor, label),
        markers = room.markers,
    )
}

/** The box around the floors and walls of [shapes]. */
private fun boxAround(shapes: List<PlanShape>): PlanBox =
    boxOf(shapes.flatMap { s -> s.floor.points + s.walls.flatMap { listOf(PlanPoint(it.x1, it.y1), PlanPoint(it.x2, it.y2)) } })

/** The [rooms] in the box around them, or null without a room. */
internal fun pictureOf(rooms: List<RoomToDraw>): PlanPicture? = shapesOf(rooms).takeIf { it.isNotEmpty() }?.let { it.inBox(boxAround(it)) }

private fun List<PlanShape>.inBox(box: PlanBox) = PlanPicture(this, box.minX, box.minY, box.width, box.height)

/**
 * The same picture in a box that holds still while its rooms are arranged: with room around the plan at first, and larger than [before] only
 * when a room was put outside it.
 */
internal fun PlanPicture.heldStill(before: PlanBox?): PlanPicture {
    val box = boxAround(shapes)
    return shapes.inBox(before?.with(box) ?: box.grown(max(box.width, box.height) * ARRANGE_MARGIN))
}

internal val PlanPicture.box: PlanBox get() = PlanBox(minX, minY, minX + width, minY + height)

/** The name of the room a shape stands for, or "Kein Raum". */
internal fun nameOf(room: FloorPlanRoom): String = room.roomName ?: tr("floorplan_no_room")

internal fun markersOf(
    room: FloorPlanRoom,
    placement: Placement,
    highlighted: String?,
): List<PlanMarker> =
    sortedAssets(room).mapIndexed { index, asset ->
        val at = placement.apply(PlanPoint(asset.x.toDouble(), asset.y.toDouble()))
        PlanMarker(asset.assetId, asset.name, at.x, at.y, index + 1, asset.assetId == highlighted)
    }

/** The devices of a shape in the order they are numbered: by name. */
internal fun sortedAssets(room: FloorPlanRoom) = room.assets.sortedWith(compareBy({ it.name.lowercase() }, { it.assetId }))

internal fun toDraw(
    room: FloorPlanRoom,
    highlighted: String? = null,
): RoomToDraw {
    val placement = placementOf(room)
    return RoomToDraw(room.id, nameOf(room), room.geometry, placement, markersOf(room, placement, highlighted))
}
