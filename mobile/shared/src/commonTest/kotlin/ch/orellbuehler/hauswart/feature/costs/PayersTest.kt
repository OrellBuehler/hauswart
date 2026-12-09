package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.feature.costsplit.ShareAmount
import ch.orellbuehler.hauswart.i18n.tr
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PayersTest {
    private val people =
        listOf(
            PersonOption("u1", "Anna", 5000),
            PersonOption("u2", "Ben", 5000),
            PersonOption("p1", "Carla", 0, outside = true),
        )

    private fun chf(minor: Long) = "CHF " + (minor / 100) + "." + (minor % 100).toString().padStart(2, '0')

    @Test
    fun payersAddUpToTheAmountExactly() {
        val ok = checkPayerAmounts(mapOf("u1" to "60", "p1" to "40"), people, 10000, "CHF")
        assertNull(ok.error)
        assertEquals(listOf(ShareAmount("p1", 4000), ShareAmount("u1", 6000)), ok.items.sortedBy { it.userId })
    }

    @Test
    fun anEmptyListSaysSomebodyMustHavePaid() {
        val none = checkPayerAmounts(emptyMap(), people, 10000, "CHF")
        assertEquals(tr("m_payers_empty"), none.error)
        val zero = checkPayerAmounts(mapOf("u1" to "0", "u2" to ""), people, 10000, "CHF")
        assertEquals(tr("m_payers_empty"), zero.error)
    }

    @Test
    fun theSumMustMatchThePersonSeesWhatIsMissingOrTooMuch() {
        val view = payersView(true, mapOf("u1" to "60"), people, 10000, "CHF")
        assertFalse(view.ok)
        assertEquals(tr("cost_share_amounts_missing", "amount" to chf(4000)), view.status)
        val over = payersView(true, mapOf("u1" to "60", "u2" to "50"), people, 10000, "CHF")
        assertFalse(over.ok)
        assertEquals(tr("cost_share_amounts_over", "amount" to chf(1000)), over.status)
        val exact = payersView(true, mapOf("u1" to "60", "u2" to "40"), people, 10000, "CHF")
        assertTrue(exact.ok)
        assertEquals(tr("cost_share_amounts_total_ok", "amount" to chf(10000)), exact.status)
    }

    @Test
    fun aFieldOffersTheRestWhileSomethingIsOpen() {
        val view = payersView(true, mapOf("u1" to "60"), people, 10000, "CHF")
        val ben = view.fields.first { it.personId == "u2" }
        assertEquals(tr("cost_share_amounts_rest", "amount" to chf(4000)), ben.restLabel)
        assertEquals(tr("m_payer_amount_person", "name" to "Ben"), ben.label)
        val carla = view.fields.first { it.personId == "p1" }
        assertEquals(tr("m_payer_amount_person", "name" to tr("m_person_outside", "name" to "Carla")), carla.label)
        assertEquals("CHF", view.currency)
        assertEquals(mapOf("u1" to "60", "p1" to "40.00"), payerRestTaken(mapOf("u1" to "60"), "p1", people, 10000, "CHF"))
    }

    @Test
    fun noRestIsOfferedWhenNothingIsOpen() {
        val exact = mapOf("u1" to "60", "u2" to "40")
        assertEquals(exact, payerRestTaken(exact, "p1", people, 10000, "CHF"))
        assertTrue(payersView(true, exact, people, 10000, "CHF").fields.all { it.restLabel == null })
    }

    @Test
    fun onePayerHasNoFieldsAndNoStatus() {
        val view = payersView(false, mapOf("u1" to "100"), people, 10000, "CHF")
        assertFalse(view.several)
        assertTrue(view.fields.isEmpty())
        assertNull(view.status)
        assertTrue(view.ok)
    }

    @Test
    fun aRefundIsTypedWithoutASignAndASignIsRefused() {
        assertNull(checkPayerAmounts(mapOf("u1" to "100"), people, -10000, "CHF").error)
        assertEquals(true, checkPayerAmounts(mapOf("u1" to "-100"), people, 10000, "CHF").invalid)
    }

    @Test
    fun theMainPayerIsWhoPaidMostAndTheEarlierIdOnATie() {
        assertEquals("u2", mainPayer(listOf(ShareAmount("u1", 3000), ShareAmount("u2", 7000))))
        assertEquals("u1", mainPayer(listOf(ShareAmount("u2", 5000), ShareAmount("u1", 5000))))
        assertNull(mainPayer(emptyList()))
    }

    @Test
    fun payerTextsComeFromTheMagnitudesOfTheEntry() {
        val parties = listOf(EntryParty("u1", "Anna", false, -6000, null), EntryParty("p1", "Carla", true, -4000, null))
        assertEquals(mapOf("u1" to "60.00", "p1" to "40.00"), payerInputsOf(parties, "CHF"))
    }
}
