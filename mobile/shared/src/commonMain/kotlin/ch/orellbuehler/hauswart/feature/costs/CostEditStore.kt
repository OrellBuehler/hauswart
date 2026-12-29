package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.Member
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.CostTag
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequestShareAmountsItem
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequestSharesItem
import ch.orellbuehler.hauswart.api.generated.CostsUpdateRequest
import ch.orellbuehler.hauswart.api.generated.CostsUpdateRequestShareAmountsItem
import ch.orellbuehler.hauswart.api.generated.CostsUpdateRequestSharesItem
import ch.orellbuehler.hauswart.api.generated.ExchangeRates
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.feature.costsplit.CustomSplitInputs
import ch.orellbuehler.hauswart.feature.costsplit.CustomSplitView
import ch.orellbuehler.hauswart.feature.costsplit.SPLIT_BY_AMOUNT
import ch.orellbuehler.hauswart.feature.costsplit.SPLIT_BY_PARTS
import ch.orellbuehler.hauswart.feature.costsplit.SPLIT_BY_PERCENT
import ch.orellbuehler.hauswart.feature.costsplit.ShareAmount
import ch.orellbuehler.hauswart.feature.costsplit.amountInputsOf
import ch.orellbuehler.hauswart.feature.costsplit.amountItems
import ch.orellbuehler.hauswart.feature.costsplit.amountSplitPreview
import ch.orellbuehler.hauswart.feature.costsplit.checkCustomShares
import ch.orellbuehler.hauswart.feature.costsplit.checkShareAmounts
import ch.orellbuehler.hauswart.feature.costsplit.checkShareParts
import ch.orellbuehler.hauswart.feature.costsplit.chosenParticipants
import ch.orellbuehler.hauswart.feature.costsplit.customSplitError
import ch.orellbuehler.hauswart.feature.costsplit.customSplitView
import ch.orellbuehler.hauswart.feature.costsplit.narrowedParticipants
import ch.orellbuehler.hauswart.feature.costsplit.normalized
import ch.orellbuehler.hauswart.feature.costsplit.refusedAsUnknown
import ch.orellbuehler.hauswart.feature.costsplit.spread
import ch.orellbuehler.hauswart.feature.costsplit.switchedTo
import ch.orellbuehler.hauswart.feature.costsplit.withInput
import ch.orellbuehler.hauswart.feature.costsplit.withRest
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.inventory.fetchAllAssets
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Change
import ch.orellbuehler.hauswart.offline.KIND_COST
import ch.orellbuehler.hauswart.offline.Submitted
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlin.math.abs

/** What the full entry form holds: every field as the person typed it. */
data class CostForm(
    val bookId: String = "",
    val title: String = "",
    /** The amount as typed; the sign comes from [refund]. */
    val amount: String = "",
    val refund: Boolean = false,
    val currency: String = "",
    val date: String = "",
    /** Empty until the person picks one: a new entry asks for it. */
    val category: String = "",
    val assetId: String = "",
    val payee: String = "",
    val notes: String = "",
    val paidByUserId: String = "",
    val splitMode: String = "ownership",
    /** The person chose the split by hand, so picking another book no longer changes it. */
    val splitTouched: Boolean = false,
    /** Who shares an equal split (user ids). */
    val participants: List<String> = emptyList(),
    /** Percent as typed per user id for a custom split; blank or 0 means the person bears nothing. */
    val shares: Map<String, String> = emptyMap(),
    val customSplitBy: String = SPLIT_BY_PERCENT,
    val shareAmounts: Map<String, String> = emptyMap(),
    val sharesTypedIn: String = "",
    val countsAsExpense: Boolean = true,
    /** The switch was set by hand, so a category change no longer moves it. */
    val countsTouched: Boolean = false,
    val deductible: String = "unknown",
    val tagIds: List<String> = emptyList(),
    /** Several people paid: [payerAmounts] says how much each, [paidByUserId] is not used. */
    val severalPayers: Boolean = false,
    /** What each person paid, as typed, per person id (members and people outside the household alike). */
    val payerAmounts: Map<String, String> = emptyMap(),
    /** The rate of a conversion into the household currency, as typed (valid while [conversionTypedIn] says rate). */
    val exchangeRate: String = "",
    /** The converted amount, as typed (valid while [conversionTypedIn] says amount). */
    val convertedAmount: String = "",
    /** Which of the two the person typed last: `rate`, `amount` or "" for no conversion. */
    val conversionTypedIn: String = "",
    /** Parts as typed per person id for a custom split by parts. */
    val shareParts: Map<String, String> = emptyMap(),
)

/** What the form shows next to the fields, worked out from the form as it stands. */
data class CostFormView(
    /** The tax class means something in the chosen book. */
    val taxClassApplies: Boolean,
    val showParticipants: Boolean,
    val splitHint: String,
    /** Each person's part of the amount as the server will book it; empty while it cannot be worked out. */
    val preview: List<ShareLine>,
    val customSplit: CustomSplitView?,
    val countsHint: String,
    /** Who paid: one person or several with an amount each; null on a server that knows one payer only. */
    val payers: PayersView? = null,
    /** The conversion into the household currency for an entry in another currency; null when none applies. */
    val conversion: ConversionView? = null,
    /** How many fields of the section "Weitere Angaben" hold something other than their default. */
    val moreFilled: Int = 0,
    /** Who paid and how it is split, while the section is closed: "Bezahlt von dir, nach Eigentum geteilt". */
    val moreSummary: String = "",
    /** A field of the section has an error: it opens. */
    val moreInvalid: Boolean = false,
)

data class CostEditState(
    val isNew: Boolean,
    /** The form started with what was typed in the quick entry: closing it asks, although nothing changed since. */
    val handedOver: Boolean = false,
    /** Loading what the form needs. The form is shown once [initial] is there. */
    val loading: Boolean,
    val loadError: UiError? = null,
    /** The values the form starts with; the screen keeps its own copy while the person types. */
    val initial: CostForm? = null,
    val books: List<BookOption> = emptyList(),
    val people: List<PersonOption> = emptyList(),
    val assets: List<CostOption> = emptyList(),
    val tags: List<TagOption> = emptyList(),
    val categories: List<CostOption> = emptyList(),
    val splitModes: List<CostOption> = emptyList(),
    /** The server knows several payers, converted currencies and group books (it lists the people of its books). */
    val advanced: Boolean = false,
    val householdCurrency: String = "",
    /** What changing the book did to the people of the form ("A, B are not in this book and were removed"); null otherwise. */
    val bookNote: String? = null,
    val deductibles: List<CostOption> = emptyList(),
    /** A fuel log entry booked this entry: amount, currency, date and device stay with it. */
    val fuelOwned: Boolean = false,
    val fuelNote: String? = null,
    val saving: Boolean = false,
    val error: UiError? = null,
    /** Messages per field (`title`, `amountMinor`, `date`, `shares`, `participantIds`, ...). */
    val fieldErrors: Map<String, String> = emptyMap(),
    /** The id of the saved entry; the screen closes when it is set. */
    val savedId: String? = null,
    /** The server could not be reached: the new entry is kept on the device and sent later. The screen says so and closes. */
    val queued: Boolean = false,
    /** "Offline. Stand: vor 2 Stunden" while the form was filled from what the device kept; null otherwise. */
    val offlineText: String? = null,
    /** The bank transactions that fit the entry as typed, while a finance app is connected. */
    val matches: MatchesView = MatchesView(),
    /** The receipt of a new entry (an entry that exists has its attachments). */
    val receipt: CostReceiptView = CostReceiptView(),
) {
    val splitError: String? get() = fieldErrors["shareAmounts"] ?: fieldErrors["shares"]
    val participantsError: String? get() = fieldErrors["participantIds"] ?: fieldErrors["outsideParticipantIds"]
    val payerError: String? get() = fieldErrors["payers"] ?: fieldErrors["paidByParticipantId"] ?: fieldErrors["paidByUserId"]
}

/**
 * Books an entry in the full form ([id] null) or edits one. With [outboxId] it changes an entry that was made without the
 * server and has not been sent yet (see `Outbox`): saving puts the form in its place and sends it again. With [quick] a new
 * entry starts with what was typed in the quick entry.
 */
class CostEditStore(
    private val app: HauswartApp,
    private val id: String?,
    private val requestedBook: String?,
    private val requestedAsset: String?,
    private val outboxId: String?,
    private val quick: QuickHandover?,
) : Store<CostEditState>(CostEditState(isNew = id == null, handedOver = quick != null, loading = true)) {
    constructor(
        app: HauswartApp,
        id: String?,
        requestedBook: String?,
        requestedAsset: String?,
    ) : this(app, id, requestedBook, requestedAsset, null, null)

    constructor(
        app: HauswartApp,
        id: String?,
        requestedBook: String?,
        requestedAsset: String?,
        outboxId: String?,
    ) : this(app, id, requestedBook, requestedAsset, outboxId, null)

    /** The full form for what was typed in the quick entry. */
    constructor(
        app: HauswartApp,
        quick: QuickHandover,
    ) : this(app, null, quick.form.bookId.ifEmpty { null }, null, null, quick)

    private var books: List<CostBook> = emptyList()
    private var members: List<Member> = emptyList()
    private var people: List<PersonOption> = emptyList()
    private var entry: CostEntry? = null
    private var amountsUnsupported = false
    private var advanced = false
    private var householdCurrency = ""
    private var rates: Map<String, String> = emptyMap()

    /** Names this draft: the same save sent again returns the entry the first one booked. */
    private var key: String = quick?.key ?: newIdempotencyKey()
    private val bank = quick?.bank ?: BankMatching(app)
    private var matchJob: Job? = null
    internal var matchDelayMs: Long = MATCH_DEBOUNCE_MS
    private var today = ""

    /** The receipt of a new entry. After each step of it the form takes over what it says with [withReceipt]. */
    val receipt: CostReceipt = quick?.receipt ?: CostReceipt(app)

    init {
        receipt.onChange = { update { it.copy(receipt = receipt.view()) } }
        load()
    }

    /** Looks up the bank transactions that fit the form, a moment after the last change of amount, currency or date. */
    fun matchesFor(form: CostForm) {
        val ask = bank.ask(matchQueryOf(parseAmountText(form.amount, form.currency, form.refund).minor, form.currency, form.date))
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

    /** The form with what was read from the receipt, in the fields nobody typed in. */
    fun withReceipt(form: CostForm): CostForm = receipt.fill(form, today, ::withCurrency)

    private fun matchOf(form: CostForm): MatchQuery? =
        matchQueryOf(parseAmountText(form.amount, form.currency, form.refund).minor, form.currency, form.date)

    fun retry() {
        load()
    }

    /**
     * The form after another book was picked: a new entry takes the book's default split unless the person chose one, and the
     * people are the new book's. Whoever the new book does not have is taken out of the payers and the split, and the state's
     * [CostEditState.bookNote] says so.
     */
    fun withBook(
        form: CostForm,
        bookId: String,
    ): CostForm {
        val book = books.firstOrNull { it.id == bookId } ?: return form
        val mode = if (id == null && !form.splitTouched) book.defaultSplitMode else form.splitMode
        val splitMode = if (isGroupBook(book) && mode == "ownership") "equal" else mode
        val keep = if (entry?.bookId == book.id) peopleOfEntry(entry) else emptySet()
        val next = peopleOfBook(book, members, keep)
        val moved = form.copy(bookId = book.id, splitMode = splitMode)
        val notes = mutableListOf<String>()
        if (splitMode != mode) notes += tr("m_book_split_equal")
        val result =
            if (next.map { it.id } == people.map { it.id }) {
                moved
            } else {
                reconciled(moved, people, next, notes)
            }
        people = next
        update {
            it.copy(
                people = next,
                splitModes = splitModesFor(book),
                bookNote = notes.takeIf { n -> n.isNotEmpty() }?.joinToString(" "),
            )
        }
        return result
    }

    /** The form for the people of the new book: those who are not in it are taken out and named in [notes]. */
    private fun reconciled(
        form: CostForm,
        before: List<PersonOption>,
        next: List<PersonOption>,
        notes: MutableList<String>,
    ): CostForm {
        val nextIds = next.map { it.id }
        val known = nextIds.toSet()
        val lost = linkedSetOf<String>()

        fun nameOf(personId: String) = before.firstOrNull { it.id == personId }?.label ?: tr("cost_person_unknown")

        var paidBy = form.paidByUserId
        if (!form.severalPayers && paidBy.isNotEmpty() && paidBy !in known) {
            lost += nameOf(paidBy)
            paidBy = ""
        }
        val payerAmounts =
            if (form.severalPayers) {
                form.payerAmounts.filter { (personId, text) ->
                    (personId in known).also { present -> if (!present && text.isNotBlank()) lost += nameOf(personId) }
                }
            } else {
                emptyMap()
            }
        val everybodyBefore = before.filter { !it.archived }.map { it.id }.toSet()
        val participants =
            when {
                form.splitMode != "equal" -> next.filter { !it.archived }.map { it.id }
                everybodyBefore.isNotEmpty() && form.participants.toSet().containsAll(everybodyBefore) ->
                    next.filter { !it.archived }.map { it.id }
                else ->
                    form.participants.filter { personId ->
                        (personId in known).also { present -> if (!present) lost += nameOf(personId) }
                    }
            }
        var customLost = false
        if (form.splitMode == "custom") {
            val typed = form.shares + form.shareAmounts + form.shareParts
            val gone = typed.filter { (personId, text) -> personId !in known && text.isNotBlank() }.keys
            if (gone.isNotEmpty()) {
                customLost = true
                gone.forEach { lost += nameOf(it) }
            }
        }
        if (customLost) notes += tr("m_book_split_reset")
        if (lost.isNotEmpty()) notes.add(0, tr("m_book_people_dropped", "names" to lost.joinToString(", ")))
        val keepCustom = form.splitMode == "custom" && !customLost
        return form.copy(
            paidByUserId = paidBy,
            payerAmounts = payerAmounts,
            participants = participants,
            shares = if (keepCustom) form.shares.filterKeys { it in known } else equalShareInputs(nextIds),
            shareAmounts = if (keepCustom) form.shareAmounts.filterKeys { it in known } else emptyMap(),
            shareParts = if (keepCustom) form.shareParts.filterKeys { it in known } else emptyMap(),
            sharesTypedIn = if (keepCustom) form.sharesTypedIn else "",
        )
    }

    private fun splitModesFor(book: CostBook?): List<CostOption> =
        COST_SPLIT_MODES.filter { !(isGroupBook(book) && it == "ownership") }.map { CostOption(it, costSplitLabel(it)) }

    fun withCategory(
        form: CostForm,
        category: String,
    ): CostForm =
        form.copy(
            category = category,
            countsAsExpense = if (form.countsTouched) form.countsAsExpense else countsAsExpenseByDefault(category),
        )

    fun withCounts(
        form: CostForm,
        counts: Boolean,
    ): CostForm = form.copy(countsAsExpense = counts, countsTouched = true)

    fun withSplitMode(
        form: CostForm,
        mode: String,
    ): CostForm = form.copy(splitMode = mode, splitTouched = true)

    /** The currency as typed; a conversion starts again for it, with the rate the household used last for it. */
    fun withCurrency(
        form: CostForm,
        text: String,
    ): CostForm {
        val currency = cleanCurrency(text)
        val changed = form.copy(currency = currency)
        if (!advanced || currency == form.currency) return changed
        return changed.withConversion(conversionFor(currency))
    }

    fun withRate(
        form: CostForm,
        text: String,
    ): CostForm = form.withConversion(form.conversion().withRate(text))

    fun withConvertedAmount(
        form: CostForm,
        text: String,
    ): CostForm = form.withConversion(form.conversion().withConverted(text))

    fun clearConversion(form: CostForm): CostForm = form.withConversion(form.conversion().cleared())

    private fun CostForm.conversion() = ConversionInputs(exchangeRate, convertedAmount, conversionTypedIn)

    private fun CostForm.withConversion(inputs: ConversionInputs) =
        copy(
            exchangeRate = inputs.rate,
            convertedAmount = inputs.converted,
            conversionTypedIn = inputs.typedIn,
        )

    private fun conversionFor(currency: String): ConversionInputs {
        val saved = entry
        if (saved != null && currency == saved.currency) return conversionOf(saved)
        if (!isCurrencyCode(currency) || currency == householdCurrency) return ConversionInputs()
        return ConversionInputs().prefilled(rates[currency])
    }

    /** The conversion an entry carries: shown by its rate, which is what a change of the amount converts at again. */
    private fun conversionOf(saved: CostEntry): ConversionInputs {
        val rate = saved.exchangeRate
        return if (rate != null && saved.convertedCurrency == householdCurrency && isExchangeRate(rate)) {
            ConversionInputs(rate = rate, typedIn = CONVERT_BY_RATE)
        } else {
            ConversionInputs()
        }
    }

    fun toggleParticipant(
        form: CostForm,
        userId: String,
    ): CostForm = form.copy(participants = if (userId in form.participants) form.participants - userId else form.participants + userId)

    fun withShare(
        form: CostForm,
        userId: String,
        text: String,
    ): CostForm = form.withSplit(splitOf(form).withInput(userId, text, amountOf(form), people, form.currency))

    fun withSplitBy(
        form: CostForm,
        splitBy: String,
    ): CostForm = form.withSplit(splitOf(form).switchedTo(splitBy, amountOf(form), people, form.currency))

    /** The custom shares divided evenly among everybody. */
    fun equalizeShares(form: CostForm): CostForm = form.withSplit(splitOf(form).spread(amountOf(form), people, form.currency))

    fun takeRest(
        form: CostForm,
        userId: String,
    ): CostForm = form.withSplit(splitOf(form).withRest(userId, amountOf(form), people, form.currency))

    /** Switches between one person who paid it all and several who paid an amount each. */
    fun withSeveralPayers(
        form: CostForm,
        several: Boolean,
    ): CostForm {
        if (several == form.severalPayers) return form
        if (several) {
            val paid = form.paidByUserId
            val magnitude = amountOf(form)?.let { abs(it) }
            val amounts =
                if (paid.isNotEmpty() && magnitude != null && magnitude > 0) {
                    mapOf(paid to Money.toInput(magnitude, form.currency))
                } else {
                    emptyMap()
                }
            return form.copy(severalPayers = true, payerAmounts = amounts)
        }
        val items = checkPayerAmounts(form.payerAmounts, people, amountOf(form), form.currency).items
        return form.copy(severalPayers = false, paidByUserId = mainPayer(items) ?: form.paidByUserId, payerAmounts = emptyMap())
    }

    fun withPayerAmount(
        form: CostForm,
        userId: String,
        text: String,
    ): CostForm = form.copy(payerAmounts = form.payerAmounts + (userId to text))

    /** Takes what is still open of the amount as what [userId] paid. */
    fun takePayerRest(
        form: CostForm,
        userId: String,
    ): CostForm = form.copy(payerAmounts = payerRestTaken(form.payerAmounts, userId, people, amountOf(form), form.currency))

    private fun splitOf(form: CostForm) =
        CustomSplitInputs(form.customSplitBy, form.shares, form.shareAmounts, form.sharesTypedIn, form.shareParts)

    private fun CostForm.withSplit(split: CustomSplitInputs): CostForm =
        copy(
            customSplitBy = split.splitBy,
            shares = split.percents,
            shareAmounts = split.amounts,
            sharesTypedIn = split.typedIn,
            shareParts = split.parts,
        )

    private fun amountOf(form: CostForm): Long? = parseAmountText(form.amount, form.currency, form.refund).minor

    private fun usesAmounts(form: CostForm): Boolean =
        form.splitMode == "custom" && (form.customSplitBy == SPLIT_BY_AMOUNT || form.customSplitBy == SPLIT_BY_PARTS)

    private fun shareAmountItems(form: CostForm): List<ShareAmount> = splitOf(form).amountItems(amountOf(form), people, form.currency)

    fun toggleTag(
        form: CostForm,
        tagId: String,
    ): CostForm {
        if (tagId in form.tagIds) return form.copy(tagIds = form.tagIds - tagId)
        return if (form.tagIds.size >= MAX_TAGS) form else form.copy(tagIds = form.tagIds + tagId)
    }

    fun view(form: CostForm): CostFormView {
        val book = books.firstOrNull { it.id == form.bookId }
        val amount = parseAmountText(form.amount, form.currency, form.refund)
        val custom = form.splitMode == "custom"
        val byAmount = usesAmounts(form)
        val shares =
            when (form.splitMode) {
                "ownership" -> sharesFor("ownership", people)
                "equal" -> sharesFor("equal", people.filter { it.id in form.participants })
                "custom" -> if (byAmount) emptyList() else checkCustomShares(form.shares, people).items
                else -> emptyList()
            }
        val minor = amount.minor
        val readable = if (byAmount && minor != null) readableAmountItems(form, minor) else null
        val preview =
            when {
                !byAmount -> amountPreview(minor, shares, form.currency)
                readable != null && minor != null -> amountSplitPreview(readable, minor, form.currency, people)
                else -> emptyList()
            }
        val everybody = people.filter { !it.archived }.map { it.id }.toSet()
        val more =
            PaymentMore(
                household = householdCurrency,
                defaultPayer = defaultPayerId(),
                people = people,
                bookMode = book?.defaultSplitMode ?: "ownership",
                taxApplies = book?.taxRelevant ?: true,
            )
        return CostFormView(
            taxClassApplies = book?.taxRelevant ?: true,
            showParticipants = form.splitMode == "equal",
            splitHint =
                when {
                    form.splitMode == "equal" && form.participants.toSet() == everybody -> tr("cost_split_equal_everyone_hint")
                    byAmount && form.customSplitBy == SPLIT_BY_PARTS -> tr("m_split_custom_parts_hint")
                    byAmount -> tr("cost_split_custom_amount_hint")
                    else -> costSplitHint(form.splitMode)
                },
            preview = preview,
            customSplit = if (custom) customSplitView(splitOf(form), people, minor, form.currency, amountsUnsupported) else null,
            countsHint = tr("cost_counts_as_expense_hint"),
            payers =
                if (advanced) payersView(form.severalPayers, form.payerAmounts, people, minor, form.currency) else null,
            conversion =
                if (advanced) {
                    conversionView(
                        form.conversion(),
                        minor,
                        form.currency,
                        householdCurrency,
                        current.fieldErrors,
                        savedConverted(form, minor),
                    )
                } else {
                    null
                },
            moreFilled = costMoreFilled(form, more),
            moreSummary = costMoreSummary(form, more),
            moreInvalid = anyErrorIn(current.fieldErrors, COST_MORE_FIELDS),
        )
    }

    /** Who a new entry says paid: the person using the app, nobody when that person is not a member. */
    private fun defaultPayerId(): String {
        val me = app.session.user?.id
        return if (me != null && members.any { it.id == me }) me else ""
    }

    /** What the typed parts or amounts come to, or null while they cannot be read (the status line says why). */
    private fun readableAmountItems(
        form: CostForm,
        amountMinor: Long,
    ): List<ShareAmount>? {
        if (form.customSplitBy == SPLIT_BY_PARTS) {
            val checked = checkShareParts(form.shareParts, people, amountMinor)
            return if (checked.error == null) checked.items else null
        }
        val checked =
            checkShareAmounts(splitOf(form).normalized(amountMinor, people, form.currency).amounts, people, amountMinor, form.currency)
        return if (checked.error == null) checked.items else null
    }

    /** The converted amount the entry was booked with, while its rate, amount and currency are what they were. */
    private fun savedConverted(
        form: CostForm,
        amountMinor: Long?,
    ): Long? {
        val saved = entry ?: return null
        val converted = saved.convertedAmountMinor ?: return null
        val unchanged =
            form.conversionTypedIn == CONVERT_BY_RATE &&
                form.exchangeRate == saved.exchangeRate &&
                form.currency == saved.currency &&
                amountMinor != null &&
                abs(amountMinor) == abs(saved.amountMinor)
        return if (unchanged) abs(converted) else null
    }

    private fun amountPreview(
        amountMinor: Long?,
        shares: List<ShareBps>,
        currency: String,
    ): List<ShareLine> =
        amountMinor?.let { minor ->
            amountsFor(minor, shares).map { (userId, part) ->
                val bps = shares.first { it.userId == userId }.shareBps
                ShareLine(
                    userId = userId,
                    name = people.firstOrNull { it.id == userId }?.label ?: tr("cost_person_unknown"),
                    percent = tr("cost_percent", "value" to shareToInput(bps)),
                    amount = Money.format(part, currency),
                )
            }
        } ?: emptyList()

    fun save(form: CostForm) {
        if (current.saving) return
        val errors = check(form).toMutableMap()
        val unsupported = usesAmounts(form) && amountsUnsupported
        if (errors.isNotEmpty() || unsupported) {
            update { it.copy(fieldErrors = errors, error = if (unsupported) UiError(tr("form_check_fields"), "invalid_request") else null) }
            return
        }
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap()) }
        val tie = bank.chosenFor(matchOf(form))
        launch({ e -> failed(e, tie.isNotEmpty(), usesAmounts(form), form) }) {
            val saved = entry
            val savedId =
                when {
                    outboxId != null -> {
                        when (app.outbox.replaceCost(outboxId, createRequest(form, ""))) {
                            Change.Done -> Unit
                            Change.Gone -> {
                                update { it.copy(saving = false, error = UiError(tr("m_outbox_gone"), "not_found")) }
                                return@launch
                            }
                            Change.WriteFailed -> {
                                update { it.copy(saving = false, error = UiError(tr("m_outbox_write_failed"), "outbox_write_failed")) }
                                return@launch
                            }
                        }
                        app.outbox.sendNow()
                        outboxId
                    }
                    id == null || saved == null -> {
                        val request = createRequest(form, tie)
                        // Written to the device first and sent from there (see Outbox.submitCost); the same key makes a repeat book it once.
                        when (val submitted = receipt.submit(request, key)) {
                            is Submitted.Sent -> {
                                key = newIdempotencyKey()
                                submitted.id
                            }
                            Submitted.Queued -> {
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
                            Submitted.NotKept -> {
                                val created = receipt.sendDirectly(request, key)
                                key = newIdempotencyKey()
                                created
                            }
                        }
                    }
                    else -> {
                        val request = updateRequest(form, saved, tie)
                        if (request == null) {
                            saved.id
                        } else {
                            app.api.costs
                                .costsUpdate(saved.id, request)
                                .id
                        }
                    }
                }
            val before = entry
            app.changedAt(
                "costs/${if (before == null) {
                    form.bookId.ifEmpty { "all" }
                } else if (before.bookId == form.bookId) {
                    before.bookId
                } else {
                    "all"
                }}",
                "costs",
            )
            update { it.copy(saving = false, savedId = savedId) }
        }
    }

    private fun failed(
        e: UiError,
        sentTie: Boolean,
        sentAmounts: Boolean,
        form: CostForm,
    ) {
        if (sentAmounts && refusedAsUnknown(e, "shareAmounts")) {
            amountsUnsupported = true
            update { it.copy(saving = false, error = UiError(tr("form_check_fields"), e.code), fieldErrors = e.fields) }
            return
        }
        if (e.code == "conflict" && e.detailCode == "idempotency_key_reused") {
            key = newIdempotencyKey()
            update { it.copy(saving = false, error = UiError(tr("quick_error_key_used"), e.code)) }
            return
        }
        val refused = tieFailure(e, sentTie)
        if (refused == null) {
            update { it.copy(saving = false, error = if (e.fields.isEmpty()) e else null, fieldErrors = e.fields) }
            return
        }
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
    }

    private fun check(form: CostForm): Map<String, String> {
        val errors = mutableMapOf<String, String>()
        if (form.title.isBlank()) {
            errors["title"] = tr("m_field_required")
        } else if (form.title.trim().length > COST_TITLE_MAX) {
            errors["title"] = tr("field_too_long", "max" to COST_TITLE_MAX)
        }
        if (!isCurrencyCode(form.currency)) {
            errors["currency"] = tr("cost_currency_invalid")
        } else {
            parseAmountText(form.amount, form.currency, form.refund).error?.let { errors["amountMinor"] = it }
        }
        if (form.date.isEmpty()) {
            errors["date"] = tr("m_field_required")
        } else if (!Dates.isValid(form.date)) {
            errors["date"] =
                tr("field_invalid_date")
        }
        if (form.category.isEmpty()) errors["category"] = tr("quick_category_required")
        if (form.payee.trim().length > COST_PAYEE_MAX) errors["payee"] = tr("field_too_long", "max" to COST_PAYEE_MAX)
        if (form.notes.trim().length > COST_NOTES_MAX) errors["notes"] = tr("field_too_long", "max" to COST_NOTES_MAX)
        if (form.splitMode == "custom") customSplitError(splitOf(form), people, amountOf(form), form.currency)?.let { errors += it }
        if (form.splitMode == "equal" && chosenParticipants(form.participants, people).isEmpty()) {
            errors["participantIds"] = tr("cost_for_whom_none")
        }
        if (advanced && form.severalPayers) {
            checkPayerAmounts(form.payerAmounts, people, amountOf(form), form.currency).error?.let { errors["payers"] = it }
        }
        if (advanced) {
            conversionError(form.conversion(), amountOf(form), form.currency, householdCurrency)?.let { errors += it }
        }
        return errors
    }

    private fun percentItems(form: CostForm): List<ShareBps> = checkCustomShares(form.shares, people).items

    private fun taxClassApplies(form: CostForm): Boolean = books.firstOrNull { it.id == form.bookId }?.taxRelevant ?: true

    private fun outside(personId: String): Boolean = people.firstOrNull { it.id == personId }?.outside == true

    private fun shareItems(items: List<ShareBps>) =
        items.map {
            CostsCreateRequestSharesItem(
                userId = if (outside(it.userId)) null else it.userId,
                shareBps = it.shareBps,
                participantId = if (outside(it.userId)) it.userId else null,
            )
        }

    private fun amountItemsOf(items: List<ShareAmount>) =
        items.map {
            CostsCreateRequestShareAmountsItem(
                userId = if (outside(it.userId)) null else it.userId,
                amountMinor = it.amountMinor,
                participantId = if (outside(it.userId)) it.userId else null,
            )
        }

    private fun createRequest(
        form: CostForm,
        tie: String,
    ): CostsCreateRequest {
        val amount = requireNotNull(parseAmountText(form.amount, form.currency, form.refund).minor)
        val byAmount = usesAmounts(form)
        val byPercent = form.splitMode == "custom" && !byAmount
        val several = advanced && form.severalPayers
        val payer = form.paidByUserId.ifEmpty { null }
        val narrowed = if (form.splitMode == "equal") narrowedParticipants(form.participants, people) else null
        val conversion = if (advanced) form.conversion().request(amount, form.currency, householdCurrency) else ConversionRequest()
        return CostsCreateRequest(
            bookId = form.bookId.ifEmpty { null },
            date = form.date,
            title = form.title.trim(),
            amountMinor = amount,
            currency = form.currency,
            category = form.category,
            assetId = form.assetId.ifEmpty { null },
            payee = form.payee.trim().ifEmpty { null },
            notes = form.notes.trim().ifEmpty { null },
            paidByUserId = if (several || payer == null || outside(payer)) null else payer,
            paidByParticipantId = if (several || payer == null || !outside(payer)) null else payer,
            splitMode = form.splitMode,
            shares = if (byPercent) shareItems(percentItems(form)) else null,
            shareAmounts = if (byAmount) amountItemsOf(shareAmountItems(form)) else null,
            participantIds = narrowed?.filter { !outside(it) }?.ifEmpty { null },
            outsideParticipantIds = narrowed?.filter { outside(it) }?.ifEmpty { null },
            payers = if (several) amountItemsOf(checkPayerAmounts(form.payerAmounts, people, amount, form.currency).items) else null,
            exchangeRate = conversion.exchangeRate,
            convertedAmountMinor = conversion.convertedAmountMinor,
            countsAsExpense = form.countsAsExpense,
            deductible = if (taxClassApplies(form)) form.deductible else "unknown",
            tagIds = form.tagIds.takeIf { it.isNotEmpty() },
            financeSuggestionId = tie.ifEmpty { null },
            idempotencyKey = key,
        )
    }

    /** The request that changes [saved] into the form, with only what differs; null when nothing changed. */
    private fun updateRequest(
        form: CostForm,
        saved: CostEntry,
        tie: String,
    ): CostsUpdateRequest? {
        val amount = requireNotNull(parseAmountText(form.amount, form.currency, form.refund).minor)
        val owned = saved.fuelLogId != null
        val title = form.title.trim()
        val payee = form.payee.trim().ifEmpty { null }
        val notes = form.notes.trim().ifEmpty { null }
        val split = splitChange(form, saved, amount)
        val payer = payerChange(form, saved, amount)
        val conversion = conversionChange(form, saved, amount)
        val tagsChanged = form.tagIds.toSet() != saved.tags.map { it.id }.toSet()
        val request =
            CostsUpdateRequest(
                bookId = form.bookId.takeIf { it.isNotEmpty() && it != saved.bookId },
                date = form.date.takeIf { !owned && it != saved.date },
                title = title.takeIf { it != saved.title },
                amountMinor = amount.takeIf { !owned && it != saved.amountMinor },
                currency = form.currency.takeIf { !owned && it != saved.currency },
                category = form.category.takeIf { it != saved.category },
                assetId =
                    if (!owned &&
                        (form.assetId.ifEmpty { null }) != saved.assetId
                    ) {
                        Patch.of(form.assetId.ifEmpty { null })
                    } else {
                        Patch.Keep
                    },
                payee = if (payee != saved.payee) Patch.of(payee) else Patch.Keep,
                notes = if (notes != saved.notes) Patch.of(notes) else Patch.Keep,
                paidByUserId = payer.paidByUserId,
                paidByParticipantId = payer.paidByParticipantId,
                payers = payer.payers?.let { amountItemsOfUpdate(it) },
                splitMode = split.mode,
                shares =
                    split.shares?.map {
                        CostsUpdateRequestSharesItem(
                            personUser(it.userId),
                            it.shareBps,
                            personParticipant(it.userId),
                        )
                    },
                shareAmounts = split.shareAmounts?.let { amountItemsOfUpdate(it) },
                participantIds = split.participants?.filter { !outside(it) }?.ifEmpty { null },
                outsideParticipantIds = split.participants?.filter { outside(it) }?.ifEmpty { null },
                exchangeRate = conversion.exchangeRate,
                convertedAmountMinor = conversion.convertedAmountMinor,
                countsAsExpense = form.countsAsExpense.takeIf { it != saved.countsAsExpense || form.category != saved.category },
                deductible = form.deductible.takeIf { it != saved.deductible && taxClassApplies(form) },
                tagIds = form.tagIds.takeIf { tagsChanged },
                financeSuggestionId = tie.ifEmpty { null },
            )
        return request.takeIf { it != CostsUpdateRequest() }
    }

    private fun personUser(personId: String): String? = if (outside(personId)) null else personId

    private fun personParticipant(personId: String): String? = if (outside(personId)) personId else null

    private fun amountItemsOfUpdate(items: List<ShareAmount>) =
        items.map { CostsUpdateRequestShareAmountsItem(personUser(it.userId), it.amountMinor, personParticipant(it.userId)) }

    private class SplitChange(
        val mode: String? = null,
        val shares: List<ShareBps>? = null,
        val shareAmounts: List<ShareAmount>? = null,
        /** Person ids, members and people outside the household. */
        val participants: List<String>? = null,
    )

    /**
     * The part of an update that changes the split. Sending the split again would divide the amount by today's
     * ownership shares, so it goes only when the person changed the mode, the custom shares or the people of an equal split.
     * A split by amount (or by parts, which is sent as amounts) goes again whenever the size of [amountMinor] changed too:
     * without new parts the server would drop the exact ones and split the new amount by the frozen percentages.
     */
    private fun splitChange(
        form: CostForm,
        saved: CostEntry,
        amountMinor: Long,
    ): SplitChange {
        val narrowed = if (form.splitMode == "equal") narrowedParticipants(form.participants, people) else null
        val byAmount = usesAmounts(form)
        if (form.splitMode != saved.splitMode) {
            return SplitChange(
                mode = form.splitMode,
                shares = if (form.splitMode == "custom" && !byAmount) percentItems(form) else null,
                shareAmounts = if (byAmount) shareAmountItems(form) else null,
                participants = narrowed,
            )
        }
        val savedByAmount = saved.customSplitBy == SPLIT_BY_AMOUNT
        val bearers = bearersOf(saved)
        if (byAmount) {
            val items = shareAmountItems(form)
            val stored = bearers.associate { it.personId to abs(it.amountMinor) }
            val changed =
                !savedByAmount ||
                    abs(amountMinor) != abs(saved.amountMinor) ||
                    items.associate { it.userId to it.amountMinor } != stored
            return if (changed) SplitChange(shareAmounts = items) else SplitChange()
        }
        if (form.splitMode == "custom") {
            val items = percentItems(form)
            val stored = bearers.associate { it.personId to it.shareBps }
            val changed = savedByAmount || items.associate { it.userId to it.shareBps } != stored
            return if (changed) SplitChange(shares = items) else SplitChange()
        }
        if (form.splitMode == "equal" && chosenParticipants(form.participants, people).toSet() != participantsOf(saved).toSet()) {
            return SplitChange(mode = "equal", participants = narrowed)
        }
        return SplitChange()
    }

    private fun participantsOf(saved: CostEntry): List<String> {
        val active = people.filter { !it.archived }.map { it.id }
        if (saved.splitMode != "equal") return active
        val bearing = bearersOf(saved).map { it.personId }.toSet()
        if (bearing.isEmpty()) return active
        return people.map { it.id }.filter { it in bearing }
    }

    private class PayerChange(
        val paidByUserId: Patch<String> = Patch.Keep,
        val paidByParticipantId: String? = null,
        val payers: List<ShareAmount>? = null,
    )

    /**
     * The part of an update that changes who paid. Several payers go as `payers` when the person changed them (the amounts
     * add up to the amount as it stands, so a changed size of the amount shows here too); one payer goes as the person, and
     * only when it is another than the one the entry has. A person who is sent back to a single payer from several gets
     * `payers` with one row: the server reads `paidByUserId` of the person it names as "no change" while an entry has several.
     */
    private fun payerChange(
        form: CostForm,
        saved: CostEntry,
        amountMinor: Long,
    ): PayerChange {
        val savedParties = payersOf(saved)
        if (advanced && form.severalPayers) {
            val items = checkPayerAmounts(form.payerAmounts, people, amountMinor, form.currency).items
            val stored = payerAmountsOf(saved)
            return if (items.associate { it.userId to it.amountMinor } != stored) PayerChange(payers = items) else PayerChange()
        }
        val payer = form.paidByUserId.ifEmpty { null }
        if (savedParties.size > 1) {
            return if (payer == null) {
                PayerChange(paidByUserId = Patch.of(null))
            } else {
                PayerChange(payers = listOf(ShareAmount(payer, abs(amountMinor))))
            }
        }
        if (payer == savedParties.singleOrNull()?.personId) return PayerChange()
        return when {
            payer == null -> PayerChange(paidByUserId = Patch.of(null))
            outside(payer) -> PayerChange(paidByParticipantId = payer)
            else -> PayerChange(paidByUserId = Patch.of(payer))
        }
    }

    private fun conversionChange(
        form: CostForm,
        saved: CostEntry,
        amountMinor: Long,
    ): ConversionPatch {
        if (!advanced) return ConversionPatch()
        val wanted = form.conversion().request(amountMinor, form.currency, householdCurrency)
        val before =
            SavedConversion(saved.currency, saved.amountMinor, saved.exchangeRate, saved.convertedAmountMinor, saved.convertedCurrency)
        return conversionPatch(wanted, form.currency, amountMinor, before, householdCurrency)
    }

    private fun load() {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val household = app.household.get()
            val reads = app.reads()
            val pending = outboxId?.let { pendingRequest(it) }
            val loaded =
                coroutineScope {
                    val bookList = async { reads.read(CostKeys.BOOKS) { fetchAllBooks(app) } }
                    val tagList = async { reads.read(CostKeys.TAGS) { app.api.costs.costTagsList() } }
                    val assetList = async { reads.read(InventoryKeys.ASSETS) { fetchAllAssets(app) } }
                    val existing = id?.let { wanted -> async { app.api.costs.costsGet(wanted) } }
                    val connected = async { if (pending == null) bank.connected() else false }
                    val rateList = async { if (knowsBookPeople(bookList.await())) fetchRates(app, reads) else null }
                    Loaded(
                        bookList.await(),
                        tagList.await().items,
                        assetList.await(),
                        existing?.await(),
                        connected.await(),
                        rateList.await(),
                    )
                }
            books = loaded.books
            members = household.members
            householdCurrency = household.currency
            advanced = knowsBookPeople(books)
            rates = ratesOf(loaded.rates, household.currency)
            entry = loaded.entry
            bank.eligible = loaded.financeConnected && loaded.entry?.fuelLogId == null && loaded.entry?.financeLinked != true
            amountsUnsupported = amountsUnsupported || loaded.entry?.let { it.splitMode == "custom" && it.customSplitBy == null } == true
            val saved = loaded.entry
            val bookId =
                when {
                    pending != null -> (books.firstOrNull { it.id == pending.bookId } ?: defaultBook(books))?.id
                    saved != null -> saved.bookId
                    else -> (openBooks(books).firstOrNull { it.id == requestedBook } ?: defaultBook(books))?.id
                }
            val book = books.firstOrNull { it.id == bookId }
            people = peopleOfBook(book, members, peopleOfEntry(saved) + peopleOfPending(pending))
            val userIds = people.map { it.id }
            val form =
                when {
                    pending != null -> formOfPending(pending, household.currency, Dates.today(household.timezone), userIds)
                    saved == null -> {
                        val start = newForm(household.currency, Dates.today(household.timezone), userIds)
                        if (quick == null) start else formOfQuick(quick.form, start)
                    }
                    else -> formOf(saved, userIds)
                }
            today = Dates.today(household.timezone)
            if (saved == null && pending == null) receipt.enable()
            val currentBook = saved?.bookId
            val choices = books.filter { it.archivedAt == null || it.id == currentBook || it.id == form.bookId }
            update {
                it.copy(
                    loading = false,
                    initial = if (quick == null) form else withReceipt(form),
                    books = choices.map(::bookOptionOf),
                    people = people,
                    assets = loaded.assets.map { a -> CostOption(a.id, if (a.roomName != null) "${a.name} (${a.roomName})" else a.name) },
                    tags = loaded.tags.map { t -> TagOption(t.id, t.name, t.color) },
                    categories = costCategoryOptions(),
                    splitModes = splitModesFor(book),
                    advanced = advanced,
                    householdCurrency = household.currency,
                    deductibles = COST_DEDUCTIBLES.map { d -> CostOption(d, costDeductibleLabel(d)) },
                    fuelOwned = saved?.fuelLogId != null,
                    fuelNote = if (saved?.fuelLogId != null) tr("cost_fuel_owned_note") else null,
                    offlineText = if (id == null) reads.hint() else null,
                )
            }
        }
    }

    /** The request of the entry that waits in the outbox; fails like a missing entry when it is gone (sent or discarded meanwhile). */
    private suspend fun pendingRequest(outboxId: String): CostsCreateRequest {
        app.outbox.ensureLoaded()
        val body =
            app.outbox
                .itemOf(outboxId)
                ?.takeIf { it.kind == KIND_COST }
                ?.request
        if (body == null) throw ApiException(404, "not_found", "The entry is not waiting any more")
        return ApiHttp.JSON.decodeFromJsonElement(CostsCreateRequest.serializer(), body)
    }

    /** The people a waiting entry names, so that an archived person it has is still offered when it is changed. */
    private fun peopleOfPending(request: CostsCreateRequest?): Set<String> =
        request?.let { r ->
            buildSet {
                r.shares?.forEach { addAll(listOfNotNull(it.participantId ?: it.userId)) }
                r.shareAmounts?.forEach { addAll(listOfNotNull(it.participantId ?: it.userId)) }
                r.payers?.forEach { addAll(listOfNotNull(it.participantId ?: it.userId)) }
                addAll(listOfNotNull(r.paidByParticipantId ?: r.paidByUserId))
                addAll(r.participantIds.orEmpty())
                addAll(r.outsideParticipantIds.orEmpty())
            }
        } ?: emptySet()

    /** The form for an entry made without the server: what the request says, the book's way of splitting where it says nothing. */
    private fun formOfPending(
        request: CostsCreateRequest,
        currency: String,
        today: String,
        userIds: List<String>,
    ): CostForm {
        val book = books.firstOrNull { it.id == request.bookId } ?: defaultBook(books)
        val money = request.currency ?: currency
        val splitMode = request.splitMode ?: (book?.defaultSplitMode ?: "ownership")
        val byAmount = request.shareAmounts != null
        val counts = request.countsAsExpense
        val everybody = defaultParticipants()
        val named = request.participantIds != null || request.outsideParticipantIds != null
        val payers = request.payers
        val conversion =
            when {
                request.exchangeRate != null -> ConversionInputs(rate = request.exchangeRate, typedIn = CONVERT_BY_RATE)
                request.convertedAmountMinor != null ->
                    ConversionInputs(
                        converted = Money.toInput(request.convertedAmountMinor, currency),
                        typedIn = CONVERT_BY_AMOUNT,
                    )
                else -> ConversionInputs()
            }
        return newForm(currency, today, userIds)
            .copy(
                bookId = book?.id ?: "",
                title = request.title,
                amount = amountInput(request.amountMinor, money),
                refund = request.amountMinor < 0,
                currency = money,
                date = request.date ?: today,
                category = request.category,
                assetId = request.assetId.orEmpty(),
                payee = request.payee.orEmpty(),
                notes = request.notes.orEmpty(),
                paidByUserId = request.paidByParticipantId ?: request.paidByUserId.orEmpty(),
                splitMode = splitMode,
                splitTouched = request.splitMode != null,
                participants = if (named) request.participantIds.orEmpty() + request.outsideParticipantIds.orEmpty() else everybody,
                shares =
                    request.shares?.let { items ->
                        shareInputsOf(
                            items.mapNotNull { item ->
                                (item.participantId ?: item.userId)?.let { ShareBps(it, item.shareBps) }
                            },
                            userIds,
                        )
                    } ?: equalShareInputs(userIds),
                customSplitBy = if (byAmount) SPLIT_BY_AMOUNT else SPLIT_BY_PERCENT,
                shareAmounts =
                    request.shareAmounts?.let { items ->
                        amountInputsOf(
                            items.mapNotNull { item ->
                                (item.participantId ?: item.userId)?.let { ShareAmount(it, item.amountMinor) }
                            },
                            userIds,
                            money,
                        )
                    } ?: emptyMap(),
                sharesTypedIn =
                    when {
                        splitMode != "custom" -> ""
                        byAmount -> SPLIT_BY_AMOUNT
                        else -> SPLIT_BY_PERCENT
                    },
                countsAsExpense = counts ?: countsAsExpenseByDefault(request.category),
                countsTouched = counts != null && counts != countsAsExpenseByDefault(request.category),
                deductible = request.deductible ?: "unknown",
                tagIds = request.tagIds.orEmpty(),
                severalPayers = payers != null,
                payerAmounts =
                    payers
                        ?.mapNotNull { item ->
                            (item.participantId ?: item.userId)?.let { it to Money.toInput(item.amountMinor, money) }
                        }?.toMap()
                        ?: emptyMap(),
            ).withConversion(conversion)
    }

    private class Loaded(
        val books: List<CostBook>,
        val tags: List<CostTag>,
        val assets: List<Asset>,
        val entry: CostEntry?,
        val financeConnected: Boolean,
        val rates: ExchangeRates?,
    )

    /** Everybody of the book who takes part in a new entry: the people who are not archived. */
    private fun defaultParticipants(): List<String> = people.filter { !it.archived }.map { it.id }

    private fun newForm(
        currency: String,
        today: String,
        userIds: List<String>,
    ): CostForm {
        val wanted = openBooks(books).firstOrNull { it.id == requestedBook }
        val book = wanted ?: defaultBook(books)
        val me = app.session.user?.id
        return CostForm(
            bookId = book?.id ?: "",
            currency = currency,
            date = today,
            assetId = requestedAsset ?: "",
            paidByUserId = if (me != null && me in userIds) me else "",
            splitMode = book?.defaultSplitMode ?: "ownership",
            participants = defaultParticipants(),
            shares = equalShareInputs(userIds),
        )
    }

    /**
     * [start] (a new entry in the same book) with everything typed in the quick entry. The chips as the book has them stay the
     * book's own split; nobody ticked stays an open question, which this form refuses to save. An empty title becomes the payee, as
     * the quick entry would have named it; the category's name is not taken over.
     */
    private fun formOfQuick(
        typed: QuickForm,
        start: CostForm,
    ): CostForm {
        val userIds = people.map { it.id }
        val form =
            start.copy(
                title = typed.title.trim().ifEmpty { typed.payee.trim() },
                amount = typed.amount,
                date = typed.date,
                category = typed.category,
                countsAsExpense = countsAsExpenseByDefault(typed.category),
                payee = typed.payee,
                paidByUserId = typed.paidByUserId,
            )
        if (typed.splitCustom) {
            return form.copy(
                splitMode = "custom",
                splitTouched = true,
                shares = typed.shares,
                customSplitBy = typed.customSplitBy,
                shareAmounts = typed.shareAmounts,
                sharesTypedIn = typed.sharesTypedIn,
            )
        }
        val split = quickSplit(books.firstOrNull { it.id == start.bookId }, typed.participants, userIds, typed.notShared)
        return when (split.kind) {
            "book_default" -> form
            "none" -> form.copy(splitMode = "none", splitTouched = true)
            "unchosen" -> form.copy(splitMode = "equal", splitTouched = true, participants = emptyList())
            else -> form.copy(splitMode = "equal", splitTouched = true, participants = split.participantIds ?: userIds)
        }
    }

    private fun formOf(
        saved: CostEntry,
        userIds: List<String>,
    ): CostForm {
        val bearers = bearersOf(saved)
        val payers = payersOf(saved)
        val several = payers.size > 1
        return CostForm(
            bookId = saved.bookId,
            title = saved.title,
            amount = amountInput(saved.amountMinor, saved.currency),
            refund = saved.amountMinor < 0,
            currency = saved.currency,
            date = saved.date,
            category = saved.category,
            assetId = saved.assetId ?: "",
            payee = saved.payee ?: "",
            notes = saved.notes ?: "",
            paidByUserId = if (several) "" else payers.singleOrNull()?.personId.orEmpty(),
            splitMode = saved.splitMode,
            splitTouched = true,
            participants = participantsOf(saved),
            shares =
                if (bearers.isNotEmpty()) {
                    shareInputsOf(bearers.map { ShareBps(it.personId, it.shareBps) }, userIds)
                } else {
                    equalShareInputs(userIds)
                },
            customSplitBy = if (byAmountSaved(saved)) SPLIT_BY_AMOUNT else SPLIT_BY_PERCENT,
            shareAmounts =
                if (byAmountSaved(saved)) {
                    amountInputsOf(bearers.map { ShareAmount(it.personId, abs(it.amountMinor)) }, userIds, saved.currency)
                } else {
                    emptyMap()
                },
            sharesTypedIn =
                when {
                    saved.splitMode != "custom" -> ""
                    byAmountSaved(saved) -> SPLIT_BY_AMOUNT
                    else -> SPLIT_BY_PERCENT
                },
            countsAsExpense = saved.countsAsExpense,
            countsTouched = saved.countsAsExpense != countsAsExpenseByDefault(saved.category),
            deductible = saved.deductible,
            tagIds = saved.tags.map { it.id },
            severalPayers = several,
            payerAmounts = if (several) payerInputsOf(payers, saved.currency) else emptyMap(),
        ).withConversion(conversionOf(saved))
    }

    private fun byAmountSaved(saved: CostEntry): Boolean = saved.splitMode == "custom" && saved.customSplitBy == SPLIT_BY_AMOUNT

    companion object {
        const val MAX_TAGS = 10
    }
}
