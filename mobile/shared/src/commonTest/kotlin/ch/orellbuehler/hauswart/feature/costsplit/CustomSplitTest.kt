package ch.orellbuehler.hauswart.feature.costsplit

import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.costs.PersonOption
import ch.orellbuehler.hauswart.feature.costs.ShareBps
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class CustomSplitTest {
    private val people = listOf(PersonOption("u1", "Anna", 6000), PersonOption("u2", "Ben", 4000))
    private val three = people + PersonOption("u3", "Cleo", 0)

    private fun chf(minor: Long) = Money.format(minor, "CHF")

    private fun amounts(vararg pairs: Pair<String, String>) = CustomSplitInputs(splitBy = SPLIT_BY_AMOUNT, amounts = mapOf(*pairs))

    private fun percents(vararg pairs: Pair<String, String>) = CustomSplitInputs(splitBy = SPLIT_BY_PERCENT, percents = mapOf(*pairs))

    @Test
    fun amountsAreReadInMinorUnitsOfTheCurrency() {
        val checked = checkShareAmounts(mapOf("u1" to "33.33", "u2" to "66.67"), people, 10000, "CHF")
        assertEquals(listOf(ShareAmount("u1", 3333), ShareAmount("u2", 6667)), checked.items)
        assertNull(checked.error)
        val yen = checkShareAmounts(mapOf("u1" to "1'000", "u2" to "234"), people, 1234, "JPY")
        assertEquals(listOf(1000L, 234L), yen.items.map { it.amountMinor })
        assertNull(yen.error)
        assertEquals(
            tr("cost_amount_invalid", "decimals" to 0),
            checkShareAmounts(mapOf("u1" to "12.5"), people, 1250, "JPY").error,
        )
    }

    @Test
    fun blankOrZeroBearsNothingAndTheRestIsChecked() {
        val oneBears = checkShareAmounts(mapOf("u1" to "", "u2" to "0.00"), three + PersonOption("u4", "Dana", 0), 500, "CHF")
        assertEquals(tr("cost_shares_empty"), oneBears.error)
        val alone = checkShareAmounts(mapOf("u1" to " 5. ", "u2" to "0"), people, 500, "CHF")
        assertEquals(listOf(ShareAmount("u1", 500)), alone.items)
        assertNull(alone.error)
        listOf("abc", "-5", "1.234").forEach { text ->
            val bad = checkShareAmounts(mapOf("u1" to text, "u2" to "5"), people, 500, "CHF")
            assertEquals(tr("cost_amount_invalid", "decimals" to 2), bad.error, text)
            assertTrue(bad.invalid)
        }
    }

    @Test
    fun thePartsMustAddUpToTheAbsoluteAmount() {
        val short = checkShareAmounts(mapOf("u1" to "30", "u2" to "60"), people, 10000, "CHF")
        assertEquals(tr("cost_share_amounts_sum", "total" to chf(9000), "amount" to chf(10000)), short.error)
        val refund = checkShareAmounts(mapOf("u1" to "30", "u2" to "70"), people, -10000, "CHF")
        assertNull(refund.error)
        assertEquals(listOf(3000L, 7000L), refund.items.map { it.amountMinor })
        val unknown = checkShareAmounts(mapOf("u1" to "30"), people, null, "CHF")
        assertNull(unknown.error)
        assertNull(unknown.targetMinor)
    }

    @Test
    fun theStatusSaysWhatIsMissingOrTooMuch() {
        fun status(
            a: String,
            b: String,
            amount: Long? = 10000,
        ) = shareAmountsStatusText(checkShareAmounts(mapOf("u1" to a, "u2" to b), people, amount, "CHF"), "CHF")
        assertEquals(tr("cost_share_amounts_missing", "amount" to chf(2500)), status("50", "25"))
        assertEquals(tr("cost_share_amounts_over", "amount" to chf(1)), status("50", "50.01"))
        assertEquals(tr("cost_share_amounts_total_ok", "amount" to chf(10000)), status("50", "50"))
        assertEquals(tr("cost_amount_invalid", "decimals" to 2), status("x", "50"))
        assertEquals(tr("cost_shares_empty"), status("", ""))
        assertNull(status("50", "50", amount = null))
    }

    @Test
    fun spreadingEvenlyAddsUpToTheCent() {
        val spread = amounts().spread(10000, three, "CHF")
        assertEquals(mapOf("u1" to "33.34", "u2" to "33.33", "u3" to "33.33"), spread.amounts)
        assertTrue(spread.edited)
        assertEquals(mapOf("u1" to "0.01", "u2" to ""), amounts().spread(-1, people, "CHF").amounts)
        assertEquals(mapOf("u1" to "34", "u2" to "33", "u3" to "33"), amounts().spread(100, three, "JPY").amounts)
        assertEquals(amounts("u1" to "5"), amounts("u1" to "5").spread(null, people, "CHF"))
        assertEquals(mapOf("u1" to "50", "u2" to "50"), percents("u1" to "70").spread(null, people, "CHF").percents)
    }

    @Test
    fun basisPointsFollowTheServer() {
        assertEquals(
            listOf(ShareBps("u1", 3333), ShareBps("u2", 6667)),
            sharesFromAmounts(listOf(ShareAmount("u1", 33333), ShareAmount("u2", 66667))),
        )
        // A part too small for a basis point still gets one, taken from the largest.
        assertEquals(
            listOf(ShareBps("u1", 1), ShareBps("u2", 9999)),
            sharesFromAmounts(listOf(ShareAmount("u2", 99_999_999), ShareAmount("u1", 1))),
        )
        assertEquals(emptyList(), sharesFromAmounts(emptyList()))
    }

    @Test
    fun percentagesTurnIntoTheAmountsTheServerWouldBook() {
        val switched = percents("u1" to "70", "u2" to "30").switchedTo(SPLIT_BY_AMOUNT, 10001, people, "CHF")
        assertEquals(SPLIT_BY_AMOUNT, switched.splitBy)
        assertEquals(mapOf("u1" to "70.01", "u2" to "30.00"), switched.amounts)
        assertEquals(mapOf("u1" to "70", "u2" to "30"), switched.percents)
        assertFalse(switched.edited)
        val refund = percents("u1" to "100").switchedTo(SPLIT_BY_AMOUNT, -2500, people, "CHF")
        assertEquals(mapOf("u1" to "25.00", "u2" to ""), refund.amounts)
    }

    @Test
    fun percentagesThatDoNotAddUpOrNoAmountLeaveTheAmountsAsTheyAre() {
        assertEquals(emptyMap(), percents("u1" to "70", "u2" to "20").switchedTo(SPLIT_BY_AMOUNT, 10000, people, "CHF").amounts)
        val noAmount = percents("u1" to "70", "u2" to "30").switchedTo(SPLIT_BY_AMOUNT, null, people, "CHF")
        assertEquals(SPLIT_BY_AMOUNT, noAmount.splitBy)
        assertEquals(emptyMap(), noAmount.amounts)
    }

    @Test
    fun amountsTurnIntoPercentagesOnlyWhenTheyAreExact() {
        val exact = amounts("u1" to "30", "u2" to "70").copy(edited = true).switchedTo(SPLIT_BY_PERCENT, 10000, people, "CHF")
        assertEquals(mapOf("u1" to "30", "u2" to "70"), exact.percents)
        assertNull(customSplitView(exact, people, 10000, "CHF").note)

        val typed = CustomSplitInputs(SPLIT_BY_AMOUNT, mapOf("u1" to "50", "u2" to "50"), mapOf("u1" to "333.33", "u2" to "666.67"), true)
        val inexact = typed.switchedTo(SPLIT_BY_PERCENT, 100000, people, "CHF")
        assertEquals(SPLIT_BY_PERCENT, inexact.splitBy)
        assertEquals(mapOf("u1" to "50", "u2" to "50"), inexact.percents)
        assertEquals(tr("cost_share_amounts_not_convertible"), customSplitView(inexact, people, 100000, "CHF").note)
        // Nothing was typed since: going back finds the amounts as they were.
        assertEquals(typed.amounts, inexact.switchedTo(SPLIT_BY_AMOUNT, 100000, people, "CHF").amounts)
        // Once the percentages are edited the note goes.
        assertNull(customSplitView(inexact.withInput("u1", "40"), people, 100000, "CHF").note)
    }

    @Test
    fun aSwitchWithoutEditsKeepsTheOtherWaysOwnInputs() {
        val both = CustomSplitInputs(SPLIT_BY_PERCENT, mapOf("u1" to "50", "u2" to "50"), mapOf("u1" to "20", "u2" to "80"), false)
        assertEquals(mapOf("u1" to "20", "u2" to "80"), both.switchedTo(SPLIT_BY_AMOUNT, 10000, people, "CHF").amounts)
        val edited = both.withInput("u1", "60").withInput("u2", "40")
        assertEquals(mapOf("u1" to "60.00", "u2" to "40.00"), edited.switchedTo(SPLIT_BY_AMOUNT, 10000, people, "CHF").amounts)
        assertEquals(both, both.switchedTo(SPLIT_BY_PERCENT, 10000, people, "CHF"))
        assertEquals(both, both.switchedTo("shares", 10000, people, "CHF"))
    }

    @Test
    fun anEmptyFieldOffersTheRest() {
        val typed = amounts("u1" to "30", "u2" to "", "u3" to "0")
        assertEquals(7000L, typed.restFor("u2", 10000, three, "CHF"))
        assertEquals(7000L, typed.restFor("u3", 10000, three, "CHF"))
        assertNull(typed.restFor("u1", 10000, three, "CHF"))
        assertEquals("70.00", typed.withRest("u2", 10000, three, "CHF").amounts["u2"])
        assertTrue(typed.withRest("u2", 10000, three, "CHF").edited)
        assertNull(amounts("u1" to "100").restFor("u2", 10000, people, "CHF"))
        assertNull(amounts("u1" to "x").restFor("u2", 10000, people, "CHF"))
        assertNull(amounts("u1" to "30").restFor("u2", null, people, "CHF"))
        assertNull(percents("u1" to "30").restFor("u2", 10000, people, "CHF"))
        assertEquals(typed, typed.withRest("u1", 10000, three, "CHF"))
    }

    @Test
    fun theViewLabelsEachFieldForTheWayItIsTyped() {
        val percent = customSplitView(percents("u1" to "75", "u2" to "20"), people, 1000, "CHF")
        assertEquals(listOf(SPLIT_BY_PERCENT, SPLIT_BY_AMOUNT), percent.options.map { it.value })
        assertEquals(listOf(tr("cost_shares_by_percent"), tr("cost_shares_by_amount")), percent.options.map { it.label })
        assertEquals(tr("cost_shares_person", "name" to "Anna"), percent.fields.first().label)
        assertEquals(listOf("75", "20"), percent.fields.map { it.value })
        assertEquals(tr("cost_shares_missing", "percent" to "5"), percent.status)
        assertFalse(percent.ok)
        assertFalse(percent.byAmount)
        assertTrue(percent.canSpread)
        assertTrue(percent.fields.all { it.restLabel == null })

        val amount = customSplitView(amounts("u1" to "7.50"), people, 1000, "CHF")
        assertTrue(amount.byAmount)
        assertEquals("CHF", amount.currency)
        assertEquals(tr("cost_share_amounts_person", "name" to "Ben"), amount.fields[1].label)
        assertEquals(listOf("7.50", ""), amount.fields.map { it.value })
        assertEquals(tr("cost_share_amounts_rest", "amount" to chf(250)), amount.fields[1].restLabel)
        assertEquals(tr("cost_share_amounts_missing", "amount" to chf(250)), amount.status)
        assertEquals(tr("cost_shares_equalize"), amount.spreadLabel)
        val done = customSplitView(amounts("u1" to "7.50", "u2" to "2.50"), people, 1000, "CHF")
        assertTrue(done.ok)
        val noAmount = customSplitView(amounts("u1" to "7.50"), people, null, "CHF")
        assertFalse(noAmount.canSpread)
        assertFalse(noAmount.ok)
        assertNull(noAmount.status)
    }

    @Test
    fun theErrorNamesTheFieldTheServerWouldName() {
        assertEquals(
            "shares" to tr("cost_shares_sum", "total" to "90"),
            customSplitError(percents("u1" to "70", "u2" to "20"), people, 100, "CHF"),
        )
        assertEquals(
            "shareAmounts" to tr("cost_share_amounts_sum", "total" to chf(90), "amount" to chf(100)),
            customSplitError(amounts("u1" to "0.70", "u2" to "0.20"), people, 100, "CHF"),
        )
        assertNull(customSplitError(amounts("u1" to "0.70", "u2" to "0.30"), people, 100, "CHF"))
    }

    @Test
    fun thePreviewShowsTheAmountsAsTyped() {
        val lines = amountSplitPreview(listOf(ShareAmount("u2", 66667), ShareAmount("u1", 33333)), -100000, "CHF", people)
        assertEquals(listOf("Anna", "Ben"), lines.map { it.name })
        assertEquals(listOf(chf(-33333), chf(-66667)), lines.map { it.amount })
        assertEquals(listOf(tr("cost_percent", "value" to "33.33"), tr("cost_percent", "value" to "66.67")), lines.map { it.percent })
    }

    private fun refusal(details: String): UiError = UiError("x", "invalid_request", details = Json.parseToJsonElement(details))

    @Test
    fun anOlderServerRefusingTheFieldIsRecognised() {
        assertTrue(
            refusedAsUnknown(
                refusal("""{"body":{"formErrors":["Unrecognized key: \"shareAmounts\""],"fieldErrors":{}}}"""),
                "shareAmounts",
            ),
        )
        assertFalse(
            refusedAsUnknown(refusal("""{"body":{"formErrors":["Unrecognized key: \"other\""],"fieldErrors":{}}}"""), "shareAmounts"),
        )
        assertFalse(refusedAsUnknown(refusal("""{"body":{"formErrors":[],"fieldErrors":{"shareAmounts":["no"]}}}"""), "shareAmounts"))
        assertFalse(refusedAsUnknown(UiError("x", "internal_error"), "shareAmounts"))
    }
}
