package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.core.Money
import kotlin.math.abs

/*
 * Converting an amount into the household currency with a rate the person typed, in exact integer arithmetic (the same
 * rules as `src/lib/costs/exchange.ts`, which the server uses to freeze the conversion): no float ever touches money, and
 * the numbers can be larger than a Long holds on the way, so they are worked on as decimal strings.
 * A rate is a decimal string, "household units per 1 unit of the entry's currency" ("0.9432": 1 EUR is 0.9432 CHF), at most
 * RATE_INTEGER_DIGITS digits before the point and RATE_FRACTION_DIGITS after.
 */

const val RATE_INTEGER_DIGITS = 6
const val RATE_FRACTION_DIGITS = 12

/** The smallest and the largest rate that can be stored. */
const val MIN_RATE = "0.000000000001"
const val MAX_RATE = "999999.999999999999"

private val ratePattern = Regex("^[0-9]{1,$RATE_INTEGER_DIGITS}(?:\\.[0-9]{1,$RATE_FRACTION_DIGITS})?$")

/** The biggest divisor the long division below handles without overflowing a Long. */
private const val MAX_DIVISOR = 900_000_000_000_000_000L

/** Whether the text is a rate the server accepts: a plain decimal with a point, more than zero, within the digit caps. */
fun isExchangeRate(text: String): Boolean = ratePattern.matches(text) && text.any { it in '1'..'9' }

/**
 * The amount in the target currency: `|amountMinor| x rate`, shifted by the difference of the two currencies' minor-unit
 * digits, rounded half up (a refund rounds like the expense it reverses), with the amount's sign. Answers null when the
 * text is no rate or the result is zero or past [limit] minor units (the largest an entry may be).
 */
fun convertMinor(
    amountMinor: Long,
    rate: String,
    fromExponent: Int,
    toExponent: Int,
    limit: Long,
): Long? {
    if (!isExchangeRate(rate) || amountMinor == Long.MIN_VALUE) return null
    val (whole, fraction) = rate.split('.').let { it[0] to it.getOrElse(1) { "" } }
    val value = (whole + fraction).trimStart('0').ifEmpty { "0" }
    val product = multiply(abs(amountMinor).toString(), value) + "0".repeat(toExponent)
    val converted = shiftRounded(product, fraction.length + fromExponent)
    if (converted == "0" || converted.length > MAX_LONG_DIGITS) return null
    val magnitude = converted.toLong()
    if (magnitude > limit) return null
    return if (amountMinor < 0) -magnitude else magnitude
}

/**
 * The rate a converted amount implies, for display: `|converted| / |amount|` shifted by the minor-unit digits, rounded half
 * up to [RATE_FRACTION_DIGITS] places and written without trailing zeros ("0.9432", "1.1"). A rate outside what can be
 * stored is pulled to [MIN_RATE] or [MAX_RATE] (nobody exchanges at those; the number only has to stay a rate). Null for
 * amounts so large that a Long cannot hold the divisor (an entry may not be that large anyway).
 */
fun impliedRate(
    amountMinor: Long,
    convertedMinor: Long,
    fromExponent: Int,
    toExponent: Int,
): String? {
    if (amountMinor == Long.MIN_VALUE || convertedMinor == Long.MIN_VALUE) return null
    val amount = abs(amountMinor)
    val converted = abs(convertedMinor)
    if (amount == 0L || converted == 0L) return MIN_RATE
    var divisor = amount
    repeat(toExponent) {
        if (divisor > MAX_DIVISOR / 10) return null
        divisor *= 10
    }
    if (divisor > MAX_DIVISOR) return null
    val numerator = converted.toString() + "0".repeat(fromExponent + RATE_FRACTION_DIGITS)
    val (quotient, remainder) = divide(numerator, divisor)
    val rate = if (remainder * 2 >= divisor) add(quotient, "1") else quotient
    if (rate == "0") return MIN_RATE
    val digits = rate.padStart(RATE_FRACTION_DIGITS + 1, '0')
    val whole = digits.dropLast(RATE_FRACTION_DIGITS)
    if (whole.length > RATE_INTEGER_DIGITS) return MAX_RATE
    val fraction = digits.takeLast(RATE_FRACTION_DIGITS).trimEnd('0')
    return if (fraction.isEmpty()) whole else "$whole.$fraction"
}

/** [convertMinor] for two ISO 4217 codes. */
fun convertBetween(
    amountMinor: Long,
    rate: String,
    from: String,
    to: String,
    limit: Long,
): Long? = convertMinor(amountMinor, rate, Money.exponent(from), Money.exponent(to), limit)

/** [impliedRate] for two ISO 4217 codes. */
fun impliedRateBetween(
    amountMinor: Long,
    convertedMinor: Long,
    from: String,
    to: String,
): String? = impliedRate(amountMinor, convertedMinor, Money.exponent(from), Money.exponent(to))

private const val MAX_LONG_DIGITS = 18

/** Decimal strings of digits, no sign, no leading zeros (except "0"). */
private fun multiply(
    a: String,
    b: String,
): String {
    val out = IntArray(a.length + b.length)
    for (i in a.indices) {
        val x = a[a.length - 1 - i] - '0'
        for (j in b.indices) out[i + j] += x * (b[b.length - 1 - j] - '0')
    }
    var carry = 0
    for (k in out.indices) {
        val v = out[k] + carry
        out[k] = v % 10
        carry = v / 10
    }
    return digitsOf(out)
}

private fun add(
    a: String,
    b: String,
): String {
    val size = maxOf(a.length, b.length) + 1
    val out = IntArray(size)
    var carry = 0
    for (k in 0 until size) {
        val x = if (k < a.length) a[a.length - 1 - k] - '0' else 0
        val y = if (k < b.length) b[b.length - 1 - k] - '0' else 0
        val v = x + y + carry
        out[k] = v % 10
        carry = v / 10
    }
    return digitsOf(out)
}

/** The digits of [number] divided by ten to the power [places], rounded half up. */
private fun shiftRounded(
    number: String,
    places: Int,
): String {
    if (places <= 0) return number
    val half = "5" + "0".repeat(places - 1)
    val sum = add(number, half)
    return if (sum.length <= places) "0" else sum.dropLast(places)
}

/** Long division of a decimal string; the digit of the quotient stays below 10, so [divisor] up to [MAX_DIVISOR] cannot overflow. */
private fun divide(
    number: String,
    divisor: Long,
): Pair<String, Long> {
    var remainder = 0L
    val quotient = StringBuilder()
    for (c in number) {
        remainder = remainder * 10 + (c - '0')
        quotient.append((remainder / divisor).toInt())
        remainder %= divisor
    }
    return quotient.toString().trimStart('0').ifEmpty { "0" } to remainder
}

/** The least significant digit first to a string without leading zeros. */
private fun digitsOf(least: IntArray): String {
    var end = least.size - 1
    while (end > 0 && least[end] == 0) end--
    val text = StringBuilder()
    for (k in end downTo 0) text.append(('0' + least[k]))
    return text.toString()
}
