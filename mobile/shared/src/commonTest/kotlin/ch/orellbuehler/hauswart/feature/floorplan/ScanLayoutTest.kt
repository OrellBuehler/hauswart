package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.api.generated.FloorPlanOpening
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ScanLayoutTest {
    private fun floorOnPlan(room: LaidRoom) = floorOf(room.geometry).map(room.placement::apply)

    private fun near(
        expected: PlanPoint,
        actual: PlanPoint,
        within: Double = 3.0,
    ) = assertTrue(distance(expected, actual) <= within, "expected $expected, was $actual")

    @Test
    fun roomsScannedInOneGoLieBesideEachOtherAndStraight() {
        // the phone looked somewhere when the scan began: the whole home is turned by 28 degrees
        val scanner = Scanner(turn = 28.0, dx = 3.0, dy = -7.0)
        val laid = layOut(listOf(scanner.room(0.0, 0.0, 4.0, 3.0), scanner.room(4.2, 0.0, 2.5, 3.0)))
        val (kitchen, bath) = laid.map { boxOf(floorOnPlan(it)) }
        near(PlanPoint(0.0, 0.0), PlanPoint(kitchen.minX, kitchen.minY))
        near(PlanPoint(4_000.0, 3_000.0), PlanPoint(kitchen.maxX, kitchen.maxY))
        near(PlanPoint(4_200.0, 0.0), PlanPoint(bath.minX, bath.minY))
        near(PlanPoint(6_700.0, 3_000.0), PlanPoint(bath.maxX, bath.maxY))
        // every room has a system of its own around its middle
        near(PlanPoint(0.0, 0.0), boxOf(floorOf(laid[1].geometry)).middle)
        assertEquals(2_400L, laid[0].geometry.height)
        assertEquals(4, laid[0].geometry.walls.size)
    }

    @Test
    fun theWallsDecideHowFarTheRoomIsTurned() {
        listOf(-40.0, -3.0, 0.0, 12.0, 44.0).forEach { degrees ->
            assertTrue(abs(wallAngle(listOf(Scanner(turn = degrees).room(0.0, 0.0, 4.0, 3.0))) - degrees) < 0.01, "$degrees")
        }
        // 80 degrees are 10 degrees off straight, not a room lying on its side
        assertTrue(abs(wallAngle(listOf(Scanner(turn = 80.0).room(0.0, 0.0, 4.0, 3.0))) + 10) < 0.01)
        assertEquals(0.0, wallAngle(listOf(RoomRecording(0))))
    }

    @Test
    fun groupsThatNothingConnectsGoSideBySide() {
        val laid =
            layOut(
                listOf(
                    Scanner(turn = 10.0).room(0.0, 0.0, 4.0, 3.0, group = 0),
                    Scanner(turn = -20.0, dx = 1.0).room(0.0, 0.0, 2.0, 2.0, group = 1),
                ),
                onPlan = listOf(shape("s1", "r1", "Stube", x = 10_000, y = 5_000)),
            )
        val boxes = laid.map { boxOf(floorOnPlan(it)) }
        near(PlanPoint(12_600.0, 3_500.0), PlanPoint(boxes[0].minX, boxes[0].minY))
        near(PlanPoint(17_200.0, 3_500.0), PlanPoint(boxes[1].minX, boxes[1].minY))
    }

    @Test
    fun aRoomScannedAgainKeepsItsSystemAndPlace() {
        // on the plan the kitchen was turned and moved by hand; its door is on the left half of the lower wall of its system
        val door = listOf(FloorPlanOpening("door", -1_500, 1_500, -600, 1_500))
        val old = shape("s1", "r1", "Küche", x = 9_000, y = 2_000, rotation = 90, geometry = boxGeometry(4_000, 3_000, openings = door))
        // the same room, seen from another corner of the world and a little longer
        listOf(0.0, 95.0, 180.0, 263.0).forEach { turn ->
            val scan =
                Scanner(
                    turn = turn,
                    dx = 2.0,
                    dy = 1.0,
                ).room(0.0, 0.0, 4.1, 3.0, door = 0.55, things = listOf(Triple("refrigerator", 3.7, 0.4)))
            val laid = layOut(listOf(scan), onPlan = listOf(old), before = mapOf(0 to old)).single()
            assertEquals(Placement(9_000.0, 2_000.0, 90.0), laid.placement, "$turn")
            near(PlanPoint(2_050.0, 1_500.0), boxOf(floorOf(laid.geometry)).let { PlanPoint(it.maxX, it.maxY) })
            val opening = laid.geometry.openings.single()
            assertTrue((opening.x1 + opening.x2) / 2 < 0 && opening.y1 > 0, "$turn: the door is where it was: $opening")
            val fridge = laid.geometry.objects.single()
            near(PlanPoint(1_650.0, -1_100.0), PlanPoint(fridge.x.toDouble(), fridge.y.toDouble()))
            assertEquals(0L, fridge.rotation % 90)
        }
    }

    @Test
    fun newRoomsGoAlongWithTheOneThatWasThereBefore() {
        val old = shape("s1", "r1", "Küche", x = 9_000, y = 2_000, geometry = boxGeometry(4_000, 3_000))
        val scanner = Scanner(turn = 50.0)
        val laid =
            layOut(
                listOf(scanner.room(0.0, 0.0, 4.0, 3.0, door = 1.55), scanner.room(0.0, 3.2, 4.0, 2.0)),
                onPlan = listOf(old),
                before = mapOf(0 to old),
            )
        near(PlanPoint(7_000.0, 3_700.0), boxOf(floorOnPlan(laid[1])).let { PlanPoint(it.minX, it.minY) }, within = 10.0)
        near(PlanPoint(11_000.0, 5_700.0), boxOf(floorOnPlan(laid[1])).let { PlanPoint(it.maxX, it.maxY) }, within = 10.0)
    }

    @Test
    fun aRoomFromAnotherPlanKeepsItsSystemButNotItsPlace() {
        val elsewhere = shape("s9", "r1", "Keller", x = 50_000, y = 50_000, rotation = 180, geometry = boxGeometry(4_000, 3_000))
        val scan = Scanner().room(0.0, 0.0, 4.0, 3.0, door = 1.55)
        val laid = layOut(listOf(scan), onPlan = emptyList(), before = mapOf(0 to elsewhere)).single()
        near(PlanPoint(0.0, 0.0), boxOf(floorOnPlan(laid)).let { PlanPoint(it.minX, it.minY) })
        assertTrue(overlap(floorOf(laid.geometry), floorOf(elsewhere.geometry)) > 0.98)
        assertTrue(
            laid.geometry.openings
                .single()
                .y1 > 0,
        )
    }

    @Test
    fun withoutAMeasuredFloorTheWallsEncloseTheRoom() {
        val scan = Scanner(turn = 15.0).room(0.0, 0.0, 4.0, 3.0, measuredFloor = false)
        assertTrue(scan.usable)
        val box = boxOf(floorOnPlan(layOut(listOf(scan)).single()))
        near(PlanPoint(4_000.0, 3_000.0), PlanPoint(box.maxX, box.maxY))
        assertFalse(RoomRecording(0).usable)
        assertFalse(RoomRecording(0).also { it.surface(SCAN_WALL, 0.0, 0.0, 4.0, 0.0, 2.4) }.usable)
    }

    @Test
    fun cornersThatAreNoneAreLeftOut() {
        val corners =
            listOf(0 to 0, 1_000 to 5, 2_000 to 0, 2_000 to 0, 2_000 to 2_000, 0 to 2_000, 0 to 900).map {
                PlanPoint(it.first.toDouble(), it.second.toDouble())
            }
        assertEquals(
            listOf(PlanPoint(0.0, 0.0), PlanPoint(2_000.0, 0.0), PlanPoint(2_000.0, 2_000.0), PlanPoint(0.0, 2_000.0)),
            tidy(corners),
        )
        val round = (0 until 720).map { rotate(PlanPoint(50_000.0, 0.0), it / 2.0) }
        assertTrue(tidy(round).size in 3..200)
    }

    @Test
    fun whatStandsInARoomSaysWhatItIs() {
        fun typeOf(vararg things: String) = roomTypeOf(Scanner().room(0.0, 0.0, 4.0, 3.0, things = things.map { Triple(it, 1.0, 1.0) }))
        assertEquals(TYPE_KITCHEN, typeOf("table", "oven", "washer_dryer"))
        assertEquals(TYPE_BATH, typeOf("sink", "toilet", "washer_dryer"))
        assertEquals(TYPE_LAUNDRY, typeOf("washer_dryer"))
        assertEquals(null, typeOf("table", "chair"))
        assertEquals(
            TYPE_DINING,
            roomTypeOf(Scanner().room(0.0, 0.0, 4.0, 3.0, section = "diningRoom", things = listOf(Triple("sofa", 1.0, 1.0)))),
        )
    }
}
