package ch.orellbuehler.hauswart.feature.vehicles

import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class VehicleFormMoreTest {
    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @Test
    fun thePlateAndTheFuelTypeStayOutside() {
        val form = VehicleForm(plate = "ZH 000000", fuelType = "diesel")
        assertEquals(0, vehicleMoreFilled(form))
        assertEquals("", vehicleMoreSummary(form, null))
        assertFalse("plate" in VEHICLE_MORE_FIELDS)
        assertFalse("fuelType" in VEHICLE_MORE_FIELDS)
    }

    @Test
    fun theSectionCountsWhatDiffersFromItsDefault() {
        val form =
            VehicleForm(
                vin = "VIN0000000000000A",
                registrationNumber = "   ",
                firstRegistration = "2022-03-10",
                tireSizeWinter = "195/65 R15",
                odometerUnit = "mi",
                costBookId = "b1",
                notes = "Reifenhotel",
            )
        assertEquals(6, vehicleMoreFilled(form))
        val cleared =
            form.copy(
                vin = "",
                registrationNumber = "",
                firstRegistration = "",
                tireSizeWinter = "",
                odometerUnit = "km",
                costBookId = "",
                notes = "",
            )
        assertEquals(0, vehicleMoreFilled(cleared))
    }

    @Test
    fun aChosenCostBookIsNamedBecauseItTakesTheFuel() {
        assertEquals("Tanken wird in «Haushalt» gebucht", vehicleMoreSummary(VehicleForm(costBookId = "b1"), "Haushalt"))
        assertEquals("", vehicleMoreSummary(VehicleForm(costBookId = ""), "Standardbuch"))
        assertEquals("", vehicleMoreSummary(VehicleForm(costBookId = "b1"), null))
    }

    @Test
    fun anErrorInsideOpensTheSection() {
        assertTrue(anyErrorIn(mapOf("costBookId" to "archiviert"), VEHICLE_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("firstRegistration" to "kein Datum"), VEHICLE_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("plate" to "zu lang", "fuelType" to "x"), VEHICLE_MORE_FIELDS))
    }
}
