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
import ch.orellbuehler.hauswart.feature.costs.parseSharePercent
import ch.orellbuehler.hauswart.feature.costs.shareInputsOf
import ch.orellbuehler.hauswart.feature.costs.shareToInput
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.math.abs

const val SPLIT_BY_PERCENT = "percent"

const val SPLIT_BY_AMOUNT = "amount"

/** Whole numbers per person ("2 of 5 parts"): the app works the amounts out and sends them as exact amounts. */
const val SPLIT_BY_PARTS = "parts"

val SPLIT_BY_VALUES: List<String> = listOf(SPLIT_BY_PERCENT, SPLIT_BY_AMOUNT, SPLIT_BY_PARTS)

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

data class CheckedParts(
    /** Everybody with a positive number of parts, in the order of the people. */
    val weights: List<Pair<String, Long>>,
    val totalParts: Long,
    /** What each person bears: the amount divided by the parts, to the cent; a person whose part rounds to nothing is left out. */
    val items: List<ShareAmount>,
    val targetMinor: Long?,
    val invalid: Boolean,
    val error: String?,
)

/** The most parts a person can take, as on the server's side of the web app (`MAX_PARTS`). */
const val MAX_PARTS = 1_000_000L

private val wholeNumber = Regex("^[0-9]{1,7}$")

/**
 * Reads the parts of a split by parts: whole numbers, blank or 0 bears nothing. The amount is divided the way the server
 * divides a custom split (largest remainder over the people in id order, the earlier id first on a tie), so the preview is
 * the amount that is booked.
 */
fun checkShareParts(
    parts: Map<String, String>,
    people: List<PersonOption>,
    amountMinor: Long?,
): CheckedParts {
    val weights = mutableListOf<Pair<String, Long>>()
    var invalid = false
    for (person in people) {
        val text = parts[person.id].orEmpty().trim()
        if (text.isEmpty()) continue
        val number = if (wholeNumber.matches(text)) text.toLong() else null
        if (number == null || number > MAX_PARTS) {
            invalid = true
            continue
        }
        if (number > 0) weights += person.id to number
    }
    val target = magnitudeOf(amountMinor)
    val items =
        if (target != null && weights.isNotEmpty() && !invalid) {
            val sorted = weights.sortedBy { it.first }
            allocate(target, sorted.map { it.second })
                .mapIndexed { i, part -> ShareAmount(sorted[i].first, part) }
                .filter { it.amountMinor > 0 }
        } else {
            emptyList()
        }
    val error =
        when {
            invalid -> tr("m_split_parts_invalid")
            weights.isEmpty() -> tr("cost_shares_empty")
            else -> null
        }
    return CheckedParts(weights, weights.sumOf { it.second }, items, target, invalid, error)
}

fun sharePartsStatusText(
    checked: CheckedParts,
    currency: String,
): String? =
    when {
        checked.error != null -> checked.error
        checked.targetMinor == null -> tr("m_split_parts_count", "parts" to checked.totalParts)
        else -> tr("m_split_parts_total", "parts" to checked.totalParts, "amount" to Money.format(checked.targetMinor, currency))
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
            name = people.firstOrNull { it.id == item.userId }?.label ?: tr("cost_person_unknown"),
            percent = tr("cost_percent", "value" to shareToInput(bps[item.userId] ?: 0)),
            amount = Money.format(if (amountMinor < 0) -item.amountMinor else item.amountMinor, currency),
        )
    }
}

/**
 * What the person typed for a custom split. All ways keep their own texts. [typedIn] is the way the person last typed
 * into ("" while nothing was typed): its values are theirs and stay as they are; the other ways follow them wherever
 * that books exactly the same parts. Amounts nobody typed are worked out again from what was typed (percentages or parts),
 * so they follow a change of the amount.
 */
internal data class CustomSplitInputs(
    val splitBy: String = SPLIT_BY_PERCENT,
    val percents: Map<String, String> = emptyMap(),
    val amounts: Map<String, String> = emptyMap(),
    val typedIn: String = "",
    val parts: Map<String, String> = emptyMap(),
) {
    val byAmount: Boolean get() = splitBy == SPLIT_BY_AMOUNT
    val byParts: Boolean get() = splitBy == SPLIT_BY_PARTS

    /** The split is sent as exact amounts (typed or worked out from the parts). */
    val sendsAmounts: Boolean get() = byAmount || byParts
}

internal fun CustomSplitInputs.normalized(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    if (!byAmount || typedIn == SPLIT_BY_AMOUNT) return this
    return amountsOfSource(amountMinor, people, currency)?.let { copy(amounts = it) } ?: this
}

internal fun CustomSplitInputs.withInput(
    userId: String,
    text: String,
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    val shown = normalized(amountMinor, people, currency)
    return when {
        byAmount -> shown.copy(amounts = shown.amounts + (userId to text), typedIn = SPLIT_BY_AMOUNT)
        byParts -> shown.copy(parts = shown.parts + (userId to text), typedIn = SPLIT_BY_PARTS)
        else -> shown.copy(percents = shown.percents + (userId to text), typedIn = SPLIT_BY_PERCENT)
    }
}

/**
 * The inputs for another way of typing a split. The way the person typed into last stays theirs: another way is refilled
 * from it only where that books exactly the same parts. Parts the person typed leave as the amounts they come to
 * ([leavingParts]); parts are entered with a start taken from the split as it stands ([seededParts]), which changes
 * nothing of what the person typed before, so looking at parts and going back loses nothing.
 */
internal fun CustomSplitInputs.switchedTo(
    splitBy: String,
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    if (splitBy == this.splitBy || splitBy !in SPLIT_BY_VALUES) return this
    if (byParts) return leavingParts(amountMinor, people, currency).switchedTo(splitBy, amountMinor, people, currency)
    if (splitBy == SPLIT_BY_PARTS) {
        val shown = normalized(amountMinor, people, currency)
        val parts =
            if (typedIn == SPLIT_BY_PARTS) {
                shown.parts
            } else {
                partsStillTrue(amountMinor, people, currency) ?: seededParts(amountMinor, people, currency)
            }
        return shown.copy(splitBy = splitBy, parts = parts)
    }
    val switched = normalized(amountMinor, people, currency).copy(splitBy = splitBy)
    if (typedIn == splitBy) return switched
    if (splitBy == SPLIT_BY_AMOUNT) {
        return amountsOfSource(amountMinor, people, currency)?.let { switched.copy(amounts = it) } ?: switched
    }
    val target = magnitudeOf(amountMinor) ?: return switched
    val checked = checkShareAmounts(switched.amounts, people, target, currency)
    val exact = if (checked.error == null) exactPercents(checked.items, target) else null
    return if (exact == null) switched else switched.copy(percents = shareInputsOf(exact, people.map { it.id }))
}

/**
 * What leaving parts for another way starts from: parts the person typed are worked out into amounts (they are the exact
 * split they stand for); parts that were only a start change nothing (the way the person typed before is still theirs).
 */
private fun CustomSplitInputs.leavingParts(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    if (typedIn == SPLIT_BY_PARTS) {
        val checked = checkShareParts(parts, people, amountMinor)
        if (checked.error == null && checked.items.isNotEmpty()) {
            return copy(
                splitBy = SPLIT_BY_AMOUNT,
                amounts = amountInputsOf(checked.items, people.map { it.id }, currency),
                typedIn = SPLIT_BY_AMOUNT,
            )
        }
    }
    return copy(splitBy = if (typedIn == SPLIT_BY_AMOUNT) SPLIT_BY_AMOUNT else SPLIT_BY_PERCENT)
}

/**
 * The parts the person typed before leaving parts, while the amounts typed since still come to exactly what they give: the
 * way back to parts shows the parts that made them (2 : 1) and not a new proportion worked out from the amounts.
 */
private fun CustomSplitInputs.partsStillTrue(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): Map<String, String>? {
    val target = magnitudeOf(amountMinor)
    if (parts.isEmpty() || typedIn != SPLIT_BY_AMOUNT || target == null) return null
    val typed = checkShareParts(parts, people, target)
    val read = checkShareAmounts(amounts, people, target, currency)
    if (typed.error != null || read.error != null) return null
    val same =
        typed.items.size == read.items.size &&
            typed.items.all { item -> read.items.firstOrNull { it.userId == item.userId }?.amountMinor == item.amountMinor }
    return parts.takeIf { same }
}

/** The biggest number a start for parts may have: 60 % / 40 % is 3 : 2, but 33.33 / 66.67 is not worth reading as parts. */
private const val MAX_SEED_PART = 100L

private tailrec fun gcd(
    a: Long,
    b: Long,
): Long = if (b == 0L) a else gcd(b, a % b)

/** Small whole numbers in the proportion of [values], or null when they do not reduce to anything readable. */
internal fun reducedParts(values: List<Long>): List<Long>? {
    val divisor = values.fold(0L) { acc, value -> gcd(acc, value) }
    if (divisor == 0L) return null
    val reduced = values.map { it / divisor }
    return reduced.takeIf { it.max() <= MAX_SEED_PART }
}

/**
 * The parts to start from when the person switches to parts: the proportion of what the split says now (percentages or
 * amounts) where that reduces to small numbers, else everybody one.
 */
private fun CustomSplitInputs.seededParts(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): Map<String, String> {
    val shown = normalized(amountMinor, people, currency)
    val weights =
        if (shown.byAmount) {
            checkShareAmounts(shown.amounts, people, null, currency).takeIf { !it.invalid }?.items?.map { it.userId to it.amountMinor }
        } else {
            percentWeights(shown.percents, people)
        }.orEmpty()
    val reduced = reducedParts(weights.map { it.second }) ?: return equalParts(people)
    val byId = weights.mapIndexed { i, weight -> weight.first to reduced[i] }.toMap()
    return people.associate { it.id to (byId[it.id]?.toString() ?: "") }
}

/** The basis points each person typed, null while a text cannot be read. */
private fun percentWeights(
    percents: Map<String, String>,
    people: List<PersonOption>,
): List<Pair<String, Long>>? {
    val weights = mutableListOf<Pair<String, Long>>()
    for (person in people) {
        val text = percents[person.id].orEmpty().trim()
        if (text.isEmpty()) continue
        val bps = parseSharePercent(text) ?: return null
        if (bps > 0) weights += person.id to bps
    }
    return weights
}

internal fun CustomSplitInputs.spread(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): CustomSplitInputs {
    val userIds = people.map { it.id }
    if (byParts) return copy(parts = equalParts(people), typedIn = SPLIT_BY_PARTS)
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

/** The exact amounts of a split by amount or by parts, as the request carries them; empty while they cannot be worked out. */
internal fun CustomSplitInputs.amountItems(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): List<ShareAmount> =
    if (byParts) {
        checkShareParts(parts, people, amountMinor).items
    } else {
        checkShareAmounts(normalized(amountMinor, people, currency).amounts, people, amountMinor, currency).items
    }

internal fun customSplitError(
    inputs: CustomSplitInputs,
    people: List<PersonOption>,
    amountMinor: Long?,
    currency: String,
): Pair<String, String>? =
    when {
        inputs.byParts -> {
            val checked = checkShareParts(inputs.parts, people, amountMinor)
            (checked.error ?: if (checked.targetMinor != null && checked.items.isEmpty()) tr("cost_shares_empty") else null)?.let {
                "shareAmounts" to it
            }
        }
        inputs.byAmount ->
            checkShareAmounts(inputs.normalized(amountMinor, people, currency).amounts, people, amountMinor, currency).error?.let {
                "shareAmounts" to it
            }
        else -> checkCustomShares(inputs.percents, people).error?.let { "shares" to it }
    }

data class SplitFieldView(
    val userId: String,
    val label: String,
    val value: String,
    val restLabel: String?,
    /** For a split by parts: what the person's parts come to, "CHF 33.34"; null while it cannot be worked out. */
    val shownAmount: String? = null,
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
    /** The fields take whole numbers (parts), not amounts or percentages with decimals. */
    val byParts: Boolean = false,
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
    val byParts = inputs.byParts
    val checkedParts = if (byParts) checkShareParts(inputs.parts, people, amountMinor) else null
    val shownByPerson = checkedParts?.items?.associate { it.userId to it.amountMinor }.orEmpty()
    val values =
        when {
            byAmount -> inputs.amounts
            byParts -> inputs.parts
            else -> inputs.percents
        }
    val fields =
        people.map { person ->
            SplitFieldView(
                userId = person.id,
                label =
                    tr(
                        when {
                            byAmount -> "cost_share_amounts_person"
                            byParts -> "m_split_parts_person"
                            else -> "cost_shares_person"
                        },
                        "name" to person.label,
                    ),
                value = values[person.id].orEmpty(),
                restLabel =
                    inputs.restFor(person.id, amountMinor, people, currency)?.let {
                        tr("cost_share_amounts_rest", "amount" to Money.format(it, currency))
                    },
                shownAmount = shownByPerson[person.id]?.let { Money.format(it, currency) },
            )
        }
    val status: String?
    val ok: Boolean
    if (checkedParts != null) {
        status = sharePartsStatusText(checkedParts, currency)
        ok = checkedParts.error == null && checkedParts.targetMinor != null && checkedParts.items.isNotEmpty()
    } else if (byAmount) {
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
        options =
            SPLIT_BY_VALUES.map {
                CostOption(it, if (it == SPLIT_BY_PARTS) tr("m_shares_by_parts") else tr("cost_shares_by_$it"))
            },
        currency = currency,
        fields = fields,
        status = status,
        ok = ok,
        spreadLabel = tr("cost_shares_equalize"),
        canSpread = byParts || !byAmount || magnitudeOf(amountMinor) != null,
        note = if (amountsLostInPercent(inputs, people, amountMinor, currency)) tr("cost_share_amounts_not_convertible") else null,
        warning = if (inputs.sendsAmounts && amountsUnsupported) tr("cost_share_amounts_unsupported") else null,
        byParts = byParts,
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

internal fun magnitudeOf(amountMinor: Long?): Long? = amountMinor?.let(::abs)?.takeIf { it > 0 }

/** The amount texts the typed percentages stand for, to the cent; null while they cannot be read. */
private fun CustomSplitInputs.amountsOfSource(
    amountMinor: Long?,
    people: List<PersonOption>,
    currency: String,
): Map<String, String>? {
    if (typedIn == SPLIT_BY_AMOUNT) return amounts
    val target = magnitudeOf(amountMinor) ?: return null
    val checked = checkCustomShares(percents, people)
    if (checked.error != null) return null
    val items = amountsFor(target, checked.items).map { (userId, part) -> ShareAmount(userId, part) }
    return amountInputsOf(items, people.map { it.id }, currency)
}

/** "1" for everybody: the start of a split by parts is an equal one. */
private fun equalParts(people: List<PersonOption>): Map<String, String> = people.associate { it.id to "1" }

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
    if (inputs.splitBy != SPLIT_BY_PERCENT || inputs.typedIn != SPLIT_BY_AMOUNT) return false
    val target = magnitudeOf(amountMinor) ?: return false
    val source = inputs.amountsOfSource(amountMinor, people, currency) ?: return false
    val checked = checkShareAmounts(source, people, target, currency)
    return checked.error == null && exactPercents(checked.items, target) == null
}
