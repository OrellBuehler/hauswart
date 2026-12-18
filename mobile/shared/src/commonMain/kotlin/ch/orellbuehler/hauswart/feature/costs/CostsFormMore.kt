package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.core.countFilled
import ch.orellbuehler.hauswart.feature.costbooks.BookForm
import ch.orellbuehler.hauswart.feature.inbox.AcceptForm
import ch.orellbuehler.hauswart.feature.recurring.RecurringForm
import ch.orellbuehler.hauswart.i18n.tr

/*
 * "Weitere Angaben" of the costs forms: how many of the fields in the section hold something other than their default, the
 * one line that names a default which changes the meaning of the entry (who paid, how it is split), and the fields whose
 * errors open the section. The web does the same in `src/lib/costs/more.ts`; both are tested with the same cases.
 */

/** The phrases joined by commas, the first one starting with a capital: "Bezahlt von dir, nach Eigentum geteilt". */
internal fun moreLine(parts: List<String?>): String =
    parts
        .filter { !it.isNullOrEmpty() }
        .joinToString(", ")
        .replaceFirstChar { it.uppercase() }

/** "Anna", "Anna and Ben", "Anna, Ben and Carl". */
internal fun nameList(names: List<String>): String =
    if (names.size <= 1) names.joinToString("") else names.dropLast(1).joinToString(", ") + " " + tr("m_list_and") + " " + names.last()

/** What the payment block (payer, split) of a new entry starts with, and who the people are. */
internal data class PaymentMore(
    /** The household's currency. */
    val household: String,
    /** Who a new entry says paid: the person using the app, empty when that person is not among the people. */
    val defaultPayer: String,
    val people: List<PersonOption>,
    /** The split a new entry in the chosen book starts with. */
    val bookMode: String,
    /** The tax class means something in the chosen book. */
    val taxApplies: Boolean,
)

/** The fields of an entry (or a recurring cost) that sit in the section, whatever the form calls them. */
internal class PaymentFields(
    val refund: Boolean,
    val currency: String,
    val several: Boolean,
    val paidByUserId: String,
    val payee: String,
    val splitMode: String,
    val participants: List<String>,
    val countsAsExpense: Boolean,
    val category: String,
    val deductible: String,
    val assetId: String,
    val roomId: String,
    val tagIds: List<String>,
    val notes: String,
)

/** Who paid, as the line says it. */
internal fun payerPhrase(
    several: Boolean,
    paidBy: String,
    me: String,
    people: List<PersonOption>,
): String =
    when {
        several -> tr("cost_more_paid_several")
        paidBy.isEmpty() -> tr("cost_more_paid_nobody")
        paidBy == me -> tr("cost_more_paid_you")
        else -> tr("cost_more_paid_by", "name" to (people.firstOrNull { it.id == paidBy }?.name ?: tr("cost_person_unknown")))
    }

private fun everybodyTicked(
    participants: List<String>,
    people: List<PersonOption>,
): Boolean = people.filter { !it.archived }.all { it.id in participants }

/** How the entry is divided, as the line says it. */
internal fun splitPhrase(
    mode: String,
    participants: List<String>,
    people: List<PersonOption>,
): String =
    when (mode) {
        "ownership" -> tr("cost_more_split_ownership")
        "none" -> tr("cost_more_split_none")
        "custom" -> tr("cost_more_split_custom")
        else ->
            if (everybodyTicked(participants, people)) {
                tr("cost_more_split_equal_all")
            } else {
                val names = people.filter { it.id in participants }.map { it.name }
                if (names.isEmpty()) tr("cost_more_split_none") else tr("cost_more_split_equal_some", "names" to nameList(names))
            }
    }

/** Whether the split is another one than a new entry in the book starts with. */
internal fun splitChanged(
    mode: String,
    participants: List<String>,
    people: List<PersonOption>,
    bookMode: String,
): Boolean = mode != bookMode || (mode == "equal" && !everybodyTicked(participants, people))

private fun paymentFilled(
    fields: PaymentFields,
    ctx: PaymentMore,
    extra: Int,
): Int =
    countFilled(
        fields.refund,
        fields.currency != ctx.household,
        fields.several || fields.paidByUserId != ctx.defaultPayer,
        fields.payee.isNotBlank(),
        splitChanged(fields.splitMode, fields.participants, ctx.people, ctx.bookMode),
        fields.countsAsExpense != countsAsExpenseByDefault(fields.category),
        ctx.taxApplies && fields.deductible != "unknown",
        fields.assetId.isNotEmpty(),
        fields.roomId.isNotEmpty(),
        fields.tagIds.isNotEmpty(),
        fields.notes.isNotBlank(),
    ) + extra

private fun paymentSummary(
    fields: PaymentFields,
    ctx: PaymentMore,
): String =
    moreLine(
        listOf(
            if (fields.refund) tr("cost_more_refund") else null,
            payerPhrase(fields.several, fields.paidByUserId, ctx.defaultPayer, ctx.people),
            splitPhrase(fields.splitMode, fields.participants, ctx.people),
            if (fields.currency != ctx.household) tr("cost_more_currency", "currency" to fields.currency) else null,
        ),
    )

/** The request fields behind "Weitere Angaben" of the cost form. */
internal val COST_MORE_FIELDS: Set<String> =
    setOf(
        "currency",
        "exchangeRate",
        "convertedAmountMinor",
        "paidByUserId",
        "paidByParticipantId",
        "payers",
        "payee",
        "splitMode",
        "shares",
        "shareAmounts",
        "participantIds",
        "outsideParticipantIds",
        "countsAsExpense",
        "deductible",
        "assetId",
        "tagIds",
        "notes",
    )

private fun CostForm.paymentFields() =
    PaymentFields(
        refund = refund,
        currency = currency,
        several = severalPayers,
        paidByUserId = paidByUserId,
        payee = payee,
        splitMode = splitMode,
        participants = participants,
        countsAsExpense = countsAsExpense,
        category = category,
        deductible = deductible,
        assetId = assetId,
        roomId = "",
        tagIds = tagIds,
        notes = notes,
    )

internal fun costMoreFilled(
    form: CostForm,
    ctx: PaymentMore,
): Int = paymentFilled(form.paymentFields(), ctx, 0)

/** "Bezahlt von dir, nach Eigentum geteilt". */
internal fun costMoreSummary(
    form: CostForm,
    ctx: PaymentMore,
): String = paymentSummary(form.paymentFields(), ctx)

/** The request fields behind "Weitere Angaben" of the recurring cost form. */
internal val RECURRING_MORE_FIELDS: Set<String> =
    setOf(
        "currency",
        "interval",
        "dayOfMonth",
        "endDate",
        "paidByUserId",
        "payee",
        "splitMode",
        "shares",
        "participantIds",
        "countsAsExpense",
        "deductible",
        "assetId",
        "roomId",
        "tagIds",
        "notes",
    )

private fun RecurringForm.paymentFields() =
    PaymentFields(
        refund = refund,
        currency = currency,
        several = false,
        paidByUserId = paidByUserId,
        payee = payee,
        splitMode = splitMode,
        participants = participants,
        countsAsExpense = countsAsExpense,
        category = category,
        deductible = deductible,
        assetId = assetId,
        roomId = roomId,
        tagIds = tagIds,
        notes = notes,
    )

/** The day of the month a new rule starts with: the day of its start date. */
private fun startDayOf(startDate: String): String =
    startDate
        .drop(8)
        .take(2)
        .toIntOrNull()
        ?.toString() ?: ""

internal fun recurringMoreFilled(
    form: RecurringForm,
    ctx: PaymentMore,
): Int =
    paymentFilled(
        form.paymentFields(),
        ctx,
        countFilled(
            form.interval.trim() != "1",
            form.dayTouched && form.dayOfMonth != startDayOf(form.startDate),
            form.endDate.isNotEmpty(),
        ),
    )

internal fun recurringMoreSummary(
    form: RecurringForm,
    ctx: PaymentMore,
): String = paymentSummary(form.paymentFields(), ctx)

/** The request fields behind "Weitere Angaben" of the dialog that books a bank suggestion as a cost. */
internal val ACCEPT_MORE_FIELDS: Set<String> =
    setOf(
        "paidByUserId",
        "splitMode",
        "shares",
        "participantIds",
        "countsAsExpense",
        "deductible",
        "assetId",
        "roomId",
        "tagIds",
        "notes",
    )

private fun AcceptForm.paymentFields(
    household: String,
    offeredAssetId: String,
) = PaymentFields(
    false,
    household,
    false,
    paidByUserId,
    "",
    splitMode,
    participants,
    countsAsExpense,
    category,
    deductible,
    if (assetId == offeredAssetId) "" else assetId,
    roomId,
    tagIds,
    notes,
)

/** The device the bank offered is no change. */
internal fun acceptMoreFilled(
    form: AcceptForm,
    ctx: PaymentMore,
    offeredAssetId: String,
): Int = paymentFilled(form.paymentFields(ctx.household, offeredAssetId), ctx, 0)

internal fun acceptMoreSummary(
    form: AcceptForm,
    ctx: PaymentMore,
): String = paymentSummary(form.paymentFields(ctx.household, ""), ctx)

/** The request fields behind "Weitere Angaben" of the quick entry. */
internal val QUICK_MORE_FIELDS: Set<String> = setOf("date", "title", "payee", "paidByUserId", "participants", "shares", "shareAmounts")

/** What the quick entry starts with and how the "for whom" chips read now. */
internal class QuickMore(
    val defaultPayer: String,
    val people: List<PersonOption>,
    /** The split of the chosen book, `ownership` when there is none. */
    val bookMode: String,
    val split: QuickSplit,
    val today: String,
)

private fun quickSplitPhrase(
    form: QuickForm,
    ctx: QuickMore,
): String =
    when {
        form.splitCustom -> tr("cost_more_split_custom")
        ctx.split.kind == "unchosen" -> tr("cost_more_split_unchosen")
        ctx.split.kind == "none" -> tr("cost_more_split_none")
        ctx.split.kind == "equal" -> splitPhrase("equal", ctx.split.participantIds ?: form.participants, ctx.people)
        else -> splitPhrase(ctx.bookMode, form.participants, ctx.people)
    }

internal fun quickMoreFilled(
    form: QuickForm,
    ctx: QuickMore,
): Int =
    countFilled(
        form.paidByUserId != ctx.defaultPayer,
        form.splitCustom || ctx.split.kind != "book_default",
        form.date != ctx.today,
        form.payee.isNotBlank(),
        form.title.isNotBlank(),
    )

/** "Bezahlt von dir, nach Eigentum geteilt": who paid and how the quick entry is divided. */
internal fun quickMoreSummary(
    form: QuickForm,
    ctx: QuickMore,
): String =
    moreLine(
        listOf(
            payerPhrase(false, form.paidByUserId, ctx.defaultPayer, ctx.people),
            quickSplitPhrase(form, ctx),
        ),
    )

/** The request fields behind "Weitere Angaben" of the payment form. */
internal val SETTLEMENT_MORE_FIELDS: Set<String> = setOf("bookId", "currency", "exchangeRate", "convertedAmountMinor", "date", "note")

/** [startBook] is the book the form opened with: the one on screen for a new payment, its own for an existing one. */
internal fun settlementMoreFilled(
    form: SettlementForm,
    household: String,
    today: String,
    startBook: String,
): Int =
    countFilled(
        form.bookId != startBook,
        form.currency != household,
        form.date != today,
        form.note.isNotBlank(),
    )

/** "Gilt für alle Bücher" or "Gilt im Buch «Haushalt»": the book is what makes a payment count in one balance or in all. */
internal fun settlementMoreSummary(
    bookId: String,
    books: List<CostBook>,
): String {
    val book = books.firstOrNull { it.id == bookId }
    return moreLine(listOf(if (book != null) tr("cost_more_scope_book", "name" to book.name) else tr("cost_more_scope_all")))
}

/** The request fields behind "Weitere Angaben" of the book form. */
internal val BOOK_MORE_FIELDS: Set<String> = setOf("icon", "defaultSplitMode", "taxRelevant")

internal fun bookMoreFilled(form: BookForm): Int =
    countFilled(
        form.icon.isNotEmpty(),
        form.defaultSplitMode != (if (form.ownPeople) "equal" else "ownership"),
        form.taxRelevant,
    )

/** "Nach Eigentum geteilt, steuerrelevant": how new entries in the book start. */
internal fun bookMoreSummary(form: BookForm): String =
    moreLine(
        listOf(
            when (form.defaultSplitMode) {
                "ownership" -> tr("cost_more_split_ownership")
                "equal" -> tr("cost_more_split_equal_all")
                else -> tr("cost_more_split_none")
            },
            if (form.taxRelevant) tr("cost_more_tax_relevant") else null,
        ),
    )
