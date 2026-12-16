package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.Member
import ch.orellbuehler.hauswart.api.generated.CostBalances
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostBookParticipant
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.PartyBalance
import ch.orellbuehler.hauswart.api.generated.SuggestedTransfer
import ch.orellbuehler.hauswart.i18n.tr
import kotlin.math.abs

/**
 * A group book lists the people it is shared by, some of them outside the household. A server that does not know group
 * books sends neither `group` nor `participants`: its books are all ordinary and their people are the household's.
 */
fun isGroupBook(book: CostBook?): Boolean = book?.group == true

/** Whether the server tells the people of its books (several payers, conversions and group books exist on it). */
fun knowsBookPeople(books: List<CostBook>): Boolean = books.any { it.participants != null }

/** The id of a person on the wire: the member's user id or the id of a person outside the household. */
fun personIdOf(
    userId: String?,
    participantId: String?,
): String? = participantId ?: userId

internal fun CostBookParticipant.personId(): String = personIdOf(userId, participantId) ?: id

/**
 * The people a form offers for [book]: everybody of an ordinary book on a server that lists them, the people of a group
 * book in the order the server gave them, the household for a server that lists nobody. A person who is archived takes no
 * new entry, so they are offered only when they are in [keep] (the people the entry being edited has already).
 */
internal fun peopleOfBook(
    book: CostBook?,
    members: List<Member>,
    keep: Set<String> = emptySet(),
): List<PersonOption> {
    val rows = book?.participants ?: return members.map { PersonOption(it.id, it.name, it.ownershipBps) }
    val byId = members.associateBy { it.id }
    return rows.mapNotNull { row ->
        val id = row.personId()
        if (row.archived && id !in keep) return@mapNotNull null
        val member = if (row.outside) null else byId[row.userId ?: id]
        PersonOption(
            id = id,
            name = member?.name ?: row.name ?: tr("cost_person_unknown"),
            ownershipBps = member?.ownershipBps ?: 0,
            outside = row.outside,
            archived = row.archived,
        )
    }
}

/** One person's part of an entry as the entry shows it. */
data class EntryParty(
    val personId: String,
    val name: String?,
    val outside: Boolean,
    /** Signed like the entry. */
    val amountMinor: Long,
    val convertedAmountMinor: Long?,
    /** Only for those who bear a part. */
    val shareBps: Long = 0,
)

/** Everybody who bears a part of [entry]: `bearers` where the server sends them (outside people too), else `shares` (members only). */
fun bearersOf(entry: CostEntry): List<EntryParty> =
    entry.bearers?.mapNotNull { b ->
        val id = personIdOf(b.userId, b.participantId) ?: return@mapNotNull null
        EntryParty(id, b.name, b.outside, b.amountMinor, b.convertedAmountMinor, b.shareBps)
    } ?: entry.shares.map { EntryParty(it.userId, it.userName, false, it.amountMinor, null, it.shareBps) }

/** Everybody who paid, with what they paid: `payers` where the server sends them, else the one `paidByUserId` paying it all. */
fun payersOf(entry: CostEntry): List<EntryParty> =
    entry.payers?.mapNotNull { p ->
        val id = personIdOf(p.userId, p.participantId) ?: return@mapNotNull null
        EntryParty(id, p.name, p.outside, p.amountMinor, p.convertedAmountMinor)
    } ?: listOfNotNull(
        entry.paidByUserId?.let { EntryParty(it, entry.paidByName, false, entry.amountMinor, entry.convertedAmountMinor) },
    )

/** The people an entry has already (who bore or paid), who may stay in the form although they are archived. */
internal fun peopleOfEntry(entry: CostEntry?): Set<String> =
    entry?.let { (bearersOf(it) + payersOf(it)).map { p -> p.personId }.toSet() } ?: emptySet()

/** Whether [entry] has several payers: the person who edits it then sees them as amounts. */
fun hasSeveralPayers(entry: CostEntry): Boolean = payersOf(entry).size > 1

/** The magnitude each payer of [entry] paid, by person id. */
internal fun payerAmountsOf(entry: CostEntry): Map<String, Long> = payersOf(entry).associate { it.personId to abs(it.amountMinor) }

/** A name for a party of a balance or a suggested payment; a person without one is "unknown". */
internal fun partyName(
    name: String?,
    outside: Boolean,
): String {
    val shown = name ?: tr("cost_person_unknown")
    return if (outside) tr("m_person_outside", "name" to shown) else shown
}

internal fun PartyBalance.personId(): String = personIdOf(userId, participantId) ?: ""

internal fun SuggestedTransfer.fromId(): String = personIdOf(fromUserId, fromParticipantId) ?: ""

internal fun SuggestedTransfer.toId(): String = personIdOf(toUserId, toParticipantId) ?: ""

/**
 * Everybody a set of balances is about: the `parties` of a group book (people outside the household too), else the members in
 * `people`, which older servers send alone and which says the same for an ordinary book.
 */
internal fun partiesOf(balances: CostBalances): List<PartyBalance> =
    if (balances.group == true) {
        balances.parties.orEmpty()
    } else {
        balances.people.map {
            PartyBalance(it.userId, null, it.userName, false, it.paidMinor, it.shareMinor, it.sentMinor, it.receivedMinor, it.balanceMinor)
        }
    }

/** The payments that would square the balances: between any two people for a group book, else the members' `suggestedPayments`. */
internal fun transfersOf(balances: CostBalances): List<SuggestedTransfer> =
    if (balances.group == true) {
        balances.suggestedTransfers.orEmpty()
    } else {
        balances.suggestedPayments.map {
            SuggestedTransfer(it.fromUserId, null, it.fromName, false, it.toUserId, null, it.toName, false, it.amountMinor, it.canRecord)
        }
    }

/** Who paid, for a row: the names of everybody who paid; "Zahler offen" when nobody did. A server that lists no payers has its one. */
internal fun payersText(entry: CostEntry): String {
    if (entry.payers == null) return entry.paidByName ?: tr("cost_payer_open")
    val payers = payersOf(entry)
    return if (payers.isEmpty()) tr("cost_payer_open") else payers.joinToString(", ") { partyName(it.name, it.outside) }
}

/** What the entry comes to in the household currency: itself, or what was frozen when it was converted; null while it is neither. */
internal fun householdAmountOf(
    entry: CostEntry,
    household: String,
): Long? =
    when {
        entry.currency == household -> entry.amountMinor
        entry.convertedCurrency == household -> entry.convertedAmountMinor
        else -> null
    }

/**
 * What of an entry the household's members bear, in the household currency (the household's expense): the whole of it, except where
 * people outside the household bear a part of a group book's entry; then only what the members bear. Null while the entry has
 * no usable amount in the household currency.
 */
internal fun householdPartOf(
    entry: CostEntry,
    household: String,
): Long? {
    val whole = householdAmountOf(entry, household) ?: return null
    val bearers = entry.bearers
    if (entry.splitMode == "none" || bearers == null || bearers.none { it.outside }) return whole
    return bearers.filter { !it.outside }.sumOf { if (entry.currency == household) it.amountMinor else it.convertedAmountMinor ?: 0L }
}
