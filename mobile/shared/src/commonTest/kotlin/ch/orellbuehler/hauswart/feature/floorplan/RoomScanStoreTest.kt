package ch.orellbuehler.hauswart.feature.floorplan

import ch.orellbuehler.hauswart.api.generated.FloorPlan
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.page
import ch.orellbuehler.hauswart.feature.inventory.roomJson
import ch.orellbuehler.hauswart.feature.outbox.PendingStore
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.offline.sendUntil
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val SCAN = "/api/v1/floor-plans/scan"

class RoomScanStoreTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val scanner = Scanner(turn = 20.0)

    private fun kitchen(group: Int = 0) =
        scanner.room(
            0.0,
            0.0,
            4.0,
            3.0,
            group = group,
            section = "kitchen",
            things =
                listOf(
                    Triple("refrigerator", 3.7, 0.3),
                    Triple("dishwasher", 2.0, 0.3),
                    Triple("table", 1.0, 2.0),
                    Triple("sink", 1.4, 0.3),
                ),
        )

    private fun bath() =
        scanner.room(
            4.2,
            0.0,
            2.0,
            3.0,
            section = "bathroom",
            things = listOf(Triple("toilet", 5.0, 0.4), Triple("washer_dryer", 6.0, 2.6)),
        )

    @BeforeTest
    fun setUp() {
        I18n.locale = "de"
        server.household(features = PLAN_FEATURES)
        server.on("GET", "/api/v1/rooms", page(roomJson("r1", "Küche"), roomJson("r3", "Keller", 2)))
        server.on(
            "GET",
            "/api/v1/assets",
            page(
                assetJson("a1", "Kühlschrank", roomId = "r1", roomName = "Küche"),
                assetJson("a2", "Tumbler", roomId = "r3", roomName = "Keller"),
                assetJson("a3", "Drucker"),
            ),
        )
        plans()
        server.on("POST", SCAN, plan("p1", "Wohnung").json(), HttpStatusCode.Created)
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun plans(vararg plans: FloorPlan) = server.on("GET", "/api/v1/floor-plans", page(*plans.map { it.json() }.toTypedArray()))

    private fun JsonObject.text(name: String) = this[name]?.jsonPrimitive?.content

    @Test
    fun aScanIsRecognisedCheckedAndStoredInOneRequest() =
        runTest {
            val store = RoomScanStore(app, roomId = null, startPlan = null)
            store.await { !it.loading }
            assertTrue(store.addRoom(kitchen()))
            assertTrue(store.addRoom(bath()))
            val (first, second) = store.value.rooms
            assertEquals("r1", first.choice, "the kitchen is the kitchen of the household")
            assertEquals("12 m² · 4 × 3 m", first.facts)
            assertEquals(listOf("Kühlschrank", "Geschirrspüler", "Waschbecken"), first.devices.map { it.label }, "a table is no device")
            assertEquals(listOf("a1", SCAN_CHOICE_NONE, SCAN_CHOICE_NONE), first.devices.map { it.choice })
            assertEquals(SCAN_CHOICE_NEW to "Bad", second.choice to second.newName, "the household has no bathroom yet")
            assertEquals(SCAN_CHOICE_NONE, second.devices[1].choice, "the dryer in the cellar is another one")
            assertFalse(second.options.any { it.value == "r1" }, "a room is scanned once")
            assertEquals(3, store.value.missing, "the basin is only made when asked for")
            assertEquals(
                2,
                store.value.preview
                    ?.shapes
                    ?.size,
            )
            assertEquals("Wohnung", store.value.planName)

            store.createMissing()
            assertEquals(0, store.value.missing)
            store.nameDevice(second.id, 1, " Waschturm ")
            store.save()
            assertEquals("p1", store.await { it.savedPlanId != null }.savedPlanId)

            val sent = server.requestsTo("POST", SCAN).single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals("Wohnung", sent.json.text("name"))
            assertNull(sent.json["planId"])
            val rooms =
                sent.json
                    .getValue("rooms")
                    .jsonArray
                    .map { it.jsonObject }
            assertEquals("r1", rooms[0].text("roomId"))
            assertNull(rooms[0]["newRoom"])
            assertEquals("Bad" to "bath", rooms[1].getValue("newRoom").jsonObject.let { it.text("name") to it.text("icon") })
            val devices = rooms.map { r -> r.getValue("assets").jsonArray.map { it.jsonObject } }
            assertEquals(listOf("a1", null), devices[0].map { it.text("assetId") })
            assertEquals("1700" to "-1200", devices[0][0].text("x") to devices[0][0].text("y"))
            assertEquals("Geschirrspüler", devices[0][1].getValue("newAsset").jsonObject.text("name"))
            assertEquals(listOf("WC", "Waschturm"), devices[1].map { it.getValue("newAsset").jsonObject.text("name") })
            assertEquals(listOf("2000" to "1500", "5200" to "1500"), rooms.map { it.text("x")!! to it.text("y")!! })
            store.close()
        }

    @Test
    fun aRoomScannedAgainKeepsItsShapeAndDevices() =
        runTest {
            val old = shape("s1", "r1", "Küche", x = 7_000, y = 7_000, assets = listOf(place("a1", "Kühlschrank", 1_700, -1_200)))
            plans(plan("p1", "Wohnung", old), plan("p2", "Keller"))
            val store = RoomScanStore(app, roomId = "r1", startPlan = null)
            assertEquals("p1", store.await { !it.loading }.planChoice, "the plan the room is on")
            store.addRoom(kitchen())
            val room = store.value.rooms.single()
            assertTrue(room.replaces)
            assertEquals(
                1,
                store.value.preview
                    ?.shapes
                    ?.size,
            )
            store.save()
            store.await { it.savedPlanId != null }
            val sent = server.requestsTo("POST", SCAN).single().json
            assertEquals("p1", sent.text("planId"))
            assertNull(sent["name"])
            val stored =
                sent
                    .getValue("rooms")
                    .jsonArray
                    .single()
                    .jsonObject
            assertEquals(listOf("7000", "7000", "0"), listOf("x", "y", "rotation").map { stored.text(it) })
            store.close()
        }

    @Test
    fun theRoomTheScanWasStartedFromIsTheFirstOne() =
        runTest {
            val store = RoomScanStore(app, roomId = "r3", startPlan = null)
            // the first room may be finished before the household is read
            store.addRoom(kitchen())
            store.addRoom(kitchen(group = 1))
            val rooms = store.await { !it.loading }.rooms
            assertEquals(listOf("r3", "r1"), rooms.map { it.choice })
            assertEquals(listOf(SCAN_CHOICE_NONE, "a1"), rooms.map { it.devices.first().choice }, "a device goes with its room")
            store.close()
        }

    @Test
    fun whatThePersonChoseStays() =
        runTest {
            val store = RoomScanStore(app, roomId = null, startPlan = null)
            store.await { !it.loading }
            store.addRoom(kitchen())
            val id =
                store.value.rooms
                    .single()
                    .id
            val fridge =
                store.value.rooms
                    .single()
                    .devices
                    .first()
            store.chooseDevice(id, fridge.index, SCAN_CHOICE_NONE)
            store.chooseDevice(
                id,
                store.value.rooms
                    .single()
                    .devices[1]
                    .index,
                "a3",
            )
            store.chooseRoom(id, SCAN_CHOICE_NONE)
            store.addRoom(bath())
            val room = store.value.rooms.first()
            assertEquals(SCAN_CHOICE_NONE, room.choice)
            assertEquals(listOf(SCAN_CHOICE_NONE, "a3", SCAN_CHOICE_NONE), room.devices.map { it.choice })
            assertFalse(
                store.value.rooms[1]
                    .devices
                    .any { d -> d.options.any { it.value == "a3" } },
                "a device stands in one place",
            )
            assertEquals(2, store.value.missing, "the fridge was left out on purpose")
            store.removeRoom(id)
            assertEquals(1, store.value.rooms.size)
            store.close()
        }

    @Test
    fun namesThatAreMissingAreAskedFor() =
        runTest {
            val store = RoomScanStore(app, roomId = null, startPlan = null)
            store.await { !it.loading }
            store.addRoom(scanner.room(0.0, 0.0, 3.0, 3.0))
            val room = store.value.rooms.single()
            assertEquals(SCAN_CHOICE_NEW to "", room.choice to room.newName)
            assertNull(room.nameError)
            store.namePlan(" ")
            store.save()
            assertNotNull(
                store.value.rooms
                    .single()
                    .nameError,
            )
            assertNotNull(store.value.planNameError)
            assertFalse(store.value.saving)
            store.nameRoom(room.id, "Büro")
            store.namePlan("Obergeschoss")
            assertNull(
                store.value.rooms
                    .single()
                    .nameError,
            )
            assertEquals(
                "Büro",
                store.value.preview
                    ?.shapes
                    ?.single()
                    ?.name,
            )
            store.save()
            store.await { it.savedPlanId != null }
            store.close()
        }

    @Test
    fun aScanWithoutTheServerWaitsAndGoesOnce() =
        runTest {
            app.household.get()
            val store = RoomScanStore(app, roomId = null, startPlan = null)
            store.await { !it.loading }
            store.addRoom(kitchen())
            server.offline = true
            store.save()
            assertTrue(store.await { it.queued }.queued)
            val pending = PendingStore(app)
            assertTrue(
                pending
                    .await { it.rows.isNotEmpty() }
                    .rows
                    .single()
                    .title
                    .contains("Küche"),
            )
            pending.close()
            val plan = FloorPlanStore(app, null, null, null)
            assertNotNull(plan.await { it.waitingText != null })
            server.offline = false
            app.outbox.sendUntil { it.items.isEmpty() }
            assertNull(plan.await { it.waitingText == null }.waitingText)
            assertEquals(1, server.requestsTo("POST", SCAN).size)
            plan.close()
            store.close()
        }

    @Test
    fun aRefusedScanCanBeCorrected() =
        runTest {
            server.onError("POST", SCAN, HttpStatusCode.BadRequest, "invalid_request")
            val store = RoomScanStore(app, roomId = null, startPlan = null)
            store.await { !it.loading }
            store.addRoom(kitchen())
            store.save()
            store.await { it.saveError != null && !it.saving }
            server.on("POST", SCAN, plan("p1", "Wohnung").json(), HttpStatusCode.Created)
            store.namePlan("Parterre")
            store.save()
            store.await { it.savedPlanId != null }
            val keys = server.requestsTo("POST", SCAN).map { it.headers["idempotency-key"] }
            assertEquals(2, keys.size)
            assertNotEquals(keys[0], keys[1], "another request is not the same one")
            store.close()
        }

    @Test
    fun aRoomThatWasNotSeenIsNotAdded() =
        runTest {
            server.household(features = SYNC_FEATURES)
            val store = RoomScanStore(app, roomId = null, startPlan = null)
            assertTrue(store.await { !it.loading }.unsupported)
            assertFalse(store.addRoom(RoomRecording(0)))
            assertTrue(store.value.rooms.isEmpty())
            store.close()
        }
}
