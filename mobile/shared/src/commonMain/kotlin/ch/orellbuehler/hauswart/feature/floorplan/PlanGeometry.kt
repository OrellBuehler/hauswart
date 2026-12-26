package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.api.generated.FloorPlanPoint
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong
import kotlin.math.sin

/** A point of a plan: millimetres, x to the right, y down (as on a screen). */
data class PlanPoint(
    val x: Double,
    val y: Double,
)

internal fun FloorPlanPoint.toPoint() = PlanPoint(x.toDouble(), y.toDouble())

internal data class PlanBox(
    val minX: Double,
    val minY: Double,
    val maxX: Double,
    val maxY: Double,
) {
    val width: Double get() = maxX - minX
    val height: Double get() = maxY - minY
    val middle: PlanPoint get() = PlanPoint((minX + maxX) / 2, (minY + maxY) / 2)

    fun grown(by: Double) = PlanBox(minX - by, minY - by, maxX + by, maxY + by)

    fun with(other: PlanBox) = PlanBox(minOf(minX, other.minX), minOf(minY, other.minY), maxOf(maxX, other.maxX), maxOf(maxY, other.maxY))
}

internal fun boxOf(points: List<PlanPoint>): PlanBox =
    PlanBox(points.minOf { it.x }, points.minOf { it.y }, points.maxOf { it.x }, points.maxOf { it.y })

/** [degrees] brought into 0..359. */
internal fun turned(degrees: Double): Double = ((degrees % 360) + 360) % 360

/** A turn about the origin (clockwise as seen, because y points down) and then a move: how a shape lies on its plan. */
internal data class Placement(
    val x: Double,
    val y: Double,
    val rotation: Double,
) {
    fun apply(p: PlanPoint): PlanPoint {
        val t = rotate(p, rotation)
        return PlanPoint(t.x + x, t.y + y)
    }

    fun undo(p: PlanPoint): PlanPoint = rotate(PlanPoint(p.x - x, p.y - y), -rotation)

    fun inverse(): Placement {
        val back = rotate(PlanPoint(-x, -y), -rotation)
        return Placement(back.x, back.y, turned(-rotation))
    }

    /** First [first], then this. */
    fun after(first: Placement): Placement {
        val moved = apply(PlanPoint(first.x, first.y))
        return Placement(moved.x, moved.y, turned(rotation + first.rotation))
    }
}

internal fun rotate(
    p: PlanPoint,
    degrees: Double,
): PlanPoint =
    when (turned(degrees)) {
        0.0 -> p
        90.0 -> PlanPoint(0 - p.y, p.x)
        180.0 -> PlanPoint(0 - p.x, 0 - p.y)
        270.0 -> PlanPoint(p.y, 0 - p.x)
        else -> {
            val a = degrees * PI / 180
            PlanPoint(p.x * cos(a) - p.y * sin(a), p.x * sin(a) + p.y * cos(a))
        }
    }

internal fun polygonArea(corners: List<PlanPoint>): Double {
    var twice = 0.0
    corners.forEachIndexed { i, a ->
        val b = corners[(i + 1) % corners.size]
        twice += a.x * b.y - b.x * a.y
    }
    return abs(twice) / 2
}

internal fun contains(
    corners: List<PlanPoint>,
    p: PlanPoint,
): Boolean {
    var inside = false
    corners.forEachIndexed { i, a ->
        val b = corners[(i + corners.size - 1) % corners.size]
        if ((a.y > p.y) != (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside
    }
    return inside
}

internal fun distance(
    a: PlanPoint,
    b: PlanPoint,
): Double = hypot(a.x - b.x, a.y - b.y)

internal fun nearestOnSegment(
    a: PlanPoint,
    b: PlanPoint,
    p: PlanPoint,
): PlanPoint {
    val dx = b.x - a.x
    val dy = b.y - a.y
    val length = dx * dx + dy * dy
    if (length == 0.0) return a
    val t = min(1.0, max(0.0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
    return PlanPoint(a.x + t * dx, a.y + t * dy)
}

/** The point of the edge of [corners] that is nearest to [p]. */
internal fun nearestOnEdge(
    corners: List<PlanPoint>,
    p: PlanPoint,
): PlanPoint =
    corners.indices
        .map { nearestOnSegment(corners[it], corners[(it + 1) % corners.size], p) }
        .minBy { distance(p, it) }

/** [p] when it lies on the floor, else the nearest point of its edge. */
internal fun onFloor(
    corners: List<PlanPoint>,
    p: PlanPoint,
): PlanPoint = if (contains(corners, p)) p else nearestOnEdge(corners, p)

private const val LABEL_STEPS = 16

/** Where a name fits best: the middle, or in an L-shaped room the point farthest from every wall (the web app's `labelPoint`). */
internal fun labelPoint(corners: List<PlanPoint>): PlanPoint {
    val box = boxOf(corners)
    val reach = min(box.width, box.height) / 2
    val middle = box.middle
    if (contains(corners, middle) && distance(middle, nearestOnEdge(corners, middle)) > reach * 0.6) return middle
    var best = corners[0]
    var room = -1.0
    for (i in 1 until LABEL_STEPS) {
        for (j in 1 until LABEL_STEPS) {
            val p = PlanPoint(box.minX + box.width * i / LABEL_STEPS, box.minY + box.height * j / LABEL_STEPS)
            if (!contains(corners, p)) continue
            val d = distance(p, nearestOnEdge(corners, p))
            if (d > room) {
                room = d
                best = p
            }
        }
    }
    return best
}

/** How wide a text centred on [at] may be before it meets the edge of the floor. */
internal fun freeWidth(
    corners: List<PlanPoint>,
    at: PlanPoint,
): Double {
    var left = Double.POSITIVE_INFINITY
    var right = Double.POSITIVE_INFINITY
    corners.forEachIndexed { i, a ->
        val b = corners[(i + 1) % corners.size]
        if ((a.y > at.y) == (b.y > at.y)) return@forEachIndexed
        val x = (b.x - a.x) * (at.y - a.y) / (b.y - a.y) + a.x
        if (x <= at.x) left = min(left, at.x - x) else right = min(right, x - at.x)
    }
    val free = min(left, right)
    return if (free.isInfinite()) 0.0 else free * 2
}

internal fun Double.toMm(): Long = roundToLong()
