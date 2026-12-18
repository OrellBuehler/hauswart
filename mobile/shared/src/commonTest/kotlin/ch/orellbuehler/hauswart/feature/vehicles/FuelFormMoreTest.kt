package ch.orellbuehler.hauswart.feature.vehicles

import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class FuelFormMoreTest {
    private val blank =
        FuelForm(
            date = "2026-06-01",
            unit = "l",
            currency = "CHF",
            paidByUserId = "u1",
            bookId = "b1",
            splitMode = "ownership",
        )

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @Test
    fun aFormThatStartsAsBlankHoldsNothingInTheSection() {
        val typed = blank.copy(amount = "50", quantity = "40", odometer = "1000")
        assertEquals(0, fuelMoreFilled(typed, blank, showBook = true, editing = false))
    }

    @Test
    fun theSectionCountsWhatDiffersFromTheStart() {
        val form =
            blank.copy(
                unit = "kWh",
                station = "Muster-Tankstelle",
                notes = "   ",
                missedPrevious = true,
                paidByUserId = "u2",
                currency = "EUR",
                bookId = "b2",
                splitMode = "equal",
            )
        assertEquals(7, fuelMoreFilled(form, blank, showBook = true, editing = false))
        // the book only counts while it is offered, and an existing fill keeps the split of its cost entry
        assertEquals(5, fuelMoreFilled(form, blank, showBook = false, editing = true))
    }

    @Test
    fun theSummaryNamesWhoPaysAndHowItIsSplit() {
        val equal = blank.copy(paidByUserId = "u2", splitMode = "equal")
        assertEquals("Bezahlt von dir, nach Eigentum geteilt", fuelMoreSummary(blank, "u1", "Anna", editing = false, free = false))
        assertEquals("Bezahlt von Anna, gleichmässig geteilt", fuelMoreSummary(equal, "u1", "Anna", false, false))
        val other = blank.copy(paidByUserId = "u2")
        assertEquals("Bezahlt von Anna", fuelMoreSummary(other, "u1", "Anna", editing = true, free = false))
        val nobody = blank.copy(paidByUserId = "")
        assertEquals("Noch von niemandem bezahlt", fuelMoreSummary(nobody, "u1", null, editing = true, free = false))
        assertEquals("Gratis, es wird nichts gebucht", fuelMoreSummary(blank, "u1", "Anna", editing = false, free = true))
    }

    @Test
    fun anErrorInsideOpensTheSection() {
        assertTrue(anyErrorIn(mapOf("currency" to "x"), FUEL_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("shares" to "x"), FUEL_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("bookId" to "x"), FUEL_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("amountMinor" to "x", "odometer" to "x", "date" to "x", "quantity" to "x"), FUEL_MORE_FIELDS))
    }
}
