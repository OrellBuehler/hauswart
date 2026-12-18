package ch.orellbuehler.hauswart.feature.appointments

import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AppointmentFormMoreTest {
    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @Test
    fun aNewAppointmentHoldsNothingInTheSection() {
        val form = newForm("2026-11-21")
        assertEquals(0, form.moreFilled())
        assertEquals("", AppointmentEditState(isNew = true, loading = false).moreSummary(form))
    }

    @Test
    fun everyFieldInTheSectionCountsOnce() {
        val form =
            newForm("2026-11-21").copy(location = "Keller", notes = "  ", taskId = "t1", assetId = "a1", contactId = "c1")
        assertEquals(4, form.moreFilled())
        assertEquals(5, form.copy(notes = "Schlüssel mitbringen").moreFilled())
    }

    @Test
    fun aLinkedTaskIsNamedBecauseCompletingTheAppointmentCompletesIt() {
        val state =
            AppointmentEditState(
                isNew = true,
                loading = false,
                tasks = listOf(ApptChoice("t1", "Heizung warten", "", "")),
            )
        val form = newForm("2026-11-21", taskId = "t1")
        assertEquals("Für die Aufgabe «Heizung warten»", state.moreSummary(form))
        assertEquals("", state.moreSummary(form.copy(taskId = "gone")))
    }

    @Test
    fun anErrorInsideTheSectionOpensItAndOneOutsideDoesNot() {
        for (key in listOf("location", "notes", "taskId", "assetId", "contactId")) {
            assertTrue(AppointmentEditState(isNew = true, loading = false, fieldErrors = mapOf(key to "x")).moreHasError, key)
        }
        for (key in listOf("title", "startDate", "startTime", "endDate", "endTime")) {
            assertFalse(AppointmentEditState(isNew = true, loading = false, fieldErrors = mapOf(key to "x")).moreHasError, key)
        }
    }
}
