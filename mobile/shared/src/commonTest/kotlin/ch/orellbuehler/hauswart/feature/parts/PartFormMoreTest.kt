package ch.orellbuehler.hauswart.feature.parts

import ch.orellbuehler.hauswart.core.anyErrorIn
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PartFormMoreTest {
    @Test
    fun theNameAndTheStockStayOutside() {
        val form = PartForm(name = "Filter", stockCount = "3", minStock = "2")
        assertEquals(0, partMoreFilled(form))
        assertFalse("name" in PART_MORE_FIELDS)
        assertFalse("stockCount" in PART_MORE_FIELDS)
        assertFalse("minStock" in PART_MORE_FIELDS)
    }

    @Test
    fun theSectionCountsWhatDiffersFromItsDefault() {
        val form =
            PartForm(
                partNumber = "F-100",
                supplier = "   ",
                shopUrl = "https://example.org/f",
                price = "12.50",
                reorderQty = "4",
                leadTimeDays = "7",
                notes = "Passt auch beim Vorgängermodell",
            )
        assertEquals(6, partMoreFilled(form))
    }

    @Test
    fun theDefaultsOfTheReorderAndTheLeadTimeAreNotCounted() {
        assertEquals(0, partMoreFilled(PartForm(reorderQty = "1", leadTimeDays = "14")))
        assertEquals(1, partMoreFilled(PartForm(reorderQty = "2", leadTimeDays = "14")))
    }

    @Test
    fun anErrorInsideOpensTheSection() {
        assertTrue(anyErrorIn(mapOf("unitPriceMinor" to "keine Zahl"), PART_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("leadTimeDays" to "zu gross"), PART_MORE_FIELDS))
        assertTrue(anyErrorIn(mapOf("shopUrl" to "keine Adresse"), PART_MORE_FIELDS))
        assertFalse(anyErrorIn(mapOf("name" to "fehlt", "minStock" to "x", "stockCount" to "y"), PART_MORE_FIELDS))
    }
}
