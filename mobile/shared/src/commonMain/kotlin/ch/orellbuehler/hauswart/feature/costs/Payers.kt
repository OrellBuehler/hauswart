package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.feature.costsplit.CheckedAmounts
import ch.orellbuehler.hauswart.feature.costsplit.CustomSplitInputs
import ch.orellbuehler.hauswart.feature.costsplit.SPLIT_BY_AMOUNT
import ch.orellbuehler.hauswart.feature.costsplit.ShareAmount
import ch.orellbuehler.hauswart.feature.costsplit.checkShareAmounts
import ch.orellbuehler.hauswart.feature.costsplit.restFor
import ch.orellbuehler.hauswart.feature.costsplit.shareAmountsStatusText
import ch.orellbuehler.hauswart.i18n.tr
import kotlin.math.abs

/**
 * Reads what each person paid of an entry, in the entry's currency: blank or 0 paid nothing, a refund is typed without a
 * sign, and everything adds up to the size of the amount exactly (the server refuses anything else).
 */
fun checkPayerAmounts(
    amounts: Map<String, String>,
    people: List<PersonOption>,
    amountMinor: Long?,
    currency: String,
): CheckedAmounts {
    val checked = checkShareAmounts(amounts, people, amountMinor, currency)
    return if (checked.items.isEmpty() && !checked.invalid) checked.copy(error = tr("m_payers_empty")) else checked
}

data class PayerFieldView(
    val personId: String,
    val label: String,
    val value: String,
    /** "Rest übernehmen (CHF 40.00)" under an empty field while something of the amount is still open. */
    val restLabel: String?,
)

/** The payers part of the form: who paid, one person or several with an amount each. */
data class PayersView(
    val several: Boolean,
    /** The entry's currency, shown next to each amount. */
    val currency: String,
    /** The amount per person; empty while one person pays it all. */
    val fields: List<PayerFieldView>,
    /** "Summe: CHF 100.00", "Es fehlen noch CHF 40.00" or "CHF 10.00 zu viel"; null for one payer. */
    val status: String?,
    val ok: Boolean,
)

internal fun payersView(
    several: Boolean,
    amounts: Map<String, String>,
    people: List<PersonOption>,
    amountMinor: Long?,
    currency: String,
): PayersView {
    if (!several) return PayersView(false, currency, emptyList(), null, true)
    val checked = checkPayerAmounts(amounts, people, amountMinor, currency)
    val inputs = payerInputs(amounts)
    val fields =
        people.map { person ->
            PayerFieldView(
                personId = person.id,
                label = tr("m_payer_amount_person", "name" to person.label),
                value = amounts[person.id].orEmpty(),
                restLabel =
                    inputs.restFor(person.id, amountMinor, people, currency)?.let {
                        tr("cost_share_amounts_rest", "amount" to Money.format(it, currency))
                    },
            )
        }
    return PayersView(
        true,
        currency,
        fields,
        shareAmountsStatusText(checked, currency),
        checked.error == null && checked.targetMinor != null,
    )
}

internal fun payerInputs(amounts: Map<String, String>): CustomSplitInputs =
    CustomSplitInputs(SPLIT_BY_AMOUNT, amounts = amounts, typedIn = SPLIT_BY_AMOUNT)

/** Puts the open rest of the amount into the field of [personId]; the form as it was when there is none. */
internal fun payerRestTaken(
    amounts: Map<String, String>,
    personId: String,
    people: List<PersonOption>,
    amountMinor: Long?,
    currency: String,
): Map<String, String> {
    val rest = payerInputs(amounts).restFor(personId, amountMinor, people, currency) ?: return amounts
    return amounts + (personId to Money.toInput(rest, currency))
}

/** The payer who paid most of it, the earlier id on a tie; null while nobody paid. */
internal fun mainPayer(items: List<ShareAmount>): String? = items.sortedBy { it.userId }.maxByOrNull { it.amountMinor }?.userId

/** The amount texts of [parties] (what each paid), magnitudes, for [people]. */
internal fun payerInputsOf(
    parties: List<EntryParty>,
    currency: String,
): Map<String, String> = parties.associate { it.personId to Money.toInput(abs(it.amountMinor), currency) }
