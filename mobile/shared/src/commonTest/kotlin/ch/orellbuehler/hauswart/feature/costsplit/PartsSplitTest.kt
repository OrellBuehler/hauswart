package ch.orellbuehler.hauswart.feature.costsplit

import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.feature.costs.PersonOption
import ch.orellbuehler.hauswart.i18n.tr
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Parts ("2 : 1 : 0") are a way to type a custom split; they are worked out into exact amounts and sent as `shareAmounts`. */
class PartsSplitTest {
    private val three = listOf(PersonOption("a", "Anna", 0), PersonOption("b", "Ben", 0), PersonOption("c", "Carla", 0, outside = true))
    private val two = three.take(2)

    private fun parts(vararg pairs: Pair<String, String>) =
        CustomSplitInputs(splitBy = SPLIT_BY_PARTS, parts = mapOf(*pairs), typedIn = SPLIT_BY_PARTS)

    private fun percents(vararg pairs: Pair<String, String>) =
        CustomSplitInputs(splitBy = SPLIT_BY_PERCENT, percents = mapOf(*pairs), typedIn = SPLIT_BY_PERCENT)

    private fun amounts(vararg pairs: Pair<String, String>) =
        CustomSplitInputs(splitBy = SPLIT_BY_AMOUNT, amounts = mapOf(*pairs), typedIn = SPLIT_BY_AMOUNT)

    private fun amountsOf(
        typed: Map<String, String>,
        people: List<PersonOption>,
        target: Long?,
    ): List<Long> = checkShareParts(typed, people, target).items.map { it.amountMinor }

    @Test
    fun theAmountIsDividedByLargestRemainderWithTheEarlierIdFirstOnATie() {
        val table =
            listOf(
                Triple(mapOf("a" to "2", "b" to "1"), 10000L, listOf(6667L, 3333L)),
                Triple(mapOf("a" to "1", "b" to "1"), 10000L, listOf(5000L, 5000L)),
                Triple(mapOf("a" to "1", "b" to "1"), 10001L, listOf(5001L, 5000L)),
                Triple(mapOf("a" to "1", "b" to "1", "c" to "1"), 10000L, listOf(3334L, 3333L, 3333L)),
                Triple(mapOf("a" to "5"), 4250L, listOf(4250L)),
                Triple(mapOf("a" to "3", "b" to "2"), 10L, listOf(6L, 4L)),
                Triple(mapOf("a" to "1000000", "b" to "1"), 1L, listOf(1L)),
            )
        for ((typed, target, expected) in table) {
            val result = amountsOf(typed, three, target)
            assertEquals(expected, result, "$typed of $target")
            assertEquals(target, result.sum())
        }
    }

    @Test
    fun theIdsAreOrderedByCodeUnitWhateverOrderThePeopleCameIn() {
        val reversed = listOf(PersonOption("c", "Carla", 0), PersonOption("b", "Ben", 0), PersonOption("a", "Anna", 0))
        val result = checkShareParts(mapOf("a" to "1", "b" to "1", "c" to "1"), reversed, 10000).items
        assertEquals(listOf("a" to 3334L, "b" to 3333L, "c" to 3333L), result.map { it.userId to it.amountMinor })
        val upper = listOf(PersonOption("B", "B", 0), PersonOption("a", "a", 0))
        assertEquals(
            listOf("B" to 5001L, "a" to 5000L),
            checkShareParts(mapOf("a" to "1", "B" to "1"), upper, 10001).items.map {
                it.userId to
                    it.amountMinor
            },
        )
    }

    @Test
    fun theAmountsAddUpToTheAmountForAnyProportion() {
        for (target in listOf(1L, 7L, 99L, 10000L, 33333L, 123456789L)) {
            for (weights in listOf(listOf(1, 1, 1), listOf(7, 2, 1), listOf(1, 3, 5), listOf(100, 1, 1))) {
                val typed = weights.mapIndexed { i, w -> three[i].id to w.toString() }.toMap()
                assertEquals(target, amountsOf(typed, three, target).sum(), "$weights of $target")
            }
        }
    }

    @Test
    fun wholeNumbersAreReadAndBlankOrZeroBearsNothing() {
        val checked = checkShareParts(mapOf("a" to "2", "b" to "1", "c" to "0"), three, 10000)
        assertNull(checked.error)
        assertEquals(3L, checked.totalParts)
        assertEquals(listOf("a" to 2L, "b" to 1L), checked.weights)
        assertEquals(listOf("a" to 6667L, "b" to 3333L), checked.items.map { it.userId to it.amountMinor })
        assertEquals(listOf("a" to 2L), checkShareParts(mapOf("a" to "2", "b" to "", "c" to " "), three, 10000).weights)
    }

    @Test
    fun unreadableTextIsRefused() {
        for (text in listOf("1.5", "1,5", "-1", "abc", "1e3", "12345678", "1 000")) {
            val checked = checkShareParts(mapOf("a" to text, "b" to "1"), three, 10000)
            assertTrue(checked.invalid, text)
            assertEquals(tr("m_split_parts_invalid"), checked.error)
            assertTrue(checked.items.isEmpty())
        }
    }

    @Test
    fun noPersonTakesMoreThanTheMostParts() {
        assertTrue(checkShareParts(mapOf("a" to (MAX_PARTS + 1).toString(), "b" to "1"), three, 100).invalid)
        assertFalse(checkShareParts(mapOf("a" to MAX_PARTS.toString(), "b" to "1"), three, 100).invalid)
    }

    @Test
    fun somebodyMustBearSomething() {
        assertEquals(tr("cost_shares_empty"), checkShareParts(mapOf("a" to "0", "b" to ""), three, 10000).error)
        assertEquals(tr("cost_shares_empty"), checkShareParts(emptyMap(), three, 10000).error)
    }

    @Test
    fun nothingIsWorkedOutWhileTheAmountIsUnknownAndThatIsNoComplaint() {
        val checked = checkShareParts(mapOf("a" to "2", "b" to "1"), three, null)
        assertNull(checked.error)
        assertTrue(checked.items.isEmpty())
        assertNull(checked.targetMinor)
    }

    @Test
    fun aRefundSplitsItsSizeNotItsSign() {
        assertEquals(listOf(6667L, 3333L), amountsOf(mapOf("a" to "2", "b" to "1"), three, -10000))
    }

    @Test
    fun reducedPartsAreSmallWholeNumbersInTheProportion() {
        assertEquals(listOf(3L, 2L), reducedParts(listOf(6000, 4000)))
        assertEquals(listOf(17L, 23L), reducedParts(listOf(4250, 5750)))
        assertEquals(listOf(1L, 1L), reducedParts(listOf(5000, 5000)))
        assertEquals(listOf(1L), reducedParts(listOf(10000)))
        assertNull(reducedParts(listOf(3333, 6667)))
        assertNull(reducedParts(emptyList()))
    }

    @Test
    fun switchingToPartsStartsFromTheProportionOfThePercentages() {
        val switched = percents("a" to "60", "b" to "40", "c" to "").switchedTo(SPLIT_BY_PARTS, 10000, three, "CHF")
        assertEquals(SPLIT_BY_PARTS, switched.splitBy)
        assertEquals(mapOf("a" to "3", "b" to "2", "c" to ""), switched.parts)
        // a start only: what the person typed before is still theirs
        assertEquals(SPLIT_BY_PERCENT, switched.typedIn)
    }

    @Test
    fun switchingToPartsStartsFromOnePartEachWhenTheProportionDoesNotReduce() {
        val switched = percents("a" to "33.33", "b" to "66.67").switchedTo(SPLIT_BY_PARTS, 10000, two, "CHF")
        assertEquals(mapOf("a" to "1", "b" to "1"), switched.parts)
    }

    @Test
    fun switchingToPartsStartsFromTheProportionOfTypedAmounts() {
        val switched = amounts("a" to "42.50", "b" to "57.50").switchedTo(SPLIT_BY_PARTS, 10000, two, "CHF")
        assertEquals(mapOf("a" to "17", "b" to "23"), switched.parts)
    }

    @Test
    fun comingBackToPartsShowsThePartsThePersonTyped() {
        val typed = parts("a" to "2", "b" to "1", "c" to "")
        val away = typed.switchedTo(SPLIT_BY_AMOUNT, 10000, three, "CHF")
        val back = away.switchedTo(SPLIT_BY_PARTS, 10000, three, "CHF")
        assertEquals(mapOf("a" to "2", "b" to "1", "c" to ""), back.parts)
    }

    @Test
    fun typedPartsLeaveAsTheAmountsTheyComeTo() {
        val left = parts("a" to "2", "b" to "1").switchedTo(SPLIT_BY_AMOUNT, 10000, three, "CHF")
        assertEquals(SPLIT_BY_AMOUNT, left.splitBy)
        assertEquals(SPLIT_BY_AMOUNT, left.typedIn)
        assertEquals(mapOf("a" to "66.67", "b" to "33.33", "c" to ""), left.amounts)
    }

    @Test
    fun partsThatWereOnlyAStartLeaveWithoutChangingWhatWasTyped() {
        val start = percents("a" to "60", "b" to "40").switchedTo(SPLIT_BY_PARTS, 10000, two, "CHF")
        val back = start.switchedTo(SPLIT_BY_PERCENT, 10000, two, "CHF")
        assertEquals(mapOf("a" to "60", "b" to "40"), back.percents)
        assertEquals(SPLIT_BY_PERCENT, back.typedIn)
    }

    @Test
    fun typingPartsMakesThemTheirsAndSpreadGivesEverybodyOne() {
        val next = parts("a" to "1", "b" to "1").withInput("a", "2", 10000, three, "CHF")
        assertEquals(mapOf("a" to "2", "b" to "1"), next.parts)
        assertEquals(SPLIT_BY_PARTS, next.typedIn)
        assertEquals(mapOf("a" to "1", "b" to "1", "c" to "1"), parts("a" to "5").spread(10000, three, "CHF").parts)
    }

    @Test
    fun theViewPreviewsEachPersonToTheCentAndCountsTheParts() {
        val view = customSplitView(parts("a" to "2", "b" to "1", "c" to "0"), three, 10000, "CHF", false)
        assertTrue(view.byParts)
        assertTrue(view.ok)
        assertEquals(listOf("CHF 66.67", "CHF 33.33", null), view.fields.map { it.shownAmount })
        assertEquals(tr("m_split_parts_total", "parts" to 3L, "amount" to Money.format(10000, "CHF")), view.status)
        assertEquals(tr("m_split_parts_person", "name" to "Anna"), view.fields.first().label)
        assertEquals(tr("m_split_parts_person", "name" to tr("m_person_outside", "name" to "Carla")), view.fields.last().label)
    }

    @Test
    fun anUnreadableFieldCannotBeSavedAndAnUnknownAmountShowsTheParts() {
        val bad = customSplitView(parts("a" to "1.5", "b" to "1"), three, 10000, "CHF", false)
        assertFalse(bad.ok)
        assertEquals(tr("m_split_parts_invalid"), bad.status)
        assertTrue(bad.fields.all { it.shownAmount == null })

        val unknown = customSplitView(parts("a" to "2", "b" to "1"), three, null, "CHF", false)
        assertFalse(unknown.ok)
        assertEquals(tr("m_split_parts_count", "parts" to 3L), unknown.status)
    }

    @Test
    fun partsAreSentAsAmountsAndNameTheFieldTheServerWould() {
        assertEquals(
            listOf(ShareAmount("a", 6667), ShareAmount("b", 3333)),
            parts("a" to "2", "b" to "1").amountItems(10000, three, "CHF"),
        )
        assertEquals("shareAmounts", customSplitError(parts("a" to "x", "b" to "1"), three, 10000, "CHF")?.first)
        assertNull(customSplitError(parts("a" to "2", "b" to "1"), three, 10000, "CHF"))
    }

    @Test
    fun anOldServerThatRefusesAmountsIsWarnedAboutPartsToo() {
        val view = customSplitView(parts("a" to "2", "b" to "1"), three, 10000, "CHF", true)
        assertEquals(tr("cost_share_amounts_unsupported"), view.warning)
    }
}
