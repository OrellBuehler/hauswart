package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.api.generated.FloorPlanObject
import ch.orellbuehler.hauswart.api.generated.FloorPlanOpening
import ch.orellbuehler.hauswart.api.generated.FloorPlanRoom
import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun shapeOf(
    room: FloorPlanRoom,
    highlighted: String? = null,
) = shapesOf(listOf(toDraw(room, highlighted))).single()

private fun length(line: PlanLine) = hypot(line.x2 - line.x1, line.y2 - line.y1)

class PlanPictureTest {
    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @Test
    fun aPlacementAndItsInverseUndoEachOther() {
        listOf(0.0, 90.0, 180.0, 270.0, 33.0).forEach { degrees ->
            val placement = Placement(1_200.0, -300.0, degrees)
            val p = PlanPoint(410.0, 77.0)
            listOf(placement.undo(placement.apply(p)), placement.inverse().apply(placement.apply(p))).forEach {
                assertTrue(distance(p, it) < 0.001, "$degrees: $it")
            }
            val both = placement.after(Placement(5.0, 6.0, 90.0))
            assertTrue(distance(both.apply(p), placement.apply(Placement(5.0, 6.0, 90.0).apply(p))) < 0.001)
        }
    }

    @Test
    fun aWallHasAGapWhereADoorIs() {
        val wall = PlanLine(0.0, 0.0, 4_000.0, 0.0)
        assertEquals(listOf(wall), wallPieces(wall, emptyList()))
        assertEquals(
            listOf(PlanLine(0.0, 0.0, 1_000.0, 0.0), PlanLine(1_900.0, 0.0, 4_000.0, 0.0)),
            wallPieces(wall, listOf(PlanLine(1_900.0, 40.0, 1_000.0, 40.0))),
        )
        // at the end of the wall nothing is left on that side, two that overlap are one gap
        assertEquals(
            listOf(PlanLine(2_000.0, 0.0, 4_000.0, 0.0)),
            wallPieces(wall, listOf(PlanLine(-10.0, 0.0, 1_500.0, 0.0), PlanLine(1_200.0, 0.0, 2_000.0, 0.0))),
        )
        // a door of the wall across the room, and one that stands at a right angle, cut nothing
        assertEquals(
            listOf(wall),
            wallPieces(wall, listOf(PlanLine(1_000.0, 3_000.0, 1_900.0, 3_000.0), PlanLine(2_000.0, 0.0, 2_000.0, 900.0))),
        )
    }

    @Test
    fun doorsSwingIntoTheRoomAndAWindowIsTwoLines() {
        val room =
            shape(
                "s1",
                "r1",
                "Küche",
                geometry =
                    boxGeometry(
                        4_000,
                        3_000,
                        openings =
                            listOf(
                                FloorPlanOpening("door", -450, 1_500, 450, 1_500),
                                FloorPlanOpening("window", -600, -1_500, 600, -1_500),
                                FloorPlanOpening("opening", 2_000, -400, 2_000, 400),
                            ),
                    ),
            )
        val picture = shapeOf(room)
        assertEquals("Küche", picture.name)
        assertEquals("12 m²", picture.area)
        // three of the four walls are cut in two
        assertEquals(7, picture.walls.size)
        // the leaf of the door and the four lines of the window; the opening is only a gap
        assertEquals(5, picture.fine.size)
        val leaf = picture.fine.single { abs(length(it) - 900) < 1 }
        assertTrue(leaf.y2 < leaf.y1, "the door opens into the room: $leaf")
        assertEquals(1, picture.outlines.size)
        assertTrue(
            picture.outlines
                .single()
                .points
                .all { contains(picture.floor.points, PlanPoint(it.x, it.y - 1)) },
        )
    }

    @Test
    fun aWideDoorHasTwoLeaves() {
        val geometry = boxGeometry(4_000, 3_000, openings = listOf(FloorPlanOpening("door", -900, 1_500, 900, 1_500)))
        val picture = shapeOf(shape("s1", "r1", "Stube", geometry = geometry))
        assertEquals(listOf(900, 900), picture.fine.map { length(it).toMm().toInt() })
        assertEquals(2, picture.outlines.size)
    }

    @Test
    fun aDoorBetweenTwoRoomsIsDrawnOnceAndCutsBothWalls() {
        val door = FloorPlanOpening("door", 2_000, -450, 2_000, 450)
        val kitchen = shape("s1", "r1", "Küche", geometry = boxGeometry(4_000, 3_000, openings = listOf(door)))
        // the hall is the smaller one; its scan saw the same door from the other side of the wall, and a window
        val seen = listOf(FloorPlanOpening("door", -1_000, -440, -1_000, 460), FloorPlanOpening("window", 1_000, -400, 1_000, 400))
        val hall = shape("s2", "r2", "Gang", x = 3_100, geometry = boxGeometry(2_000, 3_000, openings = seen))
        val (large, small) = shapesOf(listOf(kitchen, hall).map { toDraw(it) })
        assertEquals(listOf("s1", "s2"), listOf(large.id, small.id))
        assertEquals(0, large.outlines.size)
        assertEquals(1, small.outlines.size)
        assertEquals(5, large.walls.size)
        assertEquals(6, small.walls.size)

        // a hall whose own scan missed the door has the gap all the same
        val blind = hall.copy(geometry = boxGeometry(2_000, 3_000, openings = emptyList()))
        val (first, second) = shapesOf(listOf(kitchen, blind).map { toDraw(it) })
        assertEquals(1, first.outlines.size)
        assertEquals(5, second.walls.size)
        // its window is no gap in the wall of another room
        val beside = kitchen.copy(id = "s3", x = 6_200, geometry = boxGeometry(4_000, 3_000, openings = emptyList()))
        assertEquals(4, shapesOf(listOf(hall, beside).map { toDraw(it) }).last().walls.size)
    }

    @Test
    fun aSmallRoomLiesOnTopOfALargeOne() {
        val bath = shape("s1", "r1", "Bad", geometry = boxGeometry(1_000, 1_000))
        val picture = assertNotNull(pictureOf(listOf(bath, shape("s2", "r2", "Stube")).map { toDraw(it) }))
        assertEquals(listOf("s1", "s2"), picture.shapes.map { it.id })
        assertEquals(listOf("s2", "s1"), picture.painted.map { it.id })
        assertEquals("s1", picture.shapeAt(0.0, 0.0)?.id)
        assertEquals("s2", picture.shapeAt(1_500.0, 0.0)?.id)
    }

    @Test
    fun aTurnedRoomCarriesItsFurnitureAndDevicesAlong() {
        val fridge = FloorPlanObject("refrigerator", 1_700, -1_200, 600, 650, 0)
        val room =
            shape(
                "s1",
                "r1",
                "Küche",
                x = 5_000,
                y = 1_000,
                rotation = 90,
                geometry = boxGeometry(4_000, 3_000, objects = listOf(fridge), openings = emptyList()),
                assets = listOf(place("b", "Kühlschrank", 1_700, -1_200), place("a", "Backofen", 0, 0)),
            )
        val picture = shapeOf(room, highlighted = "b")
        assertEquals(PlanBox(3_500.0, -1_000.0, 6_500.0, 3_000.0), boxOf(picture.floor.points))
        assertEquals(listOf("Backofen", "Kühlschrank"), picture.markers.map { it.name })
        assertEquals(listOf(1, 2), picture.markers.map { it.number })
        val marker = picture.markers.last()
        assertEquals(6_200.0 to 2_700.0, marker.x to marker.y)
        assertTrue(marker.highlighted)
        val outline = boxOf(picture.outlines.single().points)
        assertEquals(PlanPoint(6_200.0, 2_700.0), outline.middle)
        assertEquals(650.0 to 600.0, outline.width to outline.height)
    }

    @Test
    fun aNameStandsInsideAnLShapedRoom() {
        val corners =
            listOf(
                PlanPoint(0.0, 0.0),
                PlanPoint(6_000.0, 0.0),
                PlanPoint(6_000.0, 2_000.0),
                PlanPoint(2_000.0, 2_000.0),
                PlanPoint(2_000.0, 6_000.0),
                PlanPoint(0.0, 6_000.0),
            )
        val label = labelPoint(corners)
        assertTrue(contains(corners, label))
        assertTrue(freeWidth(corners, label) >= 1_500, "${freeWidth(corners, label)}")
        assertEquals(PlanPoint(2_000.0, 3_000.0), onFloor(corners, PlanPoint(2_900.0, 3_000.0)))
        assertEquals(PlanPoint(500.0, 500.0), onFloor(corners, PlanPoint(500.0, 500.0)))
    }

    @Test
    fun aPictureFitsItsViewAndATapComesBackToThePlan() {
        val picture = assertNotNull(pictureOf(listOf(toDraw(shape("s1", "r1", "A")), toDraw(shape("s2", "r2", "B", x = 4_200)))))
        val fit = fitPlan(picture, width = 360.0, height = 400.0, padding = 16.0)
        assertTrue(abs(fit.x(picture.minX) - 16) < 0.01)
        assertTrue(abs(fit.x(picture.minX + picture.width) - 344) < 0.01)
        assertTrue(abs(fit.y(picture.minY + picture.height / 2) - 200) < 0.01)
        assertEquals("s2", picture.shapeAt(fit.planX(fit.x(4_200.0)), fit.planY(fit.y(100.0)))?.id)
        assertNull(picture.shapeAt(2_100.0, 0.0))
        assertNull(pictureOf(emptyList()))
    }

    @Test
    fun aDragTakesTheChosenRoomAlsoFromBelowAnother() {
        val picture = assertNotNull(pictureOf(listOf(toDraw(shape("s1", "r1", "A")), toDraw(shape("s2", "r2", "B", x = 500)))))
        assertEquals("s2", picture.shapeToDrag(0.0, 0.0, selectedId = null)?.id)
        assertEquals("s1", picture.shapeToDrag(0.0, 0.0, selectedId = "s1")?.id)
        assertEquals("s2", picture.shapeToDrag(2_300.0, 0.0, selectedId = "s1")?.id)
        assertNull(picture.shapeToDrag(9_000.0, 0.0, selectedId = "s1"))
    }

    @Test
    fun aQuarterTurnKeepsTheMiddleWhereItIs() {
        val lopsided = boxGeometry(4_000, 3_000).let { g -> g.copy(floor = g.floor.map { it.copy(x = it.x + 700, y = it.y - 200) }) }
        var room = shape("s1", "r1", "A", x = 1_000, y = 2_000, rotation = 90, geometry = lopsided)
        val before = boxOf(shapeOf(room).floor.points).middle
        repeat(4) {
            val next = quarterTurn(room)
            room = room.copy(x = next.x.toMm(), y = next.y.toMm(), rotation = next.rotation.toLong())
            assertTrue(distance(before, boxOf(shapeOf(room).floor.points).middle) < 1)
        }
        assertEquals(listOf(1_000L, 2_000L, 90L), listOf(room.x, room.y, room.rotation))
    }
}
