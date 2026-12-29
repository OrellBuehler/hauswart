package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequestShareAmountsItem
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequestSharesItem
import ch.orellbuehler.hauswart.api.generated.RecentCategoriesItemsItem
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.feature.costsplit.CustomSplitInputs
import ch.orellbuehler.hauswart.feature.costsplit.CustomSplitView
import ch.orellbuehler.hauswart.feature.costsplit.SPLIT_BY_PERCENT
import ch.orellbuehler.hauswart.feature.costsplit.checkCustomShares
import ch.orellbuehler.hauswart.feature.costsplit.checkShareAmounts
import ch.orellbuehler.hauswart.feature.costsplit.customSplitError
import ch.orellbuehler.hauswart.feature.costsplit.customSplitView
import ch.orellbuehler.hauswart.feature.costsplit.normalized
import ch.orellbuehler.hauswart.feature.costsplit.refusedAsUnknown
import ch.orellbuehler.hauswart.feature.costsplit.spread
import ch.orellbuehler.hauswart.feature.costsplit.switchedTo
import ch.orellbuehler.hauswart.feature.costsplit.withInput
import ch.orellbuehler.hauswart.feature.costsplit.withRest
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Submitted
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay

/** Everyday spending first, for a book that has no history of its own yet. */
private val EVERYDAY_ORDER: List<String> =
    listOf(
        "groceries",
        "household",
        "dining",
        "transport",
        "leisure",
        "health",
        "gifts",
        "travel",
        "subscriptions",
        "fuel",
        "repair",
        "maintenance",
        "utilities",
        "insurance",
        "purchase",
        "renovation",
        "taxes_fees",
        "renewal_fund",
        "mortgage_interest",
        "mortgage_principal",
        "other",
    )

/** The same for a tax relevant book (the apartment): the costs of owning it first. */
private val APARTMENT_ORDER: List<String> =
    listOf(
        "repair",
        "maintenance",
        "utilities",
        "insurance",
        "renovation",
        "purchase",
        "taxes_fees",
        "renewal_fund",
        "mortgage_interest",
        "mortgage_principal",
        "household",
        "groceries",
        "dining",
        "transport",
        "leisure",
        "health",
        "gifts",
        "travel",
        "subscriptions",
        "fuel",
        "other",
    )

internal val CATEGORY_ORDERS: List<List<String>> = listOf(EVERYDAY_ORDER, APARTMENT_ORDER)

/** How many category chips show before "more". */
const val VISIBLE_CATEGORIES = 8

/**
 * Every category, the most used first: by how often the recent entries of the book used it, then how often all recent
 * entries did, then the fixed order for the kind of book.
 */
fun rankCategories(
    history: List<RecentCategoriesItemsItem>,
    bookId: String?,
    taxRelevant: Boolean,
): List<String> {
    val inBook = mutableMapOf<String, Long>()
    val overall = mutableMapOf<String, Long>()
    for (row in history) {
        overall[row.category] = (overall[row.category] ?: 0L) + row.count
        if (bookId != null && row.bookId == bookId) inBook[row.category] = (inBook[row.category] ?: 0L) + row.count
    }
    val order = if (taxRelevant) APARTMENT_ORDER else EVERYDAY_ORDER
    return order.sortedWith(
        compareByDescending<String> { inBook[it] ?: 0L }
            .thenByDescending { overall[it] ?: 0L }
            .thenBy { order.indexOf(it) },
    )
}

/**
 * The chips on screen: the first few of the ranking (all of it once expanded), and the chosen category even when it is
 * not among them, so a pick made from the long list does not disappear when it is folded away again.
 */
fun chipCategories(
    ranked: List<String>,
    selected: String,
    expanded: Boolean,
): List<String> {
    if (expanded) return ranked
    val top = ranked.take(VISIBLE_CATEGORIES)
    return if (selected.isNotEmpty() && selected !in top) top + selected else top
}

/** Who the entry is for when nobody changed the chips: everybody, or nobody in a book that does not share. */
internal fun defaultParticipants(
    book: CostBook?,
    userIds: List<String>,
): List<String> = if (book?.defaultSplitMode == "none") emptyList() else userIds

internal class QuickSplit(
    /** `book_default`, `equal`, `none` or `unchosen` (nobody ticked in a book that shares and "not shared" was not chosen). */
    val kind: String,
    val participantIds: List<String>? = null,
)

/**
 * The split for the chips. The chips as they stand when the book is picked mean "the book's own split" and send nothing,
 * so an ownership book keeps splitting by ownership. Any other choice is an equal split among the people chosen. Nobody
 * ticked in a book that shares is not guessed: it is `unchosen` until the person picks somebody or says "not shared".
 */
internal fun quickSplit(
    book: CostBook?,
    participants: List<String>,
    userIds: List<String>,
    notShared: Boolean,
): QuickSplit {
    val chosen = userIds.filter { it in participants }
    val standard = defaultParticipants(book, userIds)
    if (chosen.size == standard.size && chosen.all { it in standard }) return QuickSplit("book_default")
    if (chosen.isEmpty()) return QuickSplit(if (notShared) "none" else "unchosen")
    return QuickSplit("equal", if (chosen.size < userIds.size) chosen else null)
}

/** What the quick form holds: every field as the person typed it. */
data class QuickForm(
    /** The amount as typed; always an expense (a refund goes through the full form). */
    val amount: String = "",
    val category: String = "",
    /** Left empty, the title is the payee, else the category. */
    val title: String = "",
    val payee: String = "",
    val date: String = "",
    val bookId: String = "",
    val paidByUserId: String = "",
    /** User ids ticked under "for whom". */
    val participants: List<String> = emptyList(),
    /** The person ticked or cleared a chip, so picking another book no longer resets them. */
    val participantsTouched: Boolean = false,
    /** The person chose "not shared": nobody ticked, on purpose. */
    val notShared: Boolean = false,
    val splitCustom: Boolean = false,
    val customSplitBy: String = SPLIT_BY_PERCENT,
    val shares: Map<String, String> = emptyMap(),
    val shareAmounts: Map<String, String> = emptyMap(),
    val sharesTypedIn: String = "",
)

/**
 * The quick form handed to the full form ([QuickEntryStore.handover], [CostEditStore]): everything typed, the key of its save, so an
 * attempt that did arrive is not booked again, the bank transaction that was chosen and the receipt.
 */
class QuickHandover internal constructor(
    internal val form: QuickForm,
    internal val key: String,
    internal val bank: BankMatching,
    internal val receipt: CostReceipt,
)

/** What the quick form shows around the fields, worked out from the form as it stands. */
data class QuickView(
    val categoryChips: List<CostOption>,
    val canExpand: Boolean,
    val expandLabel: String,
    val bookChips: List<CostOption>,
    val splitText: String,
    /** Nobody is ticked and that is a way of splitting (the book's, or the person's own), not an open question. */
    val notSharedOn: Boolean,
    val unchosen: Boolean,
    val saveLabel: String,
    val customSplit: CustomSplitView?,
    /** How many fields of the section "Weitere Angaben" hold something other than their default. */
    val moreFilled: Int = 0,
    /** Who paid and how the entry is split, while the section is closed: "Bezahlt von dir, nach Eigentum geteilt". */
    val moreSummary: String = "",
    /** A field of the section has an error: it opens. */
    val moreInvalid: Boolean = false,
)

data class QuickEntryState(
    val loading: Boolean = true,
    val loadError: UiError? = null,
    val initial: QuickForm? = null,
    val currency: String = "",
    /** The books that take entries. */
    val books: List<BookOption> = emptyList(),
    val people: List<PersonOption> = emptyList(),
    /** The people as chips for "paid by": the person looking is marked "(du)". */
    val payers: List<CostOption> = emptyList(),
    val saving: Boolean = false,
    val error: UiError? = null,
    /** Messages per field: `amountMinor`, `category`, `date`, `participants`. */
    val fieldErrors: Map<String, String> = emptyMap(),
    /** The id of the booked entry; the screen closes when it is set. */
    val savedId: String? = null,
    /** The server could not be reached: the entry is kept on the device and sent later. The screen says so and closes. */
    val queued: Boolean = false,
    /** "Offline. Stand: vor 2 Stunden" while the form was filled from what the device kept; null otherwise. */
    val offlineText: String? = null,
    /** The bank transactions that fit the entry as typed, while a finance app is connected. */
    val matches: MatchesView = MatchesView(),
    val receipt: CostReceiptView = CostReceiptView(),
) {
    val splitError: String? get() = fieldErrors["shareAmounts"] ?: fieldErrors["shares"]
}

/** The fast entry form: amount, what for, who paid, who it is for. */
class QuickEntryStore(
    private val app: HauswartApp,
    private val requestedBook: String?,
) : Store<QuickEntryState>(QuickEntryState()) {
    private var books: List<CostBook> = emptyList()
    private var people: List<PersonOption> = emptyList()
    private var history: List<RecentCategoriesItemsItem> = emptyList()
    private var key: String = newIdempotencyKey()
    private var today = ""
    private var amountsUnsupported = false
    private val bank = BankMatching(app)
    private var matchJob: Job? = null
    internal var matchDelayMs: Long = MATCH_DEBOUNCE_MS

    /** The receipt of the entry. After each step of it the form takes over what it says with [withReceipt]. */
    val receipt: CostReceipt = CostReceipt(app)

    init {
        receipt.onChange = { update { it.copy(receipt = receipt.view()) } }
        load()
    }

    /** Looks up the bank transactions that fit the form, a moment after the last change of amount or date. */
    fun matchesFor(form: QuickForm) {
        val ask = bank.ask(matchOf(form))
        update { it.copy(matches = bank.view()) }
        if (!ask) return
        matchJob?.cancel()
        matchJob =
            launch({ _ ->
                bank.fail()
                update { it.copy(matches = bank.view()) }
            }) {
                delay(matchDelayMs)
                bank.fetch()
                update { it.copy(matches = bank.view()) }
            }
    }

    /** Ties the entry to the transaction, or lets go of it when it is chosen already. */
    fun chooseMatch(id: String) {
        bank.choose(id)
        update { it.copy(matches = bank.view()) }
    }

    private fun matchOf(form: QuickForm): MatchQuery? =
        matchQueryOf(parseAmountText(form.amount, current.currency).minor, current.currency, form.date)

    fun retry() {
        load()
    }

    /** What the full form takes over; the screen shows it in place of the quick form, so there is one form to save. */
    fun handover(form: QuickForm): QuickHandover = QuickHandover(form, key, bank, receipt)

    /** The form with what was read from the receipt, in the fields nobody typed in. */
    fun withReceipt(form: QuickForm): QuickForm = receipt.fill(form, today)

    fun withBook(
        form: QuickForm,
        bookId: String,
    ): QuickForm {
        if (form.participantsTouched) return form.copy(bookId = bookId)
        val book = books.firstOrNull { it.id == bookId }
        return form.copy(bookId = bookId, participants = defaultParticipants(book, people.map { it.id }), notShared = false)
    }

    fun chooseCategory(
        form: QuickForm,
        category: String,
    ): QuickForm {
        clearError("category")
        return form.copy(category = category)
    }

    fun toggleParticipant(
        form: QuickForm,
        userId: String,
    ): QuickForm {
        clearError("participants")
        return form.copy(
            participants = if (userId in form.participants) form.participants - userId else form.participants + userId,
            participantsTouched = true,
            notShared = false,
        )
    }

    fun chooseNotShared(form: QuickForm): QuickForm {
        clearError("participants")
        return form.copy(participants = emptyList(), participantsTouched = true, notShared = true)
    }

    private fun clearError(field: String) {
        if (field in current.fieldErrors) update { it.copy(fieldErrors = it.fieldErrors - field) }
    }

    fun withCustomSplit(
        form: QuickForm,
        on: Boolean,
    ): QuickForm {
        if (!on) return form.copy(splitCustom = false)
        val shares = if (form.sharesTypedIn.isEmpty()) shareInputsOf(chipShares(form), people.map { it.id }) else form.shares
        return form.copy(splitCustom = true, shares = shares)
    }

    fun withSplitBy(
        form: QuickForm,
        splitBy: String,
    ): QuickForm = form.withSplit(splitOf(form).switchedTo(splitBy, amountOf(form), people, current.currency))

    fun withShare(
        form: QuickForm,
        userId: String,
        text: String,
    ): QuickForm = form.withSplit(splitOf(form).withInput(userId, text, amountOf(form), people, current.currency))

    fun equalizeShares(form: QuickForm): QuickForm = form.withSplit(splitOf(form).spread(amountOf(form), people, current.currency))

    fun takeRest(
        form: QuickForm,
        userId: String,
    ): QuickForm = form.withSplit(splitOf(form).withRest(userId, amountOf(form), people, current.currency))

    private fun splitOf(form: QuickForm) = CustomSplitInputs(form.customSplitBy, form.shares, form.shareAmounts, form.sharesTypedIn)

    private fun QuickForm.withSplit(split: CustomSplitInputs): QuickForm =
        copy(customSplitBy = split.splitBy, shares = split.percents, shareAmounts = split.amounts, sharesTypedIn = split.typedIn)

    private fun amountOf(form: QuickForm): Long? = parseAmountText(form.amount, current.currency).minor

    private fun chipShares(form: QuickForm): List<ShareBps> {
        val book = books.firstOrNull { it.id == form.bookId }
        val split = quickSplit(book, form.participants, people.map { it.id }, form.notShared)
        return when {
            split.kind == "book_default" && book?.defaultSplitMode == "ownership" -> sharesFor("ownership", people)
            split.kind == "equal" -> sharesFor("equal", people.filter { it.id in form.participants })
            else -> sharesFor("equal", people)
        }
    }

    fun view(
        form: QuickForm,
        expanded: Boolean,
    ): QuickView {
        val book = books.firstOrNull { it.id == form.bookId }
        val ranked = rankCategories(history, form.bookId.ifEmpty { null }, book?.taxRelevant ?: false)
        val userIds = people.map { it.id }
        val split = quickSplit(book, form.participants, userIds, form.notShared)
        val amount = parseAmountText(form.amount, current.currency)
        val me = app.session.user?.id
        val more =
            QuickMore(
                defaultPayer = if (me != null && me in userIds) me else "",
                people = people,
                bookMode = book?.defaultSplitMode ?: "ownership",
                split = split,
                today = today,
            )
        return QuickView(
            categoryChips = chipCategories(ranked, form.category, expanded).map { CostOption(it, costCategoryLabel(it)) },
            canExpand = ranked.size > VISIBLE_CATEGORIES,
            expandLabel = tr(if (expanded) "quick_categories_fewer" else "quick_categories_more"),
            bookChips = if (books.size > 1) openBooks(books).map { CostOption(it.id, it.name) } else emptyList(),
            splitText = splitText(split, book, userIds.filter { it in form.participants }.map { id -> people.first { it.id == id }.name }),
            notSharedOn = split.kind != "unchosen" && userIds.none { it in form.participants },
            unchosen = split.kind == "unchosen",
            saveLabel =
                amount.minor?.takeIf { it > 0 }?.let { tr("quick_save_amount", "amount" to Money.format(it, current.currency)) }
                    ?: tr("quick_save"),
            customSplit =
                if (form.splitCustom) customSplitView(splitOf(form), people, amount.minor, current.currency, amountsUnsupported) else null,
            moreFilled = quickMoreFilled(form, more),
            moreSummary = quickMoreSummary(form, more),
            moreInvalid = anyErrorIn(current.fieldErrors, QUICK_MORE_FIELDS),
        )
    }

    private fun splitText(
        split: QuickSplit,
        book: CostBook?,
        names: List<String>,
    ): String =
        when (split.kind) {
            "none" -> tr("quick_split_none")
            "unchosen" -> tr("quick_split_unchosen")
            "equal" ->
                if (split.participantIds != null) {
                    tr("quick_split_equal_some", "names" to names.joinToString(", "))
                } else {
                    tr("quick_split_equal_all")
                }
            else ->
                when (book?.defaultSplitMode ?: "ownership") {
                    "none" -> tr("quick_split_none")
                    "equal" -> tr("quick_split_equal_all")
                    else -> tr("quick_split_ownership")
                }
        }

    fun save(form: QuickForm) {
        if (current.saving) return
        val errors = mutableMapOf<String, String>()
        val currency = current.currency
        val amount = parseAmountText(form.amount, currency)
        amount.error?.let { errors["amountMinor"] = it }
        if (amount.minor != null && amount.minor <= 0) errors["amountMinor"] = tr("settlement_amount_positive")
        if (form.category.isEmpty()) errors["category"] = tr("quick_category_required")
        if (form.date.isEmpty()) {
            errors["date"] = tr("m_field_required")
        } else if (!Dates.isValid(form.date)) {
            errors["date"] =
                tr("field_invalid_date")
        }
        val book = books.firstOrNull { it.id == form.bookId }
        val split = quickSplit(book, form.participants, people.map { it.id }, form.notShared)
        val custom = form.splitCustom
        val byAmount = custom && splitOf(form).byAmount
        if (custom) {
            customSplitError(splitOf(form), people, amount.minor, currency)?.let { errors += it }
        } else if (errors.isEmpty() && split.kind == "unchosen") {
            errors["participants"] = tr("quick_split_unchosen")
        }
        val unsupported = byAmount && amountsUnsupported
        if (errors.isNotEmpty() || unsupported) {
            update { it.copy(fieldErrors = errors, error = if (unsupported) UiError(tr("form_check_fields"), "invalid_request") else null) }
            return
        }
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap()) }
        val tie = bank.chosenFor(matchOf(form))
        launch({ e -> failed(e, tie.isNotEmpty(), byAmount, form) }) {
            val payee = form.payee.trim()
            val request =
                CostsCreateRequest(
                    bookId = form.bookId.ifEmpty { null },
                    date = form.date,
                    title = quickTitle(form),
                    amountMinor = requireNotNull(amount.minor),
                    currency = currency,
                    category = form.category,
                    payee = payee.ifEmpty { null },
                    paidByUserId = form.paidByUserId.ifEmpty { null },
                    splitMode =
                        when {
                            custom -> "custom"
                            split.kind == "none" -> "none"
                            split.kind == "equal" -> "equal"
                            else -> null
                        },
                    shares =
                        if (custom && !byAmount) {
                            checkCustomShares(form.shares, people).items.map { CostsCreateRequestSharesItem(it.userId, it.shareBps) }
                        } else {
                            null
                        },
                    shareAmounts =
                        if (byAmount) {
                            checkShareAmounts(
                                splitOf(form).normalized(amount.minor, people, currency).amounts,
                                people,
                                amount.minor,
                                currency,
                            ).items.map {
                                CostsCreateRequestShareAmountsItem(it.userId, it.amountMinor)
                            }
                        } else {
                            null
                        },
                    participantIds = if (custom) null else split.participantIds,
                    idempotencyKey = key,
                    financeSuggestionId = tie.ifEmpty { null },
                )
            // The entry is written to the device first and sent from there (see Outbox.submitCost): leaving the screen or the
            // system ending the app mid-send loses nothing, and the same key makes a send that is repeated book it once.
            val savedId =
                when (val submitted = receipt.submit(request, key)) {
                    is Submitted.Sent -> submitted.id
                    Submitted.Queued -> {
                        if (form.bookId.isNotEmpty()) app.settings.save(QUICK_BOOK_MEMORY, form.bookId)
                        key = newIdempotencyKey()
                        update { it.copy(saving = false, queued = true) }
                        return@launch
                    }
                    is Submitted.Refused -> throw submitted.error
                    Submitted.Full -> {
                        update { it.copy(saving = false, error = UiError(tr("m_outbox_full"), "outbox_full")) }
                        return@launch
                    }
                    Submitted.FullBytes -> {
                        update { it.copy(saving = false, error = UiError(tr("m_outbox_full_bytes"), "outbox_full")) }
                        return@launch
                    }
                    Submitted.NotKept -> receipt.sendDirectly(request, key)
                }
            if (form.bookId.isNotEmpty()) app.settings.save(QUICK_BOOK_MEMORY, form.bookId)
            key = newIdempotencyKey()
            app.changedAt("costs/${form.bookId.ifEmpty { "all" }}", "costs")
            update { it.copy(saving = false, savedId = savedId) }
        }
    }

    private fun failed(
        e: UiError,
        sentTie: Boolean,
        sentAmounts: Boolean,
        form: QuickForm,
    ) {
        if (sentAmounts && refusedAsUnknown(e, "shareAmounts")) {
            amountsUnsupported = true
            update { it.copy(saving = false, error = UiError(tr("form_check_fields"), e.code), fieldErrors = e.fields) }
            return
        }
        val refused = tieFailure(e, sentTie)
        if (refused != null) {
            bank.refuse(refused)
            update {
                it.copy(
                    saving = false,
                    error = UiError(tr("form_check_fields"), "invalid_request"),
                    fieldErrors = e.fields + ("financeSuggestionId" to refused),
                    matches = bank.view(),
                )
            }
            matchesFor(form)
            return
        }
        if (e.code == "conflict" && e.detailCode == "idempotency_key_reused") key = newIdempotencyKey()
        val message =
            when {
                e.isNetwork -> UiError(tr("quick_error_network"), e.code)
                e.code == "conflict" && e.detailCode == "idempotency_key_reused" -> UiError(tr("quick_error_key_used"), e.code)
                else -> e
            }
        update { it.copy(saving = false, error = if (message.fields.isEmpty()) message else null, fieldErrors = message.fields) }
    }

    private fun quickTitle(form: QuickForm): String {
        val text =
            form.title
                .trim()
                .ifEmpty {
                    form.payee.trim()
                }.ifEmpty { if (form.category.isNotEmpty()) costCategoryLabel(form.category) else "" }
        return text.take(COST_TITLE_MAX)
    }

    private fun load() {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val household = app.household.get()
            val reads = app.reads()
            val (bookList, recent, connected) =
                coroutineScope {
                    val bookList = async { reads.read(CostKeys.BOOKS) { fetchAllBooks(app) } }
                    val recent =
                        async {
                            try {
                                reads
                                    .read(CostKeys.RECENT) { app.api.costs.costsRecentCategories() }
                                    .items
                            } catch (e: CancellationException) {
                                throw e
                            } catch (e: ApiException) {
                                emptyList()
                            }
                        }
                    val connected = async { bank.connected() }
                    Triple(bookList.await(), recent.await(), connected.await())
                }
            bank.eligible = connected
            receipt.enable()
            books = bookList.filter { !isGroupBook(it) }
            if (openBooks(books).isEmpty() && bookList.any { isGroupBook(it) }) {
                update { it.copy(loading = false, loadError = UiError(tr("m_quick_group_only"), "invalid_request")) }
                return@launch
            }
            people = household.members.map { PersonOption(it.id, it.name, it.ownershipBps) }
            today = Dates.today(household.timezone)
            history = recent
            val userIds = people.map { it.id }
            val bookId =
                chooseQuickBook(requestedBook, app.settings.load(QUICK_BOOK_MEMORY), app.rememberedBook(), books)
            val me = app.session.user?.id
            val form =
                QuickForm(
                    date = today,
                    bookId = bookId,
                    paidByUserId = if (me != null && me in userIds) me else "",
                    participants = defaultParticipants(books.firstOrNull { it.id == bookId }, userIds),
                )
            update {
                it.copy(
                    loading = false,
                    initial = form,
                    currency = household.currency,
                    books = openBooks(books).map(::bookOptionOf),
                    people = people,
                    payers = people.map { p -> CostOption(p.id, if (p.id == me) tr("quick_you", "name" to p.name) else p.name) },
                    offlineText = reads.hint(),
                )
            }
        }
    }
}
