package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.feature.costsplit.settle
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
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

class CostEditStoreTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun serve(entry: String? = null) {
        server.costsHousehold()
        server.on(
            "GET",
            "/api/v1/cost-tags",
            """{"items":[{"id":"t1","name":"Fest","color":"blue","entryCount":1,"createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}]}""",
        )
        server.on("GET", "/api/v1/assets", page())
        entry?.let { server.on("GET", "/api/v1/costs/c1", it) }
    }

    /** A new entry with a category picked; [category] empty is how the form really starts. */
    private suspend fun newStore(
        book: String? = null,
        asset: String? = null,
        category: String = "other",
    ): Pair<CostEditStore, CostForm> {
        serve()
        val store = CostEditStore(app, null, book, asset)
        val form = assertNotNull(store.await { it.initial != null }.initial)
        return store to if (category.isEmpty()) form else form.copy(category = category)
    }

    private suspend fun editStore(entry: String = costEntry("c1", payee = "Beispiel Markt")): Pair<CostEditStore, CostForm> {
        serve(entry)
        val store = CostEditStore(app, "c1", null, null)
        val form = assertNotNull(store.await { it.initial != null }.initial)
        return store to form
    }

    @Test
    fun aNewEntryStartsInTheDefaultBookPaidByMe() =
        runTest {
            val (store, form) = newStore(category = "")
            val state = store.value
            assertEquals("b1", form.bookId)
            assertEquals("equal", form.splitMode)
            assertEquals("CHF", form.currency)
            assertEquals("u1", form.paidByUserId)
            assertEquals(listOf("u1", "u2"), form.participants)
            assertEquals("", form.category)
            assertTrue(form.countsAsExpense)
            assertFalse(state.handedOver)
            assertEquals(mapOf("u1" to "50", "u2" to "50"), form.shares)
            assertEquals(listOf("b1", "b2"), state.books.map { it.id })
            assertEquals(listOf("Fest"), state.tags.map { it.name })
            assertTrue(state.isNew)
            store.close()
        }

    @Test
    fun aRequestedBookAndDeviceAreTaken() =
        runTest {
            val (store, form) = newStore(book = "b2", asset = "a7")
            assertEquals("b2", form.bookId)
            assertEquals("ownership", form.splitMode)
            assertEquals("a7", form.assetId)
            store.close()
        }

    @Test
    fun pickingABookChangesTheSplitUnlessThePersonChoseOne() =
        runTest {
            val (store, form) = newStore()
            val moved = store.withBook(form, "b2")
            assertEquals("ownership", moved.splitMode)
            assertEquals("b2", moved.bookId)
            val chosen = store.withSplitMode(form, "custom")
            assertEquals("custom", store.withBook(chosen, "b2").splitMode)
            assertEquals(form, store.withBook(form, "unknown"))
            store.close()
        }

    @Test
    fun theExpenseFlagFollowsTheCategoryUntilItIsSetByHand() =
        runTest {
            val (store, form) = newStore()
            val mortgage = store.withCategory(form, "mortgage_principal")
            assertEquals(false, mortgage.countsAsExpense)
            assertEquals(true, store.withCategory(mortgage, "groceries").countsAsExpense)
            val byHand = store.withCounts(form, false)
            assertEquals(false, store.withCategory(byHand, "groceries").countsAsExpense)
            store.close()
        }

    @Test
    fun savingWithoutTitleOrAmountAsksNoServer() =
        runTest {
            val (store, form) = newStore(category = "")
            store.save(form.copy(title = "  ", amount = "abc"))
            val state = store.await { it.fieldErrors.isNotEmpty() }
            assertEquals(tr("m_field_required"), state.fieldErrors["title"])
            assertEquals(tr("cost_amount_invalid", "decimals" to 2), state.fieldErrors["amountMinor"])
            assertEquals(tr("quick_category_required"), state.fieldErrors["category"])
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())
            assertNull(state.savedId)
            store.close()
        }

    @Test
    fun creatingSendsMinorUnitsAndTheTrimmedFields() =
        runTest {
            val (store, form) = newStore()
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(
                form.copy(
                    title = " Velo-Service ",
                    amount = "1'234,5",
                    category = "maintenance",
                    payee = " Beispiel Velo ",
                    notes = "  ",
                    tagIds = listOf("t1"),
                    date = "2026-11-05",
                ),
            )
            assertEquals("c9", store.await { it.savedId != null }.savedId)
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals("Velo-Service", body.getValue("title").jsonPrimitive.content)
            assertEquals(123450L, body.getValue("amountMinor").jsonPrimitive.longOrNull)
            assertEquals("CHF", body.getValue("currency").jsonPrimitive.content)
            assertEquals("2026-11-05", body.getValue("date").jsonPrimitive.content)
            assertEquals("b1", body.getValue("bookId").jsonPrimitive.content)
            assertEquals("maintenance", body.getValue("category").jsonPrimitive.content)
            assertEquals("Beispiel Velo", body.getValue("payee").jsonPrimitive.content)
            assertNull(body["notes"])
            assertEquals("u1", body.getValue("paidByUserId").jsonPrimitive.content)
            assertEquals("equal", body.getValue("splitMode").jsonPrimitive.content)
            assertNull(body["participantIds"])
            assertNull(body["shares"])
            assertEquals(true, body.getValue("countsAsExpense").jsonPrimitive.booleanOrNull)
            assertEquals("unknown", body.getValue("deductible").jsonPrimitive.content)
            assertEquals(JsonArray(listOf(JsonPrimitive("t1"))), body.getValue("tagIds"))
            store.close()
        }

    @Test
    fun aRefundIsBookedNegativeAndAnEqualSplitCanBeNarrowed() =
        runTest {
            val (store, form) = newStore()
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(store.toggleParticipant(form.copy(title = "Rückerstattung", amount = "10", refund = true), "u2"))
            store.await { it.savedId != null }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals(-1000L, body.getValue("amountMinor").jsonPrimitive.longOrNull)
            assertEquals(listOf("u1"), body.getValue("participantIds").jsonArray.map { it.jsonPrimitive.content })
            store.close()
        }

    @Test
    fun anEqualSplitNeedsAtLeastOnePerson() =
        runTest {
            val (store, form) = newStore()
            val nobody = store.toggleParticipant(store.toggleParticipant(form.copy(title = "x", amount = "1"), "u1"), "u2")
            store.save(nobody)
            assertEquals(tr("cost_for_whom_none"), store.await { it.fieldErrors.isNotEmpty() }.fieldErrors["participantIds"])
            store.close()
        }

    @Test
    fun aCustomSplitMustAddUpToOneHundredPercent() =
        runTest {
            val (store, form) = newStore()
            val custom = store.withSplitMode(form.copy(title = "Möbel", amount = "100"), "custom")
            store.save(custom.copy(shares = mapOf("u1" to "70", "u2" to "20")))
            val state = store.await { it.fieldErrors.isNotEmpty() }
            assertEquals(tr("cost_shares_sum", "total" to "90"), state.fieldErrors["shares"])
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())

            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(custom.copy(shares = mapOf("u1" to "70", "u2" to "30")))
            store.await { it.savedId != null }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals("custom", body.getValue("splitMode").jsonPrimitive.content)
            val shares = body.getValue("shares").jsonArray.map { it.toString() }
            assertEquals(2, shares.size)
            assertTrue(shares[0].contains("\"userId\":\"u1\"") && shares[0].contains("7000"))
            store.close()
        }

    @Test
    fun theFormPreviewsEachPersonsPartLikeTheServerBooksIt() =
        runTest {
            val (store, form) = newStore()
            val equal = store.view(form.copy(amount = "100"))
            assertEquals(listOf("CHF 50.00", "CHF 50.00"), equal.preview.map { it.amount })
            assertTrue(equal.showParticipants)
            assertEquals(tr("cost_split_equal_everyone_hint"), equal.splitHint)

            val ownership = store.view(form.copy(amount = "100.01", splitMode = "ownership"))
            assertEquals(listOf("CHF 60.01", "CHF 40.00"), ownership.preview.map { it.amount })
            assertEquals(listOf("60 %", "40 %"), ownership.preview.map { it.percent })

            assertNull(equal.customSplit)
            val custom = store.view(form.copy(amount = "10", splitMode = "custom", shares = mapOf("u1" to "75", "u2" to "20")))
            val shares = assertNotNull(custom.customSplit)
            assertEquals(tr("cost_shares_missing", "percent" to "5"), shares.status)
            assertEquals(false, shares.ok)
            assertEquals(tr("cost_split_custom_hint"), custom.splitHint)
            val over = store.view(form.copy(amount = "10", splitMode = "custom", shares = mapOf("u1" to "75", "u2" to "30")))
            assertEquals(tr("cost_shares_over", "percent" to "5"), over.customSplit?.status)
            val ok = store.view(form.copy(amount = "10", splitMode = "custom", shares = mapOf("u1" to "75", "u2" to "25")))
            assertEquals(tr("cost_shares_total_ok"), ok.customSplit?.status)
            assertEquals(true, ok.customSplit?.ok)
            assertEquals(listOf("CHF 7.50", "CHF 2.50"), ok.preview.map { it.amount })

            assertTrue(store.view(form.copy(amount = "x")).preview.isEmpty())
            assertTrue(store.view(form.copy(amount = "5", splitMode = "none")).preview.isEmpty())
            assertEquals(false, store.view(form.copy(bookId = "b1")).taxClassApplies)
            assertEquals(true, store.view(form.copy(bookId = "b2")).taxClassApplies)
            store.close()
        }

    @Test
    fun theTaxClassIsOnlySentForATaxRelevantBook() =
        runTest {
            val (store, form) = newStore()
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(form.copy(title = "Heizung", amount = "5", deductible = "maintenance", bookId = "b1"))
            store.await { it.savedId != null }
            assertEquals(
                "unknown",
                server
                    .requestsTo("POST", "/api/v1/costs")
                    .single()
                    .json
                    .getValue("deductible")
                    .jsonPrimitive.content,
            )
            store.close()
        }

    @Test
    fun serverFieldErrorsLandInFieldErrors() =
        runTest {
            val (store, form) = newStore()
            server.onError(
                "POST",
                "/api/v1/costs",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"body":{"formErrors":[],"fieldErrors":{"bookId":["Book is archived"]}}}""",
            )
            store.save(form.copy(title = "x", amount = "1"))
            val state = store.await { !it.saving && it.fieldErrors.isNotEmpty() }
            assertEquals(mapOf("bookId" to "Book is archived"), state.fieldErrors)
            assertNull(state.error)
            assertNull(state.savedId)
            store.close()
        }

    @Test
    fun anOtherFailureIsShownAsTheError() =
        runTest {
            val (store, form) = newStore()
            server.onError("POST", "/api/v1/costs", HttpStatusCode.InternalServerError, "internal_error")
            store.save(form.copy(title = "x", amount = "1"))
            val state = store.await { !it.saving && it.error != null }
            assertEquals(tr("m_error_server"), state.error?.message)
            assertTrue(state.fieldErrors.isEmpty())
            store.close()
        }

    @Test
    fun editingStartsFromTheEntry() =
        runTest {
            val (store, form) = editStore()
            assertEquals("Wocheneinkauf", form.title)
            assertEquals("42.50", form.amount)
            assertEquals(false, form.refund)
            assertEquals("groceries", form.category)
            assertEquals("Beispiel Markt", form.payee)
            assertEquals("equal", form.splitMode)
            assertEquals(listOf("u1", "u2"), form.participants)
            assertEquals(false, store.value.isNew)
            store.close()
        }

    @Test
    fun editingARefundShowsThePositiveAmountWithTheSwitchOn() =
        runTest {
            val (store, form) = editStore(costEntry("c1", amountMinor = -1250))
            assertEquals("12.50", form.amount)
            assertEquals(true, form.refund)
            store.close()
        }

    @Test
    fun savingWithoutChangesAsksNoServer() =
        runTest {
            val (store, form) = editStore()
            store.save(form)
            assertEquals("c1", store.await { it.savedId != null }.savedId)
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())
            store.close()
        }

    @Test
    fun updatingSendsOnlyWhatChanged() =
        runTest {
            val (store, form) = editStore()
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            store.save(form.copy(title = "Einkauf", payee = "", notes = "Neu"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("title", "payee", "notes"), body.keys)
            assertEquals("Einkauf", body.getValue("title").jsonPrimitive.content)
            assertEquals(JsonNull, body["payee"])
            assertEquals("Neu", body.getValue("notes").jsonPrimitive.content)
            store.close()
        }

    @Test
    fun aNewCategoryAlwaysCarriesTheExpenseFlag() =
        runTest {
            val (store, form) = editStore()
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            store.save(store.withCategory(form, "household"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("category", "countsAsExpense"), body.keys)
            store.close()
        }

    @Test
    fun theAmountIsOnlySentWhenItChanged() =
        runTest {
            val (store, form) = editStore()
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            store.save(form.copy(amount = "50"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("amountMinor"), body.keys)
            assertEquals(5000L, body.getValue("amountMinor").jsonPrimitive.longOrNull)
            store.close()
        }

    @Test
    fun theSplitIsOnlySentWhenThePersonChangedIt() =
        runTest {
            val (store, form) = editStore()
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            store.save(store.withSplitMode(form, "ownership"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("splitMode"), body.keys)
            assertEquals("ownership", body.getValue("splitMode").jsonPrimitive.content)
            store.close()
        }

    @Test
    fun narrowingAnEqualSplitSendsTheParticipants() =
        runTest {
            val (store, form) = editStore()
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            store.save(store.toggleParticipant(form, "u2"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals("equal", body.getValue("splitMode").jsonPrimitive.content)
            assertEquals(listOf("u1"), body.getValue("participantIds").jsonArray.map { it.jsonPrimitive.content })
            store.close()
        }

    @Test
    fun tagsAreSentAsAWholeWhenTheyChange() =
        runTest {
            val (store, form) = editStore()
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            store.save(store.toggleTag(form, "t1"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("tagIds"), body.keys)
            store.close()
        }

    @Test
    fun anEntryOfTheFuelLogKeepsAmountDateAndDevice() =
        runTest {
            val (store, form) = editStore(costEntry("c1", fuelLogId = "f1", category = "fuel", assetId = "a1", assetName = "Auto"))
            assertTrue(store.value.fuelOwned)
            assertNotNull(store.value.fuelNote)
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            store.save(form.copy(amount = "99", date = "2026-01-01", assetId = "", title = "Tanken"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("title"), body.keys)
            store.close()
        }

    @Test
    fun aMissingEntryIsALoadError() =
        runTest {
            serve()
            val store = CostEditStore(app, "gone", null, null)
            val state = store.await { !it.loading }
            assertEquals(tr("m_error_not_found"), state.loadError?.message)
            assertNull(state.initial)
            store.close()
        }

    @Test
    fun tagsAreCappedAtTen() =
        runTest {
            val (store, form) = newStore()
            var current = form
            (1..12).forEach { current = store.toggleTag(current, "t$it") }
            assertEquals(10, current.tagIds.size)
            assertEquals(9, store.toggleTag(current, "t1").tagIds.size)
            store.close()
        }

    private fun amountsOf(body: JsonObject): List<Pair<String, Long?>> =
        body.getValue("shareAmounts").jsonArray.map {
            it.jsonObject
                .getValue("userId")
                .jsonPrimitive.content to
                it.jsonObject
                    .getValue("amountMinor")
                    .jsonPrimitive.longOrNull
        }

    private fun amountEntry(
        amountMinor: Long = 100000,
        title: String = "Möbel",
    ): String {
        val sign = if (amountMinor < 0) -1 else 1
        return costEntry(
            "c1",
            title = title,
            amountMinor = amountMinor,
            splitMode = "custom",
            customSplitBy = "amount",
            shares =
                """[{"userId":"u1","userName":"Anna","shareBps":3333,"amountMinor":${33333 * sign}},
                    {"userId":"u2","userName":"Ben","shareBps":6667,"amountMinor":${66667 * sign}}]""",
        )
    }

    @Test
    fun aSplitByAmountSendsTheExactParts() =
        runTest {
            val (store, form) = newStore()
            val custom = store.withSplitBy(store.withSplitMode(form.copy(title = "Möbel", amount = "1000"), "custom"), "amount")
            assertEquals("amount", custom.customSplitBy)
            assertEquals(mapOf("u1" to "500.00", "u2" to "500.00"), custom.shareAmounts)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(store.withShare(store.withShare(custom, "u1", "333.33"), "u2", "666.67"))
            store.await { it.savedId != null }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals("custom", body.getValue("splitMode").jsonPrimitive.content)
            assertNull(body["shares"])
            assertEquals(listOf("u1" to 33333L, "u2" to 66667L), amountsOf(body))
            store.close()
        }

    @Test
    fun aRefundByAmountSendsPositiveParts() =
        runTest {
            val (store, form) = newStore()
            val custom =
                store.withSplitBy(
                    store.withSplitMode(form.copy(title = "Gutschrift", amount = "10", refund = true), "custom"),
                    "amount",
                )
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(store.withShare(store.withShare(custom, "u1", ""), "u2", "10"))
            store.await { it.savedId != null }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals(-1000L, body.getValue("amountMinor").jsonPrimitive.longOrNull)
            assertEquals(listOf("u2" to 1000L), amountsOf(body))
            store.close()
        }

    @Test
    fun amountsThatDoNotAddUpAreRefusedBeforeTheServer() =
        runTest {
            val (store, form) = newStore()
            val custom = store.withSplitBy(store.withSplitMode(form.copy(title = "Möbel", amount = "100"), "custom"), "amount")
            store.save(store.withShare(store.withShare(custom, "u1", "30"), "u2", "60"))
            val state = store.await { it.fieldErrors.isNotEmpty() }
            val message = tr("cost_share_amounts_sum", "total" to "CHF 90.00", "amount" to "CHF 100.00")
            assertEquals(message, state.fieldErrors["shareAmounts"])
            assertEquals(message, state.splitError)
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())
            store.close()
        }

    @Test
    fun theSplitEditorSpreadsAndFillsTheRest() =
        runTest {
            val (store, form) = newStore()
            val custom = store.withSplitBy(store.withSplitMode(form.copy(amount = "100.01"), "custom"), "amount")
            assertEquals(mapOf("u1" to "50.01", "u2" to "50.00"), store.equalizeShares(store.withShare(custom, "u1", "1")).shareAmounts)
            val open = store.withShare(store.withShare(custom, "u1", "20"), "u2", "")
            val view = assertNotNull(store.view(open).customSplit)
            assertEquals(tr("cost_share_amounts_rest", "amount" to "CHF 80.01"), view.fields[1].restLabel)
            assertEquals("80.01", store.takeRest(open, "u2").shareAmounts["u2"])
            store.close()
        }

    @Test
    fun thePreviewShowsTheTypedAmountsNotARoundingOfThePercent() =
        runTest {
            val (store, form) = newStore()
            val custom =
                form.copy(
                    amount = "1000",
                    splitMode = "custom",
                    customSplitBy = "amount",
                    shareAmounts =
                        mapOf(
                            "u1" to "333.33",
                            "u2" to "666.67",
                        ),
                    sharesTypedIn = "amount",
                )
            val view = store.view(custom)
            assertEquals(listOf("CHF 333.33", "CHF 666.67"), view.preview.map { it.amount })
            assertEquals(listOf("33.33 %", "66.67 %"), view.preview.map { it.percent })
            assertEquals(tr("cost_split_custom_amount_hint"), view.splitHint)
            assertEquals(true, view.customSplit?.byAmount)
            assertTrue(store.view(custom.copy(amount = "1200")).preview.isEmpty())
            store.close()
        }

    @Test
    fun editingASplitByAmountStartsWithTheStoredParts() =
        runTest {
            val (store, form) = editStore(amountEntry(amountMinor = -100000))
            assertEquals("custom", form.splitMode)
            assertEquals("amount", form.customSplitBy)
            assertEquals(mapOf("u1" to "333.33", "u2" to "666.67"), form.shareAmounts)
            assertEquals(mapOf("u1" to "33.33", "u2" to "66.67"), form.shares)
            assertEquals("amount", form.sharesTypedIn)
            assertEquals(true, store.view(form).customSplit?.ok)
            assertNull(store.view(form).customSplit?.warning)
            store.close()
        }

    @Test
    fun aCustomSplitOfAnOlderServerStartsInPercent() =
        runTest {
            val shares = """[{"userId":"u1","userName":"Anna","shareBps":7000,"amountMinor":2975},
                {"userId":"u2","userName":"Ben","shareBps":3000,"amountMinor":1275}]"""
            val (store, form) = editStore(costEntry("c1", splitMode = "custom", shares = shares))
            assertEquals("percent", form.customSplitBy)
            assertEquals("percent", form.sharesTypedIn)
            assertEquals(mapOf("u1" to "70", "u2" to "30"), form.shares)
            assertTrue(form.shareAmounts.values.all { it.isEmpty() })
            assertNull(store.view(form).customSplit?.warning)
            val byAmount = store.withSplitBy(form, "amount")
            assertEquals(tr("cost_share_amounts_unsupported"), store.view(byAmount).customSplit?.warning)
            store.save(byAmount)
            val state = store.await { it.error != null }
            assertEquals(tr("form_check_fields"), state.error?.message)
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())

            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1", splitMode = "custom", shares = shares))
            store.save(store.withShare(store.withSplitBy(byAmount, "percent"), "u1", "60").let { store.withShare(it, "u2", "40") })
            store.await { it.savedId != null }
            assertEquals(
                setOf("shares"),
                server
                    .requestsTo("PATCH", "/api/v1/costs/c1")
                    .single()
                    .json.keys,
            )
            store.close()
        }

    @Test
    fun anUnchangedSplitByAmountIsNotSentAgain() =
        runTest {
            val (store, form) = editStore(amountEntry())
            store.save(form)
            assertEquals("c1", store.await { it.savedId != null }.savedId)
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())
            store.close()

            val (titled, titledForm) = editStore(amountEntry())
            server.on("PATCH", "/api/v1/costs/c1", amountEntry(title = "Sofa"))
            titled.save(titledForm.copy(title = "Sofa"))
            titled.await { it.savedId != null }
            assertEquals(
                setOf("title"),
                server
                    .requestsTo("PATCH", "/api/v1/costs/c1")
                    .single()
                    .json.keys,
            )
            titled.close()
        }

    @Test
    fun aRefundOfTheSameSizeKeepsTheParts() =
        runTest {
            val (store, form) = editStore(amountEntry())
            server.on("PATCH", "/api/v1/costs/c1", amountEntry(amountMinor = -100000))
            store.save(form.copy(refund = true))
            store.await { it.savedId != null }
            assertEquals(
                setOf("amountMinor"),
                server
                    .requestsTo("PATCH", "/api/v1/costs/c1")
                    .single()
                    .json.keys,
            )
            store.close()
        }

    @Test
    fun aNewAmountNeedsPartsThatAddUpToIt() =
        runTest {
            val (store, form) = editStore(amountEntry())
            val resized = form.copy(amount = "1200")
            store.save(resized)
            val state = store.await { it.fieldErrors.isNotEmpty() }
            assertEquals(
                tr("cost_share_amounts_sum", "total" to Money.format(100000, "CHF"), "amount" to Money.format(120000, "CHF")),
                state.fieldErrors["shareAmounts"],
            )
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())

            server.on("PATCH", "/api/v1/costs/c1", amountEntry(amountMinor = 120000))
            store.save(store.withShare(resized, "u2", "866.67"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("amountMinor", "shareAmounts"), body.keys)
            assertEquals(120000L, body.getValue("amountMinor").jsonPrimitive.longOrNull)
            assertEquals(listOf("u1" to 33333L, "u2" to 86667L), amountsOf(body))
            store.close()
        }

    @Test
    fun changedPartsAreSentWithoutTheMode() =
        runTest {
            val (store, form) = editStore(amountEntry())
            server.on("PATCH", "/api/v1/costs/c1", amountEntry())
            store.save(store.withShare(store.withShare(form, "u1", "400"), "u2", "600"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("shareAmounts"), body.keys)
            assertEquals(listOf("u1" to 40000L, "u2" to 60000L), amountsOf(body))
            store.close()
        }

    @Test
    fun switchingASplitByAmountToPercentSendsTheShares() =
        runTest {
            val (store, form) = editStore(amountEntry())
            server.on("PATCH", "/api/v1/costs/c1", amountEntry())
            val percent = store.withSplitBy(form, "percent")
            assertEquals(tr("cost_share_amounts_not_convertible"), store.view(percent).customSplit?.note)
            store.save(percent)
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("shares"), body.keys)
            assertEquals(
                listOf(3333L, 6667L),
                body.getValue("shares").jsonArray.map {
                    it.jsonObject
                        .getValue("shareBps")
                        .jsonPrimitive.longOrNull
                },
            )
            store.close()
        }

    @Test
    fun switchingAPercentSplitToAmountsSendsTheAmounts() =
        runTest {
            val shares = """[{"userId":"u1","userName":"Anna","shareBps":5000,"amountMinor":2125},
                {"userId":"u2","userName":"Ben","shareBps":5000,"amountMinor":2125}]"""
            val (store, form) = editStore(costEntry("c1", splitMode = "custom", customSplitBy = "percent", shares = shares))
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            val amounts = store.withSplitBy(form, "amount")
            assertEquals(mapOf("u1" to "21.25", "u2" to "21.25"), amounts.shareAmounts)
            store.save(amounts)
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("shareAmounts"), body.keys)
            assertEquals(listOf("u1" to 2125L, "u2" to 2125L), amountsOf(body))
            store.close()
        }

    @Test
    fun anotherModeLeavesTheAmountsBehind() =
        runTest {
            val (store, form) = editStore(amountEntry())
            server.on("PATCH", "/api/v1/costs/c1", amountEntry())
            store.save(store.withSplitMode(form, "equal"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("splitMode"), body.keys)
            store.close()
        }

    @Test
    fun aServerThatDoesNotKnowAmountsSaysSoAtTheSplit() =
        runTest {
            val (store, form) = newStore()
            server.onError(
                "POST",
                "/api/v1/costs",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"body":{"formErrors":["Unrecognized key: \"shareAmounts\""],"fieldErrors":{}}}""",
            )
            val custom = store.withSplitBy(store.withSplitMode(form.copy(title = "Möbel", amount = "100"), "custom"), "amount")
            assertNull(store.view(custom).customSplit?.warning)
            store.save(custom)
            val state = store.await { !it.saving && it.error != null }
            assertEquals(tr("form_check_fields"), state.error?.message)
            assertNull(state.splitError)
            assertEquals(tr("cost_share_amounts_unsupported"), store.view(custom).customSplit?.warning)
            store.save(custom)
            settle()
            assertEquals(1, server.requestsTo("POST", "/api/v1/costs").size)
            store.close()
        }

    @Test
    fun anUpdateRefusedByAnOlderServerIsExplainedToo() =
        runTest {
            val (store, form) = editStore()
            server.onError(
                "PATCH",
                "/api/v1/costs/c1",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"body":{"formErrors":["Unrecognized keys: \"shareAmounts\", \"x\""],"fieldErrors":{"title":["Too long"]}}}""",
            )
            val custom = store.withSplitBy(store.withSplitMode(form, "custom"), "amount")
            assertEquals(mapOf("u1" to "21.25", "u2" to "21.25"), custom.shareAmounts)
            store.save(custom)
            val state = store.await { !it.saving && it.error != null }
            assertEquals(tr("form_check_fields"), state.error?.message)
            assertEquals(mapOf("title" to "Too long"), state.fieldErrors)
            assertEquals(tr("cost_share_amounts_unsupported"), store.view(custom).customSplit?.warning)
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("splitMode", "shareAmounts"), body.keys)
            store.close()
        }

    @Test
    fun anEqualSplitOfOnePersonBecomesASplitByAmount() =
        runTest {
            val single = """[{"userId":"u1","userName":"Anna","shareBps":10000,"amountMinor":4250}]"""
            val (store, form) = editStore(costEntry("c1", splitMode = "equal", shares = single))
            assertEquals(listOf("u1"), form.participants)
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            val custom = store.withSplitBy(store.withSplitMode(form, "custom"), "amount")
            assertEquals(mapOf("u1" to "42.50", "u2" to ""), custom.shareAmounts)
            store.save(custom)
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/costs/c1").single().json
            assertEquals(setOf("splitMode", "shareAmounts"), body.keys)
            assertEquals("custom", body.getValue("splitMode").jsonPrimitive.content)
            assertEquals(listOf("u1" to 4250L), amountsOf(body))
            store.close()
        }

    @Test
    fun partsNobodyTypedFollowTheAmount() =
        runTest {
            val (store, form) = newStore()
            val typed =
                store
                    .withSplitMode(form.copy(title = "Möbel", amount = "100"), "custom")
                    .let { store.withShare(it, "u1", "70") }
                    .let { store.withShare(it, "u2", "30") }
            val byAmount = store.withSplitBy(typed, "amount")
            assertEquals(mapOf("u1" to "70.00", "u2" to "30.00"), byAmount.shareAmounts)
            val doubled = byAmount.copy(amount = "200")
            assertEquals(
                listOf("140.00", "60.00"),
                store
                    .view(doubled)
                    .customSplit
                    ?.fields
                    ?.map { it.value },
            )
            assertEquals(listOf("CHF 140.00", "CHF 60.00"), store.view(doubled).preview.map { it.amount })
            val roundTrip = store.withSplitBy(store.withSplitBy(doubled, "percent"), "amount")
            assertEquals(mapOf("u1" to "70", "u2" to "30"), store.withSplitBy(doubled, "percent").shares)
            assertEquals(mapOf("u1" to "140.00", "u2" to "60.00"), roundTrip.shareAmounts)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(doubled)
            store.await { it.savedId != null }
            assertEquals(listOf("u1" to 14000L, "u2" to 6000L), amountsOf(server.requestsTo("POST", "/api/v1/costs").single().json))
            store.close()
        }

    @Test
    fun partsTypedInOneCurrencyAreCheckedInTheNext() =
        runTest {
            val (store, form) = newStore()
            val typed =
                store
                    .withSplitBy(store.withSplitMode(form.copy(title = "Möbel", amount = "25"), "custom"), "amount")
                    .let { store.withShare(it, "u1", "12.50") }
                    .let { store.withShare(it, "u2", "12.50") }
            store.save(store.withCurrency(typed, "JPY"))
            assertEquals(tr("cost_amount_invalid", "decimals" to 0), store.await { it.fieldErrors.isNotEmpty() }.splitError)
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())
            store.close()
        }

    @Test
    fun anotherCurrencyAloneSendsNoParts() =
        runTest {
            val (store, form) = editStore(amountEntry())
            server.on("PATCH", "/api/v1/costs/c1", amountEntry())
            store.save(store.withCurrency(form, "EUR"))
            store.await { it.savedId != null }
            assertEquals(
                setOf("currency"),
                server
                    .requestsTo("PATCH", "/api/v1/costs/c1")
                    .single()
                    .json.keys,
            )
            store.close()
        }

    @Test
    fun theServersRefusalOfTheAmountsShowsAtTheSplit() =
        runTest {
            val (store, form) = newStore()
            server.onError(
                "POST",
                "/api/v1/costs",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"body":{"formErrors":[],"fieldErrors":{"shareAmounts":["The share amounts do not add up"]}}}""",
            )
            val custom = store.withSplitBy(store.withSplitMode(form.copy(title = "Möbel", amount = "100"), "custom"), "amount")
            store.save(custom)
            val state = store.await { !it.saving && it.fieldErrors.isNotEmpty() }
            assertEquals("The share amounts do not add up", state.splitError)
            assertNull(state.error)
            store.close()
        }

    @Test
    fun aNewEntryWithoutTheServerWaitsOnTheDeviceAndIsSentWithItsKey() =
        runTest {
            val (store, form) = newStore()
            server.offline = true
            store.save(form.copy(title = "Velo-Service", amount = "12.50", category = "maintenance"))
            val state = store.await { it.queued }
            assertNull(state.error)
            assertNull(state.savedId)
            assertFalse(state.saving)
            val item =
                app.outbox.state.value.items
                    .single()

            server.offline = false
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            app.outbox.sendNow()
            app.outbox.state.awaitValue { it.items.isEmpty() }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals(item.key, body.getValue("idempotencyKey").jsonPrimitive.content)
            assertEquals("Velo-Service", body.getValue("title").jsonPrimitive.content)
            assertEquals(1250L, body.getValue("amountMinor").jsonPrimitive.longOrNull)
            store.close()
        }

    @Test
    fun aRefusalOfTheServerIsNotQueued() =
        runTest {
            val (store, form) = newStore()
            server.onError("POST", "/api/v1/costs", HttpStatusCode.Forbidden, "forbidden")
            store.save(form.copy(title = "Möbel", amount = "100"))
            val state = store.await { !it.saving && it.error != null }
            assertFalse(state.queued)
            assertTrue(
                app.outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }

    @Test
    fun theKeyOfADraftSurvivesARefusalAndIsRenewedWhenTheServerSaidItWasTaken() =
        runTest {
            val (store, form) = newStore()
            val filled = form.copy(title = "Möbel", amount = "100")
            server.onError("POST", "/api/v1/costs", HttpStatusCode.Forbidden, "forbidden")
            store.save(filled)
            store.await { !it.saving && it.error != null }
            store.save(filled)
            server.awaitUntil { server.requestsTo("POST", "/api/v1/costs").size >= 2 }
            store.await { !it.saving }
            server.onError("POST", "/api/v1/costs", HttpStatusCode.Conflict, "conflict", details = """{"code":"idempotency_key_reused"}""")
            store.save(filled)
            val state = store.await { !it.saving && it.error?.message == tr("quick_error_key_used") }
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
            assertEquals(4, keys.size)
            assertEquals(keys[0], keys[1])
            assertEquals(keys[1], keys[2])
            assertTrue(keys[3] != keys[2])
            store.close()
        }

    @Test
    fun anEntryThatWaitsIsChangedInTheFormAndSentAgainWithItsKey() =
        runTest {
            serve()
            val request =
                CostsCreateRequest(
                    bookId = "b2",
                    date = "2026-11-05",
                    title = "Velo-Service",
                    amountMinor = 12500,
                    currency = "CHF",
                    category = "maintenance",
                    payee = "Beispiel Velo",
                    paidByUserId = "u2",
                    splitMode = "equal",
                    participantIds = listOf("u1", "u2"),
                )
            val outboxId = assertNotNull(app.outbox.addCost(request, "outbox-key-0001"))
            val store = CostEditStore(app, null, null, null, outboxId)
            val form = assertNotNull(store.await { it.initial != null }.initial)
            assertEquals("Velo-Service", form.title)
            assertEquals("125", form.amount.removeSuffix(".00"))
            assertEquals("b2", form.bookId)
            assertEquals("u2", form.paidByUserId)
            assertEquals("Beispiel Velo", form.payee)
            assertEquals("maintenance", form.category)

            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(form.copy(title = "Velo-Service gross"))
            assertEquals(outboxId, store.await { it.savedId != null }.savedId)
            app.outbox.state.awaitValue { it.items.isEmpty() }
            val body = server.requestsTo("POST", "/api/v1/costs").single().json
            assertEquals("outbox-key-0001", body.getValue("idempotencyKey").jsonPrimitive.content)
            assertEquals("Velo-Service gross", body.getValue("title").jsonPrimitive.content)
            store.close()
        }

    @Test
    fun anEntryThatWasSentMeanwhileCannotBeChangedAnyMore() =
        runTest {
            serve()
            val request = CostsCreateRequest(title = "Velo-Service", amountMinor = 12500, category = "maintenance")
            val outboxId = assertNotNull(app.outbox.addCost(request, "outbox-key-0002"))
            val store = CostEditStore(app, null, null, null, outboxId)
            val form = assertNotNull(store.await { it.initial != null }.initial)
            app.outbox.discard(outboxId)
            store.save(form)
            val state = store.await { !it.saving && it.error != null }
            assertEquals(tr("m_outbox_gone"), state.error?.message)
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())
            store.close()
        }

    @Test
    fun theFormOpensWithoutTheServerFromWhatTheDeviceKept() =
        runTest {
            newStore().first.close()
            server.offline = true
            val store = CostEditStore(app, null, null, null)
            val state = store.await { !it.loading }
            assertNull(state.loadError)
            assertNotNull(state.initial)
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            assertEquals(listOf("b1", "b2"), state.books.map { it.id })
            store.close()
        }

    @Test
    fun leavingTheFormMidSendLeavesTheEntryOnTheDeviceUnderTheSameKey() =
        runTest {
            val (store, form) = newStore()
            server.dropAnswers = true
            server.latencyMillis = 200
            store.save(form.copy(title = "Velo-Service", amount = "12.50", category = "maintenance"))
            val sent = server.awaitRequest("POST", "/api/v1/costs")
            store.close()
            app.outbox.state.awaitValue { it.items.size == 1 && it.sendingId == null }
            assertEquals(
                sent.json
                    .getValue("idempotencyKey")
                    .jsonPrimitive.content,
                app.outbox.state.value.items
                    .single()
                    .key,
            )
        }

    @Test
    fun anEntrySentRightAwayShowsNoQueuedNotice() =
        runTest {
            val (store, form) = newStore()
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(form.copy(title = "Velo-Service", amount = "12.50", category = "maintenance"))
            val state = store.await { it.savedId != null }
            assertFalse(state.queued)
            assertEquals("c9", state.savedId)
            assertTrue(
                app.outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }
}
