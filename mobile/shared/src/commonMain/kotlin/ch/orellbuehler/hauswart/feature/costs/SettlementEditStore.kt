package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.Member
import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.Settlement
import ch.orellbuehler.hauswart.api.generated.SettlementsCreateRequest
import ch.orellbuehler.hauswart.api.generated.SettlementsUpdateRequest
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.anyErrorIn
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Delivery
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

const val SETTLEMENT_NOTE_MAX = 500

/** What the settlement form holds: every field as the person typed it. */
data class SettlementForm(
    val fromUserId: String = "",
    val toUserId: String = "",
    val amount: String = "",
    val currency: String = "",
    val date: String = "",
    /** Empty settles across all books. */
    val bookId: String = "",
    val note: String = "",
    /** The rate of a conversion into the household currency, as typed (valid while [conversionTypedIn] says rate). */
    val exchangeRate: String = "",
    /** The converted amount, as typed (valid while [conversionTypedIn] says amount). */
    val convertedAmount: String = "",
    /** Which of the two the person typed last: `rate`, `amount` or "" for no conversion. */
    val conversionTypedIn: String = "",
)

/** What the form shows next to the fields. */
data class SettlementFormView(
    /** The conversion into the household currency for a payment in another currency; null when none applies. */
    val conversion: ConversionView?,
    /** How many fields of the section "Weitere Angaben" hold something other than their start. */
    val moreFilled: Int = 0,
    /** Which books the payment counts in: "Gilt für alle Bücher". */
    val moreSummary: String = "",
    /** A field of the section has an error: it opens. */
    val moreInvalid: Boolean = false,
)

data class SettlementEditState(
    val isNew: Boolean,
    val loading: Boolean,
    val loadError: UiError? = null,
    val initial: SettlementForm? = null,
    val people: List<CostOption> = emptyList(),
    /** "All books" first, then every book (archived ones too: paying back a closed trip is the normal order). */
    val books: List<CostOption> = emptyList(),
    /** The server knows converted currencies and group books. */
    val advanced: Boolean = false,
    /** What changing the book did to the people of the form; null otherwise. */
    val bookNote: String? = null,
    val saving: Boolean = false,
    val error: UiError? = null,
    /** Messages per field: `fromUserId`, `toUserId`, `amountMinor`, `currency`, `date`, `bookId`, `note`, `exchangeRate`, `convertedAmountMinor`. */
    val fieldErrors: Map<String, String> = emptyMap(),
    val savedId: String? = null,
    /** The payment was kept on the device and waits for a connection; the screen closes. */
    val queued: Boolean = false,
    val offlineText: String? = null,
)

/**
 * Records a payment between two people ([id] null) or edits one. A suggested payment starts the form with
 * [fromUserId], [toUserId] and [amount]; [requestedBook] is a book argument (`all` for every book).
 */
class SettlementEditStore(
    private val app: HauswartApp,
    private val id: String?,
    private val fromUserId: String?,
    private val toUserId: String?,
    private val amount: String?,
    private val requestedBook: String?,
) : Store<SettlementEditState>(SettlementEditState(isNew = id == null, loading = true)) {
    private var settlement: Settlement? = null
    private val key = newIdempotencyKey()
    private var books: List<CostBook> = emptyList()
    private var members: List<Member> = emptyList()
    private var people: List<PersonOption> = emptyList()
    private var rates: Map<String, String> = emptyMap()
    private var advanced = false
    private var householdCurrency = ""
    private var today = ""

    init {
        load()
    }

    fun retry() {
        load()
    }

    /** The other direction: who paid and who received change places. */
    fun swap(form: SettlementForm): SettlementForm = form.copy(fromUserId = form.toUserId, toUserId = form.fromUserId)

    /**
     * The form after another book was picked: the people are the book's (everybody of the household for all books), and whoever
     * the book does not have is taken out of the payment, which [SettlementEditState.bookNote] says.
     */
    fun withBook(
        form: SettlementForm,
        bookId: String,
    ): SettlementForm {
        val next = peopleOfBook(books.firstOrNull { it.id == bookId })
        val known = next.map { it.id }.toSet()
        val lost = listOf(form.fromUserId, form.toUserId).filter { it.isNotEmpty() && it !in known }
        val names = lost.map { id -> people.firstOrNull { it.id == id }?.label ?: tr("cost_person_unknown") }
        people = next
        update {
            it.copy(
                people = next.map { p -> CostOption(p.id, p.label) },
                bookNote = if (names.isEmpty()) null else tr("m_book_people_dropped", "names" to names.joinToString(", ")),
            )
        }
        return form.copy(
            bookId = bookId,
            fromUserId = form.fromUserId.takeIf { it in known } ?: "",
            toUserId = form.toUserId.takeIf { it in known } ?: "",
        )
    }

    /** The currency as typed; a conversion starts again for it, with the rate the household used last for it. */
    fun withCurrency(
        form: SettlementForm,
        text: String,
    ): SettlementForm {
        val currency = cleanCurrency(text)
        val changed = form.copy(currency = currency)
        if (!advanced || currency == form.currency) return changed
        val saved = settlement
        val inputs =
            when {
                saved != null && currency == saved.currency -> conversionOf(saved)
                !isCurrencyCode(currency) || currency == householdCurrency -> ConversionInputs()
                else -> ConversionInputs().prefilled(rates[currency])
            }
        return changed.withConversion(inputs)
    }

    fun withRate(
        form: SettlementForm,
        text: String,
    ): SettlementForm = form.withConversion(form.conversion().withRate(text))

    fun withConvertedAmount(
        form: SettlementForm,
        text: String,
    ): SettlementForm = form.withConversion(form.conversion().withConverted(text))

    fun clearConversion(form: SettlementForm): SettlementForm = form.withConversion(form.conversion().cleared())

    fun view(form: SettlementForm): SettlementFormView {
        val minor = parseAmountText(form.amount, form.currency, positiveOnly = true).minor
        val saved = settlement
        val unchanged =
            saved != null &&
                form.conversionTypedIn == CONVERT_BY_RATE &&
                form.exchangeRate == saved.exchangeRate &&
                form.currency == saved.currency &&
                minor == saved.amountMinor
        val shown = if (unchanged) saved?.convertedAmountMinor else null
        return SettlementFormView(
            conversion =
                if (advanced) {
                    conversionView(
                        form.conversion(),
                        minor,
                        form.currency,
                        householdCurrency,
                        current.fieldErrors,
                        shown,
                    )
                } else {
                    null
                },
            moreFilled = settlementMoreFilled(form, householdCurrency, today, current.initial?.bookId ?: form.bookId),
            moreSummary = settlementMoreSummary(form.bookId, books),
            moreInvalid = anyErrorIn(current.fieldErrors, SETTLEMENT_MORE_FIELDS),
        )
    }

    private fun SettlementForm.conversion() = ConversionInputs(exchangeRate, convertedAmount, conversionTypedIn)

    private fun SettlementForm.withConversion(inputs: ConversionInputs) =
        copy(
            exchangeRate = inputs.rate,
            convertedAmount = inputs.converted,
            conversionTypedIn = inputs.typedIn,
        )

    private fun conversionOf(saved: Settlement): ConversionInputs {
        val rate = saved.exchangeRate
        return if (rate != null && saved.convertedCurrency == householdCurrency && isExchangeRate(rate)) {
            ConversionInputs(rate = rate, typedIn = CONVERT_BY_RATE)
        } else {
            ConversionInputs()
        }
    }

    /** Everybody who can be paid in [book]: the people of a group book (archived ones too), else the members. */
    private fun peopleOfBook(book: CostBook?): List<PersonOption> {
        val everybody =
            book
                ?.participants
                .orEmpty()
                .map { it.personId() }
                .toSet()
        return peopleOfBook(book, members, everybody)
    }

    private fun outside(personId: String): Boolean = people.firstOrNull { it.id == personId }?.outside == true

    fun save(form: SettlementForm) {
        if (current.saving) return
        val errors = mutableMapOf<String, String>()
        if (!isCurrencyCode(form.currency)) {
            errors["currency"] = tr("cost_currency_invalid")
        }
        val parsed = parseAmountText(form.amount, form.currency, positiveOnly = true)
        if (errors["currency"] == null) parsed.error?.let { errors["amountMinor"] = it }
        if (form.date.isEmpty()) {
            errors["date"] = tr("m_field_required")
        } else if (!Dates.isValid(form.date)) {
            errors["date"] =
                tr("field_invalid_date")
        }
        if (form.fromUserId.isEmpty()) errors["fromUserId"] = tr("m_field_required")
        if (form.toUserId.isEmpty()) {
            errors["toUserId"] = tr("m_field_required")
        } else if (form.toUserId == form.fromUserId) {
            errors["toUserId"] = tr("settlement_same_person")
        }
        if (form.bookId.isEmpty() && (outside(form.fromUserId) || outside(form.toUserId))) {
            errors["bookId"] = tr("settlement_outside_needs_book")
        }
        if (form.note.trim().length > SETTLEMENT_NOTE_MAX) errors["note"] = tr("field_too_long", "max" to SETTLEMENT_NOTE_MAX)
        if (advanced && errors["currency"] == null) {
            conversionError(form.conversion(), parsed.minor, form.currency, householdCurrency)?.let { errors += it }
        }
        if (errors.isNotEmpty()) {
            update { it.copy(fieldErrors = errors, error = null) }
            return
        }
        update { it.copy(saving = true, error = null, fieldErrors = emptyMap()) }
        launch({ e -> update { it.copy(saving = false, error = if (e.fields.isEmpty()) e else null, fieldErrors = e.fields) } }) {
            val minor = requireNotNull(parsed.minor)
            val note = form.note.trim().ifEmpty { null }
            val conversion = if (advanced) form.conversion().request(minor, form.currency, householdCurrency) else ConversionRequest()
            val existing = settlement
            val savedId =
                if (id == null || existing == null) {
                    val delivery =
                        newPaymentDelivery(
                            app,
                            SettlementsCreateRequest(
                                bookId = form.bookId.ifEmpty { null },
                                fromUserId = form.fromUserId.takeIf { !outside(it) },
                                fromParticipantId = form.fromUserId.takeIf { outside(it) },
                                toUserId = form.toUserId.takeIf { !outside(it) },
                                toParticipantId = form.toUserId.takeIf { outside(it) },
                                amountMinor = minor,
                                currency = form.currency,
                                exchangeRate = conversion.exchangeRate,
                                convertedAmountMinor = conversion.convertedAmountMinor,
                                date = form.date,
                                note = note,
                                idempotencyKey = key,
                            ),
                            key,
                            Money.format(minor, form.currency),
                            people.firstOrNull { it.id == form.toUserId }?.label.orEmpty(),
                        )
                    if (delivery !is Delivery.Sent) {
                        update { it.copy(saving = false, queued = true) }
                        return@launch
                    }
                    delivery.value.id
                } else {
                    val change =
                        if (advanced) {
                            val before =
                                SavedConversion(
                                    existing.currency,
                                    existing.amountMinor,
                                    existing.exchangeRate,
                                    existing.convertedAmountMinor,
                                    existing.convertedCurrency,
                                )
                            conversionPatch(conversion, form.currency, minor, before, householdCurrency)
                        } else {
                            ConversionPatch()
                        }
                    val newFrom = form.fromUserId.takeIf { it != existing.fromUserId }
                    val newTo = form.toUserId.takeIf { it != existing.toUserId }
                    val request =
                        SettlementsUpdateRequest(
                            bookId =
                                if (form.bookId.ifEmpty { null } !=
                                    existing.bookId
                                ) {
                                    Patch.of(form.bookId.ifEmpty { null })
                                } else {
                                    Patch.Keep
                                },
                            fromUserId = newFrom?.takeIf { !outside(it) },
                            fromParticipantId = newFrom?.takeIf { outside(it) },
                            toUserId = newTo?.takeIf { !outside(it) },
                            toParticipantId = newTo?.takeIf { outside(it) },
                            amountMinor = minor.takeIf { it != existing.amountMinor },
                            currency = form.currency.takeIf { it != existing.currency },
                            exchangeRate = change.exchangeRate,
                            convertedAmountMinor = change.convertedAmountMinor,
                            date = form.date.takeIf { it != existing.date },
                            note = if (note != existing.note) Patch.of(note) else Patch.Keep,
                        )
                    if (request == SettlementsUpdateRequest()) {
                        existing.id
                    } else {
                        app.api.costs
                            .settlementsUpdate(existing.id, request)
                            .id
                    }
                }
            app.changedAt("costs/all", "costs")
            update { it.copy(saving = false, savedId = savedId) }
        }
    }

    private fun load() {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            val household = app.household.get()
            val reads = app.reads()
            val (bookList, existing, rateTable) =
                coroutineScope {
                    val books = async { reads.read(CostKeys.BOOKS) { fetchAllBooks(app) } }
                    val existing = id?.let { wanted -> async { app.api.costs.settlementsGet(wanted) } }
                    val rateTable = async { if (knowsBookPeople(books.await())) fetchRates(app, reads) else null }
                    Triple(books.await(), existing?.await(), rateTable.await())
                }
            books = bookList
            members = household.members
            householdCurrency = household.currency
            today = Dates.today(household.timezone)
            advanced = knowsBookPeople(bookList)
            rates = ratesOf(rateTable, household.currency)
            settlement = existing
            val me = app.session.user?.id
            val form =
                if (existing != null) {
                    SettlementForm(
                        fromUserId = existing.fromUserId,
                        toUserId = existing.toUserId,
                        amount = Money.toInput(existing.amountMinor, existing.currency),
                        currency = existing.currency,
                        date = existing.date,
                        bookId = existing.bookId ?: "",
                        note = existing.note ?: "",
                    ).withConversion(conversionOf(existing))
                } else {
                    SettlementForm(
                        fromUserId = fromUserId ?: if (toUserId == null) "" else me ?: "",
                        toUserId = toUserId ?: if (fromUserId == null) me ?: "" else "",
                        amount = amount ?: "",
                        currency = household.currency,
                        date = today,
                        bookId = chooseBook(bookOfArg(requestedBook), app.rememberedBook(), bookList),
                    )
                }
            people = peopleOfBook(bookList.firstOrNull { it.id == form.bookId })
            update {
                it.copy(
                    loading = false,
                    initial = form,
                    people = people.map { p -> CostOption(p.id, p.label) },
                    books = listOf(CostOption("", tr("costbook_all"))) + bookList.map { b -> CostOption(b.id, bookLabel(b)) },
                    advanced = advanced,
                    offlineText = reads.hint(),
                )
            }
        }
    }

    private fun bookLabel(book: CostBook): String = bookOptionOf(book).name
}
