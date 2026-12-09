package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What the list and the detail page show of payers, converted amounts and people outside the household. */
class CostRowsPeopleTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun entry(json: String): CostEntry = ApiHttp.JSON.decodeFromString(CostEntry.serializer(), json)

    private val twoPayers =
        costEntry(
            "c1",
            bookId = "g1",
            bookName = "Reise",
            amountMinor = 9000,
            paidBy = null,
            paidByName = null,
            payers = "[${entryParty("u1", "Anna", 6000)},${entryParty("p1", "Carla", 3000, outside = true)}]",
            bearers =
                "[${entryParty("u1", "Anna", 3000, shareBps = 3334)},${entryParty("u2", "Ben", 3000, shareBps = 3333)}," +
                    "${entryParty("p1", "Carla", 3000, outside = true, shareBps = 3333)}]",
        )

    private val euroWithoutRate = costEntry("c2", currency = "EUR", amountMinor = 10000, payers = "[${entryParty("u1", "Anna", 10000)}]")

    private val euroWithRate =
        costEntry(
            "c3",
            currency = "EUR",
            amountMinor = 10000,
            exchangeRate = "0.9432",
            convertedAmountMinor = 9432,
            convertedCurrency = "CHF",
            payers = "[${entryParty("u1", "Anna", 10000, convertedAmountMinor = 9432)}]",
        )

    @Test
    fun theListNamesEverybodyWhoPaidOutsidePeopleMarked() {
        val row = rowView(entry(twoPayers), withBook = true, household = "CHF")
        assertEquals("Anna, Carla (extern)", row.payer)
        assertEquals("Reise", row.place)
    }

    @Test
    fun anOldServersEntryShowsItsOnePayerAsBefore() {
        assertEquals("Anna", rowView(entry(costEntry("c1")), withBook = false, household = "CHF").payer)
        assertEquals(tr("cost_payer_open"), rowView(entry(costEntry("c1", paidBy = null, paidByName = null)), withBook = false).payer)
    }

    @Test
    fun anAmountInAnotherCurrencyShowsWhatItIsWorthOrThatItDoesNotCount() {
        val converted = rowView(entry(euroWithRate), withBook = false, household = "CHF")
        assertEquals("EUR 100.00", converted.amount)
        assertTrue(converted.meta.contains(tr("m_cost_converted_short", "amount" to "CHF 94.32")), converted.meta)
        assertTrue(converted.badges.none { it.text == tr("m_cost_badge_no_rate") })

        val plain = rowView(entry(euroWithoutRate), withBook = false, household = "CHF")
        assertTrue(plain.badges.any { it.text == tr("m_cost_badge_no_rate") })
        assertFalse(plain.meta.contains("≈"))
    }

    @Test
    fun anOldServersEntryInAnotherCurrencyGetsNoHintItCannotAnswer() {
        val old = rowView(entry(costEntry("c4", currency = "EUR", amountMinor = 10000)), withBook = false, household = "CHF")
        assertTrue(old.badges.none { it.text == tr("m_cost_badge_no_rate") })
    }

    @Test
    fun theHouseholdsOwnCurrencyNeedsNoHint() {
        val own = rowView(entry(costEntry("c5", payers = "[${entryParty("u1", "Anna", 4250)}]")), withBook = false, household = "CHF")
        assertTrue(own.badges.none { it.text == tr("m_cost_badge_no_rate") })
    }

    @Test
    fun theDetailListsWhatEachPersonPaidAndWhatEachBears() =
        runTest {
            server.costsPeopleHousehold()
            server.on("GET", "/api/v1/costs/c1", twoPayers)
            val store = CostDetailStore(app, "c1")
            val cost = assertNotNull(store.await { it.cost != null }.cost)
            val facts = cost.facts.associate { it.label to it.value }
            assertEquals("Anna: CHF 60.00\nCarla (extern): CHF 30.00", facts.getValue(tr("cost_paid_by")))
            assertEquals(listOf("Anna", "Ben", "Carla (extern)"), cost.shares.map { it.name })
            assertEquals(listOf("CHF 30.00", "CHF 30.00", "CHF 30.00"), cost.shares.map { it.amount })
            assertNull(facts[tr("m_cost_converted")])
            store.close()
        }

    @Test
    fun theDetailShowsTheConversionWithItsRate() =
        runTest {
            server.costsPeopleHousehold()
            server.on("GET", "/api/v1/costs/c3", euroWithRate)
            val store = CostDetailStore(app, "c3")
            val cost = assertNotNull(store.await { it.cost != null }.cost)
            val facts = cost.facts.associate { it.label to it.value }
            val line = facts.getValue(tr("m_cost_converted"))
            assertTrue(line.contains("CHF 94.32"), line)
            assertTrue(line.contains("0.9432"), line)
            store.close()
        }

    @Test
    fun theDetailSaysThatAnEntryWithoutAConversionDoesNotCount() =
        runTest {
            server.costsPeopleHousehold()
            server.on("GET", "/api/v1/costs/c2", euroWithoutRate)
            val store = CostDetailStore(app, "c2")
            val cost = assertNotNull(store.await { it.cost != null }.cost)
            val facts = cost.facts.associate { it.label to it.value }
            assertEquals(tr("m_cost_not_converted_detail", "currency" to "CHF"), facts.getValue(tr("m_cost_converted")))
            store.close()
        }

    @Test
    fun theDetailOfAnOldServersEntryHasNoConversionRow() =
        runTest {
            server.costsHousehold()
            server.on("GET", "/api/v1/costs/c4", costEntry("c4", currency = "EUR", amountMinor = 10000))
            val store = CostDetailStore(app, "c4")
            val cost = assertNotNull(store.await { it.cost != null }.cost)
            assertTrue(cost.facts.none { it.label == tr("m_cost_converted") })
            assertEquals("Anna", cost.facts.first { it.label == tr("cost_paid_by") }.value)
            store.close()
        }
}
