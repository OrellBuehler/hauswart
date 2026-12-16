package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.feature.costsplit.settle
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class QuickEntryStoreTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    private val extra = mutableListOf<TestApp>()

    @AfterTest
    fun tearDown() {
        extra.forEach { it.close() }
        server.close()
    }

    private suspend fun open(
        book: String? = null,
        recent: String = """{"entriesPerBook":100,"items":[]}""",
    ): Pair<QuickEntryStore, QuickForm> {
        server.costsHousehold()
        server.on("GET", "/api/v1/costs/recent-categories", recent)
        val store = QuickEntryStore(app, book)
        val form = assertNotNull(store.await { it.initial != null }.initial)
        return store to form
    }

    @Test
    fun startsInTheDefaultBookPaidByMeForEverybody() =
        runTest {
            val (store, form) = open()
            assertEquals("b1", form.bookId)
            assertEquals("u1", form.paidByUserId)
            assertEquals(listOf("u1", "u2"), form.participants)
            assertEquals(Dates.today("Europe/Zurich"), form.date)
            assertEquals("", form.category)
            assertEquals("CHF", store.value.currency)
            assertEquals(listOf("b1", "b2"), store.value.books.map { it.id })
            store.close()
        }

    @Test
    fun aGroupBookIsNotOfferedByTheQuickEntry() =
        runTest {
            server.costsPeopleHousehold()
            server.on("GET", "/api/v1/costs/recent-categories", """{"entriesPerBook":100,"items":[]}""")
            val store = QuickEntryStore(app, "g1")
            val form = assertNotNull(store.await { it.initial != null }.initial)
            assertEquals("b1", form.bookId)
            assertEquals(listOf("b1", "b2"), store.value.books.map { it.id })
            store.close()
        }

    @Test
    fun withNothingButGroupBooksTheQuickEntrySaysWhy() =
        runTest {
            server.costsPeopleHousehold()
            server.on(
                "GET",
                "/api/v1/cost-books",
                page(costBook("g1", "Reise", isDefault = true, split = "equal", group = true, participants = GROUP_PEOPLE)),
            )
            server.on("GET", "/api/v1/costs/recent-categories", """{"entriesPerBook":100,"items":[]}""")
            val store = QuickEntryStore(app, null)
            val state = store.await { it.loadError != null }
            assertEquals(tr("m_quick_group_only"), state.loadError?.message)
            store.close()
        }

    @Test
    fun theAskedBookThenTheLastUsedBookWin() =
        runTest {
            val (asked, form) = open("b2")
            assertEquals("b2", form.bookId)
            asked.close()

            app.settings.save("costs.quickBook", "b2")
            val (last, lastForm) = open()
            assertEquals("b2", lastForm.bookId)
            last.close()
        }

    @Test
    fun theChipsAreRankedByWhatTheBookUsed() =
        runTest {
            val (store, form) =
                open(
                    recent =
                        """{"entriesPerBook":100,"items":[{"bookId":"b1","category":"gifts","count":5},
                        {"bookId":"b2","category":"repair","count":9}]}""",
                )
            val view = store.view(form, expanded = false)
            assertEquals("gifts", view.categoryChips.first().value)
            assertEquals(VISIBLE_CATEGORIES, view.categoryChips.size)
            assertTrue(view.canExpand)
            assertEquals(tr("quick_categories_more"), view.expandLabel)
            val all = store.view(form, expanded = true)
            assertEquals(COST_CATEGORIES.size, all.categoryChips.size)
            assertEquals(tr("quick_categories_fewer"), all.expandLabel)
            assertEquals(listOf("b1", "b2"), view.bookChips.map { it.value })
            assertEquals(tr("quick_save"), view.saveLabel)
            assertEquals(tr("quick_save_amount", "amount" to "CHF 12.50"), store.view(form.copy(amount = "12.5"), false).saveLabel)
            store.close()
        }

    @Test
    fun theChipsStillWorkWhenTheRecentCategoriesCannotBeRead() =
        runTest {
            server.costsHousehold()
            server.onError("GET", "/api/v1/costs/recent-categories", HttpStatusCode.InternalServerError, "internal_error")
            val store = QuickEntryStore(app, null)
            val form = assertNotNull(store.await { it.initial != null }.initial)
            assertEquals(
                "groceries",
                store
                    .view(form, false)
                    .categoryChips
                    .first()
                    .value,
            )
            store.close()
        }

    @Test
    fun savingNeedsAnAmountAndACategory() =
        runTest {
            val (store, form) = open()
            store.save(form.copy(amount = ""))
            val state = store.await { it.fieldErrors.isNotEmpty() }
            assertEquals(tr("m_field_required"), state.fieldErrors["amountMinor"])
            assertEquals(tr("quick_category_required"), state.fieldErrors["category"])
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())
            store.close()
        }

    @Test
    fun choosingACategoryTakesItsErrorAway() =
        runTest {
            val (store, form) = open()
            store.save(form)
            assertEquals(setOf("amountMinor", "category"), store.await { it.fieldErrors.isNotEmpty() }.fieldErrors.keys)
            val chosen = store.chooseCategory(form, "household")
            assertEquals("household", chosen.category)
            assertEquals(setOf("amountMinor"), store.value.fieldErrors.keys)
            store.close()
        }

    @Test
    fun choosingWhoItIsForTakesTheErrorAway() =
        runTest {
            val (store, form) = open()
            val nobody = form.copy(amount = "10", category = "household", participants = emptyList(), participantsTouched = true)
            store.save(nobody)
            assertEquals(setOf("participants"), store.await { it.fieldErrors.isNotEmpty() }.fieldErrors.keys)
            store.toggleParticipant(nobody, "u1")
            assertTrue(store.value.fieldErrors.isEmpty())
            store.save(nobody)
            store.await { it.fieldErrors.isNotEmpty() }
            store.chooseNotShared(nobody)
            assertTrue(store.value.fieldErrors.isEmpty())
            store.close()
        }

    @Test
    fun anEntryIsBookedWithTheBooksSplitAndAKey() =
        runTest {
            val (store, form) = open()
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(form.copy(amount = "12.", category = "groceries", payee = " Beispiel Markt "))
            assertEquals("c9", store.await { it.savedId != null }.savedId)
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals(1200L, body.getValue("amountMinor").jsonPrimitive.longOrNull)
            assertEquals("groceries", body.getValue("category").jsonPrimitive.content)
            assertEquals("Beispiel Markt", body.getValue("title").jsonPrimitive.content)
            assertEquals("Beispiel Markt", body.getValue("payee").jsonPrimitive.content)
            assertEquals("b1", body.getValue("bookId").jsonPrimitive.content)
            assertEquals("u1", body.getValue("paidByUserId").jsonPrimitive.content)
            assertNull(body["splitMode"])
            assertNull(body["participantIds"])
            assertTrue(
                body
                    .getValue("idempotencyKey")
                    .jsonPrimitive.content.length in 8..128,
            )
            assertEquals("b1", app.settings.load("costs.quickBook"))
            store.close()
        }

    @Test
    fun theTitleIsWhatWasTypedElseThePayeeElseTheCategory() =
        runTest {
            val (store, form) = open()
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(form.copy(amount = "5", category = "dining", title = "Znacht"))
            store.await { it.savedId != null }
            assertEquals(
                "Znacht",
                server
                    .requestsTo("POST", "/api/v1/costs")
                    .last()
                    .json
                    .getValue("title")
                    .jsonPrimitive.content,
            )
            store.close()

            val (second, secondForm) = open()
            second.save(secondForm.copy(amount = "5", category = "dining"))
            second.await { it.savedId != null }
            assertEquals(
                costCategoryLabel("dining"),
                server
                    .requestsTo("POST", "/api/v1/costs")
                    .last()
                    .json
                    .getValue("title")
                    .jsonPrimitive.content,
            )
            second.close()
        }

    @Test
    fun narrowingWhoItIsForBooksAnEqualSplitAmongThem() =
        runTest {
            val (store, form) = open("b2")
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            val narrowed = store.toggleParticipant(form, "u2")
            assertEquals(false, narrowed.notShared)
            store.save(narrowed.copy(amount = "5", category = "gifts"))
            store.await { it.savedId != null }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals("equal", body.getValue("splitMode").jsonPrimitive.content)
            assertEquals(listOf("u1"), body.getValue("participantIds").jsonArray.map { it.jsonPrimitive.content })
            store.close()
        }

    @Test
    fun nobodyTickedIsNotGuessedUntilNotSharedIsChosen() =
        runTest {
            val (store, form) = open()
            val nobody = store.toggleParticipant(store.toggleParticipant(form, "u1"), "u2").copy(amount = "5", category = "gifts")
            val view = store.view(nobody, false)
            assertTrue(view.unchosen)
            assertEquals(false, view.notSharedOn)
            assertEquals(tr("quick_split_unchosen"), view.splitText)
            store.save(nobody)
            assertEquals(tr("quick_split_unchosen"), store.await { it.fieldErrors.isNotEmpty() }.fieldErrors["participants"])
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())

            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            val none = store.chooseNotShared(nobody)
            assertTrue(store.view(none, false).notSharedOn)
            assertEquals(tr("quick_split_none"), store.view(none, false).splitText)
            store.save(none)
            store.await { it.savedId != null }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals("none", body.getValue("splitMode").jsonPrimitive.content)
            store.close()
        }

    @Test
    fun theSplitSentenceSaysWhatTheChipsMean() =
        runTest {
            val (store, form) = open()
            assertEquals(tr("quick_split_equal_all"), store.view(form, false).splitText)
            assertEquals(tr("quick_split_equal_some", "names" to "Anna"), store.view(store.toggleParticipant(form, "u2"), false).splitText)
            assertEquals(tr("quick_split_ownership"), store.view(store.withBook(form, "b2"), false).splitText)
            store.close()
        }

    @Test
    fun anotherBookResetsWhoItIsForUnlessTheChipsWereTouched() =
        runTest {
            val (store, form) = open()
            val touched = store.toggleParticipant(form, "u2")
            assertEquals(listOf("u1"), store.withBook(touched, "b2").participants)
            assertEquals(listOf("u1", "u2"), store.withBook(form, "b2").participants)
            store.close()
        }

    @Test
    fun noAnswerQueuesTheEntryAndTheSendUsesItsKey() =
        runTest {
            val (store, form) = open()
            server.offline = true
            store.save(form.copy(amount = "5", category = "gifts"))
            val queued = store.await { it.queued }
            assertNull(queued.error)
            assertFalse(queued.saving)
            assertNull(queued.savedId)
            val item =
                app.outbox.state.value.items
                    .single()

            server.offline = false
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            app.outbox.sendNow()
            app.outbox.state
                .awaitValue { it.items.isEmpty() }
            val sent = server.requestsTo("POST", "/api/v1/costs")
            assertEquals(1, sent.size)
            assertEquals(
                item.key,
                sent
                    .single()
                    .json
                    .getValue("idempotencyKey")
                    .jsonPrimitive.content,
            )
            store.close()
        }

    @Test
    fun anAnswerOfTheServerIsNotQueued() =
        runTest {
            val (store, form) = open()
            server.onError("POST", "/api/v1/costs", HttpStatusCode.BadRequest, "validation_failed", "Ungueltig")
            store.save(form.copy(amount = "5", category = "gifts"))
            val state = store.await { !it.saving && it.error != null }
            assertFalse(state.queued)
            assertTrue(
                app.outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }

    @Test
    fun aKeyUsedForAnotherEntryIsExplainedAndRenewed() =
        runTest {
            val (store, form) = open()
            val filled = form.copy(amount = "5", category = "gifts")
            server.onError("POST", "/api/v1/costs", HttpStatusCode.Conflict, "conflict", details = """{"code":"idempotency_key_reused"}""")
            store.save(filled)
            val state = store.await { !it.saving && it.error != null }
            assertEquals(tr("quick_error_key_used"), state.error?.message)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(filled)
            store.await { it.savedId != null }
            val keys =
                server.requestsTo("POST", "/api/v1/costs").map {
                    it.json
                        .getValue("idempotencyKey")
                        .jsonPrimitive.content
                }
            assertEquals(2, keys.size)
            assertTrue(keys[0] != keys[1])
            store.close()
        }

    @Test
    fun theLoadFailingOffersARetry() =
        runTest {
            server.costsHousehold()
            server.onError("GET", "/api/v1/cost-books", HttpStatusCode.InternalServerError, "internal_error")
            val store = QuickEntryStore(app, null)
            val state = store.await { it.loadError != null }
            assertEquals(tr("m_error_server"), state.loadError?.message)
            assertNull(state.initial)
            store.close()
        }

    @Test
    fun splittingDifferentlyStartsFromWhatTheChipsSay() =
        runTest {
            val (store, form) = open("b2")
            assertNull(store.view(form, false).customSplit)
            val custom = store.withCustomSplit(form, true)
            assertTrue(custom.splitCustom)
            assertEquals(mapOf("u1" to "60", "u2" to "40"), custom.shares)
            assertEquals(tr("cost_shares_total_ok"), store.view(custom, false).customSplit?.status)

            val (some, someForm) = open()
            assertEquals(mapOf("u1" to "100", "u2" to ""), some.withCustomSplit(some.toggleParticipant(someForm, "u2"), true).shares)
            some.close()
            store.close()
        }

    @Test
    fun aCustomSplitInPercentSendsTheShares() =
        runTest {
            val (store, form) = open("b2")
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            val custom = store.withShare(store.withShare(store.withCustomSplit(form, true), "u1", "75"), "u2", "25")
            store.save(custom.copy(amount = "8", category = "gifts"))
            store.await { it.savedId != null }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals("custom", body.getValue("splitMode").jsonPrimitive.content)
            assertEquals(
                listOf(7500L, 2500L),
                body.getValue("shares").jsonArray.map {
                    it.jsonObject
                        .getValue("shareBps")
                        .jsonPrimitive.longOrNull
                },
            )
            assertNull(body["shareAmounts"])
            assertNull(body["participantIds"])
            store.close()
        }

    @Test
    fun aCustomSplitByAmountSendsTheParts() =
        runTest {
            val (store, form) = open()
            val typed = form.copy(amount = "12", category = "dining")
            val byAmount = store.withSplitBy(store.withCustomSplit(typed, true), "amount")
            assertEquals(mapOf("u1" to "6.00", "u2" to "6.00"), byAmount.shareAmounts)
            val partial = store.withShare(store.withShare(byAmount, "u1", "4"), "u2", "")
            store.save(partial)
            assertEquals(
                tr("cost_share_amounts_sum", "total" to "CHF 4.00", "amount" to "CHF 12.00"),
                store.await { it.fieldErrors.isNotEmpty() }.splitError,
            )
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())

            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            val filled = store.takeRest(partial, "u2")
            assertEquals("8.00", filled.shareAmounts["u2"])
            store.save(filled)
            store.await { it.savedId != null }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals("custom", body.getValue("splitMode").jsonPrimitive.content)
            assertNull(body["shares"])
            assertEquals(
                listOf("u1" to 400L, "u2" to 800L),
                body.getValue("shareAmounts").jsonArray.map {
                    it.jsonObject
                        .getValue("userId")
                        .jsonPrimitive.content to
                        it.jsonObject
                            .getValue("amountMinor")
                            .jsonPrimitive.longOrNull
                },
            )
            store.close()
        }

    @Test
    fun turningItOffGoesBackToTheChipsAndKeepsWhatWasTyped() =
        runTest {
            val (store, form) = open()
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            val custom = store.withShare(store.withCustomSplit(form, true), "u1", "80")
            val off = store.withCustomSplit(custom, false)
            assertNull(store.view(off, false).customSplit)
            assertEquals("80", store.withCustomSplit(off, true).shares["u1"])
            store.save(off.copy(amount = "5", category = "gifts"))
            store.await { it.savedId != null }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertNull(body["splitMode"])
            assertNull(body["shares"])
            store.close()
        }

    @Test
    fun aServerThatDoesNotKnowAmountsSaysSoInTheQuickEntry() =
        runTest {
            val (store, form) = open()
            server.onError(
                "POST",
                "/api/v1/costs",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"body":{"formErrors":["Unrecognized key: \"shareAmounts\""],"fieldErrors":{}}}""",
            )
            val byAmount = store.withSplitBy(store.withCustomSplit(form.copy(amount = "10", category = "gifts"), true), "amount")
            store.save(byAmount)
            val state = store.await { !it.saving && it.error != null }
            assertEquals(tr("form_check_fields"), state.error?.message)
            assertNull(state.splitError)
            assertEquals(tr("cost_share_amounts_unsupported"), store.view(byAmount, false).customSplit?.warning)
            store.save(byAmount)
            settle()
            assertEquals(1, server.requestsTo("POST", "/api/v1/costs").size)
            store.close()
        }

    @Test
    fun aPrefillFollowsTheChipsUntilThePersonTypes() =
        runTest {
            val (store, form) = open()
            val on = store.withCustomSplit(form, true)
            assertEquals(mapOf("u1" to "50", "u2" to "50"), on.shares)
            val again = store.withCustomSplit(store.toggleParticipant(store.withCustomSplit(on, false), "u2"), true)
            assertEquals(mapOf("u1" to "100", "u2" to ""), again.shares)
            val byAmount = store.withSplitBy(again.copy(amount = "12"), "amount")
            assertEquals(mapOf("u1" to "12.00", "u2" to ""), byAmount.shareAmounts)
            val reticked = store.withCustomSplit(store.toggleParticipant(store.withCustomSplit(byAmount, false), "u2"), true)
            assertEquals(
                listOf("6.00", "6.00"),
                store
                    .view(reticked, false)
                    .customSplit
                    ?.fields
                    ?.map { it.value },
            )

            val typed = store.withShare(on, "u1", "80")
            assertEquals("80", store.withCustomSplit(store.toggleParticipant(store.withCustomSplit(typed, false), "u2"), true).shares["u1"])
            store.close()
        }

    @Test
    fun aCustomSplitNeverSendsTheTickedPeople() =
        runTest {
            val (store, form) = open()
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            val custom = store.withCustomSplit(store.toggleParticipant(form.copy(amount = "10", category = "gifts"), "u2"), true)
            store.save(custom)
            store.await { it.savedId != null }
            val percent = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals("custom", percent.getValue("splitMode").jsonPrimitive.content)
            assertNull(percent["participantIds"])
            assertEquals(
                listOf(10000L),
                percent.getValue("shares").jsonArray.map {
                    it.jsonObject
                        .getValue("shareBps")
                        .jsonPrimitive.longOrNull
                },
            )
            store.close()

            val (second, secondForm) = open()
            val byAmount =
                second.withSplitBy(
                    second.withCustomSplit(second.toggleParticipant(secondForm.copy(amount = "10", category = "gifts"), "u2"), true),
                    "amount",
                )
            second.save(byAmount)
            second.await { it.savedId != null }
            val amount = server.requestsTo("POST", "/api/v1/costs").last().json
            assertNull(amount["participantIds"])
            assertNull(amount["shares"])
            assertEquals(1, amount.getValue("shareAmounts").jsonArray.size)
            second.close()
        }

    @Test
    fun leavingTheScreenMidSendLeavesTheEntryOnTheDeviceUnderTheSameKey() =
        runTest {
            val (store, form) = open()
            server.dropAnswers = true
            server.latencyMillis = 200
            store.save(form.copy(amount = "5", category = "gifts"))
            val sent = server.awaitRequest("POST", "/api/v1/costs")
            store.close()
            app.outbox.state.awaitValue { it.items.size == 1 && it.sendingId == null }
            val item =
                app.outbox.state.value.items
                    .single()
            assertEquals(
                sent.json
                    .getValue("idempotencyKey")
                    .jsonPrimitive.content,
                item.key,
            )

            server.dropAnswers = false
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.OK)
            app.outbox.sendNow()
            app.outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(
                listOf(item.key, item.key),
                server.requestsTo("POST", "/api/v1/costs").map {
                    it.json
                        .getValue("idempotencyKey")
                        .jsonPrimitive.content
                },
            )
        }

    @Test
    fun anEntrySentRightAwayShowsNoQueuedNoticeAndLeavesNothingBehind() =
        runTest {
            val (store, form) = open()
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(form.copy(amount = "5", category = "gifts"))
            val state = store.await { it.savedId != null }
            assertFalse(state.queued)
            assertEquals("c9", state.savedId)
            assertTrue(
                app.outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }

    @Test
    fun withoutAnOutboxANoAnswerShowsTheNetworkErrorAndTheRetryUsesTheSameKey() =
        runTest {
            val bare = TestApp(keepOffline = false).also { it.signIn() }
            extra += bare
            bare.costsHousehold()
            bare.on("GET", "/api/v1/costs/recent-categories", """{"entriesPerBook":100,"items":[]}""")
            val store = QuickEntryStore(bare.app, null)
            val form = assertNotNull(store.await { it.initial != null }.initial).copy(amount = "5", category = "gifts")
            bare.dropAnswers = true
            store.save(form)
            val failed = store.await { !it.saving && it.error != null }
            assertFalse(failed.queued)
            assertEquals(tr("quick_error_network"), failed.error?.message)

            bare.dropAnswers = false
            bare.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.OK)
            store.save(form)
            store.await { it.savedId != null }
            val keys =
                bare.requestsTo("POST", "/api/v1/costs").map {
                    it.json
                        .getValue("idempotencyKey")
                        .jsonPrimitive.content
                }
            assertEquals(2, keys.size)
            assertEquals(keys[0], keys[1])
            store.close()
        }
}
