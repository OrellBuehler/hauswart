package ch.orellbuehler.hauswart.feature.settings

import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NotificationFormMoreTest {
    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @Test
    fun theSectionIsEmptyWithoutQuietHoursOrATypedService() {
        assertEquals(0, notifyMoreFilled(quietOn = false, manualTyped = false))
        assertEquals("", notifyMoreSummary(quietOn = false, quietStart = "22:00", quietEnd = "07:00"))
    }

    @Test
    fun quietHoursAndATypedServiceCountAndTheHoursAreNamed() {
        assertEquals(2, notifyMoreFilled(quietOn = true, manualTyped = true))
        assertEquals(1, notifyMoreFilled(quietOn = true, manualTyped = false))
        assertEquals("Ruhezeit von 22:00 bis 07:00", notifyMoreSummary(quietOn = true, quietStart = "22:00", quietEnd = "07:00"))
    }

    @Test
    fun anErrorInsideOpensTheSection() {
        assertTrue(anyErrorIn(mapOf("manual" to "ungueltig"), NOTIFY_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("pushEnabled" to "x"), NOTIFY_MORE_FIELDS))
    }

    @Test
    fun theStateOpensTheSectionForAnErrorOfTheTypedService() {
        assertFalse(NotificationSettingsState().moreInvalid)
        assertTrue(NotificationSettingsState(manualError = "ungueltig").moreInvalid)
    }
}
