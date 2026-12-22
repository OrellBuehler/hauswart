package ch.orellbuehler.hauswart.feature.defects

import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class DefectFormMoreTest {
    private val today = "2026-11-21"

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    private fun state(handover: String? = "2026-01-01") =
        DefectEditState(isNew = true, loading = false, today = today, handoverDate = handover, deadlineMonths = 24)

    private fun fresh(handover: String? = "2026-01-01") =
        DefectForm(
            title = "Riss",
            discoveredOn = today,
            deadlineMode = if (handover != null) DEADLINE_MODE_AUTO else DEADLINE_MODE_NONE,
        )

    @Test
    fun aFormComesBackFromItsSavedTextAsItWasTyped() {
        val form =
            DefectForm(
                title = "Riss \"innen\"",
                details = "Zeile 1\nZeile 2: ä, €",
                severity = "high",
                roomId = "r1",
                assetId = "a1",
                locationDetail = "linke Wand",
                discoveredOn = "2026-11-01",
                contactId = "c1",
                deadlineMode = DEADLINE_MODE_MANUAL,
                deadlineDate = "2026-12-01",
            )
        assertEquals(form, defectFormOf(savedTextOf(form)))
        assertEquals(DefectForm(), defectFormOf(savedTextOf(DefectForm())))
    }

    @Test
    fun aNewDefectHoldsNothingInTheSection() {
        assertEquals(0, state().moreFilled(fresh()))
        assertEquals(0, state(null).moreFilled(fresh(null)))
    }

    @Test
    fun theDeadlineCountsOnlyWhenItDiffersFromWhatTheHouseholdGives() {
        assertEquals(1, state().moreFilled(fresh().copy(deadlineMode = DEADLINE_MODE_NONE)))
        assertEquals(1, state().moreFilled(fresh().copy(deadlineMode = DEADLINE_MODE_MANUAL, deadlineDate = "2026-12-01")))
        assertEquals(1, state(null).moreFilled(fresh(null).copy(deadlineMode = DEADLINE_MODE_MANUAL, deadlineDate = "2026-12-01")))
    }

    @Test
    fun everyOtherFieldCountsOnce() {
        val form = fresh().copy(locationDetail = "linke Wand", discoveredOn = "2026-11-01", contactId = "c1")
        assertEquals(3, state().moreFilled(form))
        assertEquals(0, state().moreFilled(fresh().copy(locationDetail = "   ")))
    }

    @Test
    fun theSummaryNamesTheDeadlineBecauseItDecidesWhetherThereIsAReminder() {
        assertEquals("Frist 01.01.2028, aus dem Übergabedatum", state().moreSummary(fresh()))
        val manual = fresh().copy(deadlineMode = DEADLINE_MODE_MANUAL, deadlineDate = "2026-12-05")
        assertEquals("Frist 05.12.2026", state().moreSummary(manual))
        assertEquals("", state().moreSummary(fresh().copy(deadlineMode = DEADLINE_MODE_MANUAL, deadlineDate = "")))
        assertEquals("Keine Frist, keine Erinnerung", state().moreSummary(fresh().copy(deadlineMode = DEADLINE_MODE_NONE)))
        assertEquals("Keine Frist, keine Erinnerung", state(null).moreSummary(fresh(null)))
    }

    @Test
    fun anErrorInsideTheSectionOpensItAndOneOutsideDoesNot() {
        for (key in listOf("locationDetail", "discoveredOn", "responsibleContactId", "deadlineDate", "deadlineSource")) {
            assertTrue(DefectEditState(isNew = true, fieldErrors = mapOf(key to "x")).moreHasError, key)
        }
        for (key in listOf("title", "descriptionMd", "severity", "roomId", "assetId")) {
            assertFalse(DefectEditState(isNew = true, fieldErrors = mapOf(key to "x")).moreHasError, key)
        }
    }
}
