package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.Settlement
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.outbox.PendingGroup
import ch.orellbuehler.hauswart.feature.outbox.discardPending
import ch.orellbuehler.hauswart.feature.outbox.pendingGroupOf
import ch.orellbuehler.hauswart.feature.outbox.retryPending
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

data class PersonBalanceView(
    /** The person's id: a member's user id, or the id of a person outside the household in a group book. */
    val userId: String,
    val name: String,
    val isYou: Boolean,
    val balance: ToneText,
    val paid: String,
    val share: String,
    val sent: String,
    val received: String,
)

/** A suggested payment; recording it opens the settlement form with these values. */
data class SuggestedPaymentView(
    val sentence: String,
    val amount: String,
    val fromName: String,
    val toName: String,
    val fromUserId: String,
    val toUserId: String,
    /** The amount as the settlement form takes it ("12.50"). */
    val amountInput: String,
    /** The payment is between people of a group book; recording it needs that book. */
    val inGroup: Boolean = false,
    /** Whether the person may record it: its receiver does (any member for somebody outside the household, an administrator always). */
    val canRecord: Boolean = true,
    /** "Anna bestätigt den Eingang", shown instead of the button while [canRecord] is false. */
    val receiverNote: String? = null,
)

data class SettlementRowView(
    val id: String,
    val title: String,
    val meta: String,
    val amount: String,
    val fromUserId: String,
    val toUserId: String,
    val fromName: String,
    val toName: String,
    /** Whether the person may change or delete it: the receiver, any member for somebody outside the household, an administrator. */
    val canEdit: Boolean = true,
)

data class BalancesState(
    val loading: Boolean = true,
    /** True while the balances and payments are being read, also on a reload that keeps showing the old ones. */
    val refreshing: Boolean = true,
    val error: UiError? = null,
    /** Payments that wait for a connection: the balances do not count them yet. */
    val pending: PendingGroup = PendingGroup(),
    /** "1 payment is waiting to be sent; the balances do not show it yet"; null without one. */
    val pendingNote: String? = null,
    val books: List<BookOption> = emptyList(),
    val bookId: String = ALL_BOOKS,
    val showSwitcher: Boolean = false,
    /** [BALANCE_EMPTY], [BALANCE_SQUARE] or [BALANCE_OPEN]. */
    val status: String = BALANCE_EMPTY,
    val you: ToneText? = null,
    val people: List<PersonBalanceView> = emptyList(),
    val payments: List<SuggestedPaymentView> = emptyList(),
    /** Notes under the balances: payments across all books, entries without a payer, other currencies. */
    val notes: List<String> = emptyList(),
    val scopeNote: String? = null,
    val settlements: List<SettlementRowView> = emptyList(),
    /** "2 Zahlungen". */
    val settlementsCount: String = "",
    /** 0 for every year. */
    val year: Int = 0,
    val years: List<CostOption> = emptyList(),
    /** A user id, or empty for everybody. */
    val person: String = "",
    val persons: List<CostOption> = emptyList(),
    val deleting: Boolean = false,
    /** A failed delete; everything stays shown. */
    val actionError: UiError? = null,
    /** "Offline. Stand: vor 2 Stunden" while what is shown is the last answer the device kept; null otherwise. */
    val offlineText: String? = null,
) {
    val settlementsFiltered: Boolean get() = year != 0 || person.isNotEmpty()

    /** Somebody owes somebody: there are payments to suggest. */
    val isOpen: Boolean get() = status == BALANCE_OPEN

    /** Nothing was ever paid, shared or settled. */
    val isNothingYet: Boolean get() = status == BALANCE_EMPTY
}

/** Where everybody stands, the payments that would square it and the recorded payments between the people. */
class BalancesStore(
    private val app: HauswartApp,
    requestedBook: String?,
) : Store<BalancesState>(BalancesState()) {
    private var books: List<CostBook> = emptyList()
    private var chosen: String? = bookOfArg(requestedBook)
    private var rows: List<Settlement> = emptyList()
    private var job: Job? = null
    private var loadedOnce = false

    init {
        onChange(app, "costs") { load() }
        load()
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect {
                val group = pendingGroupOf(app, PAYMENTS_NEW)
                val waiting = group.rows.size
                update { s ->
                    s.copy(pending = group, pendingNote = if (waiting == 0) null else tr("m_balances_payment_waiting", "count" to waiting))
                }
            }
        }
    }

    fun sendPending() {
        scope.launch { app.outbox.sendNow() }
    }

    fun retryPending(id: String) {
        launch({ e -> update { it.copy(actionError = e) } }) { app.retryPending(id) }
    }

    fun discardPending(id: String) {
        launch({ e -> update { it.copy(actionError = e) } }) { app.discardPending(id) }
    }

    fun refresh() {
        load()
    }

    fun selectBook(bookId: String) {
        chosen = bookId
        app.rememberBook(bookId)
        val knows = filterPeople(books.firstOrNull { it.id == bookId }).any { it.value == current.person }
        update { it.copy(bookId = bookId, person = if (knows) it.person else "") }
        load()
    }

    /** [value] is a year, or `0` for every year. */
    fun setYear(value: String) {
        update { it.copy(year = value.toIntOrNull() ?: 0) }
        load()
    }

    fun setPerson(userId: String) {
        update { it.copy(person = userId) }
        load()
    }

    fun resetFilters() {
        update { it.copy(year = 0, person = "") }
        load()
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    /** What the delete dialog says for the payment [id]. */
    fun deleteText(id: String): String {
        val settlement = rows.firstOrNull { it.id == id } ?: return ""
        return tr(
            "settlement_delete_description",
            "from" to partyName(settlement.fromName, settlement.fromOutside == true),
            "to" to partyName(settlement.toName, settlement.toOutside == true),
            "amount" to Money.format(settlement.amountMinor, settlement.currency),
        )
    }

    fun deleteSettlement(id: String) {
        if (current.deleting) return
        update { it.copy(deleting = true, actionError = null) }
        launch({ e -> update { it.copy(deleting = false, actionError = e) } }) {
            app.api.costs.settlementsDelete(id)
            app.changedAt("costs/all", "costs")
            update { it.copy(deleting = false) }
        }
    }

    private fun load() {
        job?.cancel()
        update { it.copy(loading = !loadedOnce, refreshing = true, error = null) }
        job =
            launch({ e -> update { it.copy(loading = false, refreshing = false, error = e) } }) {
                val household = app.household.get()
                val reads = app.reads()
                books = reads.read(CostKeys.BOOKS) { fetchAllBooks(app) }
                val bookId = chooseBook(chosen, app.rememberedBook(), books)
                chosen = bookId
                val bookFilter = bookId.ifEmpty { null }
                val group = isGroupBook(books.firstOrNull { it.id == bookId })
                val year = current.year
                val person = current.person
                val (balances, settlements) =
                    coroutineScope {
                        val balances =
                            async {
                                reads.read(balancesKey(bookId)) {
                                    if (bookFilter == null) {
                                        app.api.costs.costsBalances(all = true)
                                    } else {
                                        app.api.costs.costsBalances(bookId = bookFilter)
                                    }
                                }
                            }
                        val settlements =
                            async {
                                reads.settlements(app, bookId, year, person, group)
                            }
                        balances.await() to settlements.await()
                    }
                rows = settlements
                loadedOnce = true
                val me = app.session.user?.id
                val currency = balances.currency
                val switcher = switcherBooks(books, bookId)
                val book = books.firstOrNull { it.id == bookId }
                val cross = crossBookNote(balances)
                val notes = mutableListOf<String>()
                if (balances.unassignedPayerCount > 0) notes += tr("balances_unassigned", "count" to balances.unassignedPayerCount)
                if (balances.otherCurrencyCount > 0) {
                    notes += tr("balances_other_currency", "count" to balances.otherCurrencyCount, "currency" to currency)
                }
                if (bookId.isEmpty() && books.any { isGroupBook(it) }) notes += tr("m_balances_groups_separate")
                val thisYear = Dates.today(household.timezone).take(4).toInt()
                update {
                    it.copy(
                        loading = false,
                        refreshing = false,
                        bookId = bookId,
                        books = switcher.map(::bookOptionOf),
                        showSwitcher = switcher.size > 1,
                        status = balanceState(balances),
                        you = viewerLine(balances, me),
                        people =
                            partiesOf(balances).map { p ->
                                PersonBalanceView(
                                    userId = p.personId(),
                                    name = partyName(p.name, p.outside),
                                    isYou = !p.outside && p.personId() == me,
                                    balance = balanceWording(p.balanceMinor, currency),
                                    paid = Money.format(p.paidMinor, currency),
                                    share = Money.format(p.shareMinor, currency),
                                    sent = Money.format(p.sentMinor, currency),
                                    received = Money.format(p.receivedMinor, currency),
                                )
                            },
                        payments =
                            transfersOf(balances).map { s ->
                                val from = partyName(s.fromName, s.fromOutside)
                                val to = partyName(s.toName, s.toOutside)
                                SuggestedPaymentView(
                                    sentence = tr("costs_settlement_who", "from" to from, "to" to to),
                                    amount = Money.format(s.amountMinor, currency),
                                    fromName = from,
                                    toName = to,
                                    fromUserId = s.fromId(),
                                    toUserId = s.toId(),
                                    amountInput = Money.toInput(s.amountMinor, currency),
                                    inGroup = group,
                                    canRecord = s.canRecord != false,
                                    receiverNote = if (s.canRecord == false) tr("balances_receiver_confirms", "name" to to) else null,
                                )
                            },
                        notes = notes,
                        scopeNote =
                            book?.let { b ->
                                if (cross !=
                                    null
                                ) {
                                    "${tr("balances_scope_book_only", "name" to b.name)} $cross"
                                } else {
                                    tr(
                                        "balances_scope_book",
                                        "name" to b.name,
                                    )
                                }
                            } ?: cross,
                        settlements = settlements.map { s -> settlementRow(s) },
                        settlementsCount = tr("settlements_count", "count" to settlements.size),
                        years =
                            listOf(CostOption("0", tr("settlements_all_years"))) +
                                (thisYear downTo thisYear - YEARS_BACK).map { y -> CostOption(y.toString(), y.toString()) },
                        persons =
                            listOf(CostOption("", tr("settlements_all_people"))) +
                                filterPeople(book),
                        offlineText = reads.hint(),
                    )
                }
            }
    }

    /** Who the payments can be narrowed to: the members, or the people of the group book on screen. */
    private fun filterPeople(book: CostBook?): List<CostOption> =
        if (isGroupBook(book)) {
            val everybody =
                book
                    ?.participants
                    .orEmpty()
                    .map { it.personId() }
                    .toSet()
            peopleOfBook(book, app.household.members, everybody).map { CostOption(it.id, it.label) }
        } else {
            app.household.members.map { m -> CostOption(m.id, m.name) }
        }

    private fun settlementRow(settlement: Settlement): SettlementRowView {
        val from = partyName(settlement.fromName, settlement.fromOutside == true)
        val to = partyName(settlement.toName, settlement.toOutside == true)
        return SettlementRowView(
            id = settlement.id,
            title = tr("settlement_paid", "from" to from, "to" to to),
            meta =
                listOfNotNull(
                    Dates.format(settlement.date),
                    settlement.bookName ?: tr("costbook_all"),
                    settlement.note?.takeIf { it.isNotBlank() },
                ).joinToString(" · "),
            amount = Money.format(settlement.amountMinor, settlement.currency),
            fromUserId = settlement.fromUserId,
            toUserId = settlement.toUserId,
            fromName = from,
            toName = to,
            canEdit = settlement.canEdit != false,
        )
    }

    companion object {
        private const val YEARS_BACK = 5
    }
}
