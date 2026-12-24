package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.Member
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostBalances
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class CostPeopleTest {
    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    private val members = listOf(Member("u1", "Anna", 6000), Member("u2", "Ben", 4000))

    private fun book(json: String): CostBook = ApiHttp.JSON.decodeFromString(CostBook.serializer(), json)

    private fun entry(json: String): CostEntry = ApiHttp.JSON.decodeFromString(CostEntry.serializer(), json)

    private val oldBook = book(costBook("b1", "Haushalt"))
    private val household = book(costBook("b1", "Haushalt", group = false, participants = HOUSEHOLD_PEOPLE))
    private val trip = book(costBook("g1", "Reise", group = true, participants = GROUP_PEOPLE))

    @Test
    fun aServerThatListsNoPeopleIsRecognisedByItsBooks() {
        assertFalse(knowsBookPeople(listOf(oldBook)))
        assertTrue(knowsBookPeople(listOf(oldBook, household)))
        assertFalse(knowsBookPeople(emptyList()))
    }

    @Test
    fun onlyABookTheServerCallsAGroupIsOne() {
        assertFalse(isGroupBook(null))
        assertFalse(isGroupBook(oldBook))
        assertFalse(isGroupBook(household))
        assertTrue(isGroupBook(trip))
    }

    @Test
    fun theIdOfAPersonIsTheOutsideIdOrTheUserId() {
        assertEquals("u1", personIdOf("u1", null))
        assertEquals("p1", personIdOf(null, "p1"))
        assertNull(personIdOf(null, null))
    }

    @Test
    fun anOldServersBooksHaveTheHouseholdsMembers() {
        val people = peopleOfBook(oldBook, members)
        assertEquals(listOf("u1", "u2"), people.map { it.id })
        assertEquals(listOf(6000L, 4000L), people.map { it.ownershipBps })
        assertTrue(people.none { it.outside || it.archived })
        assertEquals(listOf("u1", "u2"), peopleOfBook(null, members).map { it.id })
    }

    @Test
    fun aGroupBookOffersItsPeopleInTheServersOrderWithoutTheArchivedOnes() {
        val people = peopleOfBook(trip, members)
        assertEquals(listOf("u1", "u2", "p1"), people.map { it.id })
        assertEquals(listOf(false, false, true), people.map { it.outside })
        assertEquals(listOf("Anna", "Ben", "Carla (extern)"), people.map { it.label })
        assertEquals(6000L, people.first().ownershipBps)
        assertEquals(0L, people.last().ownershipBps)
    }

    @Test
    fun anArchivedPersonStaysWhereTheEntryHasThemAlready() {
        val people = peopleOfBook(trip, members, keep = setOf("p2"))
        assertEquals(listOf("u1", "u2", "p1", "p2"), people.map { it.id })
        val dario = people.last()
        assertTrue(dario.archived)
        assertTrue(dario.outside)
        assertEquals("Dario (extern, archiviert)", dario.label)
    }

    @Test
    fun aMemberKeepsTheHouseholdsNameEvenWhenTheBookNamesThemOtherwise() {
        val renamed =
            book(
                costBook(
                    "g2",
                    "Wohnen",
                    group = true,
                    participants = participants(participant("u1", "A."), participant("p3", "Eva", outside = true)),
                ),
            )
        assertEquals(listOf("Anna", "Eva (extern)"), peopleOfBook(renamed, members).map { it.label })
    }

    @Test
    fun anEntryOfAnOldServerHasOnePayerAndTheMembersAsBearers() {
        val saved = entry(costEntry("c1"))
        assertEquals(listOf("u1"), payersOf(saved).map { it.personId })
        assertEquals(4250L, payersOf(saved).single().amountMinor)
        assertEquals(listOf("u1", "u2"), bearersOf(saved).map { it.personId })
        assertEquals(listOf(5000L, 5000L), bearersOf(saved).map { it.shareBps })
        assertFalse(hasSeveralPayers(saved))
        assertEquals("Anna", payersText(saved))
    }

    @Test
    fun anEntryWithoutAPayerSaysSoOnAnOldServer() {
        val saved = entry(costEntry("c1", paidBy = null, paidByName = null))
        assertTrue(payersOf(saved).isEmpty())
        assertEquals(tr("cost_payer_open"), payersText(saved))
    }

    @Test
    fun severalPayersAndOutsideBearersComeFromTheListsOfANewServer() {
        val saved =
            entry(
                costEntry(
                    "c1",
                    amountMinor = 9000,
                    bookId = "g1",
                    bookName = "Reise",
                    paidBy = null,
                    paidByName = null,
                    payers = "[${entryParty("u1", "Anna", 6000)},${entryParty("p1", "Carla", 3000, outside = true)}]",
                    bearers =
                        "[${entryParty("u1", "Anna", 3000, shareBps = 3334)},${entryParty("u2", "Ben", 3000, shareBps = 3333)}," +
                            "${entryParty("p1", "Carla", 3000, outside = true, shareBps = 3333)}]",
                ),
            )
        assertTrue(hasSeveralPayers(saved))
        assertEquals(listOf("u1", "p1"), payersOf(saved).map { it.personId })
        assertEquals(mapOf("u1" to 6000L, "p1" to 3000L), payerAmountsOf(saved))
        assertEquals(listOf("u1", "u2", "p1"), bearersOf(saved).map { it.personId })
        assertEquals(listOf(false, false, true), bearersOf(saved).map { it.outside })
        assertEquals("Anna, Carla (extern)", payersText(saved))
        assertEquals(setOf("u1", "u2", "p1"), peopleOfEntry(saved))
    }

    @Test
    fun aNewServerThatNamesNoPayerSaysSoToo() {
        val saved = entry(costEntry("c1", paidBy = null, paidByName = null, payers = "[]"))
        assertEquals(tr("cost_payer_open"), payersText(saved))
    }

    @Test
    fun anAmountInAnotherCurrencyCountsOnlyWhereItWasConverted() {
        val plain = entry(costEntry("c1", amountMinor = 4250))
        assertEquals(4250L, householdAmountOf(plain, "CHF"))
        assertEquals(4250L, householdPartOf(plain, "CHF"))

        val euros = entry(costEntry("c2", currency = "EUR", amountMinor = 10000))
        assertNull(householdAmountOf(euros, "CHF"))
        assertNull(householdPartOf(euros, "CHF"))

        val converted =
            entry(
                costEntry(
                    "c3",
                    currency = "EUR",
                    amountMinor = 10000,
                    exchangeRate = "0.9432",
                    convertedAmountMinor = 9432,
                    convertedCurrency = "CHF",
                ),
            )
        assertEquals(9432L, householdAmountOf(converted, "CHF"))
        assertEquals(9432L, householdPartOf(converted, "CHF"))
    }

    @Test
    fun theHouseholdsPartOfAnEntryLeavesOutWhatPeopleOutsideBear() {
        val saved =
            entry(
                costEntry(
                    "c1",
                    amountMinor = 9000,
                    bearers =
                        "[${entryParty("u1", "Anna", 3000, shareBps = 3334)},${entryParty("u2", "Ben", 3000, shareBps = 3333)}," +
                            "${entryParty("p1", "Carla", 3000, outside = true, shareBps = 3333)}]",
                    payers = "[${entryParty("u1", "Anna", 9000)}]",
                ),
            )
        assertEquals(6000L, householdPartOf(saved, "CHF"))
        assertEquals(9000L, householdAmountOf(saved, "CHF"))
    }

    @Test
    fun theHouseholdsPartOfAForeignEntryUsesTheConvertedParts() {
        val saved =
            entry(
                costEntry(
                    "c1",
                    currency = "EUR",
                    amountMinor = 9000,
                    exchangeRate = "0.9",
                    convertedAmountMinor = 8100,
                    convertedCurrency = "CHF",
                    payers = "[${entryParty("u1", "Anna", 9000, convertedAmountMinor = 8100)}]",
                    bearers =
                        "[${entryParty("u1", "Anna", 4500, shareBps = 5000, convertedAmountMinor = 4050)}," +
                            "${entryParty("p1", "Carla", 4500, outside = true, shareBps = 5000, convertedAmountMinor = 4050)}]",
                ),
            )
        assertEquals(8100L, householdAmountOf(saved, "CHF"))
        assertEquals(4050L, householdPartOf(saved, "CHF"))
    }

    @Test
    fun anEntryThatIsNotSharedIsTheHouseholdsWhole() {
        val saved =
            entry(
                costEntry(
                    "c1",
                    splitMode = "none",
                    shares = "[]",
                    bearers = "[${entryParty("p1", "Carla", 4250, outside = true, shareBps = 10000)}]",
                ),
            )
        assertEquals(4250L, householdPartOf(saved, "CHF"))
    }

    private fun balancesOf(json: String): CostBalances = ApiHttp.JSON.decodeFromString(CostBalances.serializer(), json)

    @Test
    fun balancesOfAnOldServerAreTheMembersAndTheirSuggestedPayments() {
        val old = balancesOf(balances())
        assertEquals(listOf("u1", "u2"), partiesOf(old).map { it.personId() })
        assertTrue(partiesOf(old).none { it.outside })
        val transfer = transfersOf(old).single()
        assertEquals("u2", transfer.fromId())
        assertEquals("u1", transfer.toId())
        assertEquals(2125L, transfer.amountMinor)
        assertFalse(transfer.fromOutside || transfer.toOutside)
    }

    @Test
    fun balancesOfAGroupBookAreItsPartiesAndTransfers() {
        val group = balancesOf(groupBalances())
        assertEquals(listOf("u1", "u2", "p1"), partiesOf(group).map { it.personId() })
        assertEquals(listOf(false, false, true), partiesOf(group).map { it.outside })
        assertEquals(listOf("u2" to "u1", "p1" to "u1"), transfersOf(group).map { it.fromId() to it.toId() })
        assertEquals("Carla (extern)", partyName("Carla", true))
        assertEquals(tr("cost_person_unknown"), partyName(null, false))
    }
}
