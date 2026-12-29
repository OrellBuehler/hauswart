package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.feature.outbox.pendingRowOf
import ch.orellbuehler.hauswart.feature.receipts.ReceiptGuess
import ch.orellbuehler.hauswart.feature.receipts.ReceiptText
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Change
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.offline.sendUntil
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** A scanned receipt fills in the forms of a new entry and goes to the entry as its attachment. Shops and numbers are invented. */
class CostReceiptTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val outbox = app.outbox

    @AfterTest
    fun tearDown() = server.close()

    private val jpeg = byteArrayOf(-1, -40, -1, -32, 1, 2, 3)
    private val attachment =
        """{"id":"f1","ownerType":"cost","ownerId":"c9","filename":"beleg.jpg","mime":"image/jpeg","size":7,"caption":null,
        "guestVisible":false,"width":null,"height":null,"createdAt":"2026-11-12T10:00:00.000Z","updatedAt":"2026-11-12T10:00:00.000Z"}"""

    private fun serve(features: List<String>? = SYNC_FEATURES) {
        server.costsHousehold()
        server.household(features = features)
        server.on("GET", "/api/v1/costs/recent-categories", """{"entriesPerBook":100,"items":[]}""")
        server.on("GET", "/api/v1/cost-tags", """{"items":[]}""")
        server.on("GET", "/api/v1/assets", page())
        server.on("GET", "/api/v1/integrations", page())
        server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
        server.on("POST", "/api/v1/attachments", attachment, HttpStatusCode.Created)
    }

    private suspend fun quickStore(): Pair<QuickEntryStore, QuickForm> {
        val store = QuickEntryStore(app, null).also { it.matchDelayMs = 0 }
        return store to assertNotNull(store.await { it.initial != null }.initial)
    }

    private suspend fun fullForm(handover: QuickHandover): Pair<CostEditStore, CostForm> {
        val store = CostEditStore(app, handover).also { it.matchDelayMs = 0 }
        return store to assertNotNull(store.await { it.initial != null }.initial)
    }

    private fun scan(
        receipt: CostReceipt,
        name: String = "beleg.jpg",
    ): String {
        val path = assertNotNull(receipt.draftPath(name))
        assertTrue(
            ch.orellbuehler.hauswart.offline.OfflineFiles
                .write(Path(path), jpeg),
        )
        receipt.take(path)
        return path
    }

    private fun texts(vararg lines: String) =
        lines.mapIndexed { n, line -> ReceiptText(line, 0.1, 0.1 + n * 0.05, 0.1 + line.length * 0.01, 0.1 + n * 0.05, 0.02) }

    private val shop = texts("Beispiel Markt", "Brot 3.20", "Total CHF 48.20", "24.11.2026 14:33")

    private fun read(
        store: QuickEntryStore,
        form: QuickForm,
        texts: List<ReceiptText> = shop,
    ): QuickForm {
        store.receipt.read(scan(store.receipt), texts, guessFollows = false)
        return store.withReceipt(form)
    }

    private fun exists(path: String) = SystemFileSystem.exists(Path(path))

    @Test
    fun aScanFillsInShopDateAndAmount() =
        runTest {
            serve()
            val (store, form) = quickStore()
            assertTrue(store.value.receipt.enabled)
            val path = scan(store.receipt)
            assertTrue(store.value.receipt.reading)
            assertEquals(path, store.value.receipt.path)
            store.receipt.read(path, shop, guessFollows = false)
            val filled = store.withReceipt(form)
            assertEquals("48.20", filled.amount)
            assertEquals("Beispiel Markt", filled.payee)
            assertEquals("2026-11-24", filled.date)
            assertEquals("", filled.category)
            val view = store.value.receipt
            assertFalse(view.reading)
            assertFalse(view.otherCurrency)
            assertEquals("beleg.jpg, 7 B", view.label)
            assertEquals(
                tr("m_cost_receipt_found", "what" to "Beispiel Markt · 24.11.2026 · CHF 48.20") + " " + tr("m_cost_receipt_check"),
                view.note,
            )
            store.close()
        }

    @Test
    fun whatWasTypedStays() =
        runTest {
            serve()
            val (store, form) = quickStore()
            val typed = form.copy(amount = "12", payee = "Bäckerei", date = "2026-11-01")
            assertEquals(typed, read(store, typed))
            store.close()
        }

    @Test
    fun aSecondReceiptReplacesWhatTheFirstFilledIn() =
        runTest {
            serve()
            val (store, form) = quickStore()
            val first = read(store, form)
            val old = store.value.receipt.path
            val second = read(store, first.copy(payee = ""), texts("Muster Garage", "Total 90.00", "02.11.2026"))
            assertEquals(listOf("90.00", "Muster Garage", "2026-11-02"), listOf(second.amount, second.payee, second.date))
            assertFalse(exists(old))
            store.close()
        }

    @Test
    fun aRemovedReceiptTakesBackWhatItFilledIn() =
        runTest {
            serve()
            val (store, form) = quickStore()
            val filled = read(store, form).copy(payee = "Markt am Platz")
            val path = store.value.receipt.path
            store.receipt.remove()
            assertEquals(form.copy(payee = "Markt am Platz"), store.withReceipt(filled))
            assertEquals("", store.value.receipt.path)
            assertNull(store.value.receipt.note)
            assertFalse(exists(path))
            store.close()
        }

    @Test
    fun theModelsAnswerImprovesTheFormButNotWhatWasChangedMeanwhile() =
        runTest {
            serve()
            val (store, form) = quickStore()
            val path = scan(store.receipt)
            store.receipt.read(path, texts("Winterfest", "Beispiel Drogerie, Marktgasse 3", "Total 9.90"), guessFollows = true)
            assertTrue(store.value.receipt.reading)
            assertTrue("Beispiel Drogerie" in store.receipt.promptText())
            val first = store.withReceipt(form)
            assertEquals("Winterfest", first.payee)
            store.receipt.refine(path, ReceiptGuess("Beispiel Drogerie", null, null))
            assertFalse(store.value.receipt.reading)
            assertEquals("Beispiel Drogerie", store.withReceipt(first).payee)
            store.close()

            val (other, start) = quickStore()
            val again = scan(other.receipt)
            other.receipt.read(again, texts("Winterfest", "Beispiel Drogerie, Marktgasse 3", "Total 9.90"), guessFollows = true)
            val emptied = other.withReceipt(start).copy(payee = "", amount = "10")
            other.receipt.refine(again, ReceiptGuess("Beispiel Drogerie", null, null))
            assertEquals(emptied, other.withReceipt(emptied))
            other.close()
        }

    @Test
    fun aLateReadingOfAReceiptThatWasReplacedIsIgnored() =
        runTest {
            serve()
            val (store, form) = quickStore()
            val old = scan(store.receipt)
            scan(store.receipt)
            assertFalse(store.receipt.read(old, shop, guessFollows = false))
            assertFalse(store.receipt.refine(old, null))
            assertTrue(store.value.receipt.reading)
            assertEquals(form, store.withReceipt(form))
            store.close()
        }

    @Test
    fun aFileTheServerDoesNotTakeIsRefused() =
        runTest {
            serve()
            val (store, _) = quickStore()
            val path = scan(store.receipt, "tabelle.exe")
            assertEquals(tr("attach_error_unsupported_type"), store.value.receipt.error)
            assertEquals("", store.value.receipt.path)
            assertFalse(exists(path))
            store.close()
        }

    @Test
    fun nothingLegibleIsSaidAndTheReceiptIsKept() =
        runTest {
            serve()
            val (store, form) = quickStore()
            assertEquals(form, read(store, form, emptyList()))
            assertEquals(tr("m_cost_receipt_nothing"), store.value.receipt.note)
            assertTrue(
                store.value.receipt.path
                    .isNotEmpty(),
            )
            store.close()
        }

    @Test
    fun aReceiptInAnotherCurrencyIsTakenByTheFullForm() =
        runTest {
            serve()
            val (quick, form) = quickStore()
            val filled = read(quick, form, texts("Beispiel Baumarkt", "Summe EUR 23,43", "03.11.2026"))
            assertEquals("", filled.amount)
            assertEquals("Beispiel Baumarkt", filled.payee)
            assertTrue(quick.value.receipt.otherCurrency)
            val (store, full) = fullForm(quick.handover(filled))
            assertEquals("23.43", full.amount)
            assertEquals("EUR", full.currency)
            assertEquals("Beispiel Baumarkt", full.title)
            store.receipt.remove()
            val without = store.withReceipt(full)
            assertEquals(listOf("", "CHF", ""), listOf(without.amount, without.currency, without.payee))
            quick.close()
            store.close()
        }

    @Test
    fun theFullFormGoesOnReadingTheReceiptOfTheQuickEntry() =
        runTest {
            serve()
            val (quick, form) = quickStore()
            val path = scan(quick.receipt)
            val (store, full) = fullForm(quick.handover(form))
            quick.close()
            assertTrue(store.value.receipt.reading)
            assertEquals(path, store.value.receipt.path)
            store.receipt.read(path, shop, guessFollows = false)
            assertFalse(store.value.receipt.reading)
            val filled = store.withReceipt(full)
            assertEquals(
                listOf("48.20", "Beispiel Markt", "Beispiel Markt", "2026-11-24"),
                listOf(filled.amount, filled.payee, filled.title, filled.date),
            )
            store.save(store.withCategory(filled, "groceries"))
            assertEquals("c9", store.await { it.savedId != null }.savedId)
            assertEquals(1, server.requestsTo("POST", "/api/v1/attachments").size)
            store.close()
        }

    @Test
    fun anEntryThatExistsAndAnOldServerTakeNoReceipt() =
        runTest {
            serve()
            server.on("GET", "/api/v1/costs/c1", costEntry("c1"))
            val edit = CostEditStore(app, "c1", null, null)
            edit.await { it.initial != null }
            assertFalse(edit.value.receipt.enabled)
            assertNull(edit.receipt.draftPath("beleg.jpg"))
            edit.close()
        }

    @Test
    fun aServerWithoutIdempotencyKeysTakesNoReceipt() =
        runTest {
            serve(features = null)
            val (store, _) = quickStore()
            assertFalse(store.value.receipt.enabled)
            store.close()
        }

    private fun keyOfTheEntry() =
        server
            .requestsTo("POST", "/api/v1/costs")
            .last()
            .json
            .getValue("idempotencyKey")
            .jsonPrimitive.content

    @Test
    fun theReceiptIsAttachedToTheBookedEntry() =
        runTest {
            serve()
            val (store, form) = quickStore()
            val filled = read(store, form).copy(category = "groceries")
            val path = store.value.receipt.path
            store.save(filled)
            assertEquals("c9", store.await { it.savedId != null }.savedId)
            val upload = server.requestsTo("POST", "/api/v1/attachments").single()
            assertEquals("${keyOfTheEntry()}:f0", upload.headers["idempotency-key"])
            assertTrue("cost" in upload.body && "c9" in upload.body && "beleg.jpg" in upload.body)
            assertFalse(exists(path))
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }

    @Test
    fun withoutAConnectionTheEntryWaitsWithItsReceipt() =
        runTest {
            serve()
            val (store, form) = quickStore()
            val filled = read(store, form).copy(category = "groceries")
            server.offline = true
            store.save(filled)
            assertTrue(store.await { it.queued }.queued)
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("cost", item.files.single().ownerType)
            val row = pendingRowOf(app, item, outbox.state.value)
            assertTrue(row.canEdit)
            assertTrue(tr("m_outbox_with_receipt") in row.meta)
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            assertEquals("${item.key}:f0", server.requestsTo("POST", "/api/v1/attachments").single().headers["idempotency-key"])
            store.close()
        }

    @Test
    fun anUploadWithoutAnAnswerIsRepeatedWithoutBookingTwice() =
        runTest {
            serve()
            server.on("POST", "/api/v1/attachments", "gateway", HttpStatusCode.ServiceUnavailable)
            val (store, form) = quickStore()
            store.save(read(store, form).copy(category = "groceries"))
            store.await { it.queued }
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("c9", item.createdId)
            val row = pendingRowOf(app, item, outbox.state.value)
            assertEquals(tr("m_outbox_cost_receipt_title", "title" to "Beispiel Markt"), row.title)
            assertEquals("", row.amount)
            assertFalse(row.canEdit)
            assertEquals(tr("m_outbox_discard_receipt_text"), row.discardText)
            server.on("POST", "/api/v1/attachments", attachment, HttpStatusCode.Created)
            outbox.sendUntil { it.items.isEmpty() }
            assertEquals(1, server.requestsTo("POST", "/api/v1/costs").size)
            store.close()
        }

    @Test
    fun aRefusedEntryGivesTheReceiptBack() =
        runTest {
            serve()
            server.onError("POST", "/api/v1/costs", HttpStatusCode.Conflict, "conflict", "The book is archived")
            val (store, form) = quickStore()
            val filled = read(store, form).copy(category = "groceries")
            store.save(filled)
            assertEquals("The book is archived", store.await { it.error != null }.error?.message)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertTrue(exists(store.value.receipt.path))
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(filled)
            store.await { it.savedId != null }
            assertEquals(1, server.requestsTo("POST", "/api/v1/attachments").size)
            store.close()
        }

    @Test
    fun aRefusedReceiptLeavesTheEntryBookedAndSaysSo() =
        runTest {
            serve()
            server.onError("POST", "/api/v1/attachments", HttpStatusCode.BadRequest, "invalid_request", "Not an image")
            val (store, form) = quickStore()
            store.save(read(store, form).copy(category = "groceries"))
            assertEquals("c9", store.await { it.savedId != null }.savedId)
            val item =
                assertNotNull(
                    outbox.state
                        .awaitValue { it.items.singleOrNull()?.status == STATUS_REJECTED }
                        .items
                        .single(),
                )
            val row = pendingRowOf(app, item, outbox.state.value)
            assertTrue(row.rejected && row.canRetry)
            assertTrue(tr("m_outbox_receipt_missing", "message" to tr("m_error_invalid_request")) in row.status)
            val request = CostEditStore(app, null, null, null, item.id)
            request.close()
            assertEquals(Change.Done, outbox.retry(item.id))
            server.on("POST", "/api/v1/attachments", attachment, HttpStatusCode.Created)
            outbox.sendUntil { it.items.isEmpty() }
            assertEquals(1, server.requestsTo("POST", "/api/v1/costs").size)
            store.close()
        }

    @Test
    fun theSavedReceiptIsAnAttachmentAfterARestart() =
        runTest {
            serve()
            val (store, form) = quickStore()
            server.offline = true
            store.save(read(store, form).copy(category = "groceries"))
            store.await { it.queued }
            store.close()
            val restarted = TestApp(settings = server.settings, secure = server.secure, offlineDirectory = server.offlineDirectory)
            try {
                restarted.household(features = SYNC_FEATURES)
                restarted.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
                restarted.on("POST", "/api/v1/attachments", attachment, HttpStatusCode.Created)
                restarted.app.outbox.ensureLoaded()
                restarted.app.outbox.sendUntil { it.items.isEmpty() }
                assertEquals(1, restarted.requestsTo("POST", "/api/v1/attachments").size)
            } finally {
                restarted.close()
            }
        }
}
