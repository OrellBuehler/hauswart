package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.feature.costsplit.settle
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Payments in other currencies and between people of a group book, and the same form on a server that knows neither. */
class SettlementPeopleTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private suspend fun open(
        id: String? = null,
        from: String? = null,
        to: String? = null,
        amount: String? = null,
        book: String? = null,
        people: Boolean = true,
        existing: String? = null,
    ): Pair<SettlementEditStore, SettlementForm> {
        if (people) server.costsPeopleHousehold() else server.costsHousehold()
        existing?.let { server.on("GET", "/api/v1/settlements/s1", it) }
        val store = SettlementEditStore(app, id, from, to, amount, book)
        return store to assertNotNull(store.await { it.initial != null }.initial)
    }

    private fun created(): JsonObject = server.requestsTo("POST", "/api/v1/settlements").single().json

    private fun patched(): JsonObject = server.requestsTo("PATCH", "/api/v1/settlements/s1").last().json

    private fun has(
        body: JsonObject,
        key: String,
    ) = body.containsKey(key) && body[key] !is JsonNull

    @Test
    fun aNewServerPrefillsTheRateOfAPaymentInAnotherCurrency() =
        runTest {
            val (store, form) = open()
            assertTrue(store.value.advanced)
            assertNull(store.view(form).conversion)
            val euros = store.withCurrency(form.copy(toUserId = "u1", fromUserId = "u2", amount = "50"), "eur")
            assertEquals("0.9432", euros.exchangeRate)
            val view = assertNotNull(store.view(euros).conversion)
            assertEquals("47.16", view.converted)
            server.on("POST", "/api/v1/settlements", settlement("s9"), HttpStatusCode.Created)
            store.save(euros)
            store.await { it.savedId != null }
            val body = created()
            assertEquals("EUR", body.getValue("currency").jsonPrimitive.content)
            assertEquals("0.9432", body.getValue("exchangeRate").jsonPrimitive.content)
            assertFalse(has(body, "convertedAmountMinor"))
            store.close()
        }

    @Test
    fun aConvertedAmountOfAPaymentIsSentInsteadOfTheRate() =
        runTest {
            val (store, form) = open()
            val euros =
                store.withConvertedAmount(
                    store.withCurrency(form.copy(toUserId = "u1", fromUserId = "u2", amount = "50"), "EUR"),
                    "47",
                )
            assertEquals("0.94", assertNotNull(store.view(euros).conversion).rate)
            server.on("POST", "/api/v1/settlements", settlement("s9"), HttpStatusCode.Created)
            store.save(euros)
            store.await { it.savedId != null }
            val body = created()
            assertEquals(4700L, body.getValue("convertedAmountMinor").jsonPrimitive.longOrNull)
            assertFalse(has(body, "exchangeRate"))
            store.close()
        }

    @Test
    fun aRateThatIsNoRateIsRefusedBeforeTheServer() =
        runTest {
            val (store, form) = open()
            val euros = store.withRate(store.withCurrency(form.copy(toUserId = "u1", fromUserId = "u2", amount = "50"), "EUR"), "1,5,5")
            store.save(euros)
            assertEquals(tr("m_rate_invalid"), store.await { it.fieldErrors.isNotEmpty() }.fieldErrors["exchangeRate"])
            assertTrue(server.requestsTo("POST", "/api/v1/settlements").isEmpty())
            store.close()
        }

    @Test
    fun anOldServerGetsNoConversionAndNoRatesCall() =
        runTest {
            val (store, form) = open(people = false)
            assertFalse(store.value.advanced)
            val euros = store.withRate(store.withCurrency(form.copy(toUserId = "u1", fromUserId = "u2", amount = "50"), "EUR"), "0.9")
            assertNull(store.view(euros).conversion)
            server.on("POST", "/api/v1/settlements", settlement("s9"), HttpStatusCode.Created)
            store.save(euros)
            store.await { it.savedId != null }
            assertFalse(has(created(), "exchangeRate"))
            assertTrue(server.requestsTo("GET", "/api/v1/costs/exchange-rates").isEmpty())
            store.close()
        }

    @Test
    fun theBookIsPickedFirstAndBringsItsPeopleOutsideOnesAndArchivedOnesToo() =
        runTest {
            val (store, form) = open(book = "g1", from = "p1", to = "u1", amount = "30.00")
            assertEquals("g1", form.bookId)
            assertEquals("p1", form.fromUserId)
            assertEquals(listOf("u1", "u2", "p1", "p2"), store.value.people.map { it.value })
            assertEquals(listOf("Anna", "Ben", "Carla (extern)", "Dario (extern, archiviert)"), store.value.people.map { it.label })
            store.close()
        }

    @Test
    fun aPaymentFromAPersonOutsideTheHouseholdIsSentAsAParticipantOfThatBook() =
        runTest {
            val (store, form) = open(book = "g1", from = "p1", to = "u1", amount = "30.00")
            server.on("POST", "/api/v1/settlements", settlement("s9"), HttpStatusCode.Created)
            store.save(form)
            store.await { it.savedId != null }
            val body = created()
            assertEquals("g1", body.getValue("bookId").jsonPrimitive.content)
            assertEquals("p1", body.getValue("fromParticipantId").jsonPrimitive.content)
            assertFalse(has(body, "fromUserId"))
            assertEquals("u1", body.getValue("toUserId").jsonPrimitive.content)
            assertFalse(has(body, "toParticipantId"))
            assertEquals(3000L, body.getValue("amountMinor").jsonPrimitive.longOrNull)
            store.close()
        }

    @Test
    fun aPaymentToAPersonOutsideTheHouseholdNamesThemToo() =
        runTest {
            val (store, form) = open(book = "g1", from = "u1", to = "p1", amount = "30.00")
            server.on("POST", "/api/v1/settlements", settlement("s9"), HttpStatusCode.Created)
            store.save(form)
            store.await { it.savedId != null }
            val body = created()
            assertEquals("p1", body.getValue("toParticipantId").jsonPrimitive.content)
            assertFalse(has(body, "toUserId"))
            assertEquals("u1", body.getValue("fromUserId").jsonPrimitive.content)
            store.close()
        }

    @Test
    fun aPersonOutsideTheHouseholdNeedsTheBookOfTheirGroup() =
        runTest {
            val (store, form) = open(book = "g1", from = "p1", to = "u1", amount = "30.00")
            store.save(form.copy(bookId = ""))
            val state = store.await { it.fieldErrors.isNotEmpty() }
            assertEquals(tr("settlement_outside_needs_book"), state.fieldErrors["bookId"])
            assertTrue(server.requestsTo("POST", "/api/v1/settlements").isEmpty())
            store.close()
        }

    @Test
    fun anotherBookTakesPeopleOutOfThePaymentAndSaysWho() =
        runTest {
            val (store, form) = open(book = "g1", from = "p1", to = "u1", amount = "30.00")
            val back = store.withBook(form, "b1")
            assertEquals("b1", back.bookId)
            assertEquals("", back.fromUserId)
            assertEquals("u1", back.toUserId)
            assertEquals(tr("m_book_people_dropped", "names" to "Carla (extern)"), store.value.bookNote)
            assertEquals(listOf("u1", "u2"), store.value.people.map { it.value })

            val trip = store.withBook(back, "g1")
            assertNull(store.value.bookNote)
            assertEquals(listOf("u1", "u2", "p1", "p2"), store.value.people.map { it.value })
            assertEquals("g1", trip.bookId)
            store.close()
        }

    @Test
    fun allBooksOffersTheMembersOnly() =
        runTest {
            val (store, form) = open()
            assertEquals("", form.bookId)
            assertEquals(listOf("u1", "u2"), store.value.people.map { it.value })
            assertEquals(listOf("", "b1", "b2", "g1"), store.value.books.map { it.value })
            store.close()
        }

    private fun euroPayment() =
        settlement(
            "s1",
            amountMinor = 5000,
            currency = "EUR",
            exchangeRate = "0.9432",
            convertedAmountMinor = 4716,
            convertedCurrency = "CHF",
            fromOutside = false,
            toOutside = false,
        )

    @Test
    fun aConvertedPaymentOpensWithItsRateAndIsLeftAloneUnchanged() =
        runTest {
            val (store, form) = open(id = "s1", existing = euroPayment())
            assertEquals("0.9432", form.exchangeRate)
            assertEquals("47.16", assertNotNull(store.view(form).conversion).converted)
            store.save(form)
            store.await { it.savedId != null }
            assertTrue(server.requestsTo("PATCH", "/api/v1/settlements/s1").isEmpty())
            store.close()
        }

    @Test
    fun changingTheRateOfAPaymentSendsItAndTheSameRateAtAnotherAmountSendsNothingOfIt() =
        runTest {
            val (store, form) = open(id = "s1", existing = euroPayment())
            server.on("PATCH", "/api/v1/settlements/s1", euroPayment())
            store.save(store.withRate(form, "0.95"))
            store.await { it.savedId != null }
            assertEquals(setOf("exchangeRate"), patched().keys)
            assertEquals("0.95", patched().getValue("exchangeRate").jsonPrimitive.content)
            store.close()

            val (second, again) = open(id = "s1", existing = euroPayment())
            second.save(again.copy(amount = "60"))
            second.await { it.savedId != null }
            assertEquals(setOf("amountMinor"), patched().keys)
            second.close()
        }

    @Test
    fun takingTheConversionAwayClearsTheRate() =
        runTest {
            val (store, form) = open(id = "s1", existing = euroPayment())
            server.on("PATCH", "/api/v1/settlements/s1", settlement("s1"))
            store.save(store.clearConversion(form))
            store.await { it.savedId != null }
            assertEquals(setOf("exchangeRate"), patched().keys)
            assertEquals(JsonNull, patched()["exchangeRate"])
            store.close()
        }

    @Test
    fun aPaymentOfAGroupBookOpensWithItsPeopleAndIsLeftAloneUnchanged() =
        runTest {
            val inTrip = settlement("s1", bookId = "g1", from = "p1", fromName = "Carla", fromOutside = true, toOutside = false)
            val (store, form) = open(id = "s1", existing = inTrip)
            assertEquals("p1", form.fromUserId)
            assertEquals("g1", form.bookId)
            assertEquals(
                "Carla (extern)",
                store.value.people
                    .first { it.value == "p1" }
                    .label,
            )
            store.save(form)
            store.await { it.savedId != null }
            assertTrue(server.requestsTo("PATCH", "/api/v1/settlements/s1").isEmpty())
            settle()
            store.close()
        }

    @Test
    fun anotherPersonOutsideTheHouseholdIsSentAsAParticipantOnAnUpdate() =
        runTest {
            val inTrip = settlement("s1", bookId = "g1", from = "u2", toOutside = false)
            val (store, form) = open(id = "s1", existing = inTrip)
            server.on("PATCH", "/api/v1/settlements/s1", inTrip)
            store.save(form.copy(fromUserId = "p1"))
            store.await { it.savedId != null }
            assertEquals(setOf("fromParticipantId"), patched().keys)
            assertEquals("p1", patched().getValue("fromParticipantId").jsonPrimitive.content)
            store.close()
        }
}
