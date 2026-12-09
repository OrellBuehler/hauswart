package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.i18n.tr
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ConversionTest {
    private val none = ConversionInputs()

    @Test
    fun theRateTypedConvertsTheAmountAndTheOtherWayRound() {
        val byRate = none.withRate("0.9432")
        assertEquals(9432L, byRate.convertedMinor(10000, "EUR", "CHF"))
        assertEquals("0.9432", byRate.rateText(10000, "EUR", "CHF"))

        val byAmount = none.withConverted("94.32")
        assertEquals(9432L, byAmount.convertedMinor(10000, "EUR", "CHF"))
        assertEquals("0.9432", byAmount.rateText(10000, "EUR", "CHF"))
    }

    @Test
    fun aCommaCountsAsThePoint() {
        assertEquals("0.9432", none.withRate(" 0,9432 ").rate)
    }

    @Test
    fun whicheverFieldWasTypedLastIsWhatIsKept() {
        val rate = none.withRate("0.9")
        assertEquals(CONVERT_BY_RATE, rate.typedIn)
        val amount = rate.withConverted("90")
        assertEquals(CONVERT_BY_AMOUNT, amount.typedIn)
        assertEquals("", amount.rate)
        assertEquals("", none.withRate("").typedIn)
        assertEquals("", none.withConverted("  ").typedIn)
        assertTrue(none.withRate("").touched)
    }

    @Test
    fun theAmountFollowsAChangeOfTheEntryWhileTheRateIsKept() {
        val byRate = none.withRate("0.9432")
        assertEquals(4716L, byRate.convertedMinor(5000, "EUR", "CHF"))
        assertEquals(9432L, byRate.convertedMinor(-10000, "EUR", "CHF"))
    }

    @Test
    fun aRefundAmountTypedByHandIsPositiveAndTheRateFollowsTheSize() {
        val byAmount = none.withConverted("94.32")
        assertEquals("0.9432", byAmount.rateText(-10000, "EUR", "CHF"))
    }

    @Test
    fun theHouseholdCurrencyNeedsNoConversion() {
        val byRate = none.withRate("1")
        assertFalse(byRate.applies("CHF", "CHF"))
        assertTrue(byRate.applies("EUR", "CHF"))
        assertTrue(byRate.request(100, "CHF", "CHF").isNone)
        assertEquals(ConversionRequest(exchangeRate = "1"), byRate.request(100, "EUR", "CHF"))
        assertEquals(ConversionRequest(convertedAmountMinor = 9432), none.withConverted("94.32").request(10000, "EUR", "CHF"))
    }

    @Test
    fun aRememberedRateIsOnlyOfferedUntilThePersonTouchesTheFields() {
        val offered = none.prefilled("0.93")
        assertEquals(CONVERT_BY_RATE, offered.typedIn)
        assertFalse(offered.touched)
        assertEquals(none, none.prefilled(null))
        assertEquals(none, none.prefilled("nonsense"))
        val cleared = offered.cleared()
        assertEquals("", cleared.typedIn)
        assertTrue(cleared.touched)
    }

    @Test
    fun theErrorsNameTheFieldTheServerWouldName() {
        assertEquals("exchangeRate" to tr("m_rate_invalid"), conversionError(none.withRate("0"), 100, "EUR", "CHF"))
        assertEquals("exchangeRate" to tr("m_rate_invalid"), conversionError(none.withRate("1.2.3"), 100, "EUR", "CHF"))
        assertEquals("exchangeRate" to tr("m_rate_result_invalid"), conversionError(none.withRate("0.0001"), 100, "EUR", "CHF"))
        assertEquals(
            "convertedAmountMinor" to tr("cost_amount_zero"),
            conversionError(none.withConverted("0"), 100, "EUR", "CHF"),
        )
        assertEquals(
            "convertedAmountMinor" to tr("cost_amount_invalid", "decimals" to 2),
            conversionError(none.withConverted("abc"), 100, "EUR", "CHF"),
        )
        assertNull(conversionError(none.withRate("0.9"), 100, "EUR", "CHF"))
        assertNull(conversionError(none, 100, "EUR", "CHF"))
        assertNull(conversionError(none.withRate("0"), 100, "CHF", "CHF"))
    }

    @Test
    fun theViewShowsBothFieldsAndSaysWhatNoConversionMeans() {
        val empty = assertNotNullView(conversionView(none, 10000, "EUR", "CHF", emptyMap()))
        assertEquals(tr("m_cost_not_counted_hint", "currency" to "CHF"), empty.hint)
        assertFalse(empty.canClear)

        val filled = assertNotNullView(conversionView(none.withRate("0.9432"), 10000, "EUR", "CHF", mapOf("exchangeRate" to "no")))
        assertEquals("0.9432", filled.rate)
        assertEquals("94.32", filled.converted)
        assertEquals("no", filled.rateError)
        assertTrue(filled.canClear)
        assertEquals(tr("m_cost_rate_label", "from" to "EUR", "to" to "CHF"), filled.rateLabel)

        val typed = assertNotNullView(conversionView(none.withConverted("94.32"), 10000, "EUR", "CHF", emptyMap()))
        assertEquals("94.32", typed.converted)
        assertEquals("0.9432", typed.rate)

        assertNull(conversionView(none, 10000, "CHF", "CHF", emptyMap()))
        assertNull(conversionView(none, 10000, "E", "CHF", emptyMap()))
    }

    private fun assertNotNullView(view: ConversionView?): ConversionView = checkNotNull(view)

    @Test
    fun theLineShowsTheOriginalTheConvertedAmountAndTheRate() {
        assertEquals(
            tr("m_cost_converted_line_rate", "amount" to "EUR 100.00", "converted" to "CHF 94.32", "rate" to "0.9432"),
            conversionLine(10000, "EUR", 9432, "CHF", "0.9432"),
        )
        assertEquals(
            tr("m_cost_converted_line", "amount" to "EUR 100.00", "converted" to "CHF 94.32"),
            conversionLine(10000, "EUR", 9432, "CHF", null),
        )
        assertNull(conversionLine(10000, "EUR", null, null, null))
    }

    private val saved = SavedConversion("EUR", 10000, "0.9432", 9432, "CHF")

    @Test
    fun anUpdateSendsNothingWhileTheConversionIsWhatTheEntryHas() {
        val same = none.withRate("0.9432").request(10000, "EUR", "CHF")
        assertConversionPatch(conversionPatch(same, "EUR", 10000, saved, "CHF"), Patch.Keep, Patch.Keep)
        // a changed amount converts again at the stored rate on the server
        assertConversionPatch(conversionPatch(same, "EUR", 20000, saved, "CHF"), Patch.Keep, Patch.Keep)
        val sameAmount = none.withConverted("94.32").request(10000, "EUR", "CHF")
        assertConversionPatch(conversionPatch(sameAmount, "EUR", 10000, saved, "CHF"), Patch.Keep, Patch.Keep)
    }

    @Test
    fun anUpdateSendsTheFieldThatWasTypedLastWhenItDiffers() {
        val newRate = none.withRate("0.95").request(10000, "EUR", "CHF")
        assertConversionPatch(conversionPatch(newRate, "EUR", 10000, saved, "CHF"), Patch.of("0.95"), Patch.Keep)
        val newAmount = none.withConverted("95").request(10000, "EUR", "CHF")
        assertConversionPatch(conversionPatch(newAmount, "EUR", 10000, saved, "CHF"), Patch.Keep, Patch.of(9500L))
        // the same converted amount for another size of the entry is a new conversion
        val sameConverted = none.withConverted("94.32").request(20000, "EUR", "CHF")
        assertConversionPatch(conversionPatch(sameConverted, "EUR", 20000, saved, "CHF"), Patch.Keep, Patch.of(9432L))
    }

    @Test
    fun aConversionTheEntryHadAndThePersonRemovedIsClearedWithNull() {
        val removed = none.cleared().request(10000, "EUR", "CHF")
        assertConversionPatch(conversionPatch(removed, "EUR", 10000, saved, "CHF"), Patch.of(null), Patch.Keep)
        // nothing to clear when the entry has none, or it is converted into a currency the household no longer uses
        assertConversionPatch(
            conversionPatch(removed, "EUR", 10000, SavedConversion("EUR", 10000, null, null, null), "CHF"),
            Patch.Keep,
            Patch.Keep,
        )
        assertConversionPatch(
            conversionPatch(removed, "EUR", 10000, SavedConversion("EUR", 10000, "0.94", 9400, "USD"), "CHF"),
            Patch.Keep,
            Patch.Keep,
        )
    }

    @Test
    fun anotherCurrencySendsTheConversionAsNew() {
        val rate = none.withRate("0.9432").request(10000, "USD", "CHF")
        assertConversionPatch(conversionPatch(rate, "USD", 10000, saved, "CHF"), Patch.of("0.9432"), Patch.Keep)
    }

    private fun assertConversionPatch(
        patch: ConversionPatch,
        rate: Patch<String>,
        converted: Patch<Long>,
    ) {
        assertEquals(rate, patch.exchangeRate)
        assertEquals(converted, patch.convertedAmountMinor)
    }
}
