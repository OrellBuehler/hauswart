package ch.orellbuehler.hauswart.feature.costsplit

import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.costs.CostOption
import ch.orellbuehler.hauswart.feature.costs.MAX_COST_MINOR
import ch.orellbuehler.hauswart.feature.costs.PersonOption
import ch.orellbuehler.hauswart.feature.costs.SHARE_BPS_TOTAL
import ch.orellbuehler.hauswart.feature.costs.ShareBps
import ch.orellbuehler.hauswart.feature.costs.ShareLine
import ch.orellbuehler.hauswart.feature.costs.allocate
import ch.orellbuehler.hauswart.feature.costs.amountsFor
import ch.orellbuehler.hauswart.feature.costs.cleanAmount
import ch.orellbuehler.hauswart.feature.costs.equalShareInputs
import ch.orellbuehler.hauswart.feature.costs.shareInputsOf
import ch.orellbuehler.hauswart.feature.costs.shareToInput
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.abs

const val SPLIT_BY_PERCENT = "percent"

const val SPLIT_BY_AMOUNT = "amount"

val SPLIT_BY_VALUES: List<String> = listOf(SPLIT_BY_PERCENT, SPLIT_BY_AMOUNT)

data class ShareAmount(
    val userId: String,
    val amountMinor: Long,
)

data class CheckedAmounts(
    val items: List<ShareAmount>,
    val totalMinor: Long,
    val targetMinor: Long?,
    val invalid: Boolean,
    val error: String?,
)

fun checkShareAmounts(
    amounts: Map<String, String>,
    people: List<PersonOption>,
    amountMinor: Long?,
    currency: String,
): CheckedAmounts {
    val items = mutableListOf<ShareAmount>()
    var invalid = false
    for (person in people) {
        val text = cleanAmount(amounts[person.id].orEmpty())
        if (text.isEmpty()) continue
        val value = Money.parse(text, currency)
        when {
            value == null || value < 0 || value > MAX_COST_MINOR -> invalid = true
            value > 0 -> items += ShareAmount(person.id, value)
        }
    }
    val total = items.sumOf { it.amountMinor }
    val target = magnitudeOf(amountMinor)
    val error =
        when {
            invalid -> tr("cost_amount_invalid", "decimals" to Money.exponent(currency))
            items.isEmpty() -> tr("cost_shares_empty")
            target != null && total != target ->
                tr("cost_share_amounts_sum", "total" to Money.format(total, currency), "amount" to Money.format(target, currency))
            else -> null
        }
    return CheckedAmounts(items, total, target, invalid, error)
}

fun shareAmountsStatusText(
    checked: CheckedAmounts,
    currency: String,
): String? {
    val target = checked.targetMinor
    return when {
        checked.invalid -> checked.error
        target == null -> null
        checked.items.isEmpty() -> checked.error
        checked.totalMinor < target ->
            tr("cost_share_amounts_missing", "amount" to Money.format(target - checked.totalMinor, currency))
        checked.totalMinor > target ->
            tr("cost_share_amounts_over", "amount" to Money.format(checked.totalMinor - target, currency))
        else -> tr("cost_share_amounts_total_ok", "amount" to Money.format(target, currency))
    }
}

/**
 * The basis points the server stores next to exact parts (`sharesFromAmounts` of the web app): the largest-remainder
 * split of 10000 by the amounts, people in id order, and every person keeps at least 1, taken from the largest share.
 */
fun sharesFromAmounts(items: List<ShareAmount>): List<ShareBps> {
    if (items.isEmpty()) return emptyList()
    val sorted = items.sortedBy { it.userId }
    val bps = allocate(SHARE_BPS_TOTAL, sorted.map { it.amountMinor }).toMutableList()
    for (i in bps.indices) {
        if (bps[i] != 0L) continue
        var largest = 0
        for (j in 1 until bps.size) if (bps[j] > bps[largest]) largest = j
        bps[largest] -= 1
        bps[i] = 1
    }
    return sorted.mapIndexed { i, item -> ShareBps(item.userId, bps[i]) }
}

internal fun amountInputsOf(
    items: List<ShareAmount>,
    userIds: List<String>,
    currency: String,
): Map<String, String> {
    val byUser = items.associate { it.userId to it.amountMinor }
    return userIds.associateWith { id -> byUser[id]?.takeIf { it > 0 }?.let { Money.toInput(it, currency) } ?: "" }
}

internal fun amountSplitPreview(
    items: List<ShareAmount>,
    amountMinor: Long,
    currency: String,
    people: List<PersonOption>,
): List<ShareLine> {
    val bps = sharesFromAmounts(items).associate { it.userId to it.shareBps }
    return items.sortedBy { it.userId }.map { item ->
        ShareLine(
            userId = item.userId,
            name = people.firstOrNull { it.id == item.userId }?.name ?: tr("cost_person_unknown"),
            percent = tr("cost_percent", "value" to shareToInput(bps[item.userId] ?: 0)),
            amount = Money.format(if (amountMinor < 0) -item.amountMinor else item.amountMinor, currency),
        )
    }
}

internal data class CustomSplitInputs(
    val splitBy: String = SPLIT_BY_PERCENT,
    val percents: Map<String, String> = emptyMap(),
    val amounts: Map<String, String> = emptyMap(),
    val edited: Boolean = false,
) {
    val byAmount: Boolean get() = splitBy == SPLIT_BY_AMOUNT
}

internal fun CustomSplitInputs.withInput(
    userId: String,
    text: String,
): CustomSplitInputs =
    if (byAmount) {
        copy(amounts = amounts + (userId to text), edited = true)
    } else {
        copy(percents = percents + (userId to text), edited = true)
    }

/**
 * The inputs after switching to [splitBy]. The values of the way left behind are carried across when they add up, the
 * result books exactly the same parts of [amountMinor] (percent to amount always does; amount to percent only when the
 * percentages give back every part to the cent) and the person changed them since the last switch or has typed nothing
 * in the new way yet. Otherwise the new way shows its own inputs as they were.
 */
internal fun CustomSplitInputs.switchedTo(
    splitBy: String,
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    if (splitBy == this.splitBy || splitBy !in SPLIT_BY_VALUES) return this
    val switched = copy(splitBy = splitBy, edited = false)
    val waiting = if (splitBy == SPLIT_BY_AMOUNT) amounts else percents
    if (!edited && waiting.values.any { it.isNotBlank() }) return switched
    val target = magnitudeOf(amountMinor) ?: return switched
    val userIds = people.map { it.id }
    if (splitBy == SPLIT_BY_AMOUNT) {
        val checked = checkCustomShares(percents, people)
        if (checked.error != null) return switched
        val parts = amountsFor(target, checked.items).map { (userId, part) -> ShareAmount(userId, part) }
        return switched.copy(amounts = amountInputsOf(parts, userIds, currency))
    }
    val checked = checkShareAmounts(amounts, people, target, currency)
    val exact = if (checked.error == null) exactPercents(checked.items, target) else null
    return if (exact == null) switched else switched.copy(percents = shareInputsOf(exact, userIds))
}

internal fun CustomSplitInputs.spread(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    val userIds = people.map { it.id }
    if (!byAmount) return copy(percents = equalShareInputs(userIds), edited = true)
    val target = magnitudeOf(amountMinor) ?: return this
    if (userIds.isEmpty()) return this
    val parts = allocate(target, userIds.map { 1L }).mapIndexed { i, part -> ShareAmount(userIds[i], part) }
    return copy(amounts = amountInputsOf(parts, userIds, currency), edited = true)
}

internal fun CustomSplitInputs.restFor(
    userId: String,
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): Long? {
    if (!byAmount) return null
    val target = magnitudeOf(amountMinor) ?: return null
    val own = cleanAmount(amounts[userId].orEmpty())
    if (own.isNotEmpty() && Money.parse(own, currency) != 0L) return null
    val checked = checkShareAmounts(amounts, people, target, currency)
    if (checked.invalid) return null
    return (target - checked.totalMinor).takeIf { it > 0 }
}

internal fun CustomSplitInputs.withRest(
    userId: String,
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    val rest = restFor(userId, amountMinor, people, currency) ?: return this
    return copy(amounts = amounts + (userId to Money.toInput(rest, currency)), edited = true)
}

internal fun customSplitError(
    inputs: CustomSplitInputs,
    people: List<PersonOption>,
    amountMinor: Long?,
    currency: String,
): Pair<String, String>? =
    if (inputs.byAmount) {
        checkShareAmounts(inputs.amounts, people, amountMinor, currency).error?.let { "shareAmounts" to it }
    } else {
        checkCustomShares(inputs.percents, people).error?.let { "shares" to it }
    }

data class SplitFieldView(
    val userId: String,
    val label: String,
    val value: String,
    val restLabel: String?,
)

data class CustomSplitView(
    val splitBy: String,
    val byAmount: Boolean,
    val options: List<CostOption>,
    val currency: String,
    val fields: List<SplitFieldView>,
    val status: String?,
    val ok: Boolean,
    val spreadLabel: String,
    val canSpread: Boolean,
    val note: String?,
)

internal fun customSplitView(
    inputs: CustomSplitInputs,
    people: List<PersonOption>,
    amountMinor: Long?,
    currency: String,
): CustomSplitView {
    val byAmount = inputs.byAmount
    val values = if (byAmount) inputs.amounts else inputs.percents
    val fields =
        people.map { person ->
            SplitFieldView(
                userId = person.id,
                label = tr(if (byAmount) "cost_share_amounts_person" else "cost_shares_person", "name" to person.name),
                value = values[person.id].orEmpty(),
                restLabel =
                    inputs.restFor(person.id, amountMinor, people, currency)?.let {
                        tr("cost_share_amounts_rest", "amount" to Money.format(it, currency))
                    },
            )
        }
    val status: String?
    val ok: Boolean
    if (byAmount) {
        val checked = checkShareAmounts(inputs.amounts, people, amountMinor, currency)
        status = shareAmountsStatusText(checked, currency)
        ok = checked.error == null && checked.targetMinor != null
    } else {
        val checked = checkCustomShares(inputs.percents, people)
        status = sharesStatusText(checked)
        ok = checked.error == null
    }
    return CustomSplitView(
        splitBy = inputs.splitBy,
        byAmount = byAmount,
        options = SPLIT_BY_VALUES.map { CostOption(it, tr("cost_shares_by_$it")) },
        currency = currency,
        fields = fields,
        status = status,
        ok = ok,
        spreadLabel = tr("cost_shares_equalize"),
        canSpread = !byAmount || magnitudeOf(amountMinor) != null,
        note =
            if (!byAmount &&
                !inputs.edited &&
                amountsLostInPercent(inputs, people, amountMinor, currency)
            ) {
                tr("cost_share_amounts_not_convertible")
            } else {
                null
            },
    )
}

/**
 * A 400 of a server that does not know [field] yet: its strict schema refuses the key as unknown (`Unrecognized key:
 * "shareAmounts"`) instead of naming it among the field errors.
 */
internal fun refusedAsUnknown(
    e: UiError,
    field: String,
): Boolean {
    if (e.code != "invalid_request" || e.fields.containsKey(field)) return false
    val body = (e.details as? JsonObject)?.get("body") as? JsonObject ?: return false
    val messages = body["formErrors"] as? JsonArray ?: return false
    return messages.any { (it as? JsonPrimitive)?.content?.contains("\"$field\"") == true }
}

private fun magnitudeOf(amountMinor: Long?): Long? = amountMinor?.let(::abs)?.takeIf { it > 0 }

private fun exactPercents(
    items: List<ShareAmount>,
    target: Long,
): List<ShareBps>? {
    val bps = sharesFromAmounts(items)
    val back = amountsFor(target, bps).toMap()
    return if (items.all { back[it.userId] == it.amountMinor }) bps else null
}

private fun amountsLostInPercent(
    inputs: CustomSplitInputs,
    people: List<PersonOption>,
    amountMinor: Long?,
    currency: String,
): Boolean {
    val target = magnitudeOf(amountMinor) ?: return false
    val checked = checkShareAmounts(inputs.amounts, people, target, currency)
    return checked.error == null && exactPercents(checked.items, target) == null
}
