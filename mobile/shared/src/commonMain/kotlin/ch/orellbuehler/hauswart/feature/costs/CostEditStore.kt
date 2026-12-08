package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.CostTag
import ch.orellbuehler.hauswart.api.generated.CostTagsListResponse
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequestShareAmountsItem
import ch.orellbuehler.hauswart.api.generated.CostsCreateRequestSharesItem
import ch.orellbuehler.hauswart.api.generated.CostsUpdateRequest
import ch.orellbuehler.hauswart.api.generated.CostsUpdateRequestShareAmountsItem
import ch.orellbuehler.hauswart.api.generated.CostsUpdateRequestSharesItem
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.costsplit.CustomSplitInputs
import ch.orellbuehler.hauswart.feature.costsplit.CustomSplitView
import ch.orellbuehler.hauswart.feature.costsplit.SPLIT_BY_AMOUNT
import ch.orellbuehler.hauswart.feature.costsplit.SPLIT_BY_PERCENT
import ch.orellbuehler.hauswart.feature.costsplit.ShareAmount
import ch.orellbuehler.hauswart.feature.costsplit.amountInputsOf
import ch.orellbuehler.hauswart.feature.costsplit.amountSplitPreview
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
import ch.orellbuehler.hauswart.offline.KIND_COST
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
    val category: String = "other",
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
)

data class CostEditState(
    val isNew: Boolean,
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
) {
    val splitError: String? get() = fieldErrors["shareAmounts"] ?: fieldErrors["shares"]
}

/**
 * Books an entry in the full form ([id] null) or edits one. With [outboxId] it changes an entry that was made without the
 * server and has not been sent yet (see `Outbox`): saving puts the form in its place and sends it again.
 */
class CostEditStore(
    private val app: HauswartApp,
    private val id: String?,
    private val requestedBook: String?,
    private val requestedAsset: String?,
    private val outboxId: String?,
) : Store<CostEditState>(CostEditState(isNew = id == null, loading = true)) {
    constructor(
        app: HauswartApp,
        id: String?,
        requestedBook: String?,
        requestedAsset: String?,
    ) : this(app, id, requestedBook, requestedAsset, null)

    private var books: List<CostBook> = emptyList()
    private var people: List<PersonOption> = emptyList()
    private var entry: CostEntry? = null
    private var amountsUnsupported = false

    /** Names this draft: the same save sent again returns the entry the first one booked. */
    private var key: String = newIdempotencyKey()
    private val bank = BankMatching(app)
    private var matchJob: Job? = null
    internal var matchDelayMs: Long = MATCH_DEBOUNCE_MS

    init {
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

    private fun matchOf(form: CostForm): MatchQuery? =
        matchQueryOf(parseAmountText(form.amount, form.currency, form.refund).minor, form.currency, form.date)

    fun retry() {
        load()
    }

    /** The form after another book was picked: a new entry takes the book's default split unless the person chose one. */
    fun withBook(
        form: CostForm,
        bookId: String,
    ): CostForm {
        val book = books.firstOrNull { it.id == bookId } ?: return form
        val mode = if (id == null && !form.splitTouched) book.defaultSplitMode else form.splitMode
        return form.copy(bookId = book.id, splitMode = mode)
    }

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

    fun withCurrency(
        form: CostForm,
        text: String,
    ): CostForm = form.copy(currency = cleanCurrency(text))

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

    private fun splitOf(form: CostForm) = CustomSplitInputs(form.customSplitBy, form.shares, form.shareAmounts, form.sharesTypedIn)

    private fun CostForm.withSplit(split: CustomSplitInputs): CostForm =
        copy(customSplitBy = split.splitBy, shares = split.percents, shareAmounts = split.amounts, sharesTypedIn = split.typedIn)

    private fun amountOf(form: CostForm): Long? = parseAmountText(form.amount, form.currency, form.refund).minor

    private fun byAmount(form: CostForm): Boolean = form.splitMode == "custom" && form.customSplitBy == SPLIT_BY_AMOUNT

    private fun shareAmountItems(form: CostForm): List<ShareAmount> =
        checkShareAmounts(shownAmounts(form), people, amountOf(form), form.currency).items

    private fun shownAmounts(form: CostForm): Map<String, String> = splitOf(form).normalized(amountOf(form), people, form.currency).amounts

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
        val byAmount = byAmount(form)
        val shares =
            when (form.splitMode) {
                "ownership" -> sharesFor("ownership", people)
                "equal" -> sharesFor("equal", people.filter { it.id in form.participants })
                "custom" -> if (byAmount) emptyList() else checkCustomShares(form.shares, people).items
                else -> emptyList()
            }
        val checkedAmounts = if (byAmount) checkShareAmounts(shownAmounts(form), people, amount.minor, form.currency) else null
        val minor = amount.minor
        val preview =
            when {
                checkedAmounts == null -> amountPreview(minor, shares, form.currency)
                minor != null && checkedAmounts.error == null -> amountSplitPreview(checkedAmounts.items, minor, form.currency, people)
                else -> emptyList()
            }
        return CostFormView(
            taxClassApplies = book?.taxRelevant ?: true,
            showParticipants = form.splitMode == "equal",
            splitHint =
                when {
                    form.splitMode == "equal" && form.participants.size == people.size -> tr("cost_split_equal_everyone_hint")
                    byAmount -> tr("cost_split_custom_amount_hint")
                    else -> costSplitHint(form.splitMode)
                },
            preview = preview,
            customSplit = if (custom) customSplitView(splitOf(form), people, minor, form.currency, amountsUnsupported) else null,
            countsHint = tr("cost_counts_as_expense_hint"),
        )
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
                    name = people.firstOrNull { it.id == userId }?.name ?: tr("cost_person_unknown"),
                    percent = tr("cost_percent", "value" to shareToInput(bps)),
                    amount = Money.format(part, currency),
                )
            }
        } ?: emptyList()

    fun save(form: CostForm) {
        if (current.saving) return
        val errors = check(form).toMutableMap()
        val unsupported = byAmount(form) && amountsUnsupported
        if (errors.isNotEmpty() || unsupported) {
            update { it.copy(fieldErrors = errors, error = if (unsupported) UiError(tr("form_check_fields"), "invalid_request") else null) }
            return
        }
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap()) }
        val tie = bank.chosenFor(matchOf(form))
        launch({ e -> failed(e, tie.isNotEmpty(), byAmount(form), form) }) {
            val saved = entry
            val savedId =
                when {
                    outboxId != null -> {
                        if (!app.outbox.replaceCost(outboxId, createRequest(form, ""))) {
                            update { it.copy(saving = false, error = UiError(tr("m_outbox_gone"), "not_found")) }
                            return@launch
                        }
                        app.outbox.sendNow()
                        outboxId
                    }
                    id == null || saved == null -> {
                        val request = createRequest(form, tie)
                        val created =
                            try {
                                app.api.costs.costsCreate(request)
                            } catch (e: ApiException) {
                                // No answer: the entry may or may not have arrived. It waits on the device with the same key, so that sending it again books it once.
                                if (e.isUnreachable && app.outbox.addCost(request, key) != null) {
                                    key = newIdempotencyKey()
                                    update { it.copy(saving = false, queued = true) }
                                    return@launch
                                }
                                throw e
                            }
                        key = newIdempotencyKey()
                        created.id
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
            app.changed("costs")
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
        if (form.payee.trim().length > COST_PAYEE_MAX) errors["payee"] = tr("field_too_long", "max" to COST_PAYEE_MAX)
        if (form.notes.trim().length > COST_NOTES_MAX) errors["notes"] = tr("field_too_long", "max" to COST_NOTES_MAX)
        if (form.splitMode == "custom") customSplitError(splitOf(form), people, amountOf(form), form.currency)?.let { errors += it }
        if (form.splitMode == "equal" && chosenParticipants(form).isEmpty()) errors["participantIds"] = tr("cost_for_whom_none")
        return errors
    }

    private fun chosenParticipants(form: CostForm): List<String> = people.map { it.id }.filter { it in form.participants }

    private fun percentItems(form: CostForm): List<ShareBps> = checkCustomShares(form.shares, people).items

    private fun narrowed(form: CostForm): List<String>? {
        val chosen = chosenParticipants(form)
        return if (chosen.isNotEmpty() && chosen.size < people.size) chosen else null
    }

    private fun taxClassApplies(form: CostForm): Boolean = books.firstOrNull { it.id == form.bookId }?.taxRelevant ?: true

    private fun createRequest(
        form: CostForm,
        tie: String,
    ): CostsCreateRequest {
        val amount = requireNotNull(parseAmountText(form.amount, form.currency, form.refund).minor)
        val byAmount = byAmount(form)
        val byPercent = form.splitMode == "custom" && !byAmount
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
            paidByUserId = form.paidByUserId.ifEmpty { null },
            splitMode = form.splitMode,
            shares = if (byPercent) percentItems(form).map { CostsCreateRequestSharesItem(it.userId, it.shareBps) } else null,
            shareAmounts =
                if (byAmount) {
                    shareAmountItems(
                        form,
                    ).map { CostsCreateRequestShareAmountsItem(it.userId, it.amountMinor) }
                } else {
                    null
                },
            participantIds = if (form.splitMode == "equal") narrowed(form) else null,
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
        val userIds = people.map { it.id }
        val title = form.title.trim()
        val payee = form.payee.trim().ifEmpty { null }
        val notes = form.notes.trim().ifEmpty { null }
        val split = splitChange(form, saved, userIds, amount)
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
                paidByUserId =
                    if (form.paidByUserId.ifEmpty { null } !=
                        saved.paidByUserId
                    ) {
                        Patch.of(form.paidByUserId.ifEmpty { null })
                    } else {
                        Patch.Keep
                    },
                splitMode = split.mode,
                shares = split.shares?.map { CostsUpdateRequestSharesItem(it.userId, it.shareBps) },
                shareAmounts = split.shareAmounts?.map { CostsUpdateRequestShareAmountsItem(it.userId, it.amountMinor) },
                participantIds = split.participantIds,
                countsAsExpense = form.countsAsExpense.takeIf { it != saved.countsAsExpense || form.category != saved.category },
                deductible = form.deductible.takeIf { it != saved.deductible && taxClassApplies(form) },
                tagIds = form.tagIds.takeIf { tagsChanged },
                financeSuggestionId = tie.ifEmpty { null },
            )
        return request.takeIf { it != CostsUpdateRequest() }
    }

    private class SplitChange(
        val mode: String? = null,
        val shares: List<ShareBps>? = null,
        val shareAmounts: List<ShareAmount>? = null,
        val participantIds: List<String>? = null,
    )

    /**
     * The part of an update that changes the split. Sending the split again would divide the amount by today's
     * ownership shares, so it goes only when the person changed the mode, the custom shares or the people of an equal split.
     * A split by amount goes again whenever the size of [amountMinor] changed too: without new parts the server would
     * drop the exact ones and split the new amount by the frozen percentages.
     */
    private fun splitChange(
        form: CostForm,
        saved: CostEntry,
        userIds: List<String>,
        amountMinor: Long,
    ): SplitChange {
        val narrowed = if (form.splitMode == "equal") narrowed(form) else null
        val byAmount = byAmount(form)
        if (form.splitMode != saved.splitMode) {
            return SplitChange(
                mode = form.splitMode,
                shares = if (form.splitMode == "custom" && !byAmount) percentItems(form) else null,
                shareAmounts = if (byAmount) shareAmountItems(form) else null,
                participantIds = narrowed,
            )
        }
        val savedByAmount = saved.customSplitBy == SPLIT_BY_AMOUNT
        if (byAmount) {
            val items = shareAmountItems(form)
            val stored = saved.shares.associate { it.userId to abs(it.amountMinor) }
            val changed =
                !savedByAmount ||
                    abs(amountMinor) != abs(saved.amountMinor) ||
                    items.associate { it.userId to it.amountMinor } != stored
            return if (changed) SplitChange(shareAmounts = items) else SplitChange()
        }
        if (form.splitMode == "custom") {
            val items = percentItems(form)
            val stored = saved.shares.associate { it.userId to it.shareBps }
            val changed = savedByAmount || items.associate { it.userId to it.shareBps } != stored
            return if (changed) SplitChange(shares = items) else SplitChange()
        }
        if (form.splitMode == "equal" && chosenParticipants(form).toSet() != participantsOf(saved, userIds).toSet()) {
            return SplitChange(mode = "equal", participantIds = narrowed)
        }
        return SplitChange()
    }

    private fun participantsOf(
        saved: CostEntry,
        userIds: List<String>,
    ): List<String> {
        if (saved.splitMode != "equal" || saved.shares.isEmpty()) return userIds
        val sharing = saved.shares.map { it.userId }.toSet()
        return userIds.filter { it in sharing }
    }

    private fun load() {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val household = app.household.get()
            val reads = app.reads()
            val pending = outboxId?.let { pendingRequest(it) }
            val loaded =
                coroutineScope {
                    val bookList = async { reads.read(BOOKS_KEY, BOOKS_SERIALIZER) { fetchAllBooks(app) } }
                    val tagList = async { reads.read(TAGS_KEY, CostTagsListResponse.serializer()) { app.api.costs.costTagsList() } }
                    val assetList = async { reads.read(ASSETS_KEY, ASSETS_SERIALIZER) { fetchAllAssets(app) } }
                    val existing = id?.let { wanted -> async { app.api.costs.costsGet(wanted) } }
                    val connected = async { if (pending == null) bank.connected() else false }
                    Loaded(bookList.await(), tagList.await().items, assetList.await(), existing?.await(), connected.await())
                }
            books = loaded.books
            people = household.members.map { PersonOption(it.id, it.name, it.ownershipBps) }
            entry = loaded.entry
            bank.eligible = loaded.financeConnected && loaded.entry?.fuelLogId == null && loaded.entry?.financeLinked != true
            amountsUnsupported = amountsUnsupported || loaded.entry?.let { it.splitMode == "custom" && it.customSplitBy == null } == true
            val userIds = people.map { it.id }
            val saved = loaded.entry
            val form =
                when {
                    pending != null -> formOfPending(pending, household.currency, Dates.today(household.timezone), userIds)
                    saved == null -> newForm(household.currency, Dates.today(household.timezone), userIds)
                    else -> formOf(saved, userIds)
                }
            val currentBook = saved?.bookId
            val choices = books.filter { it.archivedAt == null || it.id == currentBook || it.id == form.bookId }
            update {
                it.copy(
                    loading = false,
                    initial = form,
                    books = choices.map(::bookOptionOf),
                    people = people,
                    assets = loaded.assets.map { a -> CostOption(a.id, if (a.roomName != null) "${a.name} (${a.roomName})" else a.name) },
                    tags = loaded.tags.map { t -> TagOption(t.id, t.name, t.color) },
                    categories = costCategoryOptions(),
                    splitModes = COST_SPLIT_MODES.map { m -> CostOption(m, costSplitLabel(m)) },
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
        return newForm(currency, today, userIds).copy(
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
            paidByUserId = request.paidByUserId.orEmpty(),
            splitMode = splitMode,
            splitTouched = request.splitMode != null,
            participants = request.participantIds ?: userIds,
            shares =
                request.shares?.let { items -> shareInputsOf(items.map { ShareBps(it.userId, it.shareBps) }, userIds) }
                    ?: equalShareInputs(userIds),
            customSplitBy = if (byAmount) SPLIT_BY_AMOUNT else SPLIT_BY_PERCENT,
            shareAmounts =
                request.shareAmounts?.let { items -> amountInputsOf(items.map { ShareAmount(it.userId, it.amountMinor) }, userIds, money) }
                    ?: emptyMap(),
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
        )
    }

    private class Loaded(
        val books: List<CostBook>,
        val tags: List<CostTag>,
        val assets: List<Asset>,
        val entry: CostEntry?,
        val financeConnected: Boolean,
    )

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
            participants = userIds,
            shares = equalShareInputs(userIds),
            countsAsExpense = countsAsExpenseByDefault("other"),
        )
    }

    private fun formOf(
        saved: CostEntry,
        userIds: List<String>,
    ): CostForm =
        CostForm(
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
            paidByUserId = saved.paidByUserId ?: "",
            splitMode = saved.splitMode,
            splitTouched = true,
            participants = participantsOf(saved, userIds),
            shares =
                if (saved.shares.isNotEmpty()) {
                    shareInputsOf(saved.shares.map { ShareBps(it.userId, it.shareBps) }, userIds)
                } else {
                    equalShareInputs(userIds)
                },
            customSplitBy = if (byAmountSaved(saved)) SPLIT_BY_AMOUNT else SPLIT_BY_PERCENT,
            shareAmounts =
                if (byAmountSaved(saved)) {
                    amountInputsOf(saved.shares.map { ShareAmount(it.userId, abs(it.amountMinor)) }, userIds, saved.currency)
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
        )

    private fun byAmountSaved(saved: CostEntry): Boolean = saved.splitMode == "custom" && saved.customSplitBy == SPLIT_BY_AMOUNT

    companion object {
        const val MAX_TAGS = 10
    }
}
