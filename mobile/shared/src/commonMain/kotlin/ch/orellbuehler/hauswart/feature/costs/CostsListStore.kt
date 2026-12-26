package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.CostBalances
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.CostsSummary
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.dashboard.TONE_DUE
import ch.orellbuehler.hauswart.feature.dashboard.TONE_MUTED
import ch.orellbuehler.hauswart.feature.dashboard.TONE_OK
import ch.orellbuehler.hauswart.feature.outbox.PendingRowView
import ch.orellbuehler.hauswart.feature.outbox.pendingRowOf
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Change
import ch.orellbuehler.hauswart.offline.KIND_COST
import ch.orellbuehler.hauswart.offline.KIND_RECEIPT
import ch.orellbuehler.hauswart.offline.OutboxWarning
import ch.orellbuehler.hauswart.offline.STATUS_PENDING
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** A small label next to an entry: "Zu prüfen", "Rückerstattung", ... */
data class CostBadge(
    val text: String,
    val tone: String,
)

data class TagView(
    val id: String,
    val name: String,
    val color: String,
)

/** One entry of the list, ready to show. */
data class CostRowView(
    val id: String,
    val title: String,
    /** Date, category and payee: "21.11. · Lebensmittel · Beispiel Markt". */
    val meta: String,
    /** Book (when every book is listed), device and room. */
    val place: String,
    val amount: String,
    val refund: Boolean,
    val payer: String,
    val badges: List<CostBadge>,
    val tags: List<TagView>,
    val commentCount: Int,
    /** Ticked while entries are being picked to move. */
    val selected: Boolean = false,
)

data class CostMonthGroup(
    val key: String,
    val title: String,
    /** What the month's entries that count as an expense add up to. */
    val total: String,
    val rows: List<CostRowView>,
)

/** The year's totals above the list. */
data class CostSummaryView(
    val title: String,
    val total: String,
    val count: String,
    val equity: String?,
    val otherCurrency: String?,
)

/** A filter that is set, as the row above the list shows it while the panel is closed: "Kategorie: Lebensmittel". */
data class CostFilterChip(
    /** One of the `FILTER_*` constants, for [CostsListStore.clearFilter]. */
    val key: String,
    val text: String,
)

const val FILTER_REVIEW = "review"
const val FILTER_CATEGORY = "category"
const val FILTER_PAID_BY = "paidBy"

/** Where the person stands, from the balances of the book on screen. */
data class CostBalanceView(
    /** "Du bekommst CHF 25.00"; null before anything happened. */
    val you: ToneText?,
    /** Who owes whom, as sentences (at most three). */
    val payments: List<String>,
    /** "Alles ausgeglichen" or "noch nichts zu verrechnen": what to say when nobody owes anything. */
    val status: String,
)

data class CostsListState(
    val loading: Boolean = true,
    /** True while the entries are being read, also on a reload that keeps showing the old ones. */
    val refreshing: Boolean = true,
    val error: UiError? = null,
    /** The books the switcher offers; hidden while there is one at most. */
    val books: List<BookOption> = emptyList(),
    /** [ALL_BOOKS] (empty) or the id of the book on screen. */
    val bookId: String = ALL_BOOKS,
    val showSwitcher: Boolean = false,
    val year: Int = 0,
    val query: String = "",
    val category: String = "",
    val paidBy: String = "",
    val reviewOnly: Boolean = false,
    val groups: List<CostMonthGroup> = emptyList(),
    /** How many entries the year has in this book, before the filters. */
    val total: Int = 0,
    /** How many pass the filters. */
    val shown: Int = 0,
    val summary: CostSummaryView? = null,
    val balance: CostBalanceView? = null,
    val balancesUnavailable: Boolean = false,
    /** The one line that leads to the balances: "Du bekommst CHF 25.00", why there is none, or where the line leads. */
    val balanceLine: ToneText = ToneText("", TONE_MUTED),
    val reviewCount: Int = 0,
    val title: String = "",
    val categories: List<CostOption> = emptyList(),
    val payers: List<CostOption> = emptyList(),
    val yearLabel: String = "",
    /** "3 Einträge": how many entries pass the filters. */
    val countText: String = "",
    /** "Zu prüfen 2": the label of the review filter. */
    val reviewLabel: String = "",
    /** The filters of the panel that are set, in the panel's order. */
    val filterChips: List<CostFilterChip> = emptyList(),
    /** "2 Filter gesetzt" for a screen reader; empty while none is. */
    val filterCountText: String = "",
    /** The book on screen has people of its own: a new entry opens the full form, the quick entry knows members only. */
    val groupBook: Boolean = false,
    /** Only the entries that wait for a review, of every book and year (the home screen's card opens this). */
    val reviewAll: Boolean = false,
    /** The first load went through; before that an error replaces the screen. */
    val ready: Boolean = false,
    /** Entries are being picked to move to another book. */
    val selecting: Boolean = false,
    val selectedCount: Int = 0,
    /** "3 ausgewählt" */
    val selectionText: String = "",
    /** Every entry shown (up to the limit of one move) is ticked. */
    val allSelected: Boolean = false,
    /** "At most 500 entries at once" while more are shown than one move takes. */
    val selectionNote: String? = null,
    /** What a finished move said; the screen shows it once and calls [CostsListStore.consumeNotice]. */
    val notice: String? = null,
    /** Entries and receipts made without the server that it has not taken yet, oldest first; shown above the entries. */
    val pending: List<PendingRowView> = emptyList(),
    /** "2 Einträge sind noch nicht gesendet." while something waits to be sent; null otherwise. */
    val pendingNote: String? = null,
    /** One line when the outbox could not be read or a file of it was set aside; null otherwise. */
    val pendingWarning: String? = null,
    /** Something can be sent right now (nothing is on its way, and an item waits). */
    val canSendNow: Boolean = false,
    /** "Offline. Stand: vor 2 Stunden" while what is shown is the last answer the device kept; null otherwise. */
    val offlineText: String? = null,
) {
    val filtered: Boolean get() = query.isNotBlank() || category.isNotEmpty() || paidBy.isNotEmpty() || reviewOnly
}

/** What a move to another book needs to know of the entries that were picked. */
data class MovePick(
    val ids: List<String>,
    /** The books the entries are in now. */
    val bookIds: List<String>,
    /** How many of them have a tax class that a book without tax relevance resets. */
    val taxClassed: Int,
)

/** How many entries one move takes. */
const val MOVE_MAX_IDS = 500

/**
 * The cost entries of one book (or every book) and year with the year's totals and where the person stands; with
 * [reviewAll] only the entries that wait for a review, of every book and year.
 */
class CostsListStore(
    private val app: HauswartApp,
    private val reviewAll: Boolean,
) : Store<CostsListState>(CostsListState(reviewAll = reviewAll)) {
    constructor(app: HauswartApp) : this(app, false)

    private var picked: Set<String> = emptySet()
    private var books: List<CostBook> = emptyList()
    private var entries: List<CostEntry> = emptyList()
    private var chosen: String? = null
    private var job: Job? = null
    private var loadedOnce = false

    /** The year being loaded after a tap on an arrow; the year on screen changes only when that load worked. */
    private var asked: Int? = null

    init {
        onChange(app, "costs") { load() }
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect { showPending() }
        }
        load()
    }

    /** Pull to refresh: what waits is sent first, then the list is read again. */
    fun refresh() {
        app.outbox.sendNow()
        load()
    }

    /** "Send now" for what waits in the outbox. */
    fun sendPending() {
        app.outbox.sendNow()
    }

    /** Sends a rejected item again, as it is. */
    fun retryPending(id: String) {
        scope.launch {
            when (app.outbox.retry(id)) {
                Change.Done -> app.outbox.sendNow()
                Change.WriteFailed -> update { it.copy(notice = tr("m_outbox_write_failed")) }
                Change.Gone -> Unit
            }
        }
    }

    /** Throws a waiting or rejected item away for good; the screen asks first. */
    fun discardPending(id: String) {
        scope.launch {
            if (app.outbox.discard(id) == Change.WriteFailed) update { it.copy(notice = tr("m_outbox_write_failed")) }
        }
    }

    private fun showPending() {
        val outbox = app.outbox.state.value
        val mine = outbox.items.filter { it.kind == KIND_COST || it.kind == KIND_RECEIPT }
        val rows = if (reviewAll) emptyList() else mine.map { pendingRowOf(app, it, outbox) }
        val waiting = mine.count { it.status == STATUS_PENDING }
        update {
            it.copy(
                pending = rows,
                pendingNote = if (rows.isEmpty() || waiting == 0) null else tr("m_outbox_banner", "count" to waiting),
                pendingWarning =
                    when (outbox.warning.takeUnless { reviewAll }) {
                        OutboxWarning.SetAside -> tr("m_outbox_warning_aside")
                        OutboxWarning.ReadFailed -> tr("m_outbox_warning_read")
                        null -> null
                    },
                canSendNow = waiting > 0 && outbox.sending.isEmpty(),
            )
        }
    }

    fun selectBook(bookId: String) {
        chosen = bookId
        app.rememberBook(bookId)
        update { it.copy(bookId = bookId, category = "", paidBy = "", reviewOnly = false) }
        load()
    }

    fun previousYear() = setYear((asked ?: current.year) - 1)

    fun nextYear() = setYear((asked ?: current.year) + 1)

    private fun setYear(year: Int) {
        if (year < MIN_YEAR || year > MAX_YEAR) return
        asked = year
        load()
    }

    fun search(query: String) {
        update { it.copy(query = query) }
        show()
    }

    fun setCategory(category: String) {
        update { it.copy(category = category) }
        show()
    }

    fun setPaidBy(userId: String) {
        update { it.copy(paidBy = userId) }
        show()
    }

    fun setReviewOnly(value: Boolean) {
        update { it.copy(reviewOnly = value) }
        show()
    }

    /** Takes one filter off and leaves the others. */
    fun clearFilter(key: String) {
        when (key) {
            FILTER_REVIEW -> setReviewOnly(false)
            FILTER_CATEGORY -> setCategory("")
            FILTER_PAID_BY -> setPaidBy("")
        }
    }

    fun startSelecting() {
        update { it.copy(selecting = true) }
        show()
    }

    fun stopSelecting() {
        picked = emptySet()
        update { it.copy(selecting = false) }
        show()
    }

    fun toggleSelected(id: String) {
        picked = if (id in picked) picked - id else picked + id
        show()
    }

    /** Ticks every entry shown (as many as one move takes), or clears the ticks when they are all ticked. */
    fun toggleSelectAll() {
        picked = if (current.allSelected) emptySet() else shownIds().take(MOVE_MAX_IDS).toSet()
        show()
    }

    /** The entries ticked, for the dialog that moves them. */
    fun movePick(): MovePick {
        val chosen = entries.filter { it.id in picked }
        return MovePick(
            ids = chosen.map { it.id },
            bookIds = chosen.map { it.bookId }.distinct(),
            taxClassed = chosen.count { it.deductible != "unknown" },
        )
    }

    /** Shows what a finished move said. */
    fun announce(text: String) {
        update { it.copy(notice = text) }
    }

    fun consumeNotice() {
        update { it.copy(notice = null) }
    }

    private fun shownIds(): List<String> = matchingEntries().map { it.id }

    fun resetFilters() {
        update { it.copy(query = "", category = "", paidBy = "", reviewOnly = false) }
        show()
    }

    private fun load() {
        job?.cancel()
        update { it.copy(loading = !loadedOnce, refreshing = true, error = null) }
        if (reviewAll) {
            loadReview()
            return
        }
        job =
            launch({ e ->
                asked = null
                update { it.copy(loading = false, refreshing = false, error = e) }
            }) {
                val household = app.household.get()
                val reads = app.reads()
                books = reads.read(CostKeys.BOOKS) { fetchAllBooks(app) }
                val bookId = chooseBook(chosen, app.rememberedBook(), books)
                chosen = bookId
                val year = asked ?: current.year.takeIf { it != 0 } ?: Dates.today(household.timezone).take(4).toInt()
                val bookFilter = bookId.ifEmpty { null }
                val (list, summary, balances) =
                    coroutineScope {
                        val list =
                            async {
                                reads.read(listKey(bookId, year)) {
                                    fetchAll { cursor ->
                                        val page =
                                            app.api.costs.costsList(cursor = cursor, limit = 200, bookId = bookFilter, year = year.toLong())
                                        page.items to page.nextCursor
                                    }
                                }
                            }
                        val summary =
                            async {
                                reads.read(summaryKey(bookId, year)) {
                                    app.api.costs.costsSummary(year = year.toLong(), bookId = bookFilter)
                                }
                            }
                        val balances =
                            async {
                                try {
                                    reads.read(balancesKey(bookId)) {
                                        if (bookFilter == null) {
                                            app.api.costs.costsBalances(all = true)
                                        } else {
                                            app.api.costs.costsBalances(bookId = bookFilter)
                                        }
                                    }
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    null
                                }
                            }
                        Triple(list.await(), summary.await(), balances.await())
                    }
                entries = list
                loadedOnce = true
                asked = null
                val switcher = switcherBooks(books, bookId)
                val balance = balances?.let(::balanceView)
                update {
                    it.copy(
                        loading = false,
                        refreshing = false,
                        bookId = bookId,
                        books = switcher.map(::bookOptionOf),
                        showSwitcher = switcher.size > 1,
                        year = year,
                        yearLabel = year.toString(),
                        total = list.size,
                        summary = summaryView(summary, household.currency),
                        balance = balance,
                        balancesUnavailable = balances == null,
                        balanceLine =
                            balance?.you
                                ?: ToneText(tr(if (balances == null) "balances_unavailable" else "balances_open"), TONE_MUTED),
                        groupBook = isGroupBook(books.firstOrNull { b -> b.id == bookId }),
                        ready = true,
                        reviewCount = summary.reviewNeededCount.toInt(),
                        title = books.firstOrNull { b -> b.id == bookId }?.name ?: tr("costbook_all"),
                        categories = costCategoryOptions(),
                        payers = payerChoices(books.firstOrNull { b -> b.id == bookId }),
                        offlineText = reads.hint(),
                    )
                }
                show()
            }
    }

    /** Who the list can be narrowed to by payer: the members, or everybody of the group book on screen, those outside marked. */
    private fun payerChoices(book: CostBook?): List<CostOption> {
        if (!isGroupBook(book)) return app.household.members.map { m -> CostOption(m.id, m.name) }
        val everybody =
            book
                ?.participants
                .orEmpty()
                .map { it.personId() }
                .toSet()
        return peopleOfBook(book, app.household.members, everybody).map { CostOption(it.id, it.label) }
    }

    private fun loadReview() {
        job =
            launch({ e -> update { it.copy(loading = false, refreshing = false, error = e) } }) {
                app.household.get()
                val reads = app.reads()
                val list =
                    reads.read(CostKeys.REVIEW) {
                        fetchAll { cursor ->
                            val page = app.api.costs.costsList(cursor = cursor, limit = 200, reviewNeeded = true)
                            page.items to page.nextCursor
                        }
                    }
                entries = list
                loadedOnce = true
                update {
                    it.copy(
                        loading = false,
                        refreshing = false,
                        ready = true,
                        total = list.size,
                        reviewCount = list.size,
                        title = tr("dashboard_review_title"),
                        categories = costCategoryOptions(),
                        payers = app.household.members.map { m -> CostOption(m.id, m.name) },
                        offlineText = reads.hint(),
                    )
                }
                show()
            }
    }

    private fun matchingEntries(): List<CostEntry> {
        val state = current
        val needle = state.query.trim().lowercase()
        return entries.filter { e ->
            (state.category.isEmpty() || e.category == state.category) &&
                (state.paidBy.isEmpty() || payersOf(e).any { it.personId == state.paidBy }) &&
                (!state.reviewOnly || e.reviewNeeded) &&
                (needle.isEmpty() || listOfNotNull(e.title, e.payee, e.notes).any { it.lowercase().contains(needle) })
        }
    }

    private fun show() {
        val state = current
        val currency = app.household.currency
        val matching = matchingEntries()
        val shownIds = matching.map { it.id }.toSet()
        picked = picked.filter { it in shownIds }.toSet()
        val limited = matching.take(MOVE_MAX_IDS).map { it.id }
        val withBook = state.bookId.isEmpty()
        val groups =
            matching
                .groupBy { it.date.take(7) }
                .entries
                .sortedByDescending { it.key }
                .map { (month, rows) ->
                    val expenses = rows.filter { it.countsAsExpense }.sumOf { householdPartOf(it, currency) ?: 0L }
                    CostMonthGroup(
                        key = month,
                        title = costMonthTitle(rows.first().date),
                        total = Money.format(expenses, currency),
                        rows = rows.map { rowView(it, withBook, it.id in picked, currency) },
                    )
                }
        val chips = filterChipsOf(state)
        update {
            it.copy(
                groups = groups,
                shown = matching.size,
                filterChips = chips,
                filterCountText = if (chips.isEmpty()) "" else tr("costs_filters_count", "count" to chips.size),
                selectedCount = picked.size,
                selectionText = tr("costs_selected_count", "count" to picked.size),
                allSelected = limited.isNotEmpty() && limited.all { id -> id in picked },
                selectionNote = if (it.selecting && matching.size > MOVE_MAX_IDS) tr("costs_select_limit", "max" to MOVE_MAX_IDS) else null,
                countText = tr("costs_count", "count" to matching.size),
                reviewLabel = tr("costs_filter_review") + " " + it.reviewCount,
            )
        }
    }

    private fun filterChipsOf(state: CostsListState): List<CostFilterChip> {
        fun named(
            label: String,
            value: String,
            options: List<CostOption>,
        ) = options.firstOrNull { it.value == value }?.let { tr(label) + ": " + it.label } ?: tr(label)
        return buildList {
            if (state.reviewOnly) add(CostFilterChip(FILTER_REVIEW, tr("costs_filter_review")))
            if (state.category.isNotEmpty()) {
                add(CostFilterChip(FILTER_CATEGORY, named("costs_filter_category", state.category, state.categories)))
            }
            if (state.paidBy.isNotEmpty()) add(CostFilterChip(FILTER_PAID_BY, named("costs_filter_paid_by", state.paidBy, state.payers)))
        }
    }

    private fun summaryView(
        summary: CostsSummary,
        currency: String,
    ): CostSummaryView {
        val count = summary.byMonth.sumOf { it.count }
        return CostSummaryView(
            title = tr("costs_expenses_title", "year" to summary.year),
            total = Money.format(summary.expenseTotalMinor, summary.currency),
            count = tr("costs_expenses_count", "count" to count),
            equity = summary.equityTotalMinor.takeIf { it != 0L }?.let { Money.format(it, summary.currency) },
            otherCurrency =
                summary.otherCurrencyCount.takeIf { it > 0 }?.let {
                    tr("costs_other_currency", "count" to it, "currency" to currency)
                },
        )
    }

    private fun balanceView(balances: CostBalances): CostBalanceView {
        val state = balanceState(balances)
        return CostBalanceView(
            you = viewerLine(balances, app.session.user?.id),
            payments = transfersOf(balances).take(PAYMENTS_SHOWN).map { transferSentence(it, balances.currency) },
            status =
                when (state) {
                    BALANCE_SQUARE -> tr("balances_square")
                    BALANCE_EMPTY -> tr("balances_nothing")
                    else -> ""
                },
        )
    }

    companion object {
        const val MIN_YEAR = 2000
        const val MAX_YEAR = 2100
        private const val PAYMENTS_SHOWN = 3
    }
}

internal fun rowView(
    entry: CostEntry,
    withBook: Boolean,
    selected: Boolean = false,
    household: String = "",
): CostRowView {
    val badges = mutableListOf<CostBadge>()
    if (entry.reviewNeeded) badges += CostBadge(tr("cost_badge_review"), TONE_DUE)
    if (entry.amountMinor < 0) badges += CostBadge(tr("cost_badge_refund"), TONE_OK)
    if (!entry.countsAsExpense) badges += CostBadge(tr("cost_badge_equity"), TONE_MUTED)
    when (entry.source) {
        "recurring" -> badges += CostBadge(tr("cost_badge_recurring"), TONE_MUTED)
        "manual" -> {}
        else -> badges += CostBadge(tr("cost_badge_imported"), TONE_MUTED)
    }
    val converted = entry.convertedAmountMinor?.let { Money.format(it, entry.convertedCurrency ?: household) }
    if (household.isNotEmpty() && entry.currency != household && converted == null && entry.payers != null) {
        badges += CostBadge(tr("m_cost_badge_no_rate"), TONE_MUTED)
    }
    return CostRowView(
        id = entry.id,
        title = entry.title,
        meta =
            listOfNotNull(
                Dates.short(entry.date),
                costCategoryLabel(entry.category),
                entry.payee,
                converted?.let { tr("m_cost_converted_short", "amount" to it) },
            ).joinToString(" · "),
        place = listOfNotNull(entry.bookName.takeIf { withBook }, entry.assetName, entry.roomName).joinToString(" · "),
        amount = Money.format(entry.amountMinor, entry.currency),
        refund = entry.amountMinor < 0,
        payer = payersText(entry),
        badges = badges,
        tags = entry.tags.map { TagView(it.id, it.name, it.color) },
        commentCount = entry.commentCount.toInt(),
        selected = selected,
    )
}
