package ch.orellbuehler.hauswart.feature.parts

import ch.orellbuehler.hauswart.feature.inventory.page
import ch.orellbuehler.hauswart.feature.inventory.partJson
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.collectTopics
import ch.orellbuehler.hauswart.offline.sendUntil
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The stock changes, the order mark and a new part: through the outbox, kept offline, sent once, and called directly on an older server. */
class PartsOutboxTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val outbox = app.outbox

    @AfterTest
    fun tearDown() = server.close()

    private fun detail() =
        partJson("p1", "Filter").dropLast(1) +
            ""","assets":[],"tasks":[],"recentMovements":[]}"""

    private fun setup(features: List<String>? = SYNC_FEATURES) {
        server.household(features = features)
        server.on("GET", "/api/v1/parts", page(partJson("p1", "Filter")))
        server.on("GET", "/api/v1/parts/order-now", """{"items":[]}""")
        server.on("GET", "/api/v1/parts/p1", detail())
        server.on("GET", "/api/v1/parts/p1/movements", page())
    }

    @Test
    fun aQuickBookingGoesThroughTheOutboxWithTheTopicsItAlwaysHad() =
        runTest {
            setup()
            server.on("POST", "/api/v1/parts/p1/stock", partJson("p1", "Filter"))
            val store = PartDetailStore(app, "p1")
            store.await { it.view != null }
            val (job, seen) = collectTopics(app)
            store.quick(true)
            store.await { server.requestsTo("POST", "/api/v1/parts/p1/stock").size == 1 && !it.busy }
            seen.awaitValue { it.containsAll(listOf("parts", "assets", "tasks")) }
            assertEquals(listOf("parts", "assets", "tasks"), seen.value.filter { it != "reconnected" })
            val sent = server.requestsTo("POST", "/api/v1/parts/p1/stock").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals(
                "-1",
                sent.json
                    .getValue("delta")
                    .jsonPrimitive.content,
            )
            assertEquals(
                "used",
                sent.json
                    .getValue("reason")
                    .jsonPrimitive.content,
            )
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            store.close()
        }

    @Test
    fun aBookingEnteredOfflineWaitsOnThePartAndIsSentOnce() =
        runTest {
            setup()
            val store = PartDetailStore(app, "p1")
            store.await { it.view != null }
            server.offline = true
            store.quick(true)
            val waiting = store.await { it.waitingText != null }
            assertEquals(tr("m_outbox_waiting"), waiting.waitingText)
            assertNull(waiting.refusedText)
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("parts/p1", item.target)

            server.on("POST", "/api/v1/parts/p1/stock", partJson("p1", "Filter"))
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            val sent = server.requestsTo("POST", "/api/v1/parts/p1/stock").single()
            assertEquals(item.key, sent.headers["idempotency-key"])
            assertEquals(item.body, sent.json)
            store.await { it.waitingText == null }
            store.close()
        }

    @Test
    fun theStockSheetKeepsABookingOfflineAndTheOrderMarkIsNotOfferedTwice() =
        runTest {
            setup()
            val sheet = PartStockStore(app, "p1", "used", 1)
            val form = assertNotNull(sheet.await { it.initial != null }.initial)
            val list = PartsListStore(app)
            list.await { !it.loading }
            server.offline = true
            sheet.save(form)
            assertTrue(sheet.await { it.done }.queued)
            assertEquals(1, outbox.state.value.items.size)

            val ordered = PartOrderedStore(app, "p1")
            ordered.await { !it.loading }
            ordered.save("4")
            assertTrue(ordered.await { it.done }.queued)
            // a second order mark for the same part waits behind the first and is refused by the store
            val again = PartOrderedStore(app, "p1")
            again.await { !it.loading }
            again.save("4")
            assertEquals("outbox_waiting", again.await { it.error != null }.error?.code)
            assertEquals(2, outbox.state.value.items.size)
            val row = list.await { s -> s.rows.firstOrNull()?.waitingText != null }.rows.first()
            assertEquals(tr("m_outbox_waiting_count", "count" to 2), row.waitingText)
            sheet.close()
            ordered.close()
            again.close()
            list.close()
        }

    @Test
    fun aNewPartGoesThroughTheOutboxAndWaitsOfflineAsARowOfItsOwn() =
        runTest {
            setup()
            server.on("POST", "/api/v1/parts", partJson("p9", "Neu"), HttpStatusCode.Created)
            val store = PartEditStore(app, null)
            val form = assertNotNull(store.await { it.initial != null }.initial)
            val (job, seen) = collectTopics(app)
            store.save(form.copy(name = " Neu ", price = "12.50", stockCount = "3"))
            assertEquals("p9", store.await { it.savedId != null }.savedId)
            seen.awaitValue { "parts" in it }
            assertEquals(listOf("parts"), seen.value.filter { it != "reconnected" })
            val body = server.requestsTo("POST", "/api/v1/parts").single()
            assertNotNull(body.headers["idempotency-key"])
            assertEquals(
                "1250",
                body.json
                    .getValue("unitPriceMinor")
                    .jsonPrimitive.content,
            )
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )

            server.offline = true
            val offline = PartEditStore(app, null)
            val blank = assertNotNull(offline.await { it.initial != null }.initial)
            offline.save(blank.copy(name = "Dichtung", stockCount = "1"))
            assertTrue(offline.await { it.queued }.queued)
            assertEquals(
                "parts/new",
                outbox.state.value.items
                    .single()
                    .target,
            )
            val list = PartsListStore(app)
            assertEquals(
                1,
                list
                    .await { !it.loading }
                    .pending.rows.size,
            )
            job.cancel()
            store.close()
            offline.close()
            list.close()
        }

    @Test
    fun anOlderServerIsCalledDirectlyForABooking() =
        runTest {
            setup(features = null)
            server.on("POST", "/api/v1/parts/p1/stock", partJson("p1", "Filter"))
            val store = PartDetailStore(app, "p1")
            store.await { it.view != null }
            val (job, seen) = collectTopics(app)
            store.quick(false)
            store.await { server.requestsTo("POST", "/api/v1/parts/p1/stock").size == 1 && !it.busy }
            seen.awaitValue { it.containsAll(listOf("parts", "assets", "tasks")) }
            assertNull(server.requestsTo("POST", "/api/v1/parts/p1/stock").single().headers["idempotency-key"])
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            store.close()
        }
}
