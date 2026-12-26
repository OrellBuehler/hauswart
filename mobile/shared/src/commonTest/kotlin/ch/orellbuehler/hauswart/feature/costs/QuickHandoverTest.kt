package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** What was typed in the quick entry goes on in the full form (the web has the same cases in `lib/costs/handover.test.ts`). */
class QuickHandoverTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun serve(integrations: String = page()) {
        server.costsHousehold()
        server.on("GET", "/api/v1/costs/recent-categories", """{"entriesPerBook":100,"items":[]}""")
        server.on("GET", "/api/v1/cost-tags", """{"items":[]}""")
        server.on("GET", "/api/v1/assets", page())
        server.on("GET", "/api/v1/integrations", integrations)
    }

    private suspend fun quickStore(book: String? = null): Pair<QuickEntryStore, QuickForm> {
        val store = QuickEntryStore(app, book).also { it.matchDelayMs = 0 }
        return store to assertNotNull(store.await { it.initial != null }.initial)
    }

    private suspend fun fullForm(handover: QuickHandover): Pair<CostEditStore, CostForm> {
        val store = CostEditStore(app, handover).also { it.matchDelayMs = 0 }
        return store to assertNotNull(store.await { it.initial != null }.initial)
    }

    @Test
    fun everythingTypedIsTakenOver() =
        runTest {
            serve()
            val (quick, form) = quickStore("b2")
            val typed =
                form.copy(
                    amount = "48,20",
                    category = "mortgage_principal",
                    title = " Rate ",
                    payee = "Beispiel Bank",
                    date = "2026-11-12",
                    paidByUserId = "u2",
                )
            val (store, full) = fullForm(quick.handover(typed))
            assertEquals("b2", full.bookId)
            assertEquals("48,20", full.amount)
            assertEquals("mortgage_principal", full.category)
            assertEquals(false, full.countsAsExpense)
            assertEquals("Rate", full.title)
            assertEquals("Beispiel Bank", full.payee)
            assertEquals("2026-11-12", full.date)
            assertEquals("u2", full.paidByUserId)
            assertEquals("ownership", full.splitMode)
            assertEquals(false, full.splitTouched)
            assertTrue(store.value.handedOver)
            assertTrue(store.value.isNew)
            quick.close()
            store.close()
        }

    @Test
    fun aMissingTitleBecomesThePayeeNeverTheCategory() =
        runTest {
            serve()
            val (quick, form) = quickStore()
            val (named, withPayee) = fullForm(quick.handover(form.copy(category = "groceries", payee = "Beispiel Markt")))
            assertEquals("Beispiel Markt", withPayee.title)
            val (open, without) = fullForm(quick.handover(form.copy(category = "groceries")))
            assertEquals("", without.title)
            quick.close()
            named.close()
            open.close()
        }

    @Test
    fun theChipsBecomeTheSplit() =
        runTest {
            serve()
            val (quick, form) = quickStore("b2")

            suspend fun splitOf(typed: QuickForm): CostForm {
                val (store, full) = fullForm(quick.handover(typed))
                store.close()
                return full
            }

            val one = splitOf(quick.toggleParticipant(form, "u2"))
            assertEquals("equal", one.splitMode)
            assertEquals(listOf("u1"), one.participants)
            assertTrue(one.splitTouched)

            assertEquals("none", splitOf(quick.chooseNotShared(form)).splitMode)

            val nobody = splitOf(quick.toggleParticipant(quick.toggleParticipant(form, "u1"), "u2"))
            assertEquals("equal", nobody.splitMode)
            assertEquals(emptyList(), nobody.participants)

            val custom = splitOf(quick.withShare(quick.withCustomSplit(form.copy(amount = "10"), true), "u1", "70"))
            assertEquals("custom", custom.splitMode)
            assertEquals("70", custom.shares["u1"])
            quick.close()
        }

    @Test
    fun nobodyTickedIsRefusedByTheFullFormToo() =
        runTest {
            serve()
            val (quick, form) = quickStore()
            val nobody = quick.toggleParticipant(quick.toggleParticipant(form, "u1"), "u2")
            val (store, full) = fullForm(quick.handover(nobody.copy(amount = "10", category = "groceries", payee = "Markt")))
            store.save(full)
            val state = store.await { it.fieldErrors.isNotEmpty() }
            assertEquals(tr("cost_for_whom_none"), state.fieldErrors["participantIds"])
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())
            quick.close()
            store.close()
        }

    @Test
    fun theFullFormBooksOnceWithTheKeyOfTheQuickEntry() =
        runTest {
            serve()
            val (quick, form) = quickStore()
            val handover = quick.handover(form.copy(amount = "48.20", category = "groceries", payee = "Beispiel Markt"))
            val (store, full) = fullForm(handover)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(full)
            store.await { it.savedId != null }
            val sent = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals(
                handover.key,
                sent.getValue("idempotencyKey").jsonPrimitive.content,
            )
            assertEquals("groceries", sent.getValue("category").jsonPrimitive.content)
            quick.close()
            store.close()
        }

    @Test
    fun theChosenBankTransactionStaysChosen() =
        runTest {
            serve(
                """{"items":[{"kind":"kept","level":"user","available":true,"capabilities":["categories"],"configured":true,"enabled":true,
                "baseUrl":null,"allowInsecureTls":false,"config":{},"status":"ok","lastError":null,"lastOkAt":null,"lastCheckedAt":null,
                "consecutiveFailures":0}],"nextCursor":null}""",
            )
            server.on(
                "GET",
                "/api/v1/finance/matches",
                """{"items":[{"id":"s1","kind":"cost","status":"pending","acceptedEntityId":null,"createdAt":"2026-11-12T10:00:00.000Z",
                "updatedAt":"2026-11-12T10:00:00.000Z","payload":{"source":"finance_transaction","date":"2026-11-12","amountMinor":4820,
                "currency":"CHF","title":"Markt","payee":null,"category":"groceries","url":null,"assetId":null,"bookId":null}}]}""",
            )
            val (quick, form) = quickStore()
            val typed = form.copy(amount = "48.20", category = "groceries", payee = "Beispiel Markt", date = "2026-11-12")
            quick.matchesFor(typed)
            quick.await { it.matches.items.isNotEmpty() }
            quick.chooseMatch("s1")
            val (store, full) = fullForm(quick.handover(typed))
            store.matchesFor(full)
            assertTrue(
                store.value.matches.items
                    .single()
                    .chosen,
            )
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(full)
            store.await { it.savedId != null }
            assertEquals(
                "s1",
                server
                    .requestsTo("POST", "/api/v1/costs")
                    .single()
                    .json
                    .getValue("financeSuggestionId")
                    .jsonPrimitive.content,
            )
            quick.close()
            store.close()
        }
}
