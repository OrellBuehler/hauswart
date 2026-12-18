package ch.orellbuehler.hauswart.feature.contacts

import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ContactFormMoreTest {
    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @Test
    fun aNewContactHoldsNothingInTheSection() {
        val form = ContactForm(name = "Hans Beispiel", kind = "neighbor", phone = "+41 00 000 00 00", email = "hans@example.org")
        assertEquals(0, form.moreFilled())
        assertEquals("", form.moreSummary())
    }

    @Test
    fun everyFieldInTheSectionCountsOnce() {
        val form =
            ContactForm(
                name = "Hans Beispiel",
                company = "Beispiel AG",
                url = "https://example.org",
                address = "  ",
                notes = "Nur vormittags",
                emergency = true,
                guestVisible = true,
            )
        assertEquals(5, form.moreFilled())
    }

    @Test
    fun theSummaryNamesWhereTheContactIsShownOutsideTheApp() {
        assertEquals("Auf der Notfallseite", ContactForm(emergency = true).moreSummary())
        assertEquals("Für Gäste sichtbar", ContactForm(guestVisible = true).moreSummary())
        assertEquals("Auf der Notfallseite · Für Gäste sichtbar", ContactForm(emergency = true, guestVisible = true).moreSummary())
    }

    @Test
    fun anErrorInsideTheSectionOpensItAndOneOutsideDoesNot() {
        for (key in listOf("company", "url", "address", "notes", "emergency", "guestVisible")) {
            assertTrue(ContactEditState(isNew = true, loading = false, fieldErrors = mapOf(key to "x")).moreHasError, key)
        }
        for (key in listOf("name", "kind", "phone", "email")) {
            assertFalse(ContactEditState(isNew = true, loading = false, fieldErrors = mapOf(key to "x")).moreHasError, key)
        }
    }
}
