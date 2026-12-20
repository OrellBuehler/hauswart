package ch.orellbuehler.hauswart.feature.vehicles

import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.offline.collectTopics
import ch.orellbuehler.hauswart.offline.sendUntil
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The vehicle entries (fuel, odometer reading, tread) against a current server go through the outbox with what the screens saw
 * before (the same topics, the same field errors), are kept on the device without a connection and sent once it is back, under
 * one key and with the body they were entered with. An older server is called directly.
 */
class VehicleOutboxTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val outbox = app.outbox

    @AfterTest
    fun tearDown() = server.close()

    private fun setup(features: List<String>? = SYNC_FEATURES) {
        server.vehicleBasics()
        server.household(features = features)
        server.on("GET", "/api/v1/assets/a1/vehicle/stats", statsJson())
        server.on("GET", "/api/v1/assets/a1/fuel-logs", page())
        server.on("GET", "/api/v1/assets/a1/odometer", page(readingJson("r1", 45000.0, "2026-10-01")))
        server.on("GET", "/api/v1/assets/a1/tire-sets", page(tireSetJson("t3", mounted = true)))
    }

    private val fuelTopics = listOf("vehicles", "costs", "tasks", "assets")

    @Test
    fun aFuelEntryGoesThroughTheOutboxWithTheTopicsAndTheBodyItAlwaysHad() =
        runTest {
            setup()
            server.on("POST", "/api/v1/assets/a1/fuel-logs", fuelLogJson("f3"), HttpStatusCode.Created)
            val store = FuelLogStore(app, "a1")
            store.await { !it.loading }
            val (job, seen) = collectTopics(app)
            val form = store.blankForm().copy(odometer = "45600", quantity = "38", amount = "69.30", paidByUserId = "")
            store.save(null, form)
            val done = store.await { it.done }
            assertEquals(tr("fuel_created_toast"), done.notice)
            seen.awaitValue { it.containsAll(fuelTopics) }
            assertEquals(fuelTopics, seen.value.filter { it != "reconnected" })
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            val sent = server.requestsTo("POST", "/api/v1/assets/a1/fuel-logs").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals(JsonNull, sent.json["paidByUserId"])
            assertEquals(form.date, sent.json["date"]?.jsonPrimitive?.content)
            job.cancel()
            store.close()
        }

    @Test
    fun aFuelEntryEnteredOfflineWaitsAndIsSentOnceWithTheSameBody() =
        runTest {
            setup()
            val store = FuelLogStore(app, "a1")
            store.await { !it.loading }
            server.offline = true
            store.save(null, store.blankForm().copy(odometer = "45600", quantity = "38", amount = "69.30", paidByUserId = ""))
            val queued = store.await { it.done }
            assertEquals(tr("m_outbox_queued_change"), queued.notice)
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("assets/a1", item.target)
            assertEquals(fuelTopics, item.topics)
            assertEquals(tr("m_outbox_waiting"), store.await { it.waitingText != null }.waitingText)
            assertNull(store.value.refusedText)
            assertNull(
                store.value.rows
                    .firstOrNull()
                    ?.takeIf { it.id == "f3" },
            )

            server.on("POST", "/api/v1/assets/a1/fuel-logs", fuelLogJson("f3"), HttpStatusCode.Created)
            val (job, seen) = collectTopics(app)
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            val sent = server.requestsTo("POST", "/api/v1/assets/a1/fuel-logs").single()
            assertEquals(item.key, sent.headers["idempotency-key"])
            assertEquals(item.body, sent.json)
            seen.awaitValue { it.containsAll(fuelTopics) }
            assertEquals(fuelTopics, seen.value.filter { it != "reconnected" })
            assertNull(store.await { it.waitingText == null }.waitingText)
            job.cancel()
            store.close()
        }

    @Test
    fun anOlderServerIsCalledDirectlyForAFuelEntry() =
        runTest {
            setup(features = null)
            server.on("POST", "/api/v1/assets/a1/fuel-logs", fuelLogJson("f3"), HttpStatusCode.Created)
            val store = FuelLogStore(app, "a1")
            store.await { !it.loading }
            val (job, seen) = collectTopics(app)
            store.save(null, store.blankForm().copy(odometer = "45600", quantity = "38", amount = "69.30", paidByUserId = ""))
            store.await { it.done }
            assertNull(server.requestsTo("POST", "/api/v1/assets/a1/fuel-logs").single().headers["idempotency-key"])
            seen.awaitValue { it.containsAll(fuelTopics) }
            assertEquals(fuelTopics, seen.value.filter { it != "reconnected" })
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            store.close()
        }

    @Test
    fun aReadingGoesThroughTheOutboxWithoutForceAndKeepsItsRefusalAsBefore() =
        runTest {
            setup()
            val store = OdometerRecordStore(app, "a1")
            store.reset()
            val today = store.await { it.initial != null }.today
            val (job, seen) = collectTopics(app)
            server.on("POST", "/api/v1/assets/a1/odometer", readingJson("r9", 46000.0, today), HttpStatusCode.Created)
            store.save(OdometerForm(value = "46'000", date = today))
            assertEquals(tr("vehicle_odometer_saved_toast", "value" to "46'000 km"), store.await { it.savedText != null }.savedText)
            seen.awaitValue { it.size >= 3 }
            assertEquals(listOf("vehicles", "tasks", "assets"), seen.value)
            val sent = server.requestsTo("POST", "/api/v1/assets/a1/odometer").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertNull(sent.json["force"])
            assertEquals(46000.0, sent.json["value"]?.jsonPrimitive?.doubleOrNull)
            assertEquals(today, sent.json["date"]?.jsonPrimitive?.content)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )

            server.onError(
                "POST",
                "/api/v1/assets/a1/odometer",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"code":"lower_than_previous","field":"value","reading":{"value":46000,"date":"2026-09-01"}}""",
            )
            store.ackSaved()
            store.save(OdometerForm(value = "44'000", date = today))
            val refused = store.await { it.refusedFor != null }
            assertEquals(tr("vehicle_odometer_lower_short"), refused.fieldErrors["value"])
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            store.close()
        }

    @Test
    fun aReadingEnteredOfflineIsSentLaterAndAReadingTheServerRefusesIsSaidInTheLanguageOfThePerson() =
        runTest {
            setup()
            val store = OdometerRecordStore(app, "a1")
            store.reset()
            val today = store.await { it.initial != null }.today
            server.offline = true
            store.save(OdometerForm(value = "44'000", date = today))
            assertTrue(store.await { it.queued }.queued)
            val list = OdometerStore(app, "a1")
            assertEquals(tr("m_outbox_waiting"), list.await { it.waitingText != null }.waitingText)
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("assets/a1", item.target)

            server.onError(
                "POST",
                "/api/v1/assets/a1/odometer",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"code":"lower_than_previous","field":"value","reading":{"value":45000,"date":"2026-09-01"}}""",
            )
            server.offline = false
            outbox.sendUntil { it.items.singleOrNull()?.status == STATUS_REJECTED && it.sendingId == null }
            val rejection =
                assertNotNull(
                    outbox.state.value.items
                        .single()
                        .rejection,
                )
            assertEquals(45000.0, rejection.reading?.value)
            assertEquals("2026-09-01", rejection.reading?.date)
            val shown = list.await { it.refusedText != null && it.waitingText == null }.refusedText
            assertTrue(shown.orEmpty().contains("45'000"), shown)
            // the way back is not forced: the reading is not sent again with force
            assertTrue(server.requestsTo("POST", "/api/v1/assets/a1/odometer").all { it.json["force"] == null })
            list.close()
            store.close()
        }

    @Test
    fun aTreadMeasurementGoesThroughTheOutboxAndWaitsOfflineOnItsSet() =
        runTest {
            setup()
            val detail = tireSetJson("t3", mounted = true).dropLast(1) + ""","events":[]}"""
            server.on("POST", "/api/v1/tire-sets/t3/tread", detail, HttpStatusCode.Created)
            val store = TireSetsStore(app, "a1")
            store.await { !it.loading }
            val today = store.value.today
            val (job, seen) = collectTopics(app)
            store.measure("t3", TireTreadForm(date = today, depth = "6.5", odometer = ""))
            assertEquals(tr("tire_tread_saved_toast", "depth" to "6.5"), store.await { it.done }.notice)
            seen.awaitValue { it.size >= 2 }
            assertEquals(listOf("vehicles", "tasks"), seen.value)
            val sent = server.requestsTo("POST", "/api/v1/tire-sets/t3/tread").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals(today, sent.json["date"]?.jsonPrimitive?.content)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )

            server.offline = true
            store.measure("t3", TireTreadForm(date = today, depth = "5", odometer = ""))
            store.await { it.notice == tr("m_outbox_queued_change") }
            val row = store.await { s -> s.rows.first { it.id == "t3" }.waitingText != null }.rows.first { it.id == "t3" }
            assertEquals(tr("m_outbox_waiting"), row.waitingText)
            assertEquals(
                "tire-sets/t3",
                outbox.state.value.items
                    .single()
                    .target,
            )
            job.cancel()
            store.close()
        }
}
