package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.feature.inventory.RoomsStore
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.page
import ch.orellbuehler.hauswart.feature.inventory.roomJson
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.offline.ReplicaWorld
import ch.orellbuehler.hauswart.testing.Recorded
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

internal val PLAN_FEATURES = SYNC_FEATURES + "floorPlans"

class FloorPlanStoreTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    private val kitchen = shape("s1", "r1", "Küche", assets = listOf(place("a1", "Backofen", 1_500, -1_000)))
    private val bath = shape("s2", "r2", "Bad", x = 4_200, geometry = boxGeometry(2_000, 3_000))

    @BeforeTest
    fun setUp() {
        I18n.locale = "de"
        server.household(features = PLAN_FEATURES)
        server.on("GET", "/api/v1/rooms", page(roomJson("r1", "Küche"), roomJson("r2", "Bad", 1), roomJson("r3", "Keller", 2)))
        server.on("GET", "/api/v1/tasks", page())
        server.on(
            "GET",
            "/api/v1/assets",
            page(
                assetJson("a1", "Backofen", roomId = "r1", manufacturer = "Musterwerk"),
                assetJson("a2", "Kühlschrank", roomId = "r1"),
                assetJson("a3", "Basilikum", kind = "plant", roomId = "r1"),
                assetJson("a4", "Auto", kind = "vehicle", roomId = "r1", plate = "ZH 000000"),
            ),
        )
        plans(plan("p1", "Wohnung", kitchen, bath))
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun plans(vararg plans: ch.orellbuehler.hauswart.api.generated.FloorPlan) =
        server.on("GET", "/api/v1/floor-plans", page(*plans.map { it.json() }.toTypedArray()))

    private fun store(
        shapeId: String? = null,
        roomId: String? = null,
        assetId: String? = null,
    ) = FloorPlanStore(app, shapeId, roomId, assetId)

    @Test
    fun theWholePlanThenARoomWithItsDevices() =
        runTest {
            val store = store()
            val whole = store.await { !it.loading }
            assertEquals("Wohnung", whole.planName)
            assertEquals("2 Räume · 18 m²", whole.summary)
            assertEquals(listOf("Küche", "Bad"), whole.picture?.shapes?.map { it.name })
            assertNull(whole.room)
            assertFalse(whole.empty)

            store.tap(4_200.0, 0.0)
            assertEquals("Bad", store.value.room?.name)
            store.closeRoom()
            store.tap(9_000.0, 0.0)
            assertNull(store.value.room, "a tap beside the rooms opens nothing")

            store.openRoom("s1")
            val room = assertNotNull(store.value.room)
            assertEquals("12 m² · 4 × 3 m", room.facts)
            assertEquals(listOf("Backofen" to "Musterwerk"), room.placed.map { it.name to it.detail })
            assertEquals(listOf("Basilikum", "Kühlschrank"), room.unplaced.map { it.name }, "a vehicle has no place in the flat")
            assertEquals(
                1,
                store.value.picture
                    ?.shapes
                    ?.size,
            )
            store.close()
        }

    @Test
    fun itOpensWhereADeviceStandsOrTheRoomIs() =
        runTest {
            val device = store(assetId = "a1")
            val shown = device.await { !it.loading }
            assertEquals("s1", shown.room?.id)
            assertTrue(
                shown.picture!!
                    .shapes
                    .single()
                    .markers
                    .single()
                    .highlighted,
            )
            device.close()

            val room = store(roomId = "r2")
            assertEquals("s2", room.await { !it.loading }.room?.id)
            room.close()

            val gone = store(shapeId = "s9")
            assertNull(gone.await { !it.loading }.room)
            gone.close()
        }

    @Test
    fun aDeviceIsPlacedWithATap() =
        runTest {
            server.on(
                "PUT",
                "/api/v1/assets/a2/floor-plan-place",
                """{"assetId":"a2","name":"Kühlschrank","kind":"device","category":null,"x":0,"y":0}""",
            )
            // the bath lies turned on the plan: a tap becomes a point of the shape's own system
            val turned = shape("s1", "r1", "Küche", x = 1_000, y = 1_000, rotation = 90, assets = kitchen.assets)
            plans(plan("p1", "Wohnung", turned))
            val store = store(shapeId = "s1")
            store.await { !it.loading }
            store.startPlacing("a2")
            assertEquals("Tippe auf die Stelle, an der «Kühlschrank» steht.", store.value.placingText)
            plans(plan("p1", "Wohnung", turned.copy(assets = turned.assets + place("a2", "Kühlschrank", 1_800, 500))))
            store.tap(500.0, 2_800.0)
            val sent = server.awaitRequest("PUT", "/api/v1/assets/a2/floor-plan-place")
            assertEquals(listOf("s1", "1800", "500"), listOf("planRoomId", "x", "y").map { sent.json[it]?.jsonPrimitive?.content })
            val done = store.await { !it.busy && it.room?.placed?.size == 2 }
            assertNull(done.placingId)
            assertNotNull(done.notice)
            store.close()
        }

    @Test
    fun aTapBesideTheFloorLandsAtItsEdge() =
        runTest {
            server.on(
                "PUT",
                "/api/v1/assets/a2/floor-plan-place",
                """{"assetId":"a2","name":"Kühlschrank","kind":"device","category":null,"x":0,"y":0}""",
            )
            val store = store(shapeId = "s1")
            store.await { !it.loading }
            store.startPlacing("a2")
            store.tap(2_600.0, 400.0)
            val sent = server.awaitRequest("PUT", "/api/v1/assets/a2/floor-plan-place")
            assertEquals("2000" to "400", sent.json["x"]?.jsonPrimitive?.content to sent.json["y"]?.jsonPrimitive?.content)
            store.close()
        }

    @Test
    fun aFailedPlaceSaysSoAndKeepsAsking() =
        runTest {
            server.onError("PUT", "/api/v1/assets/a2/floor-plan-place", HttpStatusCode.InternalServerError, "internal")
            val store = store(shapeId = "s1")
            store.await { !it.loading }
            store.startPlacing("a2")
            store.tap(0.0, 0.0)
            val failed = store.await { it.actionError != null }
            assertFalse(failed.busy)
            assertEquals("a2", failed.placingId)
            store.cancelPlacing()
            assertNull(store.value.placingText)
            store.close()
        }

    @Test
    fun aRoomIsMovedAndTurnedWhileArranging() =
        runTest {
            server.on("PATCH", "/api/v1/floor-plans/p1/rooms/s2", bath.json())
            val store = store()
            store.await { !it.loading }
            store.startArranging()
            store.tap(4_200.0, 0.0)
            assertEquals("Bad", store.value.selectedName)
            assertNull(store.value.room, "a tap chooses the room instead of opening it")
            plans(plan("p1", "Wohnung", kitchen, bath.copy(x = 4_300, y = 500, rotation = 90)))
            store.moveSelected(100.0, 500.0)
            // the room is where it was dropped before the server answered
            assertEquals(
                4_300.0,
                boxOf(
                    store.value.picture!!
                        .shapes[1]
                        .floor.points,
                ).middle.x,
            )
            store.turnSelected()
            val turn =
                server.awaitRequest(
                    "PATCH",
                    "/api/v1/floor-plans/p1/rooms/s2",
                ) { it.json["rotation"]?.jsonPrimitive?.content == "90" }
            assertEquals("4300" to "500", turn.json["x"]?.jsonPrimitive?.content to turn.json["y"]?.jsonPrimitive?.content)
            assertNull(turn.json["roomId"], "the room it stands for is not touched")
            val moves = server.requestsTo("PATCH", "/api/v1/floor-plans/p1/rooms/s2")
            assertEquals(listOf("0", "90"), moves.map { it.json["rotation"]?.jsonPrimitive?.content })
            store.stopArranging()
            assertNull(store.value.selectedId)
            store.close()
        }

    @Test
    fun aMoveIsSentAlthoughTheScreenIsLeft() =
        runTest {
            server.on("PATCH", "/api/v1/floor-plans/p1/rooms/s2", bath.json())
            val store = store()
            store.await { !it.loading }
            store.startArranging()
            store.select("s2")
            store.turnSelected()
            store.turnSelected()
            store.close()
            server.awaitRequest("PATCH", "/api/v1/floor-plans/p1/rooms/s2") { it.json["rotation"]?.jsonPrimitive?.content == "180" }
        }

    @Test
    fun thePictureHoldsStillWhileARoomIsMoved() =
        runTest {
            server.on("PATCH", "/api/v1/floor-plans/p1/rooms/s2", bath.json())
            val store = store()
            val whole = assertNotNull(store.await { !it.loading }.picture).box
            store.startArranging()

            fun shown() = assertNotNull(store.value.picture).box
            val before = shown()
            assertTrue(before.minX < whole.minX && before.maxY > whole.maxY, "there is space around the plan")
            store.select("s2")
            store.moveSelected(-300.0, 0.0)
            assertEquals(before, shown())
            store.moveSelected(9_000.0, 0.0)
            assertEquals(before.copy(maxX = 4_200.0 - 300 + 9_000 + 1_000), shown())
            store.stopArranging()
            assertTrue(shown().minX > before.minX)
            store.close()
        }

    @Test
    fun aDeviceIsPlacedAndMovedWithoutATap() =
        runTest {
            server.on(
                "PUT",
                "/api/v1/assets/a2/floor-plan-place",
                """{"assetId":"a2","name":"Kühlschrank","kind":"device","category":null,"x":0,"y":0}""",
            )
            server.on(
                "PUT",
                "/api/v1/assets/a1/floor-plan-place",
                """{"assetId":"a1","name":"Backofen","kind":"device","category":null,"x":0,"y":0}""",
            )
            plans(plan("p1", "Wohnung", kitchen.copy(rotation = 90), bath))
            val store = store(shapeId = "s1")
            store.await { !it.loading }

            fun point(request: Recorded) = listOf("x", "y").map { request.json[it]?.jsonPrimitive?.content }
            store.placeInMiddle("a2")
            assertEquals(listOf<String?>("0", "0"), point(server.awaitRequest("PUT", "/api/v1/assets/a2/floor-plan-place")))
            store.await { !it.busy }
            val down = planSteps().last()
            store.stepDevice("a1", down.dx, down.dy)
            // down on the plan is along the x of a room that is turned by 90 degrees
            assertEquals(listOf<String?>("1700", "-1000"), point(server.awaitRequest("PUT", "/api/v1/assets/a1/floor-plan-place")))
            store.close()
        }

    @Test
    fun aMoveThatFailsGoesBack() =
        runTest {
            server.onError("PATCH", "/api/v1/floor-plans/p1/rooms/s2", HttpStatusCode.InternalServerError, "internal")
            val store = store()
            store.await { !it.loading }
            store.startArranging()
            store.select("s2")
            store.moveSelected(5_000.0, 0.0)
            store.await { it.actionError != null }
            store.await {
                boxOf(
                    it.picture!!
                        .shapes[1]
                        .floor.points,
                ).middle.x == 4_200.0
            }
            assertTrue(store.value.arranging)
            store.close()
        }

    @Test
    fun aShapeIsGivenARoomAndLosesIt() =
        runTest {
            server.on("PATCH", "/api/v1/floor-plans/p1/rooms/s2", bath.json())
            val store = store()
            val choices = store.await { !it.loading }.roomChoices
            assertEquals(listOf("Küche" to true, "Bad" to true, "Keller" to false), choices.map { it.name to it.taken })
            store.startArranging()
            store.select("s2")
            assertEquals(listOf(true, false, false), store.value.roomChoices.map { it.taken })
            assertEquals(listOf(false, true, false), store.value.roomChoices.map { it.chosen })
            store.assignRoom("s2", "r2")
            assertFalse(store.value.busy, "it stands for that room already")
            store.assignRoom("s2", "r3")
            server.awaitRequest("PATCH", "/api/v1/floor-plans/p1/rooms/s2") { it.json["roomId"]?.jsonPrimitive?.content == "r3" }
            store.await { !it.busy }
            store.assignRoom("s2", "")
            val none = server.awaitRequest("PATCH", "/api/v1/floor-plans/p1/rooms/s2") { it.json["roomId"] == JsonNull }
            assertNull(none.json["x"])
            store.close()
        }

    @Test
    fun aRoomIsTakenOffAndThePlanDeleted() =
        runTest {
            server.on("DELETE", "/api/v1/floor-plans/p1/rooms/s1", "", HttpStatusCode.NoContent)
            server.on("DELETE", "/api/v1/floor-plans/p1", "", HttpStatusCode.NoContent)
            val store = store(shapeId = "s1")
            store.await { !it.loading }
            plans(plan("p1", "Wohnung", bath))
            store.removeRoom("s1")
            assertEquals(
                listOf("Bad"),
                store
                    .await {
                        it.picture?.shapes?.map { s ->
                            s.id
                        } == listOf("s2")
                    }.picture
                    ?.shapes
                    ?.map { it.name },
            )
            plans()
            store.deletePlan()
            val empty = store.await { it.empty }
            assertEquals("«Wohnung» gelöscht.", empty.notice)
            assertNull(empty.picture)
            store.close()
        }

    @Test
    fun severalPlansAndAnotherName() =
        runTest {
            plans(plan("p1", "Wohnung", kitchen), plan("p2", "Keller", shape("s7", null, null)))
            server.on("PATCH", "/api/v1/floor-plans/p2", plan("p2", "Untergeschoss").json())
            val store = store()
            assertEquals(listOf("Wohnung", "Keller"), store.await { !it.loading }.plans.map { it.label })
            store.choosePlan("p2")
            assertEquals(
                listOf("Ohne Raum"),
                store.value.picture
                    ?.shapes
                    ?.map { it.name },
            )
            store.rename(" Untergeschoss ")
            assertEquals(
                "Untergeschoss",
                server
                    .awaitRequest("PATCH", "/api/v1/floor-plans/p2")
                    .json["name"]
                    ?.jsonPrimitive
                    ?.content,
            )
            store.await { !it.busy }
            assertEquals("p2", store.value.planId)
            store.close()
        }

    @Test
    fun anOlderServerIsNotAskedForPlans() =
        runTest {
            server.household(features = SYNC_FEATURES)
            val store = store()
            val state = store.await { !it.loading }
            assertTrue(state.unsupported)
            assertFalse(state.empty)
            val rooms = RoomsStore(app)
            assertFalse(rooms.await { !it.loading }.showFloorPlan)
            assertTrue(server.requestsTo("GET", "/api/v1/floor-plans").isEmpty())
            store.close()
            rooms.close()
        }

    @Test
    fun theCardOfARoomAndOfADevice() =
        runTest {
            val room = FloorPlanSpotStore(app, roomId = "r2", assetId = null)
            assertEquals(
                "s2",
                room
                    .await { it.shapeId != null }
                    .picture
                    ?.shapes
                    ?.single()
                    ?.id,
            )
            room.close()
            val device = FloorPlanSpotStore(app, roomId = null, assetId = "a1")
            assertTrue(
                device
                    .await { it.shapeId == "s1" }
                    .picture!!
                    .shapes
                    .single()
                    .markers
                    .single()
                    .highlighted,
            )
            // it leaves the card when it leaves the plan
            plans(plan("p1", "Wohnung", kitchen.copy(assets = emptyList())))
            app.changed("floorPlans")
            assertNull(device.await { it.shapeId == null }.picture)
            device.close()
            val rooms = RoomsStore(app)
            assertTrue(rooms.await { !it.loading }.showFloorPlan)
            rooms.close()
        }

    @Test
    fun theCopyOnTheDeviceHoldsThePlans() =
        runTest {
            val world = ReplicaWorld(server)
            world.extend = {
                it.household(features = PLAN_FEATURES)
                plans(plan("p1", "Wohnung", kitchen, bath))
            }
            world.publish()
            app.replica.syncAndAwait(300)
            assertEquals(1, server.requestsTo("GET", "/api/v1/floor-plans").size)
            world.move("tasks")
            app.replica.syncAndAwait(300)
            assertEquals(1, server.requestsTo("GET", "/api/v1/floor-plans").size, "only its own topic fetches it again")
            server.offline = true
            val store = store()
            val state = store.await { !it.loading }
            assertNotNull(state.offlineText)
            assertEquals(2, state.picture?.shapes?.size)
            store.close()
        }
}
