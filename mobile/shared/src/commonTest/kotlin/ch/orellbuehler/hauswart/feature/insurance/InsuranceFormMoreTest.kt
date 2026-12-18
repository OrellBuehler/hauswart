package ch.orellbuehler.hauswart.feature.insurance

import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class InsuranceFormMoreTest {
    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    private val blank =
        PolicyForm(
            title = "Hausrat",
            type = "household",
            insurerContactId = "",
            policyNumber = "",
            premium = "30",
            currency = "CHF",
            premiumPeriod = "monthly",
            deductible = "",
            startDate = "2026-01-01",
            endDate = "",
            renewal = "auto",
            noticeMonths = "",
            assistancePhone = "",
            showOnEmergency = false,
            notes = "",
            assetIds = emptyList(),
        )

    @Test
    fun theEssentialsStayOutside() {
        assertEquals(0, insuranceMoreFilled(blank, "CHF"))
        val essentials = listOf("title", "type", "premiumMinor", "premiumPeriod", "startDate", "endDate")
        essentials.forEach { assertFalse(it in INSURANCE_MORE_FIELDS) }
    }

    @Test
    fun theSectionCountsWhatDiffersFromItsDefault() {
        val form =
            blank.copy(
                policyNumber = "P-1",
                insurerContactId = "c1",
                assetIds = listOf("a1"),
                currency = "EUR",
                deductible = "200",
                renewal = "fixed",
                noticeMonths = "3",
                assistancePhone = "  ",
                showOnEmergency = true,
                notes = "Zusatz",
            )
        assertEquals(9, insuranceMoreFilled(form, "CHF"))
        assertEquals(0, insuranceMoreFilled(blank.copy(currency = "EUR"), "EUR"))
    }

    @Test
    fun theSummaryNamesHowThePolicyEnds() {
        assertEquals("Verlängert sich automatisch", insuranceMoreSummary(blank))
        assertEquals("Verlängert sich automatisch, Kündigungsfrist 1 Monat", insuranceMoreSummary(blank.copy(noticeMonths = "1")))
        assertEquals("Verlängert sich automatisch, Kündigungsfrist 3 Monate", insuranceMoreSummary(blank.copy(noticeMonths = " 3 ")))
        assertEquals("Läuft aus", insuranceMoreSummary(blank.copy(renewal = "fixed", noticeMonths = "3")))
    }

    @Test
    fun anErrorInsideOpensTheSection() {
        assertTrue(anyErrorIn(mapOf("currency" to "ungültig"), INSURANCE_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("deductibleMinor" to "keine Zahl"), INSURANCE_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("cancellationNoticeMonths" to "zu gross"), INSURANCE_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("title" to "fehlt", "premiumMinor" to "x", "startDate" to "y"), INSURANCE_MORE_FIELDS))
    }
}
