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
    var negative = false
    var tooLarge = false
    for (person in people) {
        val text = cleanAmount(amounts[person.id].orEmpty())
        if (text.isEmpty()) continue
        val value = Money.parse(text, currency)
        when {
            value == null -> invalid = true
            value < 0 -> negative = true
            value > MAX_COST_MINOR -> tooLarge = true
            value > 0 -> items += ShareAmount(person.id, value)
        }
    }
    val total = items.sumOf { it.amountMinor }
    val target = magnitudeOf(amountMinor)
    val error =
        when {
            invalid -> tr("cost_amount_invalid", "decimals" to Money.exponent(currency))
            negative -> tr("cost_share_amounts_negative")
            tooLarge -> tr("cost_amount_too_large", "max" to Money.format(MAX_COST_MINOR, currency))
            items.isEmpty() -> tr("cost_shares_empty")
            target != null && total != target ->
                tr("cost_share_amounts_sum", "total" to Money.format(total, currency), "amount" to Money.format(target, currency))
            else -> null
        }
    return CheckedAmounts(items, total, target, invalid || negative || tooLarge, error)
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
 * The basis points the server stores next to exact parts, as `sharesFromAmounts` in `src/lib/server/costs/split.ts`
 * derives them. People in user id order; round by round, 10000 less one for every reserved person is split among the
 * others by their amounts (largest remainder, the earlier id first on a tie). When nobody of them got 0 that is the
 * result and every reserved person gets exactly 1; otherwise everybody who got 0 is reserved too and the round repeats.
 */
fun sharesFromAmounts(items: List<ShareAmount>): List<ShareBps> {
    if (items.isEmpty()) return emptyList()
    val sorted = items.sortedBy { it.userId }
    val reserved = BooleanArray(sorted.size)
    while (true) {
        val open = sorted.indices.filter { !reserved[it] }
        val points = allocate(SHARE_BPS_TOTAL - (sorted.size - open.size), open.map { sorted[it].amountMinor })
        val empty = open.filterIndexed { j, _ -> points[j] == 0L }
        if (empty.isEmpty()) {
            val bps = open.mapIndexed { j, i -> i to points[j] }.toMap()
            return sorted.mapIndexed { i, item -> ShareBps(item.userId, bps[i] ?: 1L) }
        }
        empty.forEach { reserved[it] = true }
    }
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

/**
 * What the person typed for a custom split. Both ways keep their own texts. [typedIn] is the way the person last typed
 * into ("" while nothing was typed): its values are theirs and stay as they are; the other way follows them wherever
 * that books exactly the same parts. Amounts nobody typed are worked out again from the percentages, so they follow a
 * change of the amount.
 */
internal data class CustomSplitInputs(
    val splitBy: String = SPLIT_BY_PERCENT,
    val percents: Map<String, String> = emptyMap(),
    val amounts: Map<String, String> = emptyMap(),
    val typedIn: String = "",
) {
    val byAmount: Boolean get() = splitBy == SPLIT_BY_AMOUNT
}

internal fun CustomSplitInputs.normalized(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    if (!byAmount || typedIn == SPLIT_BY_AMOUNT) return this
    return percentsAsAmounts(amountMinor, people, currency)?.let { copy(amounts = it) } ?: this
}

internal fun CustomSplitInputs.withInput(
    userId: String,
    text: String,
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    val shown = normalized(amountMinor, people, currency)
    return if (byAmount) {
        shown.copy(amounts = shown.amounts + (userId to text), typedIn = SPLIT_BY_AMOUNT)
    } else {
        shown.copy(percents = shown.percents + (userId to text), typedIn = SPLIT_BY_PERCENT)
    }
}

internal fun CustomSplitInputs.switchedTo(
    splitBy: String,
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    if (splitBy == this.splitBy || splitBy !in SPLIT_BY_VALUES) return this
    val switched = normalized(amountMinor, people, currency).copy(splitBy = splitBy)
    if (typedIn == splitBy) return switched
    if (splitBy == SPLIT_BY_AMOUNT) {
        return switched.percentsAsAmounts(amountMinor, people, currency)?.let { switched.copy(amounts = it) } ?: switched
    }
    val target = magnitudeOf(amountMinor) ?: return switched
    val checked = checkShareAmounts(switched.amounts, people, target, currency)
    val exact = if (checked.error == null) exactPercents(checked.items, target) else null
    return if (exact == null) switched else switched.copy(percents = shareInputsOf(exact, people.map { it.id }))
}

internal fun CustomSplitInputs.spread(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    val userIds = people.map { it.id }
    if (!byAmount) return copy(percents = equalShareInputs(userIds), typedIn = SPLIT_BY_PERCENT)
    val target = magnitudeOf(amountMinor) ?: return this
    if (userIds.isEmpty()) return this
    val parts = allocate(target, userIds.map { 1L }).mapIndexed { i, part -> ShareAmount(userIds[i], part) }
    return copy(amounts = amountInputsOf(parts, userIds, currency), typedIn = SPLIT_BY_AMOUNT)
}

internal fun CustomSplitInputs.restFor(
    userId: String,
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): Long? {
    if (!byAmount) return null
    val target = magnitudeOf(amountMinor) ?: return null
    val shown = normalized(amountMinor, people, currency).amounts
    val own = cleanAmount(shown[userId].orEmpty())
    if (own.isNotEmpty() && Money.parse(own, currency) != 0L) return null
    val checked = checkShareAmounts(shown, people, target, currency)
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
    val shown = normalized(amountMinor, people, currency)
    return shown.copy(amounts = shown.amounts + (userId to Money.toInput(rest, currency)), typedIn = SPLIT_BY_AMOUNT)
}

internal fun customSplitError(
    inputs: CustomSplitInputs,
    people: List<PersonOption>,
    amountMinor: Long?,
    currency: String,
): Pair<String, String>? =
    if (inputs.byAmount) {
        checkShareAmounts(inputs.normalized(amountMinor, people, currency).amounts, people, amountMinor, currency).error?.let {
            "shareAmounts" to it
        }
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
    val warning: String?,
)

internal fun customSplitView(
    split: CustomSplitInputs,
    people: List<PersonOption>,
    amountMinor: Long?,
    currency: String,
    amountsUnsupported: Boolean,
): CustomSplitView {
    val inputs = split.normalized(amountMinor, people, currency)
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
        note = if (amountsLostInPercent(inputs, people, amountMinor, currency)) tr("cost_share_amounts_not_convertible") else null,
        warning = if (byAmount && amountsUnsupported) tr("cost_share_amounts_unsupported") else null,
    )
}

/**
 * A 400 of a server that does not know [field] yet: its strict schema refuses the key as unknown instead of naming it
 * among the field errors. Newer servers list such keys in `unknownKeys`; released ones up to 0.4.0 only say it in the
 * message text (`Unrecognized key: "shareAmounts"`).
 */
internal fun refusedAsUnknown(
    e: UiError,
    field: String,
): Boolean {
    if (e.code != "invalid_request" || e.fields.containsKey(field)) return false
    val body = (e.details as? JsonObject)?.get("body") as? JsonObject ?: return false
    (body["unknownKeys"] as? JsonArray)?.let { keys -> return keys.any { (it as? JsonPrimitive)?.content == field } }
    val messages = body["formErrors"] as? JsonArray ?: return false
    return messages.any { (it as? JsonPrimitive)?.content?.contains("\"$field\"") == true }
}

private fun magnitudeOf(amountMinor: Long?): Long? = amountMinor?.let(::abs)?.takeIf { it > 0 }

private fun CustomSplitInputs.percentsAsAmounts(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): Map<String, String>? {
    val target = magnitudeOf(amountMinor) ?: return null
    val checked = checkCustomShares(percents, people)
    if (checked.error != null) return null
    val parts = amountsFor(target, checked.items).map { (userId, part) -> ShareAmount(userId, part) }
    return amountInputsOf(parts, people.map { it.id }, currency)
}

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
    if (inputs.byAmount || inputs.typedIn != SPLIT_BY_AMOUNT) return false
    val target = magnitudeOf(amountMinor) ?: return false
    val checked = checkShareAmounts(inputs.amounts, people, target, currency)
    return checked.error == null && exactPercents(checked.items, target) == null
}
