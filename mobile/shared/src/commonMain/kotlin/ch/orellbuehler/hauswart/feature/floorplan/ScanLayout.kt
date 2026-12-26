package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.api.generated.FloorPlanGeometry
import ch.orellbuehler.hauswart.api.generated.FloorPlanObject
import ch.orellbuehler.hauswart.api.generated.FloorPlanOpening
import ch.orellbuehler.hauswart.api.generated.FloorPlanPoint
import ch.orellbuehler.hauswart.api.generated.FloorPlanRoom
import ch.orellbuehler.hauswart.api.generated.FloorPlanWall
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sin

/** A scanned room as it is stored: its shape in a system of its own and where that lies on the plan. */
internal data class LaidRoom(
    val geometry: FloorPlanGeometry,
    val placement: Placement,
)

/** Space between what is on the plan and rooms that nobody can say the place of. */
private const val GAP = 600.0
private const val SAMPLES = 40
private const val SAME_OPENING = 500.0
private const val OPENING_WEIGHT = 0.5
private const val MAX_WALLS = 200
private const val MAX_OPENINGS = 100
private const val MAX_THINGS = 200

/**
 * Turns the recordings into shapes on a plan. [onPlan] is what is on the plan already and [before] the shape a recording takes the
 * place of (its room was scanned before, maybe on another plan), by its index.
 *
 * - The scanner's system starts wherever the phone was pointed, so every group is turned until most of its walls run straight across or
 *   down the plan.
 * - **A room that has a shape keeps its system**, because the places of its devices are in it: of the four ways to lay the new
 *   shape over the old one the best is taken (the floors overlap, doors and windows meet), the middle of both on one point. The
 *   rest of its group goes along, so what was scanned together stays together.
 * - A group none of whose rooms is on the plan goes to the right of the plan: nothing says where it belongs, the person moves it there.
 */
internal fun layOut(
    recordings: List<RoomRecording>,
    onPlan: List<FloorPlanRoom> = emptyList(),
    before: Map<Int, FloorPlanRoom> = emptyMap(),
): List<LaidRoom> {
    val laid = arrayOfNulls<LaidRoom>(recordings.size)
    val replaced = before.values.map { it.id }.toSet()
    val taken = onPlan.filter { it.id !in replaced }.map { boxOf(floorOf(it.geometry).map(placementOf(it)::apply)) }.toMutableList()
    val groups = recordings.indices.groupBy { recordings[it].group }.values

    fun lay(
        members: List<Int>,
        toPlan: Placement,
        straight: Placement,
    ) {
        members.forEach { index ->
            val recording = recordings[index]
            val old = before[index]
            val own = old?.let { overlay(recording, straight, it) } ?: centred(recording, straight)
            // recording -> own system is `own`, recording -> plan is `toPlan`: the shape lies where the second undoes the first
            val placement = toPlan.after(own.inverse())
            laid[index] = LaidRoom(geometryOf(recording, own), placement)
            taken += boxOf(recording.outline.orEmpty().map(toPlan::apply))
        }
    }
    // a shape of another plan keeps its system for the devices in it, but says nothing about where the room lies on this one
    val here = onPlan.map { it.id }.toSet()

    fun isAnchor(index: Int) = before[index]?.let { it.id in here } == true
    val (anchored, loose) = groups.partition { members -> members.any(::isAnchor) }
    anchored.forEach { members ->
        val straight = Placement(0.0, 0.0, turned(-wallAngle(members.map { recordings[it] })))
        val anchor = members.filter(::isAnchor).maxBy { polygonArea(recordings[it].outline.orEmpty()) }
        val old = before.getValue(anchor)
        lay(members, placementOf(old).after(overlay(recordings[anchor], straight, old)), straight)
    }
    loose.forEach { members ->
        val straight = Placement(0.0, 0.0, turned(-wallAngle(members.map { recordings[it] })))
        val box = boxOf(members.flatMap { recordings[it].outline.orEmpty().map(straight::apply) })
        val move =
            if (taken.isEmpty()) {
                Placement(-box.minX, -box.minY, 0.0)
            } else {
                Placement(taken.maxOf { it.maxX } + GAP - box.minX, taken.minOf { it.minY } - box.minY, 0.0)
            }
        lay(members, move.after(straight), straight)
    }
    return laid.map { it!!.whole() }
}

/** Whole millimetres and degrees, as the plan stores them. */
private fun LaidRoom.whole() =
    copy(
        placement =
            Placement(
                placement.x.toMm().toDouble(),
                placement.y.toMm().toDouble(),
                turned(placement.rotation.roundToInt().toDouble()),
            ),
    )

/** How far (-45 to 45 degrees) the walls are turned from straight across or down; the long ones count more. */
internal fun wallAngle(recordings: List<RoomRecording>): Double {
    var x = 0.0
    var y = 0.0
    recordings.flatMap { it.walls }.forEach { wall ->
        val dx = wall.to.x - wall.from.x
        val dy = wall.to.y - wall.from.y
        val length = hypot(dx, dy)
        val angle = atan2(dy, dx) * 4
        x += cos(angle) * length
        y += sin(angle) * length
    }
    if (x == 0.0 && y == 0.0) return 0.0
    return atan2(y, x) / 4 * 180 / PI
}

/** From the recording to a system of its own whose origin is the middle of the room. */
private fun centred(
    recording: RoomRecording,
    straight: Placement,
): Placement {
    val middle = boxOf(recording.outline.orEmpty().map(straight::apply)).middle
    return Placement(-middle.x, -middle.y, 0.0).after(straight)
}

/** From the recording to the system of [old], the way both fit best. */
private fun overlay(
    recording: RoomRecording,
    straight: Placement,
    old: FloorPlanRoom,
): Placement {
    val floor = floorOf(old.geometry)
    val target = boxOf(floor).middle
    val openings = old.geometry.openings
    return listOf(0.0, 90.0, 180.0, 270.0)
        .map { quarter ->
            val turnedRoom = Placement(0.0, 0.0, quarter).after(straight)
            val middle = boxOf(recording.outline.orEmpty().map(turnedRoom::apply)).middle
            Placement(target.x - middle.x, target.y - middle.y, 0.0).after(turnedRoom)
        }.maxBy { way ->
            overlap(recording.outline.orEmpty().map(way::apply), floor) + OPENING_WEIGHT * meeting(recording.openings, way, openings)
        }
}

/** The part of both floors together that both cover, 0 to 1. */
internal fun overlap(
    a: List<PlanPoint>,
    b: List<PlanPoint>,
): Double {
    val box = boxOf(a + b)
    var both = 0
    var any = 0
    for (i in 0 until SAMPLES) {
        for (j in 0 until SAMPLES) {
            val p = PlanPoint(box.minX + box.width * (i + 0.5) / SAMPLES, box.minY + box.height * (j + 0.5) / SAMPLES)
            val inA = contains(a, p)
            val inB = contains(b, p)
            if (inA && inB) both++
            if (inA || inB) any++
        }
    }
    return if (any == 0) 0.0 else both.toDouble() / any
}

/** The part of the doors, windows and openings that find one of their kind where they come to lie, 0 to 1. */
private fun meeting(
    openings: List<RecordedSurface>,
    way: Placement,
    old: List<FloorPlanOpening>,
): Double {
    if (openings.isEmpty() || old.isEmpty()) return 0.0
    val found =
        openings.count { opening ->
            val at = way.apply(PlanPoint((opening.from.x + opening.to.x) / 2, (opening.from.y + opening.to.y) / 2))
            old.any { it.kind == opening.kind && distance(at, PlanPoint((it.x1 + it.x2) / 2.0, (it.y1 + it.y2) / 2.0)) < SAME_OPENING }
        }
    return found.toDouble() / max(openings.size, old.size)
}

private fun geometryOf(
    recording: RoomRecording,
    own: Placement,
): FloorPlanGeometry {
    fun ends(surface: RecordedSurface): List<Long> {
        val a = own.apply(surface.from)
        val b = own.apply(surface.to)
        return listOf(a.x.toMm(), a.y.toMm(), b.x.toMm(), b.y.toMm())
    }
    val height = recording.walls.maxOfOrNull { it.height }
    return FloorPlanGeometry(
        floor =
            recording.outline
                .orEmpty()
                .map(own::apply)
                .map { FloorPlanPoint(it.x.toMm(), it.y.toMm()) },
        walls =
            recording.walls
                .take(MAX_WALLS)
                .map(::ends)
                .map { FloorPlanWall(it[0], it[1], it[2], it[3]) },
        openings =
            recording.openings.take(MAX_OPENINGS).map {
                val e = ends(it)
                FloorPlanOpening(it.kind, e[0], e[1], e[2], e[3])
            },
        objects =
            recording.things.take(MAX_THINGS).map {
                val at = own.apply(it.at)
                FloorPlanObject(
                    kind = it.kind,
                    x = at.x.toMm(),
                    y = at.y.toMm(),
                    width = it.width.toMm(),
                    depth = it.depth.toMm(),
                    rotation = turned((it.turn + own.rotation).roundToInt().toDouble()).toLong(),
                )
            },
        height = height?.toMm(),
    )
}

/** What the scanner takes the room for, or null: by the parts it named, else by what stands in it. */
internal fun roomTypeOf(recording: RoomRecording): String? {
    val named =
        recording.sections
            .mapNotNull { SECTION_TYPES[it.label] }
            .groupingBy { it }
            .eachCount()
            .maxByOrNull { it.value }
            ?.key
    if (named != null) return named
    val kinds = recording.things.map { it.kind }.toSet()
    return THING_TYPES.firstOrNull { (_, things) -> things.any { it in kinds } }?.first
}

internal const val TYPE_KITCHEN = "kitchen"
internal const val TYPE_BATH = "bath"
internal const val TYPE_BEDROOM = "bedroom"
internal const val TYPE_LIVING = "living"
internal const val TYPE_DINING = "dining"
internal const val TYPE_LAUNDRY = "laundry"

private val SECTION_TYPES =
    mapOf(
        "kitchen" to TYPE_KITCHEN,
        "bathroom" to TYPE_BATH,
        "bedroom" to TYPE_BEDROOM,
        "livingRoom" to TYPE_LIVING,
        "diningRoom" to TYPE_DINING,
    )

private val THING_TYPES =
    listOf(
        TYPE_KITCHEN to setOf("refrigerator", "stove", "oven", "dishwasher"),
        TYPE_BATH to setOf("toilet", "bathtub"),
        TYPE_BEDROOM to setOf("bed"),
        TYPE_LIVING to setOf("sofa", "television", "fireplace"),
        TYPE_LAUNDRY to setOf("washer_dryer"),
    )
