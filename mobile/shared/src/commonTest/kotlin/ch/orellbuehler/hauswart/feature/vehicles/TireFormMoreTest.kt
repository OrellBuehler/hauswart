package ch.orellbuehler.hauswart.feature.vehicles

import ch.orellbuehler.hauswart.core.anyErrorIn
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class TireFormMoreTest {
    @Test
    fun theSeasonTheBrandAndTheSizeStayOutside() {
        val form = TireSetForm(season = "winter", brand = "Beispiel", size = "205/55 R16")
        assertEquals(0, tireMoreFilled(form, editing = false))
        assertFalse("season" in TIRE_MORE_FIELDS)
        assertFalse("brand" in TIRE_MORE_FIELDS)
        assertFalse("size" in TIRE_MORE_FIELDS)
    }

    @Test
    fun theSectionCountsWhatHoldsSomething() {
        val form =
            TireSetForm(
                model = "Alpin",
                dot = "   ",
                treadDepth = "8",
                storageLocation = "Keller",
                storageContactId = "c1",
                purchasedOn = "2024-10-01",
                notes = "",
            )
        assertEquals(5, tireMoreFilled(form, editing = false))
    }

    @Test
    fun theFirstTreadDepthCountsOnlyForANewSet() {
        val form = TireSetForm(treadDepth = "7.5", dot = "2321")
        assertEquals(2, tireMoreFilled(form, editing = false))
        assertEquals(1, tireMoreFilled(form, editing = true))
    }

    @Test
    fun anErrorInsideOpensTheSection() {
        assertTrue(anyErrorIn(mapOf("dot" to "ungültig"), TIRE_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("treadDepthMm" to "zu gross"), TIRE_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("purchasedOn" to "kein Datum"), TIRE_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("season" to "x", "size" to "y", "brand" to "z"), TIRE_MORE_FIELDS))
    }
}
