package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.i18n.tr
import kotlin.math.abs

/** The rate field was typed last: the converted amount follows it. */
const val CONVERT_BY_RATE = "rate"

/** The converted amount was typed last: the rate follows it. */
const val CONVERT_BY_AMOUNT = "amount"

/**
 * What the person typed to convert an entry or a payment in another currency into the household currency. Only the field typed
 * last ([typedIn]) is kept; the other one is worked out from it and the amount wherever it is shown (so it follows a change of
 * the amount), exactly as the server freezes it. [touched] says the person has been at the fields (also by clearing them), so a rate
 * remembered from an earlier entry is not offered again.
 */
internal data class ConversionInputs(
    val rate: String = "",
    val converted: String = "",
    val typedIn: String = "",
    val touched: Boolean = false,
)

/** A rate as typed: a comma counts as the point, blanks around it do not count. */
internal fun cleanRateText(text: String): String = text.trim().replace(',', '.')

internal fun ConversionInputs.withRate(text: String): ConversionInputs {
    val rate = cleanRateText(text)
    return ConversionInputs(rate = rate, converted = "", typedIn = if (rate.isEmpty()) "" else CONVERT_BY_RATE, touched = true)
}

internal fun ConversionInputs.withConverted(text: String): ConversionInputs =
    ConversionInputs(rate = "", converted = text, typedIn = if (cleanAmount(text).isEmpty()) "" else CONVERT_BY_AMOUNT, touched = true)

internal fun ConversionInputs.cleared(): ConversionInputs = ConversionInputs(touched = true)

/** The rate offered for [currency] before the person typed anything: what the household used last, when it is into the same currency. */
internal fun ConversionInputs.prefilled(rate: String?): ConversionInputs =
    if (rate == null || !isExchangeRate(rate)) ConversionInputs() else ConversionInputs(rate = rate, typedIn = CONVERT_BY_RATE)

/** The converted amount (always positive) as a minor-unit number of the household currency, from whichever field was typed. */
internal fun ConversionInputs.convertedMinor(
    amountMinor: Long?,
    currency: String,
    household: String,
): Long? =
    when (typedIn) {
        CONVERT_BY_RATE -> amountMinor?.let { convertBetween(abs(it), rate, currency, household, MAX_COST_MINOR) }
        CONVERT_BY_AMOUNT -> Money.parse(cleanAmount(converted), household)?.takeIf { it in 1..MAX_COST_MINOR }
        else -> null
    }

/** The rate, from whichever field was typed; null when it cannot be worked out yet. */
internal fun ConversionInputs.rateText(
    amountMinor: Long?,
    currency: String,
    household: String,
): String? =
    when (typedIn) {
        CONVERT_BY_RATE -> rate.takeIf { isExchangeRate(it) }
        CONVERT_BY_AMOUNT -> {
            val value = Money.parse(cleanAmount(converted), household)?.takeIf { it in 1..MAX_COST_MINOR }
            if (value == null ||
                amountMinor == null ||
                amountMinor == 0L
            ) {
                null
            } else {
                impliedRateBetween(abs(amountMinor), value, currency, household)
            }
        }
        else -> null
    }

/** Whether a conversion is asked for at all: another currency than the household's and something typed. */
internal fun ConversionInputs.applies(
    currency: String,
    household: String,
): Boolean = typedIn.isNotEmpty() && isCurrencyCode(currency) && currency != household

/** The field and the message of what is wrong with the conversion, as the server would name it (`exchangeRate`, `convertedAmountMinor`). */
internal fun conversionError(
    inputs: ConversionInputs,
    amountMinor: Long?,
    currency: String,
    household: String,
): Pair<String, String>? {
    if (!inputs.applies(currency, household)) return null
    when (inputs.typedIn) {
        CONVERT_BY_RATE -> {
            if (!isExchangeRate(inputs.rate)) return "exchangeRate" to tr("m_rate_invalid")
            if (amountMinor != null && inputs.convertedMinor(amountMinor, currency, household) == null) {
                return "exchangeRate" to tr("m_rate_result_invalid")
            }
        }
        CONVERT_BY_AMOUNT -> {
            val value = Money.parse(cleanAmount(inputs.converted), household)
            return when {
                value == null -> "convertedAmountMinor" to tr("cost_amount_invalid", "decimals" to Money.exponent(household))
                value <= 0 -> "convertedAmountMinor" to tr("cost_amount_zero")
                value > MAX_COST_MINOR ->
                    "convertedAmountMinor" to tr("cost_amount_too_large", "max" to Money.format(MAX_COST_MINOR, household))
                else -> null
            }
        }
    }
    return null
}

/** What goes into a request: the rate or the converted amount, never both; null for both when nothing is converted. */
internal data class ConversionRequest(
    val exchangeRate: String? = null,
    val convertedAmountMinor: Long? = null,
) {
    val isNone: Boolean get() = exchangeRate == null && convertedAmountMinor == null
}

internal fun ConversionInputs.request(
    amountMinor: Long?,
    currency: String,
    household: String,
): ConversionRequest {
    if (!applies(currency, household)) return ConversionRequest()
    return when (typedIn) {
        CONVERT_BY_RATE -> ConversionRequest(exchangeRate = rate.takeIf { isExchangeRate(it) })
        CONVERT_BY_AMOUNT -> ConversionRequest(convertedAmountMinor = convertedMinor(amountMinor, currency, household))
        else -> ConversionRequest()
    }
}

/** The two fields of a conversion as a screen draws them. */
data class ConversionView(
    val householdCurrency: String,
    val rateLabel: String,
    val rate: String,
    val convertedLabel: String,
    val converted: String,
    val rateError: String?,
    val convertedError: String?,
    /** What the conversion means for the entry, or why it does not count without one. */
    val hint: String,
    /** A rate or an amount is typed, so there is something to remove. */
    val canClear: Boolean,
)

/**
 * The conversion fields for an entry in [currency]; null when none is needed (the household's own currency, or an invalid code).
 * [shownConverted] is the amount to show for a rate that was not changed (what the server froze with the entry), else the amount
 * is worked out from the rate.
 */
internal fun conversionView(
    inputs: ConversionInputs,
    amountMinor: Long?,
    currency: String,
    household: String,
    errors: Map<String, String>,
    shownConverted: Long? = null,
): ConversionView? {
    if (!isCurrencyCode(currency) || currency == household) return null
    val converted = shownConverted ?: inputs.convertedMinor(amountMinor, currency, household)
    val convertedText =
        if (inputs.typedIn ==
            CONVERT_BY_AMOUNT
        ) {
            inputs.converted
        } else {
            converted?.let { Money.toInput(it, household) }.orEmpty()
        }
    val rateText = if (inputs.typedIn == CONVERT_BY_RATE) inputs.rate else inputs.rateText(amountMinor, currency, household).orEmpty()
    return ConversionView(
        householdCurrency = household,
        rateLabel = tr("m_cost_rate_label", "from" to currency, "to" to household),
        rate = rateText,
        convertedLabel = tr("m_cost_converted_label", "currency" to household),
        converted = convertedText,
        rateError = errors["exchangeRate"],
        convertedError = errors["convertedAmountMinor"],
        hint =
            if (inputs.typedIn.isEmpty()) {
                tr("m_cost_not_counted_hint", "currency" to household)
            } else {
                tr("m_cost_conversion_hint", "currency" to household)
            },
        canClear = inputs.typedIn.isNotEmpty(),
    )
}

/** What the entry or payment shows for a conversion: "EUR 100.00 = CHF 94.32 (Kurs 0.9432)", or null without one. */
fun conversionLine(
    amountMinor: Long,
    currency: String,
    convertedAmountMinor: Long?,
    convertedCurrency: String?,
    exchangeRate: String?,
): String? {
    if (convertedAmountMinor == null || convertedCurrency == null) return null
    val converted = Money.format(convertedAmountMinor, convertedCurrency)
    return if (exchangeRate == null) {
        tr("m_cost_converted_line", "amount" to Money.format(amountMinor, currency), "converted" to converted)
    } else {
        tr("m_cost_converted_line_rate", "amount" to Money.format(amountMinor, currency), "converted" to converted, "rate" to exchangeRate)
    }
}

/** What an update says about the conversion; both [Patch.Keep] leaves it to the server (it keeps or converts again at the stored rate). */
internal class ConversionPatch(
    val exchangeRate: Patch<String> = Patch.Keep,
    val convertedAmountMinor: Patch<Long> = Patch.Keep,
)

/** What an entry or a payment carries of a conversion, as the server answered it. */
internal class SavedConversion(
    val currency: String,
    val amountMinor: Long,
    val exchangeRate: String?,
    val convertedAmountMinor: Long?,
    val convertedCurrency: String?,
)

/**
 * The part of an update that changes the conversion. While the currency and the rate or amount are what the entry has,
 * nothing is sent (the server keeps it, and converts again at the stored rate when the amount changes); a conversion the
 * person took away is cleared with `null`; a conversion into a currency the household no longer uses does not count and is not cleared.
 */
internal fun conversionPatch(
    wanted: ConversionRequest,
    currency: String,
    amountMinor: Long,
    saved: SavedConversion,
    household: String,
): ConversionPatch {
    val sameCurrency = currency == saved.currency
    val hadConversion = saved.convertedAmountMinor != null && saved.convertedCurrency == household
    return when {
        wanted.isNone -> if (hadConversion && sameCurrency) ConversionPatch(exchangeRate = Patch.of(null)) else ConversionPatch()
        wanted.exchangeRate != null ->
            if (sameCurrency && hadConversion && wanted.exchangeRate == saved.exchangeRate) {
                ConversionPatch()
            } else {
                ConversionPatch(exchangeRate = Patch.of(wanted.exchangeRate))
            }
        else ->
            if (sameCurrency &&
                hadConversion &&
                abs(amountMinor) == abs(saved.amountMinor) &&
                wanted.convertedAmountMinor == saved.convertedAmountMinor?.let { abs(it) }
            ) {
                ConversionPatch()
            } else {
                ConversionPatch(convertedAmountMinor = Patch.of(wanted.convertedAmountMinor))
            }
    }
}
