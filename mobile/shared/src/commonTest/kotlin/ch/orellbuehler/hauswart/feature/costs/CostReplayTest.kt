package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequestShareAmountsItem
import ch.orellbuehler.hauswart.api.generated.CostsUpdateRequest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class CostReplayTest {
    private fun share(
        id: String,
        name: String,
    ) = """{"userId":"$id","userName":"$name","shareBps":3333,"amountMinor":167}"""

    private val twoOfThree = "[${share("u1", "Anna")},${share("u2", "Ben")}]"
    private val threeOfThree = "[${share("u1", "Anna")},${share("u2", "Ben")},${share("u3", "Cleo")}]"
    private val all = setOf("u1", "u2", "u3")

    private fun saved(json: String): CostEntry = ApiHttp.JSON.decodeFromString(CostEntry.serializer(), json)

    private fun request(
        paidByUserId: String? = null,
        splitMode: String? = "equal",
        participantIds: List<String>? = null,
        outsideParticipantIds: List<String>? = null,
        payers: List<CostsCreateRequestShareAmountsItem>? = null,
        paidByParticipantId: String? = null,
        currency: String? = "CHF",
        exchangeRate: String? = null,
        convertedAmountMinor: Long? = null,
    ) = CostsCreateRequest(
        bookId = "b1",
        date = "2026-11-12",
        title = "Wocheneinkauf",
        amountMinor = 500,
        currency = currency,
        category = "groceries",
        paidByUserId = paidByUserId,
        paidByParticipantId = paidByParticipantId,
        splitMode = splitMode,
        participantIds = participantIds,
        outsideParticipantIds = outsideParticipantIds,
        payers = payers,
        exchangeRate = exchangeRate,
        convertedAmountMinor = convertedAmountMinor,
    )

    private val two = listOf("u1", "u2")

    private val converted =
        saved(
            costEntry(
                "c1",
                amountMinor = 500,
                currency = "EUR",
                exchangeRate = "0.95",
                convertedAmountMinor = 475,
                convertedCurrency = "CHF",
            ),
        )

    private val severalPayers =
        saved(
            costEntry(
                "c1",
                amountMinor = 500,
                payers = "[${entryParty("u1", "Anna", 300)},${entryParty("u2", "Ben", 200)}]",
            ),
        )

    @Test
    fun anEntryThatIsWhatTheRequestSaysNeedsNothing() {
        val entry = saved(costEntry("c1", amountMinor = 500, shares = threeOfThree))
        assertEquals(CostsUpdateRequest(), replayFix(request(paidByUserId = "u1"), entry, "CHF", all))
    }

    @Test
    fun aConversionTheRequestLeavesOutIsRemovedFromTheEntry() {
        val fix = replayFix(request(currency = "EUR", participantIds = two), converted, "CHF", null)
        assertEquals(Patch.of(null), fix?.exchangeRate)
        assertEquals(Patch.Keep, fix?.convertedAmountMinor)
    }

    @Test
    fun aConversionTheRequestNamesAndTheEntryHasStaysAsItIs() {
        assertEquals(
            CostsUpdateRequest(),
            replayFix(request(currency = "EUR", exchangeRate = "0.95", paidByUserId = "u1", participantIds = two), converted, "CHF", null),
        )
        assertEquals(
            CostsUpdateRequest(),
            replayFix(
                request(currency = "EUR", convertedAmountMinor = 475, paidByUserId = "u1", participantIds = two),
                converted,
                "CHF",
                null,
            ),
        )
    }

    @Test
    fun anEntryWithoutAConversionNeedsNoHouseholdCurrency() {
        val entry = saved(costEntry("c1", amountMinor = 500))
        assertEquals(CostsUpdateRequest(), replayFix(request(paidByUserId = "u1", participantIds = two), entry, null, null))
    }

    @Test
    fun aConversionIsNotClearedWithoutKnowingTheHouseholdCurrency() {
        assertNull(replayFix(request(currency = "EUR", participantIds = two), converted, null, null))
    }

    @Test
    fun aPayerTheRequestLeavesOutIsRemovedFromTheEntry() {
        assertEquals(Patch.of(null), replayFix(request(), severalPayers, "CHF", all)?.paidByUserId)
        assertEquals(Patch.of(null), replayFix(request(), saved(costEntry("c1", amountMinor = 500)), "CHF", all)?.paidByUserId)
    }

    @Test
    fun payersTheRequestNamesStayAsTheyAre() {
        val named =
            listOf(
                request(paidByUserId = "u1"),
                request(paidByParticipantId = "p1"),
                request(
                    payers =
                        listOf(
                            CostsCreateRequestShareAmountsItem(userId = "u1", amountMinor = 300),
                            CostsCreateRequestShareAmountsItem(userId = "u2", amountMinor = 200),
                        ),
                ),
            )
        named.forEach { assertEquals(Patch.Keep, replayFix(it, severalPayers, "CHF", all)?.paidByUserId) }
    }

    @Test
    fun anEntryNobodyPaidNeedsNoPayerChange() {
        val nobody = saved(costEntry("c1", amountMinor = 500, paidBy = null, paidByName = null, payers = "[]"))
        assertEquals(Patch.Keep, replayFix(request(), nobody, "CHF", all)?.paidByUserId)
    }

    @Test
    fun peopleTheRequestLeavesOutAreEverybodyAgain() {
        val narrowed = saved(costEntry("c1", amountMinor = 500, shares = twoOfThree))
        assertEquals("equal", replayFix(request(), narrowed, "CHF", all)?.splitMode)
    }

    @Test
    fun anEntryEverybodyBearsNeedsNoSplitChange() {
        val everybody = saved(costEntry("c1", amountMinor = 500, shares = threeOfThree))
        assertNull(replayFix(request(), everybody, "CHF", all)?.splitMode)
    }

    @Test
    fun anEntryThatAlsoHasSomebodyWhoLeftNeedsNoSplitChange() {
        val more =
            saved(costEntry("c1", amountMinor = 500, shares = "[${share("u1", "Anna")},${share("u2", "Ben")},${share("u3", "Cleo")}]"))
        assertNull(replayFix(request(), more, "CHF", setOf("u1", "u2"))?.splitMode)
    }

    @Test
    fun aSplitThatCannotBeExpressedSafelyIsNotGuessed() {
        // somebody bears it who is not part of the book any more, and somebody who is part of it does not
        val odd = saved(costEntry("c1", amountMinor = 500, shares = "[${share("u1", "Anna")},${share("u9", "Gast")}]"))
        assertNull(replayFix(request(), odd, "CHF", all))
        // nobody could say who everybody is
        assertNull(replayFix(request(), saved(costEntry("c1", amountMinor = 500, shares = twoOfThree)), "CHF", null))
    }

    @Test
    fun peopleTheRequestNamesAreLeftAlone() {
        val narrowed = saved(costEntry("c1", amountMinor = 500, shares = twoOfThree))
        assertNull(replayFix(request(participantIds = two), narrowed, "CHF", null)?.splitMode)
        assertNull(replayFix(request(outsideParticipantIds = listOf("p1")), narrowed, "CHF", null)?.splitMode)
    }

    @Test
    fun otherModesAreLeftAlone() {
        val narrowed = saved(costEntry("c1", amountMinor = 500, splitMode = "ownership", shares = twoOfThree))
        assertNull(replayFix(request(splitMode = "ownership"), narrowed, "CHF", null)?.splitMode)
        assertNull(replayFix(request(splitMode = null), narrowed, "CHF", null)?.splitMode)
    }

    @Test
    fun whatTheEntryNeedsIsOneUpdate() {
        val entry =
            saved(
                costEntry(
                    "c1",
                    amountMinor = 500,
                    currency = "EUR",
                    exchangeRate = "0.95",
                    convertedAmountMinor = 475,
                    convertedCurrency = "CHF",
                    shares = twoOfThree,
                    payers = "[${entryParty("u1", "Anna", 300)},${entryParty("u2", "Ben", 200)}]",
                ),
            )
        assertEquals(
            CostsUpdateRequest(paidByUserId = Patch.of(null), exchangeRate = Patch.of(null), splitMode = "equal"),
            replayFix(request(currency = "EUR"), entry, "CHF", all),
        )
    }

    @Test
    fun theHelpersSayWhatTheyNeed() {
        val narrowed = saved(costEntry("c1", amountMinor = 500, shares = twoOfThree))
        assertEquals(true, replayNeedsPeople(request(), narrowed))
        assertEquals(false, replayNeedsPeople(request(participantIds = listOf("u1")), narrowed))
        assertEquals(false, replayNeedsPeople(request(splitMode = "none"), narrowed))
        assertEquals(true, replayNeedsHousehold(converted))
        assertEquals(false, replayNeedsHousehold(narrowed))
    }
}
