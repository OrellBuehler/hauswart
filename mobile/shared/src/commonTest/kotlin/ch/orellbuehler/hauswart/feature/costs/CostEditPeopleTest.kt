package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequestShareAmountsItem
import ch.orellbuehler.hauswart.feature.costsplit.SPLIT_BY_AMOUNT
import ch.orellbuehler.hauswart.feature.costsplit.SPLIT_BY_PARTS
import ch.orellbuehler.hauswart.feature.costsplit.settle
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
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

/** The cost form on a server that knows several payers, converted currencies and group books (and, below, on one that does not). */
class CostEditPeopleTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun serve(
        entry: String? = null,
        people: Boolean = true,
    ) {
        if (people) server.costsPeopleHousehold() else server.costsHousehold()
        server.on("GET", "/api/v1/cost-tags", """{"items":[]}""")
        server.on("GET", "/api/v1/assets", page())
        entry?.let { server.on("GET", "/api/v1/costs/c1", it) }
    }

    private suspend fun newStore(
        book: String? = null,
        people: Boolean = true,
    ): Pair<CostEditStore, CostForm> {
        serve(people = people)
        val store = CostEditStore(app, null, book, null)
        return store to assertNotNull(store.await { it.initial != null }.initial).copy(category = "other")
    }

    private suspend fun editStore(entry: String): Pair<CostEditStore, CostForm> {
        serve(entry)
        val store = CostEditStore(app, "c1", null, null)
        return store to assertNotNull(store.await { it.initial != null }.initial)
    }

    private data class Row(
        val userId: String?,
        val participantId: String?,
        val amountMinor: Long?,
    )

    private fun rows(
        body: JsonObject,
        key: String,
    ): List<Row> =
        body.getValue(key).jsonArray.map {
            val row = it.jsonObject
            Row(
                row["userId"]?.jsonPrimitive?.contentOrNull,
                row["participantId"]?.jsonPrimitive?.contentOrNull,
                row.getValue("amountMinor").jsonPrimitive.longOrNull,
            )
        }

    private fun strings(
        body: JsonObject,
        key: String,
    ): List<String>? = body[key]?.jsonArray?.map { it.jsonPrimitive.content }

    private fun created(): JsonObject = server.requestsTo("POST", "/api/v1/costs").single().json

    private fun patched(): JsonObject = server.requestsTo("PATCH", "/api/v1/costs/c1").last().json

    private fun hasKey(
        body: JsonObject,
        key: String,
    ) = body.containsKey(key) && body[key] !is JsonNull

    // --- what the server tells the form ---

    @Test
    fun aServerThatListsPeopleOffersPayersAndConversion() =
        runTest {
            val (store, form) = newStore()
            assertTrue(store.value.advanced)
            assertEquals("CHF", store.value.householdCurrency)
            val payers = assertNotNull(store.view(form).payers)
            assertFalse(payers.several)
            assertNull(store.view(form).conversion)
            assertEquals(1, server.requestsTo("GET", "/api/v1/costs/exchange-rates").size)
            store.close()
        }

    @Test
    fun anOldServerOffersNeitherPayersNorConversionAndAsksNoRates() =
        runTest {
            val (store, form) = newStore(people = false)
            assertFalse(store.value.advanced)
            assertNull(store.view(form).payers)
            val euros = store.withCurrency(form, "eur")
            assertEquals("EUR", euros.currency)
            assertEquals("", euros.exchangeRate)
            assertNull(store.view(euros).conversion)
            assertTrue(server.requestsTo("GET", "/api/v1/costs/exchange-rates").isEmpty())
            store.close()
        }

    @Test
    fun anOldServerIsNeverToldAConversionOrPayers() =
        runTest {
            val (store, form) = newStore(people = false)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            val typed = store.withRate(store.withCurrency(form.copy(title = "Hotel", amount = "100"), "EUR"), "0.9")
            store.save(typed.copy(severalPayers = true, payerAmounts = mapOf("u1" to "100")))
            store.await { it.savedId != null }
            val body = created()
            assertFalse(hasKey(body, "exchangeRate"))
            assertFalse(hasKey(body, "convertedAmountMinor"))
            assertFalse(hasKey(body, "payers"))
            assertEquals("u1", body.getValue("paidByUserId").jsonPrimitive.content)
            store.close()
        }

    @Test
    fun theBooksOfAServerThatListsPeopleOfferThem() =
        runTest {
            val (store, form) = newStore(book = "g1")
            assertEquals("g1", form.bookId)
            assertEquals("equal", form.splitMode)
            assertEquals(listOf("u1", "u2", "p1"), store.value.people.map { it.id })
            assertEquals(listOf("Anna", "Ben", "Carla (extern)"), store.value.people.map { it.label })
            assertEquals(listOf("u1", "u2", "p1"), form.participants)
            assertEquals(listOf("equal", "custom", "none"), store.value.splitModes.map { it.value })
            store.close()
        }

    // --- several payers ---

    @Test
    fun severalPayersAreTypedAsAmountsAndSentAsPayers() =
        runTest {
            val (store, form) = newStore()
            val several = store.withSeveralPayers(form.copy(title = "Einkauf", amount = "90"), true)
            assertEquals(mapOf("u1" to "90.00"), several.payerAmounts)
            val typed = store.withPayerAmount(several, "u1", "60")
            val view = assertNotNull(store.view(typed).payers)
            assertFalse(view.ok)
            assertNotNull(view.fields.first { it.personId == "u2" }.restLabel)
            assertNull(view.fields.first { it.personId == "u1" }.restLabel)
            val full = store.takePayerRest(typed, "u2")
            assertEquals("30.00", full.payerAmounts["u2"])
            assertTrue(assertNotNull(store.view(full).payers).ok)

            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(full)
            store.await { it.savedId != null }
            val body = created()
            assertEquals(
                setOf(Row("u1", null, 6000), Row("u2", null, 3000)),
                rows(body, "payers").toSet(),
            )
            assertFalse(hasKey(body, "paidByUserId"))
            assertFalse(hasKey(body, "paidByParticipantId"))
            store.close()
        }

    @Test
    fun payersThatDoNotAddUpToTheAmountAreRefusedBeforeTheServer() =
        runTest {
            val (store, form) = newStore()
            val several = store.withSeveralPayers(form.copy(title = "Einkauf", amount = "90"), true)
            store.save(store.withPayerAmount(several, "u1", "60"))
            val state = store.await { it.fieldErrors.isNotEmpty() }
            assertNotNull(state.fieldErrors["payers"])
            assertEquals(state.fieldErrors["payers"], state.payerError)
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())
            store.close()
        }

    @Test
    fun severalPayersNeedAtLeastOnePersonWhoPaid() =
        runTest {
            val (store, form) = newStore()
            val several = store.withSeveralPayers(form.copy(title = "Einkauf", amount = "90"), true)
            store.save(store.withPayerAmount(several, "u1", ""))
            assertEquals(tr("m_payers_empty"), store.await { it.fieldErrors.isNotEmpty() }.fieldErrors["payers"])
            store.close()
        }

    @Test
    fun aPersonOutsideTheHouseholdWhoPaidIsSentAsAParticipant() =
        runTest {
            val (store, form) = newStore(book = "g1")
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(form.copy(title = "Zug", amount = "30", paidByUserId = "p1"))
            store.await { it.savedId != null }
            val body = created()
            assertEquals("p1", body.getValue("paidByParticipantId").jsonPrimitive.content)
            assertFalse(hasKey(body, "paidByUserId"))
            store.close()
        }

    @Test
    fun severalPayersCanIncludeAPersonOutsideTheHousehold() =
        runTest {
            val (store, form) = newStore(book = "g1")
            val several = store.withSeveralPayers(form.copy(title = "Hotel", amount = "90"), true)
            val typed = store.takePayerRest(store.withPayerAmount(several, "u1", "50"), "p1")
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(typed)
            store.await { it.savedId != null }
            assertEquals(setOf(Row("u1", null, 5000), Row(null, "p1", 4000)), rows(created(), "payers").toSet())
            store.close()
        }

    @Test
    fun switchingBackToOnePayerTakesTheOneWhoPaidMost() =
        runTest {
            val (store, form) = newStore()
            val several = store.withSeveralPayers(form.copy(amount = "90"), true)
            val typed = store.withPayerAmount(store.withPayerAmount(several, "u1", "20"), "u2", "70")
            val single = store.withSeveralPayers(typed, false)
            assertFalse(single.severalPayers)
            assertEquals("u2", single.paidByUserId)
            assertTrue(single.payerAmounts.isEmpty())
            store.close()
        }

    // --- who bears it ---

    @Test
    fun peopleOutsideTheHouseholdWhoBearAnEqualSplitAreSentAsOutsideParticipants() =
        runTest {
            val (store, form) = newStore(book = "g1")
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            val filled = form.copy(title = "Essen", amount = "60")

            store.save(filled)
            store.await { it.savedId != null }
            val everybody = created()
            assertNull(everybody["participantIds"])
            assertNull(everybody["outsideParticipantIds"])
            store.close()
        }

    @Test
    fun narrowingAnEqualSplitNamesMembersAndOutsidePeopleApart() =
        runTest {
            val (store, form) = newStore(book = "g1")
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(store.toggleParticipant(form.copy(title = "Essen", amount = "60"), "u2"))
            store.await { it.savedId != null }
            val body = created()
            assertEquals(listOf("u1"), strings(body, "participantIds"))
            assertEquals(listOf("p1"), strings(body, "outsideParticipantIds"))
            store.close()
        }

    @Test
    fun anEqualSplitAmongOutsidePeopleOnlySendsNoMembers() =
        runTest {
            val (store, form) = newStore(book = "g1")
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            val onlyCarla = store.toggleParticipant(store.toggleParticipant(form.copy(title = "Essen", amount = "60"), "u1"), "u2")
            store.save(onlyCarla)
            store.await { it.savedId != null }
            val body = created()
            assertNull(body["participantIds"])
            assertEquals(listOf("p1"), strings(body, "outsideParticipantIds"))
            store.close()
        }

    @Test
    fun aSplitByPartsIsSentAsExactAmounts() =
        runTest {
            val (store, form) = newStore(book = "g1")
            val custom = store.withSplitBy(store.withSplitMode(form.copy(title = "Fondue", amount = "100"), "custom"), SPLIT_BY_PARTS)
            assertEquals(SPLIT_BY_PARTS, custom.customSplitBy)
            val typed = store.withShare(store.withShare(store.withShare(custom, "u1", "2"), "u2", "1"), "p1", "1")
            val view = assertNotNull(store.view(typed).customSplit)
            assertTrue(view.ok)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(typed)
            store.await { it.savedId != null }
            val body = created()
            assertEquals("custom", body.getValue("splitMode").jsonPrimitive.content)
            assertNull(body["shares"])
            assertEquals(
                setOf(Row("u1", null, 5000), Row("u2", null, 2500), Row(null, "p1", 2500)),
                rows(body, "shareAmounts").toSet(),
            )
            store.close()
        }

    @Test
    fun partsThatBearNothingAreLeftOutAndBlankOnesToo() =
        runTest {
            val (store, form) = newStore()
            val custom = store.withSplitBy(store.withSplitMode(form.copy(title = "Möbel", amount = "10.01"), "custom"), SPLIT_BY_PARTS)
            val typed = store.withShare(store.withShare(custom, "u1", "1"), "u2", "")
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(typed)
            store.await { it.savedId != null }
            assertEquals(listOf(Row("u1", null, 1001)), rows(created(), "shareAmounts"))
            store.close()
        }

    @Test
    fun partsThatCannotBeReadAreRefusedAtTheSplit() =
        runTest {
            val (store, form) = newStore()
            val custom = store.withSplitBy(store.withSplitMode(form.copy(title = "Möbel", amount = "100"), "custom"), SPLIT_BY_PARTS)
            store.save(store.withShare(custom, "u1", "1.5"))
            val state = store.await { it.fieldErrors.isNotEmpty() }
            assertNotNull(state.splitError)
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())
            store.close()
        }

    // --- converting another currency ---

    @Test
    fun anOtherCurrencyStartsWithTheRateTheHouseholdUsedLast() =
        runTest {
            val (store, form) = newStore()
            val euros = store.withCurrency(form.copy(title = "Hotel", amount = "100"), "eur")
            assertEquals("EUR", euros.currency)
            assertEquals("0.9432", euros.exchangeRate)
            assertEquals(CONVERT_BY_RATE, euros.conversionTypedIn)
            val view = assertNotNull(store.view(euros).conversion)
            assertEquals("0.9432", view.rate)
            assertEquals("94.32", view.converted)
            assertTrue(view.canClear)
            assertEquals("CHF", view.householdCurrency)

            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(euros)
            store.await { it.savedId != null }
            val body = created()
            assertEquals("EUR", body.getValue("currency").jsonPrimitive.content)
            assertEquals("0.9432", body.getValue("exchangeRate").jsonPrimitive.content)
            assertFalse(hasKey(body, "convertedAmountMinor"))
            store.close()
        }

    @Test
    fun theRateAndTheConvertedAmountFollowEachOther() =
        runTest {
            val (store, form) = newStore()
            val euros = store.withCurrency(form.copy(title = "Hotel", amount = "100"), "EUR")
            val byAmount = store.withConvertedAmount(euros, "94")
            assertEquals(CONVERT_BY_AMOUNT, byAmount.conversionTypedIn)
            assertEquals("0.94", assertNotNull(store.view(byAmount).conversion).rate)
            val byRate = store.withRate(byAmount, "0,95")
            assertEquals("0.95", byRate.exchangeRate)
            assertEquals("95.00", assertNotNull(store.view(byRate).conversion).converted)
            val dearer = byRate.copy(amount = "200")
            assertEquals("190.00", assertNotNull(store.view(dearer).conversion).converted)
            store.close()
        }

    @Test
    fun aConvertedAmountIsSentInsteadOfTheRate() =
        runTest {
            val (store, form) = newStore()
            val euros = store.withConvertedAmount(store.withCurrency(form.copy(title = "Hotel", amount = "100"), "EUR"), "94")
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(euros)
            store.await { it.savedId != null }
            val body = created()
            assertEquals(9400L, body.getValue("convertedAmountMinor").jsonPrimitive.longOrNull)
            assertFalse(hasKey(body, "exchangeRate"))
            store.close()
        }

    @Test
    fun aClearedConversionSendsNeitherAndTheRateIsNotOfferedAgain() =
        runTest {
            val (store, form) = newStore()
            val euros = store.withCurrency(form.copy(title = "Hotel", amount = "100"), "EUR")
            val cleared = store.clearConversion(euros)
            assertEquals("", cleared.exchangeRate)
            assertEquals("", cleared.conversionTypedIn)
            val view = assertNotNull(store.view(cleared).conversion)
            assertFalse(view.canClear)
            assertEquals("", view.rate)
            assertEquals(tr("m_cost_not_counted_hint", "currency" to "CHF"), view.hint)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(cleared)
            store.await { it.savedId != null }
            val body = created()
            assertFalse(hasKey(body, "exchangeRate"))
            assertFalse(hasKey(body, "convertedAmountMinor"))
            store.close()
        }

    @Test
    fun aRateTheServerWouldRefuseIsRefusedBeforeIt() =
        runTest {
            val (store, form) = newStore()
            val euros = store.withRate(store.withCurrency(form.copy(title = "Hotel", amount = "100"), "EUR"), "0")
            store.save(euros)
            val state = store.await { it.fieldErrors.isNotEmpty() }
            assertEquals(tr("m_rate_invalid"), state.fieldErrors["exchangeRate"])
            assertTrue(server.requestsTo("POST", "/api/v1/costs").isEmpty())
            store.close()
        }

    @Test
    fun theHouseholdCurrencyNeedsNoConversion() =
        runTest {
            val (store, form) = newStore()
            val euros = store.withCurrency(form.copy(title = "Hotel", amount = "100"), "EUR")
            val back = store.withCurrency(euros, "CHF")
            assertEquals("", back.exchangeRate)
            assertNull(store.view(back).conversion)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(back)
            store.await { it.savedId != null }
            assertFalse(hasKey(created(), "exchangeRate"))
            store.close()
        }

    @Test
    fun withoutAKnownRateTheEntryIsSavedUnconvertedAndTheFormSaysItDoesNotCount() =
        runTest {
            serve()
            server.on("GET", "/api/v1/costs/exchange-rates", """{"baseCurrency":"CHF","items":[]}""")
            val store = CostEditStore(app, null, null, null)
            val form = assertNotNull(store.await { it.initial != null }.initial)
            val yen = store.withCurrency(form.copy(title = "Ramen", amount = "2000", category = "dining"), "JPY")
            assertEquals("", yen.exchangeRate)
            val view = assertNotNull(store.view(yen).conversion)
            assertEquals(tr("m_cost_not_counted_hint", "currency" to "CHF"), view.hint)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(yen)
            store.await { it.savedId != null }
            assertFalse(hasKey(created(), "exchangeRate"))
            store.close()
        }

    @Test
    fun aFailingRatesCallDoesNotStopTheForm() =
        runTest {
            serve()
            server.onError("GET", "/api/v1/costs/exchange-rates", HttpStatusCode.InternalServerError, "internal")
            val store = CostEditStore(app, null, null, null)
            val form = assertNotNull(store.await { it.initial != null }.initial)
            assertNull(store.value.loadError)
            assertEquals("", store.withCurrency(form, "EUR").exchangeRate)
            assertTrue(store.value.advanced)
            store.close()
        }

    // --- choosing another book ---

    @Test
    fun anotherBookBringsItsPeopleAndKeepsWhatStillFits() =
        runTest {
            val (store, form) = newStore()
            val trip = store.withBook(form.copy(paidByUserId = "u2"), "g1")
            assertEquals("g1", trip.bookId)
            assertEquals("u2", trip.paidByUserId)
            assertEquals(listOf("u1", "u2", "p1"), trip.participants)
            assertEquals(listOf("u1", "u2", "p1"), store.value.people.map { it.id })
            assertNull(store.value.bookNote)
            store.close()
        }

    @Test
    fun peopleWhoAreNotInTheNextBookAreTakenOutAndNamed() =
        runTest {
            val (store, form) = newStore(book = "g1")
            val carlaPaid = form.copy(paidByUserId = "p1")
            val back = store.withBook(carlaPaid, "b1")
            assertEquals("b1", back.bookId)
            assertEquals("", back.paidByUserId)
            assertEquals(listOf("u1", "u2"), back.participants)
            assertEquals(tr("m_book_people_dropped", "names" to "Carla (extern)"), store.value.bookNote)
            assertEquals(listOf("u1", "u2"), store.value.people.map { it.id })
            store.close()
        }

    @Test
    fun severalPayersLoseTheOnesTheNextBookDoesNotHave() =
        runTest {
            val (store, form) = newStore(book = "g1")
            val several = store.withSeveralPayers(form.copy(amount = "90"), true)
            val typed = store.withPayerAmount(store.withPayerAmount(several, "u1", "50"), "p1", "40")
            val back = store.withBook(typed, "b1")
            assertEquals(mapOf("u1" to "50"), back.payerAmounts)
            assertTrue(assertNotNull(store.value.bookNote).contains("Carla"))
            store.close()
        }

    @Test
    fun aGroupBookHasNoSplitByOwnership() =
        runTest {
            val (store, start) = newStore(book = "b2")
            assertEquals("ownership", start.splitMode)
            val form = store.withSplitMode(start, "ownership")
            val trip = store.withBook(form, "g1")
            assertEquals("equal", trip.splitMode)
            assertEquals(tr("m_book_split_equal"), store.value.bookNote)
            assertFalse(store.value.splitModes.any { it.value == "ownership" })
            val back = store.withBook(trip, "b2")
            assertTrue(store.value.splitModes.any { it.value == "ownership" })
            assertEquals("equal", back.splitMode)
            store.close()
        }

    @Test
    fun aCustomSplitThatNamesSomebodyTheNextBookLacksStartsOver() =
        runTest {
            val (store, form) = newStore(book = "g1")
            val custom = store.withSplitMode(form.copy(amount = "100"), "custom")
            val typed = custom.copy(shares = mapOf("u1" to "50", "u2" to "0", "p1" to "50"))
            val back = store.withBook(typed, "b1")
            assertEquals("custom", back.splitMode)
            assertEquals(mapOf("u1" to "50", "u2" to "50"), back.shares)
            val note = assertNotNull(store.value.bookNote)
            assertTrue(note.contains(tr("m_book_split_reset")))
            assertTrue(note.contains("Carla"))
            store.close()
        }

    @Test
    fun anArchivedPersonIsOfferedOnlyWhereTheEntryHasThemAlready() =
        runTest {
            val (fresh, _) = newStore(book = "g1")
            assertFalse(fresh.value.people.any { it.id == "p2" })
            fresh.close()

            val withDario =
                costEntry(
                    "c1",
                    bookId = "g1",
                    bookName = "Reise",
                    amountMinor = 6000,
                    paidBy = "u1",
                    payers = "[${entryParty("u1", "Anna", 6000)}]",
                    bearers = "[${entryParty(
                        "u1",
                        "Anna",
                        3000,
                        shareBps = 5000,
                    )},${entryParty("p2", "Dario", 3000, outside = true, shareBps = 5000)}]",
                )
            val (store, form) = editStore(withDario)
            val dario = store.value.people.single { it.id == "p2" }
            assertTrue(dario.archived)
            assertEquals("Dario (extern, archiviert)", dario.label)
            assertEquals(listOf("u1", "p2"), form.participants)
            store.close()
        }

    @Test
    fun theFormOfAGroupBookOpensWithoutTheServerFromWhatTheDeviceKept() =
        runTest {
            newStore(book = "g1").first.close()
            server.offline = true
            val store = CostEditStore(app, null, "g1", null)
            val state = store.await { !it.loading }
            assertNull(state.loadError)
            val form = assertNotNull(state.initial)
            assertEquals("g1", form.bookId)
            assertEquals(listOf("u1", "u2", "p1"), state.people.map { it.id })
            assertTrue(state.advanced)
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            assertEquals("0.9432", store.withCurrency(form, "EUR").exchangeRate)
            store.close()
        }

    // --- changing an entry ---

    private fun severalPayersEntry(amountMinor: Long = 9000) =
        costEntry(
            "c1",
            amountMinor = amountMinor,
            payers = "[${entryParty("u1", "Anna", 6000)},${entryParty("u2", "Ben", 3000)}]",
            bearers = "[${entryParty("u1", "Anna", 4500, shareBps = 5000)},${entryParty("u2", "Ben", 4500, shareBps = 5000)}]",
            paidBy = null,
            paidByName = null,
        )

    @Test
    fun anEntryWithSeveralPayersOpensAsAmountsAndIsLeftAloneUnchanged() =
        runTest {
            val (store, form) = editStore(severalPayersEntry())
            assertTrue(form.severalPayers)
            assertEquals(mapOf("u1" to "60.00", "u2" to "30.00"), form.payerAmounts)
            assertEquals("", form.paidByUserId)
            store.save(form)
            store.await { it.savedId != null }
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())
            store.close()
        }

    @Test
    fun changingWhatEachPaidSendsThePayers() =
        runTest {
            val (store, form) = editStore(severalPayersEntry())
            server.on("PATCH", "/api/v1/costs/c1", severalPayersEntry())
            store.save(store.withPayerAmount(store.withPayerAmount(form, "u1", "50"), "u2", "40"))
            store.await { it.savedId != null }
            val body = patched()
            assertEquals(setOf("payers"), body.keys)
            assertEquals(setOf(Row("u1", null, 5000), Row("u2", null, 4000)), rows(body, "payers").toSet())
            store.close()
        }

    @Test
    fun aNewAmountOfAnEntryWithSeveralPayersGoesWithNewPayers() =
        runTest {
            val (store, form) = editStore(severalPayersEntry())
            val bigger = form.copy(amount = "100")
            store.save(bigger)
            assertNotNull(store.await { it.fieldErrors.isNotEmpty() }.fieldErrors["payers"])
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())

            server.on("PATCH", "/api/v1/costs/c1", severalPayersEntry(10000))
            store.save(store.takePayerRest(store.withPayerAmount(bigger, "u2", ""), "u2"))
            store.await { it.savedId != null }
            val body = patched()
            assertEquals(setOf("amountMinor", "payers"), body.keys)
            assertEquals(10000L, body.getValue("amountMinor").jsonPrimitive.longOrNull)
            assertEquals(setOf(Row("u1", null, 6000), Row("u2", null, 4000)), rows(body, "payers").toSet())
            store.close()
        }

    @Test
    fun backToOnePayerSendsOneRowBecauseAnEchoedPayerMeansNoChange() =
        runTest {
            val (store, form) = editStore(severalPayersEntry())
            val single = store.withSeveralPayers(form, false)
            assertEquals("u1", single.paidByUserId)
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1", amountMinor = 9000))
            store.save(single)
            store.await { it.savedId != null }
            val body = patched()
            assertEquals(setOf("payers"), body.keys)
            assertEquals(listOf(Row("u1", null, 9000)), rows(body, "payers"))
            assertFalse(body.containsKey("paidByUserId"))
            store.close()
        }

    @Test
    fun aSecondPayerOnAnEntryOfOnePersonIsSentAsPayers() =
        runTest {
            val (store, form) = editStore(costEntry("c1", amountMinor = 4250, payers = "[${entryParty("u1", "Anna", 4250)}]"))
            assertFalse(form.severalPayers)
            val several = store.withSeveralPayers(form, true)
            assertEquals(mapOf("u1" to "42.50"), several.payerAmounts)
            server.on("PATCH", "/api/v1/costs/c1", costEntry("c1"))
            store.save(store.withPayerAmount(store.withPayerAmount(several, "u1", "20"), "u2", "22.50"))
            store.await { it.savedId != null }
            val body = patched()
            assertEquals(setOf("payers"), body.keys)
            assertEquals(setOf(Row("u1", null, 2000), Row("u2", null, 2250)), rows(body, "payers").toSet())
            store.close()
        }

    @Test
    fun anotherSinglePayerIsSentAsThePersonAndAnOutsideOneAsAParticipant() =
        runTest {
            val inTrip =
                costEntry(
                    "c1",
                    bookId = "g1",
                    bookName = "Reise",
                    amountMinor = 6000,
                    payers = "[${entryParty("u1", "Anna", 6000)}]",
                    bearers = "[${entryParty("u1", "Anna", 3000, shareBps = 5000)},${entryParty("u2", "Ben", 3000, shareBps = 5000)}]",
                )
            val (store, form) = editStore(inTrip)
            server.on("PATCH", "/api/v1/costs/c1", inTrip)
            store.save(form.copy(paidByUserId = "u2"))
            store.await { it.savedId != null }
            assertEquals("u2", patched().getValue("paidByUserId").jsonPrimitive.content)
            store.close()

            val (second, again) = editStore(inTrip)
            server.on("PATCH", "/api/v1/costs/c1", inTrip)
            second.save(again.copy(paidByUserId = "p1"))
            second.await { it.savedId != null }
            val body = patched()
            assertEquals("p1", body.getValue("paidByParticipantId").jsonPrimitive.content)
            assertFalse(body.containsKey("paidByUserId"))
            second.close()
        }

    private fun euroEntry(amountMinor: Long = 10000) =
        costEntry(
            "c1",
            currency = "EUR",
            amountMinor = amountMinor,
            exchangeRate = "0.9432",
            convertedAmountMinor = 9432,
            convertedCurrency = "CHF",
            payers = "[${entryParty("u1", "Anna", amountMinor, convertedAmountMinor = 9432)}]",
            bearers =
                "[${entryParty("u1", "Anna", amountMinor / 2, shareBps = 5000, convertedAmountMinor = 4716)}," +
                    "${entryParty("u2", "Ben", amountMinor / 2, shareBps = 5000, convertedAmountMinor = 4716)}]",
        )

    @Test
    fun aConvertedEntryOpensWithItsRateAndTheAmountItWasBookedWith() =
        runTest {
            val (store, form) = editStore(euroEntry())
            assertEquals("0.9432", form.exchangeRate)
            assertEquals(CONVERT_BY_RATE, form.conversionTypedIn)
            val view = assertNotNull(store.view(form).conversion)
            assertEquals("94.32", view.converted)
            store.save(form)
            store.await { it.savedId != null }
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())
            store.close()
        }

    @Test
    fun anotherRateIsSentAndTheSameRateIsNot() =
        runTest {
            val (store, form) = editStore(euroEntry())
            server.on("PATCH", "/api/v1/costs/c1", euroEntry())
            store.save(store.withRate(form, "0.95"))
            store.await { it.savedId != null }
            assertEquals("0.95", patched().getValue("exchangeRate").jsonPrimitive.content)
            assertEquals(setOf("exchangeRate"), patched().keys)
            store.close()
        }

    @Test
    fun aNewAmountAtTheSameRateLeavesTheConversionToTheServer() =
        runTest {
            val (store, form) = editStore(euroEntry())
            server.on("PATCH", "/api/v1/costs/c1", euroEntry(12000))
            store.save(form.copy(amount = "120"))
            store.await { it.savedId != null }
            assertEquals(setOf("amountMinor"), patched().keys)
            store.close()
        }

    @Test
    fun aTypedConvertedAmountIsSentAndTakingTheConversionAwayClearsTheRate() =
        runTest {
            val (store, form) = editStore(euroEntry())
            server.on("PATCH", "/api/v1/costs/c1", euroEntry())
            store.save(store.withConvertedAmount(form, "94"))
            store.await { it.savedId != null }
            assertEquals(setOf("convertedAmountMinor"), patched().keys)
            assertEquals(9400L, patched().getValue("convertedAmountMinor").jsonPrimitive.longOrNull)
            store.close()

            val (second, again) = editStore(euroEntry())
            server.on("PATCH", "/api/v1/costs/c1", euroEntry())
            second.save(second.clearConversion(again))
            second.await { it.savedId != null }
            assertEquals(setOf("exchangeRate"), patched().keys)
            assertEquals(JsonNull, patched()["exchangeRate"])
            second.close()
        }

    @Test
    fun anEntryInAnotherCurrencyWithoutAConversionSaysItDoesNotCount() =
        runTest {
            val (store, form) = editStore(costEntry("c1", currency = "EUR", amountMinor = 10000))
            assertEquals("", form.exchangeRate)
            val view = assertNotNull(store.view(form).conversion)
            assertEquals(tr("m_cost_not_counted_hint", "currency" to "CHF"), view.hint)
            assertFalse(view.canClear)
            server.on("PATCH", "/api/v1/costs/c1", euroEntry())
            store.save(store.withRate(form, "0.9432"))
            store.await { it.savedId != null }
            assertEquals(setOf("exchangeRate"), patched().keys)
            store.close()
        }

    @Test
    fun anOldServersEntryOpensAsBeforeWithItsMembersShares() =
        runTest {
            serve(costEntry("c1", payee = "Beispiel Markt"), people = false)
            val store = CostEditStore(app, "c1", null, null)
            val form = assertNotNull(store.await { it.initial != null }.initial)
            assertFalse(form.severalPayers)
            assertEquals("u1", form.paidByUserId)
            assertEquals(listOf("u1", "u2"), form.participants)
            assertNull(store.view(form).payers)
            assertNull(store.view(form).conversion)
            store.save(form)
            store.await { it.savedId != null }
            assertTrue(server.requestsTo("PATCH", "/api/v1/costs/c1").isEmpty())
            settle()
            store.close()
        }

    // --- the outbox ---

    private fun withoutKey(body: JsonObject) = JsonObject(body.filterKeys { it != "idempotencyKey" })

    @Test
    fun aWaitingEntryWithPayersAConversionAndOutsidePeopleSurvivesAnEditAndTheResend() =
        runTest {
            val (store, form) = newStore(book = "g1")
            server.offline = true
            val several =
                store.withSeveralPayers(
                    form.copy(title = "Hotel", amount = "100", payee = "Beispiel Hotel", category = "travel"),
                    true,
                )
            val typed = store.takePayerRest(store.withPayerAmount(several, "u1", "60"), "p1")
            val euros = store.withCurrency(typed, "EUR")
            val narrowed = store.toggleParticipant(euros, "u2")
            store.save(narrowed)
            store.await { it.queued }
            val item =
                app.outbox.state.value.items
                    .single()
            val waiting = assertNotNull(item.request)
            assertEquals(setOf(Row("u1", null, 6000), Row(null, "p1", 4000)), rows(waiting, "payers").toSet())
            assertEquals("0.9432", waiting.getValue("exchangeRate").jsonPrimitive.content)
            assertEquals(listOf("u1"), strings(waiting, "participantIds"))
            assertEquals(listOf("p1"), strings(waiting, "outsideParticipantIds"))
            assertFalse(waiting.containsKey("paidByUserId"))
            store.close()

            server.offline = false
            val reopened = CostEditStore(app, null, null, null, item.id)
            val back = assertNotNull(reopened.await { it.initial != null }.initial)
            assertTrue(back.severalPayers)
            assertEquals(mapOf("u1" to "60.00", "p1" to "40.00"), back.payerAmounts)
            assertEquals("0.9432", back.exchangeRate)
            assertEquals(CONVERT_BY_RATE, back.conversionTypedIn)
            assertEquals(listOf("u1", "p1"), back.participants)
            assertEquals("g1", back.bookId)

            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            reopened.save(back)
            assertEquals(item.id, reopened.await { it.savedId != null }.savedId)
            app.outbox.state.awaitValue { it.items.isEmpty() }
            val sent = created()
            assertEquals(waiting, withoutKey(sent))
            assertEquals(item.key, sent.getValue("idempotencyKey").jsonPrimitive.content)
            reopened.close()
        }

    @Test
    fun aWaitingEntryWithAConvertedAmountAndPartsAmongOutsidePeopleKeepsThemToo() =
        runTest {
            serve()
            val request =
                CostsCreateRequest(
                    bookId = "g1",
                    date = "2026-11-05",
                    title = "Fondue",
                    amountMinor = 10000,
                    currency = "EUR",
                    category = "dining",
                    paidByParticipantId = "p1",
                    splitMode = "custom",
                    shareAmounts =
                        listOf(
                            CostsCreateRequestShareAmountsItem(userId = "u1", amountMinor = 6000),
                            CostsCreateRequestShareAmountsItem(participantId = "p2", amountMinor = 4000),
                        ),
                    convertedAmountMinor = 9400,
                    countsAsExpense = true,
                    deductible = "unknown",
                )
            val outboxId = assertNotNull(app.outbox.addCost(request, "outbox-key-0101"))
            val waiting = assertNotNull(app.outbox.itemOf(outboxId)?.request)
            val store = CostEditStore(app, null, null, null, outboxId)
            val form = assertNotNull(store.await { it.initial != null }.initial)
            assertEquals("p1", form.paidByUserId)
            assertEquals(CONVERT_BY_AMOUNT, form.conversionTypedIn)
            assertEquals("94.00", form.convertedAmount)
            assertEquals(SPLIT_BY_AMOUNT, form.customSplitBy)
            assertEquals(mapOf("u1" to "60.00", "p2" to "40.00"), form.shareAmounts.filterValues { it.isNotEmpty() })
            assertTrue(store.value.people.any { it.id == "p2" && it.archived })

            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(form)
            store.await { it.savedId != null }
            app.outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(waiting, withoutKey(created()))
            store.close()
        }

    @Test
    fun aWaitingEqualSplitAmongPeopleOutsideStaysNarrowedEvenWithAnArchivedOne() =
        runTest {
            serve()
            val request =
                CostsCreateRequest(
                    bookId = "g1",
                    date = "2026-11-05",
                    title = "Essen",
                    amountMinor = 6000,
                    currency = "CHF",
                    category = "dining",
                    paidByUserId = "u1",
                    splitMode = "equal",
                    participantIds = listOf("u1"),
                    outsideParticipantIds = listOf("p1", "p2"),
                    countsAsExpense = true,
                    deductible = "unknown",
                )
            val outboxId = assertNotNull(app.outbox.addCost(request, "outbox-key-0102"))
            val waiting = assertNotNull(app.outbox.itemOf(outboxId)?.request)
            val store = CostEditStore(app, null, null, null, outboxId)
            val form = assertNotNull(store.await { it.initial != null }.initial)
            assertEquals(listOf("u1", "p1", "p2"), form.participants)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(form)
            store.await { it.savedId != null }
            app.outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(waiting, withoutKey(created()))
            store.close()
        }

    @Test
    fun aWaitingEntryOfAnOldServerStillOpensAndIsSentAsItWas() =
        runTest {
            serve(people = false)
            val request =
                CostsCreateRequest(
                    bookId = "b1",
                    date = "2026-11-05",
                    title = "Velo-Service",
                    amountMinor = 12500,
                    currency = "CHF",
                    category = "maintenance",
                    paidByUserId = "u2",
                    splitMode = "equal",
                    participantIds = listOf("u1", "u2"),
                    countsAsExpense = true,
                    deductible = "unknown",
                )
            val outboxId = assertNotNull(app.outbox.addCost(request, "outbox-key-0103"))
            val store = CostEditStore(app, null, null, null, outboxId)
            val form = assertNotNull(store.await { it.initial != null }.initial)
            assertFalse(form.severalPayers)
            assertEquals("u2", form.paidByUserId)
            server.on("POST", "/api/v1/costs", costEntry("c9"), HttpStatusCode.Created)
            store.save(form)
            store.await { it.savedId != null }
            app.outbox.state.awaitValue { it.items.isEmpty() }
            val body = created()
            assertFalse(hasKey(body, "payers"))
            assertEquals("u2", body.getValue("paidByUserId").jsonPrimitive.content)
            store.close()
        }
}
