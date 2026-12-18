package ch.orellbuehler.hauswart.feature.docs

import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class DocFormMoreTest {
    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    private val plain = DocForm("Anleitung", "general", "", "", false, false, "Text")

    @Test
    fun aNewPageHoldsNothingInTheSection() {
        assertEquals(0, plain.moreFilled())
    }

    @Test
    fun everyFieldInTheSectionCountsOnce() {
        assertEquals(5, plain.copy(section = "howto", assetId = "a1", roomId = "r1", pinned = true, guestVisible = true).moreFilled())
        assertEquals(1, plain.copy(section = "device").moreFilled())
    }

    @Test
    fun theSummaryNamesWhereThePageBelongs() {
        val state =
            DocEditState(
                isNew = true,
                loading = false,
                assets = listOf(DocPlaceChoice("a1", "Waschmaschine")),
                rooms = listOf(DocPlaceChoice("r1", "Küche")),
            )
        val form = plain.copy(section = "howto", assetId = "a1", roomId = "r1", pinned = true, guestVisible = true)
        assertEquals("Anleitungen · Waschmaschine · Küche · Angeheftet · Gäste", state.moreSummary(form))
        assertEquals("Allgemein", state.moreSummary(plain))
        assertEquals("Allgemein", state.moreSummary(plain.copy(assetId = "gone")))
    }

    @Test
    fun anErrorInsideTheSectionOpensItAndOneOutsideDoesNot() {
        for (key in listOf("section", "assetId", "roomId", "pinned", "guestVisible")) {
            assertTrue(DocEditState(isNew = true, loading = false, fieldErrors = mapOf(key to "x")).moreHasError, key)
        }
        for (key in listOf("title", "bodyMd")) {
            assertFalse(DocEditState(isNew = true, loading = false, fieldErrors = mapOf(key to "x")).moreHasError, key)
        }
    }
}
