package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.core.anyErrorIn
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ServiceFormMoreTest {
    @Test
    fun theTitleAndTheDateStayOutside() {
        val form = ServiceForm(title = "Filter gewechselt", date = "2026-10-11")
        assertEquals(0, serviceMoreFilled(form))
        assertFalse("title" in SERVICE_MORE_FIELDS)
        assertFalse("date" in SERVICE_MORE_FIELDS)
    }

    @Test
    fun theSectionCountsWhatDiffersFromItsDefault() {
        val form =
            ServiceForm(
                kind = "repair",
                details = "   ",
                contactId = "c1",
                cost = "45.00",
                resolvedNoteIds = listOf("n1"),
            )
        assertEquals(4, serviceMoreFilled(form))
    }

    @Test
    fun anErrorInsideOpensTheSection() {
        assertTrue(anyErrorIn(mapOf("costMinor" to "keine Zahl"), SERVICE_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("descriptionMd" to "zu lang"), SERVICE_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("title" to "fehlt", "date" to "fehlt"), SERVICE_MORE_FIELDS))
    }
}
