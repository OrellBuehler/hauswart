package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AssetFormMoreTest {
    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @Test
    fun aFreshFormHoldsNothingInTheSection() {
        for (kind in listOf("device", "plant", "vehicle", "fixture", "other")) {
            val form = AssetForm(kind = kind, name = "Egal")
            assertEquals(0, assetMoreFilled(form, kindFixed = kind != "device", isNew = true), kind)
            assertEquals("", assetMoreSummary(form, kindFixed = kind != "device", isNew = true), kind)
        }
    }

    @Test
    fun theEntryPointsNameIsNotCountedButAChangedKindIs() {
        val fixture = AssetForm(kind = "fixture")
        assertEquals(1, assetMoreFilled(fixture, kindFixed = false, isNew = true))
        assertEquals("Art: Einrichtung", assetMoreSummary(fixture, kindFixed = false, isNew = true))
        assertEquals(0, assetMoreFilled(fixture, kindFixed = true, isNew = true))
        assertEquals("", assetMoreSummary(fixture, kindFixed = true, isNew = true))
        assertEquals("", assetMoreSummary(AssetForm(kind = "device"), kindFixed = false, isNew = true))
    }

    @Test
    fun aDeviceCountsWhatSitsInsideItsSection() {
        val form =
            AssetForm(
                name = "Geschirrspüler",
                category = "Haushaltsgerät",
                roomId = "r1",
                manufacturer = "Muster AG",
                model = "  ",
                serialNumber = "SN-1",
                barcode = "2098765432109",
                purchaseDate = "2026-01-02",
                warrantyUntil = "2028-01-02",
                expectedLifeYears = "15",
                replacementCost = "900",
                notes = "Filter alle drei Monate",
                showOnEmergency = true,
            )
        // category and room are essentials; the blank model does not count
        assertEquals(9, assetMoreFilled(form, kindFixed = false, isNew = true))
    }

    @Test
    fun aPlantCountsItsCareAndTheSeasonOnlyForANewPlan() {
        val plant = AssetForm(kind = "plant", species = "Ficus", light = "hell", seasonal = true, summerEveryDays = "3")
        assertEquals(3, assetMoreFilled(plant, kindFixed = true, isNew = true))
        assertEquals("Im Sommer alle 3 Tage", assetMoreSummary(plant, kindFixed = true, isNew = true))
        // an edit has no plan and a plan that is switched off has no season
        assertEquals(2, assetMoreFilled(plant, kindFixed = true, isNew = false))
        assertEquals("", assetMoreSummary(plant, kindFixed = true, isNew = false))
        assertEquals(2, assetMoreFilled(plant.copy(makePlan = false), kindFixed = true, isNew = true))
        assertEquals("", assetMoreSummary(plant.copy(makePlan = false), kindFixed = true, isNew = true))
        // a plant that is not a device says so as well
        assertEquals("Art: Pflanze · Im Sommer alle 3 Tage", assetMoreSummary(plant, kindFixed = false, isNew = true))
    }

    @Test
    fun aVehicleKeepsMakeAndModelOutsideAndTheCategoryInside() {
        val car = AssetForm(kind = "vehicle", manufacturer = "Muster", model = "Kombi", category = "Auto", warrantyUntil = "2030-01-01")
        assertEquals(2, assetMoreFilled(car, kindFixed = true, isNew = true))
        assertFalse("manufacturer" in assetMoreFields("vehicle"))
        assertTrue("category" in assetMoreFields("vehicle"))
        assertFalse("category" in assetMoreFields("device"))
    }

    @Test
    fun anErrorInsideOpensTheSectionAndOneOutsideDoesNot() {
        assertTrue(anyErrorIn(mapOf("serialNumber" to "zu lang"), assetMoreFields("device")))
        assertTrue(anyErrorIn(mapOf("kind" to "nein"), assetMoreFields("device")))
        assertTrue(anyErrorIn(mapOf("summerEveryDays" to "x"), assetMoreFields("plant")))
        assertFalse(anyErrorIn(mapOf("name" to "fehlt", "category" to "x"), assetMoreFields("device")))
        assertFalse(anyErrorIn(mapOf("everyDays" to "x"), assetMoreFields("plant")))
        assertFalse(anyErrorIn(mapOf("manufacturer" to "x"), assetMoreFields("vehicle")))
        assertTrue(anyErrorIn(mapOf("manufacturer" to "x"), assetMoreFields("device")))
    }
}
