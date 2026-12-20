package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.feature.vehicles.assetNameOf
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.offline.collectTopics
import ch.orellbuehler.hauswart.offline.sendUntil
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Service entries, notes, new devices and new rooms: through the outbox, kept offline, sent once, called directly on an older server. */
class InventoryOutboxTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val outbox = app.outbox

    @AfterTest
    fun tearDown() = server.close()

    private fun setup(features: List<String>? = SYNC_FEATURES) {
        server.household(features = features)
        server.on("GET", "/api/v1/rooms", page(roomJson("r1", "Kitchen")))
        server.on("GET", "/api/v1/assets", page(assetJson("a1", "Boiler")))
        server.on("GET", "/api/v1/assets/a1", assetJson("a1", "Boiler"))
        server.on("GET", "/api/v1/assets/a1/notes", page())
        server.on("GET", "/api/v1/assets/a1/service-log", page())
        server.on("GET", "/api/v1/contacts", page())
    }

    private fun serviceJsonOf(title: String) = serviceJson("s9", title)

    @Test
    fun aServiceEntryGoesThroughTheOutboxPinnedToTheDateOfTheForm() =
        runTest {
            setup()
            server.on("POST", "/api/v1/assets/a1/service-log", serviceJsonOf("Descaled"), HttpStatusCode.Created)
            val store = AssetServiceLogStore(app, "a1")
            store.await { !it.loading }
            val (job, seen) = collectTopics(app)
            val form = store.value.blank.copy(title = "Descaled")
            store.save(null, form)
            store.await { it.saved }
            seen.awaitValue { "assets" in it }
            assertEquals(listOf("assets"), seen.value.filter { it != "reconnected" })
            val sent = server.requestsTo("POST", "/api/v1/assets/a1/service-log").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals(form.date, sent.json["date"]?.jsonPrimitive?.content)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            store.close()
        }

    @Test
    fun aServiceEntryAndANoteEnteredOfflineAreSentOnceEach() =
        runTest {
            setup()
            val log = AssetServiceLogStore(app, "a1")
            log.await { !it.loading }
            val notes = AssetNotesStore(app, "a1")
            notes.await { !it.loading }
            server.offline = true
            log.save(null, log.value.blank.copy(title = "Descaled"))
            assertTrue(log.await { it.saved }.queued)
            notes.save(null, "Leaks a little")
            assertTrue(notes.await { it.saved }.queued)
            assertEquals(tr("m_outbox_queued_change"), notes.value.notice?.message)
            val items = outbox.state.value.items
            assertEquals(2, items.size)
            assertTrue(items.all { it.target == null || it.target == "assets/a1" })

            server.on("POST", "/api/v1/assets/a1/service-log", serviceJsonOf("Descaled"), HttpStatusCode.Created)
            server.on("POST", "/api/v1/assets/a1/notes", noteJson("n9", "Leaks a little"), HttpStatusCode.Created)
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            val sentLog = server.requestsTo("POST", "/api/v1/assets/a1/service-log").single()
            val sentNote = server.requestsTo("POST", "/api/v1/assets/a1/notes").single()
            assertEquals(items.first { it.path!!.endsWith("service-log") }.key, sentLog.headers["idempotency-key"])
            assertEquals(items.first { it.path!!.endsWith("notes") }.key, sentNote.headers["idempotency-key"])
            assertEquals("Leaks a little", sentNote.json["body"]?.jsonPrimitive?.content)
            log.close()
            notes.close()
        }

    @Test
    fun aNewDeviceAndANewRoomWaitAsRowsOfTheirListsAndTheFormsSayThatTheyWait() =
        runTest {
            setup()
            val list = InventoryStore(app)
            list.await { !it.loading }
            val rooms = RoomsStore(app)
            rooms.await { !it.loading }
            server.offline = true
            val device = AssetEditStore(app, null)
            val blank = assertNotNull(device.await { it.initial != null }.initial)
            device.save(blank.copy(name = "Oven"))
            assertTrue(device.await { it.queued }.queued)
            assertNull(device.value.savedId)
            val room = RoomEditStore(app, null)
            val form = assertNotNull(room.await { it.initial != null }.initial)
            room.save(form.copy(name = "Cellar"))
            assertTrue(room.await { it.queued }.queued)
            assertEquals(
                1,
                list
                    .await { it.pending.rows.isNotEmpty() }
                    .pending.rows.size,
            )
            assertEquals(
                1,
                rooms
                    .await { it.pending.rows.isNotEmpty() }
                    .pending.rows.size,
            )
            assertEquals(
                setOf("assets/new/device", "rooms/new"),
                outbox.state.value.items
                    .map { it.target }
                    .toSet(),
            )

            server.on("POST", "/api/v1/assets", assetJson("a9", "Oven"), HttpStatusCode.Created)
            server.on("POST", "/api/v1/rooms", roomJson("r9", "Cellar"), HttpStatusCode.Created)
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            assertEquals(
                "Oven",
                server
                    .requestsTo("POST", "/api/v1/assets")
                    .single()
                    .json["name"]
                    ?.jsonPrimitive
                    ?.content,
            )
            assertEquals(1, server.requestsTo("POST", "/api/v1/rooms").size)
            list.close()
            rooms.close()
            device.close()
            room.close()
        }

    @Test
    fun aNewDeviceGoesThroughTheOutboxOnline() =
        runTest {
            setup()
            server.on("POST", "/api/v1/assets", assetJson("a9", "Oven"), HttpStatusCode.Created)
            val store = AssetEditStore(app, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            val (job, seen) = collectTopics(app)
            store.save(blank.copy(name = "Oven"))
            assertEquals("a9", store.await { it.savedId != null }.savedId)
            seen.awaitValue { "assets" in it }
            assertEquals(listOf("assets"), seen.value.filter { it != "reconnected" })
            assertNotNull(server.requestsTo("POST", "/api/v1/assets").single().headers["idempotency-key"])
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            store.close()
        }

    @Test
    fun anOlderServerIsCalledDirectlyForANote() =
        runTest {
            setup(features = null)
            server.on("POST", "/api/v1/assets/a1/notes", noteJson("n9", "Leaks"), HttpStatusCode.Created)
            val store = AssetNotesStore(app, "a1")
            store.await { !it.loading }
            val (job, seen) = collectTopics(app)
            store.save(null, "Leaks")
            store.await { it.saved }
            seen.awaitValue { "assets" in it }
            assertNull(server.requestsTo("POST", "/api/v1/assets/a1/notes").single().headers["idempotency-key"])
            assertEquals(listOf("assets"), seen.value.filter { it != "reconnected" })
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            store.close()
        }

    @Test
    fun aPlantWithAPlanNeedsAConnectionAndCanBeSavedWithoutOneAndThenWaits() =
        runTest {
            setup()
            val store = AssetEditStore(app, null, kind = "plant")
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            server.offline = true
            store.save(blank.copy(name = "Ficus"))
            val refused = store.await { it.planNeedsConnection }
            assertNull(refused.savedId)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertTrue(server.requestsTo("POST", "/api/v1/tasks").isEmpty())

            store.saveWithoutPlan(blank.copy(name = "Ficus"))
            assertTrue(store.await { it.queued }.queued)
            assertTrue(!store.value.planNeedsConnection)
            assertEquals(1, outbox.state.value.items.size)
            server.on("POST", "/api/v1/assets", assetJson("p9", "Ficus", kind = "plant"), HttpStatusCode.Created)
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            assertEquals(1, server.requestsTo("POST", "/api/v1/assets").size)
            assertTrue(server.requestsTo("POST", "/api/v1/tasks").isEmpty())
            store.close()
        }

    @Test
    fun aNewVehicleOfflineSaysThatItNeedsAConnectionAndQueuesNothing() =
        runTest {
            setup()
            val store = AssetEditStore(app, null, kind = "vehicle")
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            server.offline = true
            store.save(blank.copy(name = "Car"))
            assertEquals(tr("m_asset_vehicle_needs_connection"), store.await { it.error != null }.error?.message)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }

    @Test
    fun aPlantWithAPlanOnlineIsUnchanged() =
        runTest {
            setup()
            server.on("POST", "/api/v1/assets", assetJson("p9", "Ficus", kind = "plant"), HttpStatusCode.Created)
            server.on("POST", "/api/v1/tasks", """{"id":"t9"}""", HttpStatusCode.Created)
            val store = AssetEditStore(app, null, kind = "plant")
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            store.save(blank.copy(name = "Ficus"))
            store.await { it.savedId != null || it.error != null }
            assertEquals(1, server.requestsTo("POST", "/api/v1/assets").size)
            assertTrue(!store.value.planNeedsConnection)
            store.close()
        }

    @Test
    fun aListThatIsEmptyOnTheServerDoesNotShowTheEmptyStateWhileANewRowWaits() =
        runTest {
            setup()
            server.on("GET", "/api/v1/assets", page())
            server.on("GET", "/api/v1/rooms", page())
            val list = InventoryStore(app)
            assertTrue(list.await { !it.loading }.showEmpty)
            server.offline = true
            val device = AssetEditStore(app, null)
            val blank = assertNotNull(device.await { it.initial != null }.initial)
            device.save(blank.copy(name = "Oven"))
            assertTrue(device.await { it.queued }.queued)
            val state = list.await { it.pending.rows.isNotEmpty() }
            assertTrue(state.empty)
            assertTrue(!state.showEmpty)
            list.close()
            device.close()
        }

    @Test
    fun aNoteMadeWhileAnEarlierOneIsStillWaitingGoesBehindItAndBothAreSentInOrder() =
        runTest {
            setup()
            val notes = AssetNotesStore(app, "a1")
            notes.await { !it.loading }
            server.offline = true
            notes.save(null, "first")
            assertTrue(notes.await { it.saved }.queued)
            server.on("POST", "/api/v1/assets/a1/notes", noteJson("n9", "x"), HttpStatusCode.Created)
            server.offline = false
            notes.save(null, "second")
            outbox.sendUntil { it.items.isEmpty() }
            assertEquals(
                listOf("first", "second"),
                server.requestsTo("POST", "/api/v1/assets/a1/notes").map { it.json["body"]?.jsonPrimitive?.content },
            )
            notes.close()
        }

    @Test
    fun theTimerTriesAWaitingNoteAgainByItselfWithTheSameKey() =
        runTest {
            setup()
            outbox.autoRetry = true
            outbox.retryDelayMs = 10
            server.on("POST", "/api/v1/assets/a1/notes", "<html>Service Unavailable</html>", HttpStatusCode.ServiceUnavailable)
            val notes = AssetNotesStore(app, "a1")
            notes.await { !it.loading }
            notes.save(null, "Leaks")
            server.awaitUntil { server.requestsTo("POST", "/api/v1/assets/a1/notes").size >= 2 }
            server.on("POST", "/api/v1/assets/a1/notes", noteJson("n9", "Leaks"), HttpStatusCode.Created)
            outbox.state.awaitValue { it.items.isEmpty() }
            val keys = server.requestsTo("POST", "/api/v1/assets/a1/notes").map { it.headers["idempotency-key"] }
            assertEquals(1, keys.toSet().size)
            notes.close()
        }

    @Test
    fun twoWaitingNotesOfOneDeviceAreCountedOnItAndSentInOrder() =
        runTest {
            setup()
            server.on("GET", "/api/v1/tasks", page())
            val detail = AssetDetailStore(app, "a1")
            detail.await { !it.loading }
            val notes = AssetNotesStore(app, "a1")
            notes.await { !it.loading }
            server.offline = true
            notes.save(null, "first")
            notes.await { it.saved }
            notes.save(null, "second")
            assertEquals(tr("m_outbox_waiting_count", "count" to 2), detail.await { it.waitingText?.contains("2") == true }.waitingText)
            server.on("POST", "/api/v1/assets/a1/notes", noteJson("n9", "x"), HttpStatusCode.Created)
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            assertEquals(
                listOf("first", "second"),
                server.requestsTo("POST", "/api/v1/assets/a1/notes").map { it.json["body"]?.jsonPrimitive?.content },
            )
            assertNull(detail.await { it.waitingText == null }.waitingText)
            detail.close()
            notes.close()
        }

    @Test
    fun aNoteTheServerRefusedAfterTheConnectionCameBackIsSaidOnTheDevice() =
        runTest {
            setup()
            server.on("GET", "/api/v1/tasks", page())
            val detail = AssetDetailStore(app, "a1")
            detail.await { !it.loading }
            val notes = AssetNotesStore(app, "a1")
            notes.await { !it.loading }
            server.offline = true
            notes.save(null, "Leaks")
            assertTrue(notes.await { it.saved }.queued)
            server.onError("POST", "/api/v1/assets/a1/notes", HttpStatusCode.UnprocessableEntity, "validation_failed")
            server.offline = false
            outbox.sendUntil { it.items.singleOrNull()?.status == STATUS_REJECTED }
            assertNotNull(detail.await { it.refusedText != null }.refusedText)
            assertNull(detail.value.waitingText)
            detail.close()
            notes.close()
        }

    @Test
    fun aNoteTheServerRefusesToTheFormIsNeverShownAsRefusedOnTheDevice() =
        runTest {
            setup()
            server.on("GET", "/api/v1/tasks", page())
            server.onError("POST", "/api/v1/assets/a1/notes", HttpStatusCode.UnprocessableEntity, "validation_failed")
            val detail = AssetDetailStore(app, "a1")
            detail.await { !it.loading }
            val seen = mutableListOf<String?>()
            val guard = Mutex()
            val collector = launch(Dispatchers.Default) { detail.state.collect { guard.withLock { seen += it.refusedText } } }
            val notes = AssetNotesStore(app, "a1")
            notes.await { !it.loading }
            notes.save(null, "Leaks")
            notes.await { it.formError != null }
            outbox.state.awaitValue { it.items.isEmpty() }
            collector.cancel()
            assertTrue(guard.withLock { seen.all { it == null } }, "the refusal belongs to the form")
            detail.close()
            notes.close()
        }

    @Test
    fun theNameOfAnAssetTheCopyDoesNotKnowIsANeutralWordNeverEmpty() =
        runTest {
            setup()
            assertEquals(tr("m_outbox_entry_title"), assetNameOf(app, "unknown"))
        }
}
