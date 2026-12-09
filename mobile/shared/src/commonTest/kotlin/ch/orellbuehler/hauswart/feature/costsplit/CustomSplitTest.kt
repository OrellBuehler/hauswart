package ch.orellbuehler.hauswart.feature.costsplit

import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.costs.MAX_COST_MINOR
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

    private fun amounts(vararg pairs: Pair<String, String>) =
        CustomSplitInputs(splitBy = SPLIT_BY_AMOUNT, amounts = mapOf(*pairs), typedIn = SPLIT_BY_AMOUNT)

    private fun percents(vararg pairs: Pair<String, String>) =
        CustomSplitInputs(splitBy = SPLIT_BY_PERCENT, percents = mapOf(*pairs), typedIn = SPLIT_BY_PERCENT)

    private fun CustomSplitInputs.type(
        userId: String,
        text: String,
        amount: Long?,
    ) = withInput(userId, text, amount, people, "CHF")

    private fun CustomSplitInputs.switch(
        to: String,
        amount: Long?,
    ) = switchedTo(to, amount, people, "CHF")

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
    fun aCurrencyWithThreeDecimalsIsReadSpreadAndCompleted() {
        val kwd = checkShareAmounts(mapOf("u1" to "3.334", "u2" to "6.666"), people, 10000, "KWD")
        assertEquals(listOf(3334L, 6666L), kwd.items.map { it.amountMinor })
        assertNull(kwd.error)
        assertEquals(tr("cost_amount_invalid", "decimals" to 3), checkShareAmounts(mapOf("u1" to "1.2345"), people, 10000, "KWD").error)
        val spread = CustomSplitInputs(splitBy = SPLIT_BY_AMOUNT).spread(10000, three, "KWD")
        assertEquals(mapOf("u1" to "3.334", "u2" to "3.333", "u3" to "3.333"), spread.amounts)
        val open = spread.withInput("u3", "", 10000, three, "KWD")
        assertEquals(3333L, open.restFor("u3", 10000, three, "KWD"))
        assertEquals("3.333", open.withRest("u3", 10000, three, "KWD").amounts["u3"])
        assertEquals(
            tr("cost_share_amounts_rest", "amount" to Money.format(3333, "KWD")),
            customSplitView(open, three, 10000, "KWD", false).fields[2].restLabel,
        )
    }

    @Test
    fun blankOrZeroBearsNothingAndTheRestIsChecked() {
        val oneBears = checkShareAmounts(mapOf("u1" to "", "u2" to "0.00"), three + PersonOption("u4", "Dana", 0), 500, "CHF")
        assertEquals(tr("cost_shares_empty"), oneBears.error)
        val alone = checkShareAmounts(mapOf("u1" to " 5. ", "u2" to "0"), people, 500, "CHF")
        assertEquals(listOf(ShareAmount("u1", 500)), alone.items)
        assertNull(alone.error)
        listOf("abc", "1.234", "5-").forEach { text ->
            val bad = checkShareAmounts(mapOf("u1" to text, "u2" to "5"), people, 500, "CHF")
            assertEquals(tr("cost_amount_invalid", "decimals" to 2), bad.error, text)
            assertTrue(bad.invalid)
        }
    }

    @Test
    fun aNegativeOrTooLargePartSaysWhatIsWrong() {
        val negative = checkShareAmounts(mapOf("u1" to "-5", "u2" to "5"), people, 500, "CHF")
        assertEquals(tr("cost_share_amounts_negative"), negative.error)
        assertTrue(negative.invalid)
        val large = checkShareAmounts(mapOf("u1" to "1000000001"), people, 500, "CHF")
        assertEquals(tr("cost_amount_too_large", "max" to chf(MAX_COST_MINOR)), large.error)
        assertTrue(large.invalid)
        assertEquals(
            tr("cost_amount_invalid", "decimals" to 2),
            checkShareAmounts(mapOf("u1" to "-5", "u2" to "x"), people, 500, "CHF").error,
        )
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
    fun spreadingEvenlyAddsUpToTheCentAndCountsAsTyped() {
        val spread = CustomSplitInputs(splitBy = SPLIT_BY_AMOUNT).spread(10000, three, "CHF")
        assertEquals(mapOf("u1" to "33.34", "u2" to "33.33", "u3" to "33.33"), spread.amounts)
        assertEquals(SPLIT_BY_AMOUNT, spread.typedIn)
        assertEquals(mapOf("u1" to "0.01", "u2" to ""), amounts().spread(-1, people, "CHF").amounts)
        assertEquals(mapOf("u1" to "34", "u2" to "33", "u3" to "33"), amounts().spread(100, three, "JPY").amounts)
        assertEquals(amounts("u1" to "5"), amounts("u1" to "5").spread(null, people, "CHF"))
        val percent = CustomSplitInputs(percents = mapOf("u1" to "70")).spread(null, people, "CHF")
        assertEquals(mapOf("u1" to "50", "u2" to "50"), percent.percents)
        assertEquals(SPLIT_BY_PERCENT, percent.typedIn)
    }

    @Test
    fun basisPointsFollowTheServer() {
        fun id(i: Int) = "u${(i + 1).toString().padStart(2, '0')}"
        listOf(
            listOf(33333L, 66667L) to listOf(3333L, 6667L),
            listOf(100L, 100L, 100L) to listOf(3334L, 3333L, 3333L),
            listOf(3333L, 3334L, 3334L) to listOf(3333L, 3334L, 3333L),
            listOf(1L, 99_999_999L) to listOf(1L, 9999L),
            listOf(1L, 1L, 999_998L) to listOf(1L, 1L, 9998L),
            listOf(4250L) to listOf(10000L),
            listOf(500_001L, 499_998L, 1L) to listOf(5000L, 4999L, 1L),
            listOf(23_691L, 1L, 1L) to listOf(9998L, 1L, 1L),
            List(19) { 1L } + 99_999_981L to List(19) { 1L } + 9981L,
            (1L..12L).toList() + listOf(1_000_003L, 2_000_005L, 1_500_001L, 700_000L, 3_000_000L, 999_999L, 1_234_567L, 89L) to
                List(12) { 1L } + listOf(957L, 1914L, 1436L, 670L, 2871L, 957L, 1182L, 1L),
            listOf(1L, 50_000_000L, 50_000_000L) to listOf(1L, 5000L, 4999L),
            listOf(50_000_000L, 1L, 50_000_000L) to listOf(5000L, 1L, 4999L),
        ).forEach { (parts, bps) ->
            val shares = sharesFromAmounts(parts.mapIndexed { i, part -> ShareAmount(id(i), part) })
            assertEquals(bps, shares.map { it.shareBps }, "$parts")
            assertEquals(parts.indices.map(::id), shares.map { it.userId })
        }
        assertEquals(
            listOf(ShareBps("u1", 3333), ShareBps("u2", 6667)),
            sharesFromAmounts(listOf(ShareAmount("u2", 66667), ShareAmount("u1", 33333))),
        )
        assertEquals(listOf("A", "B", "a"), sharesFromAmounts(listOf("a", "B", "A").map { ShareAmount(it, 1) }).map { it.userId })
        assertEquals(emptyList(), sharesFromAmounts(emptyList()))
    }

    @Test
    fun basisPointsAddUpKeepTheOrderAndNeverDropAPart() {
        var seed = 7L

        fun next(n: Long): Long {
            seed = (seed * 1103515245 + 12345) % 2147483648
            return seed % n
        }
        repeat(3000) {
            val count = 1 + next(20).toInt()
            val base = 1 + next(1_000_000)
            val parts =
                List(count) {
                    when (next(3)) {
                        0L -> 1 + next(4)
                        1L -> maxOf(1L, base + next(7) - 3)
                        else -> 1 + next(MAX_COST_MINOR / 20)
                    }
                }
            val bps =
                sharesFromAmounts(
                    parts.mapIndexed {
                        i,
                        part,
                        ->
                        ShareAmount("u${i.toString().padStart(2, '0')}", part)
                    },
                ).map { it.shareBps }
            assertEquals(10000L, bps.sum(), "$parts")
            assertTrue(bps.all { it >= 1 }, "$parts")
            for (i in parts.indices) {
                for (j in parts.indices) {
                    if (parts[i] > parts[j]) assertTrue(bps[i] >= bps[j], "$parts")
                }
            }
        }
    }

    @Test
    fun percentagesTurnIntoTheAmountsTheServerWouldBook() {
        val switched = percents("u1" to "70", "u2" to "30").switch(SPLIT_BY_AMOUNT, 10001)
        assertEquals(SPLIT_BY_AMOUNT, switched.splitBy)
        assertEquals(mapOf("u1" to "70.01", "u2" to "30.00"), switched.amounts)
        assertEquals(mapOf("u1" to "70", "u2" to "30"), switched.percents)
        assertEquals(SPLIT_BY_PERCENT, switched.typedIn)
        val refund = percents("u1" to "100").switch(SPLIT_BY_AMOUNT, -2500)
        assertEquals(mapOf("u1" to "25.00", "u2" to ""), refund.amounts)
    }

    @Test
    fun percentagesThatDoNotAddUpOrNoAmountLeaveTheAmountsAsTheyAre() {
        assertEquals(emptyMap(), percents("u1" to "70", "u2" to "20").switch(SPLIT_BY_AMOUNT, 10000).amounts)
        val noAmount = percents("u1" to "70", "u2" to "30").switch(SPLIT_BY_AMOUNT, null)
        assertEquals(SPLIT_BY_AMOUNT, noAmount.splitBy)
        assertEquals(emptyMap(), noAmount.amounts)
        assertEquals(mapOf("u1" to "140.00", "u2" to "60.00"), noAmount.normalized(20000, people, "CHF").amounts)
    }

    @Test
    fun amountsNobodyTypedFollowTheAmountOfTheEntry() {
        val prefilled = percents("u1" to "70", "u2" to "30").switch(SPLIT_BY_AMOUNT, 10000)
        val view = customSplitView(prefilled, people, 20000, "CHF", false)
        assertEquals(listOf("140.00", "60.00"), view.fields.map { it.value })
        assertTrue(view.ok)
        assertNull(customSplitError(prefilled, people, 20000, "CHF"))
        val typed = prefilled.type("u1", "150", 20000)
        assertEquals(mapOf("u1" to "150", "u2" to "60.00"), typed.amounts)
        assertEquals(SPLIT_BY_AMOUNT, typed.typedIn)
        assertEquals(mapOf("u1" to "150", "u2" to "60.00"), typed.normalized(30000, people, "CHF").amounts)
        assertEquals(
            tr("cost_share_amounts_missing", "amount" to chf(9000)),
            customSplitView(typed, people, 30000, "CHF", false).status,
        )
    }

    @Test
    fun aSwitchRefillsTheWayThePersonDidNotTypeInto() {
        val typed = CustomSplitInputs().type("u1", "70", 10000).type("u2", "30", 10000)
        val byAmount = typed.switch(SPLIT_BY_AMOUNT, 10000)
        assertEquals(mapOf("u1" to "70.00", "u2" to "30.00"), byAmount.amounts)
        val back = byAmount.switch(SPLIT_BY_PERCENT, 20000)
        assertEquals(mapOf("u1" to "70", "u2" to "30"), back.percents)
        assertEquals(mapOf("u1" to "140.00", "u2" to "60.00"), back.switch(SPLIT_BY_AMOUNT, 20000).amounts)
    }

    @Test
    fun theLatestTypingWinsWhereItConvertsExactly() {
        val percent = CustomSplitInputs().type("u1", "70", 10000).type("u2", "30", 10000)
        val amount = percent.switch(SPLIT_BY_AMOUNT, 10000).type("u1", "65", 10000).type("u2", "35", 10000)
        val back = amount.switch(SPLIT_BY_PERCENT, 10000)
        assertEquals(mapOf("u1" to "65", "u2" to "35"), back.percents)
        assertEquals(SPLIT_BY_AMOUNT, back.typedIn)
        assertEquals(mapOf("u1" to "65", "u2" to "35"), back.switch(SPLIT_BY_AMOUNT, 10000).amounts)
    }

    @Test
    fun amountsThatPercentagesCannotHoldStayAndTheNoteSaysSo() {
        val typed =
            CustomSplitInputs(
                SPLIT_BY_AMOUNT,
                mapOf("u1" to "50", "u2" to "50"),
                mapOf("u1" to "333.33", "u2" to "666.67"),
                SPLIT_BY_AMOUNT,
            )
        val inexact = typed.switch(SPLIT_BY_PERCENT, 100000)
        assertEquals(SPLIT_BY_PERCENT, inexact.splitBy)
        assertEquals(mapOf("u1" to "50", "u2" to "50"), inexact.percents)
        assertEquals(tr("cost_share_amounts_not_convertible"), customSplitView(inexact, people, 100000, "CHF", false).note)
        assertEquals(typed.amounts, inexact.switch(SPLIT_BY_AMOUNT, 100000).amounts)
        val retyped = inexact.type("u1", "40", 100000).type("u2", "60", 100000)
        assertNull(customSplitView(retyped, people, 100000, "CHF", false).note)
        assertEquals(mapOf("u1" to "400.00", "u2" to "600.00"), retyped.switch(SPLIT_BY_AMOUNT, 100000).amounts)
    }

    @Test
    fun aSwitchKeepsTheWayThePersonTypedInto() {
        val typed =
            CustomSplitInputs(SPLIT_BY_PERCENT, mapOf("u1" to "50", "u2" to "50"), mapOf("u1" to "20", "u2" to "80"), SPLIT_BY_AMOUNT)
        assertEquals(mapOf("u1" to "20", "u2" to "80"), typed.switch(SPLIT_BY_AMOUNT, 10000).amounts)
        val nothingTyped = typed.copy(typedIn = "")
        assertEquals(mapOf("u1" to "50.00", "u2" to "50.00"), nothingTyped.switch(SPLIT_BY_AMOUNT, 10000).amounts)
        assertEquals(typed, typed.switch(SPLIT_BY_PERCENT, 10000))
        assertEquals(typed, typed.switch("shares", 10000))
    }

    @Test
    fun anEmptyFieldOffersTheRest() {
        val typed = amounts("u1" to "30", "u2" to "", "u3" to "0")
        assertEquals(7000L, typed.restFor("u2", 10000, three, "CHF"))
        assertEquals(7000L, typed.restFor("u3", 10000, three, "CHF"))
        assertNull(typed.restFor("u1", 10000, three, "CHF"))
        val filled = typed.withRest("u2", 10000, three, "CHF")
        assertEquals("70.00", filled.amounts["u2"])
        assertEquals(SPLIT_BY_AMOUNT, filled.typedIn)
        assertNull(amounts("u1" to "100").restFor("u2", 10000, people, "CHF"))
        assertNull(amounts("u1" to "x").restFor("u2", 10000, people, "CHF"))
        assertNull(amounts("u1" to "30").restFor("u2", null, people, "CHF"))
        assertNull(percents("u1" to "30").restFor("u2", 10000, people, "CHF"))
        assertEquals(typed, typed.withRest("u1", 10000, three, "CHF"))
    }

    @Test
    fun theViewLabelsEachFieldForTheWayItIsTyped() {
        val percent = customSplitView(percents("u1" to "75", "u2" to "20"), people, 1000, "CHF", false)
        assertEquals(listOf(SPLIT_BY_PERCENT, SPLIT_BY_AMOUNT, SPLIT_BY_PARTS), percent.options.map { it.value })
        assertEquals(
            listOf(tr("cost_shares_by_percent"), tr("cost_shares_by_amount"), tr("m_shares_by_parts")),
            percent.options.map { it.label },
        )
        assertEquals(tr("cost_shares_person", "name" to "Anna"), percent.fields.first().label)
        assertEquals(listOf("75", "20"), percent.fields.map { it.value })
        assertEquals(tr("cost_shares_missing", "percent" to "5"), percent.status)
        assertFalse(percent.ok)
        assertFalse(percent.byAmount)
        assertTrue(percent.canSpread)
        assertTrue(percent.fields.all { it.restLabel == null })
        assertNull(percent.warning)

        val amount = customSplitView(amounts("u1" to "7.50"), people, 1000, "CHF", false)
        assertTrue(amount.byAmount)
        assertEquals("CHF", amount.currency)
        assertEquals(tr("cost_share_amounts_person", "name" to "Ben"), amount.fields[1].label)
        assertEquals(listOf("7.50", ""), amount.fields.map { it.value })
        assertEquals(tr("cost_share_amounts_rest", "amount" to chf(250)), amount.fields[1].restLabel)
        assertEquals(tr("cost_share_amounts_missing", "amount" to chf(250)), amount.status)
        assertEquals(tr("cost_shares_equalize"), amount.spreadLabel)
        val done = customSplitView(amounts("u1" to "7.50", "u2" to "2.50"), people, 1000, "CHF", false)
        assertTrue(done.ok)
        val noAmount = customSplitView(amounts("u1" to "7.50"), people, null, "CHF", false)
        assertFalse(noAmount.canSpread)
        assertFalse(noAmount.ok)
        assertNull(noAmount.status)
    }

    @Test
    fun aServerThatCannotStoreAmountsIsExplainedAtTheAmountOption() {
        assertEquals(
            tr("cost_share_amounts_unsupported"),
            customSplitView(amounts("u1" to "10"), people, 1000, "CHF", true).warning,
        )
        assertNull(customSplitView(percents("u1" to "100"), people, 1000, "CHF", true).warning)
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

    private fun refusal(
        details: String,
        fields: Map<String, String> = emptyMap(),
    ): UiError = UiError("x", "invalid_request", fields = fields, details = Json.parseToJsonElement(details))

    @Test
    fun anOlderServerRefusingTheFieldIsRecognised() {
        assertTrue(
            refusedAsUnknown(
                refusal("""{"body":{"formErrors":["Unrecognized key: \"shareAmounts\""],"fieldErrors":{}}}"""),
                "shareAmounts",
            ),
        )
        assertTrue(
            refusedAsUnknown(
                refusal(
                    """{"body":{"formErrors":["Unrecognized keys: \"shareAmounts\", \"x\""],"fieldErrors":{"title":["Too long"]}}}""",
                    fields = mapOf("title" to "Too long"),
                ),
                "shareAmounts",
            ),
        )
        assertFalse(
            refusedAsUnknown(refusal("""{"body":{"formErrors":["Unrecognized key: \"other\""],"fieldErrors":{}}}"""), "shareAmounts"),
        )
        assertFalse(
            refusedAsUnknown(
                refusal("""{"body":{"formErrors":[],"fieldErrors":{"shareAmounts":["no"]}}}""", fields = mapOf("shareAmounts" to "no")),
                "shareAmounts",
            ),
        )
        assertFalse(refusedAsUnknown(UiError("x", "internal_error"), "shareAmounts"))
    }

    @Test
    fun theNamedUnknownKeysComeBeforeTheMessageText() {
        assertTrue(
            refusedAsUnknown(
                refusal("""{"body":{"formErrors":["Something else"],"fieldErrors":{},"unknownKeys":["shareAmounts"]}}"""),
                "shareAmounts",
            ),
        )
        assertTrue(
            refusedAsUnknown(
                refusal(
                    """{"body":{"formErrors":["x"],"fieldErrors":{"title":["Too long"]},"unknownKeys":["x","shareAmounts"]}}""",
                    fields = mapOf("title" to "Too long"),
                ),
                "shareAmounts",
            ),
        )
        assertFalse(
            refusedAsUnknown(
                refusal("""{"body":{"formErrors":["Unrecognized key: \"shareAmounts\""],"fieldErrors":{},"unknownKeys":["other"]}}"""),
                "shareAmounts",
            ),
        )
    }
}
