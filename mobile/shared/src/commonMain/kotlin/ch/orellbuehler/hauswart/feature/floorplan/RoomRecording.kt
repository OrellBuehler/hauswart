package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.api.generated.FloorPlanObject
import ch.orellbuehler.hauswart.api.generated.FloorPlanOpening

/** The kinds a [RoomRecording] knows a surface by; any other one is left out. */
const val SCAN_WALL = "wall"
const val SCAN_DOOR = "door"
const val SCAN_WINDOW = "window"
const val SCAN_OPENING = "opening"

internal data class RecordedSurface(
    val kind: String,
    val from: PlanPoint,
    val to: PlanPoint,
    val height: Double,
)

internal data class RecordedThing(
    val kind: String,
    val at: PlanPoint,
    val width: Double,
    val depth: Double,
    val turn: Double,
)

internal data class RecordedSection(
    val label: String,
    val at: PlanPoint,
)

/**
 * One room as the scanner of the phone measured it, seen from above. The app hands over what it was given, **in metres** and in the
 * scanner's own system (x to the right, y the axis that points towards the viewer when one looks down, so nothing is mirrored);
 * everything else (straightening, joining, matching) happens in shared code. Rooms with the same [group] were scanned in one go
 * and share that system: they lie beside each other as they do in the home.
 */
class RoomRecording(
    val group: Int,
) {
    private val floors = mutableListOf<MutableList<PlanPoint>>()
    internal val surfaces = mutableListOf<RecordedSurface>()
    internal val things = mutableListOf<RecordedThing>()
    internal val sections = mutableListOf<RecordedSection>()

    /** Begins a floor; its corners follow with [corner]. */
    fun floor() {
        floors += mutableListOf<PlanPoint>()
    }

    fun corner(
        x: Double,
        y: Double,
    ) {
        if (floors.isEmpty()) floor()
        floors.last() += PlanPoint(x * MM, y * MM)
    }

    /** A wall, door, window or opening ([kind] is one of the `SCAN_` values) from one end to the other. */
    fun surface(
        kind: String,
        x1: Double,
        y1: Double,
        x2: Double,
        y2: Double,
        height: Double,
    ) {
        surfaces += RecordedSurface(kind, PlanPoint(x1 * MM, y1 * MM), PlanPoint(x2 * MM, y2 * MM), height * MM)
    }

    /** A piece of furniture or a device: its centre, its size and how far it is turned (degrees, clockwise as seen from above). */
    fun thing(
        kind: String,
        x: Double,
        y: Double,
        width: Double,
        depth: Double,
        turn: Double,
    ) {
        things +=
            RecordedThing(
                if (kind in
                    FloorPlanObject.KIND_VALUES
                ) {
                    kind
                } else {
                    "other"
                },
                PlanPoint(x * MM, y * MM),
                width * MM,
                depth * MM,
                turn,
            )
    }

    /** What the scanner takes a part of the room for (`kitchen`, `livingRoom`, ...). */
    fun section(
        label: String,
        x: Double,
        y: Double,
    ) {
        sections += RecordedSection(label, PlanPoint(x * MM, y * MM))
    }

    internal val walls: List<RecordedSurface> get() = surfaces.filter { it.kind == SCAN_WALL }

    internal val openings: List<RecordedSurface> get() = surfaces.filter { it.kind in FloorPlanOpening.KIND_VALUES }

    /** The floor: the largest one that was measured, else what the walls enclose; null when neither gives an area. */
    internal val outline: List<PlanPoint>? by lazy {
        val measured = floors.map(::tidy).filter { it.size >= 3 }.maxByOrNull(::polygonArea)
        if (measured != null && polygonArea(measured) >= MIN_AREA) {
            measured
        } else {
            tidy(chain(walls)).takeIf { it.size >= 3 && polygonArea(it) >= MIN_AREA }
        }
    }

    /** Whether there is a room to show: a scan that was ended too early has no floor. */
    val usable: Boolean get() = outline != null

    private companion object {
        const val MM = 1_000.0
    }
}

/** Half a square metre: less is no room but a scan that was ended too early. */
private const val MIN_AREA = 500_000.0
private const val SAME_CORNER = 20.0
private const val JOIN = 600.0
private const val MAX_CORNERS = 200

/** The corners without doubles and without those that lie on the line between their neighbours. */
internal fun tidy(corners: List<PlanPoint>): List<PlanPoint> {
    var points = corners.toList()
    while (points.size > 3) {
        val index =
            points.indices.firstOrNull { i ->
                val before = points[(i + points.size - 1) % points.size]
                val after = points[(i + 1) % points.size]
                distance(points[i], after) < SAME_CORNER || distance(points[i], nearestOnSegment(before, after, points[i])) < SAME_CORNER
            } ?: break
        points = points.filterIndexed { i, _ -> i != index }
    }
    // far beyond any room: a round wall measured in tiny steps
    while (points.size > MAX_CORNERS) points = points.filterIndexed { i, _ -> i % 2 == 0 }
    return points
}

/** Walks from wall to wall, each time to the nearest end that is left, and gives the corners on the way. */
internal fun chain(walls: List<RecordedSurface>): List<PlanPoint> {
    val left = walls.toMutableList()
    val first = left.removeFirstOrNull() ?: return emptyList()
    val corners = mutableListOf(first.from)
    var at = first.to
    while (left.isNotEmpty()) {
        val next = left.minBy { minOf(distance(at, it.from), distance(at, it.to)) }
        left.remove(next)
        val forward = distance(at, next.from) <= distance(at, next.to)
        val near = if (forward) next.from else next.to
        if (distance(at, near) < JOIN) {
            corners += PlanPoint((at.x + near.x) / 2, (at.y + near.y) / 2)
        } else {
            corners += at
            corners += near
        }
        at = if (forward) next.to else next.from
    }
    val start = corners.first()
    if (distance(at, start) > JOIN) corners += at else corners[0] = PlanPoint((at.x + start.x) / 2, (at.y + start.y) / 2)
    return corners
}
