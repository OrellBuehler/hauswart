package ch.orellbuehler.hauswart.feature.forecast

import ch.orellbuehler.hauswart.api.generated.CostForecast
import ch.orellbuehler.hauswart.api.generated.CostForecastItem
import ch.orellbuehler.hauswart.api.generated.CostForecastMonth
import ch.orellbuehler.hauswart.api.generated.CostForecastPayment
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.monthName
import ch.orellbuehler.hauswart.feature.applink.AppLink
import ch.orellbuehler.hauswart.feature.applink.LINK_ASSET
import ch.orellbuehler.hauswart.feature.applink.LINK_COST
import ch.orellbuehler.hauswart.feature.applink.LINK_POLICY
import ch.orellbuehler.hauswart.feature.applink.LINK_RECURRING
import ch.orellbuehler.hauswart.feature.applink.LINK_TASK
import ch.orellbuehler.hauswart.i18n.tr

/*
 * The words and the grouping of the cost forecast, as in the web app (`src/lib/costs/forecast.ts`, which has the same cases in
 * its test). What counts and what is estimated is the server's decision (`.claude/rules/costs-forecast.md`).
 */

/** How sure an amount is: agreed, a guess, or agreed for some of the payments only. */
const val CERTAINTY_CERTAIN = "certain"
const val CERTAINTY_ESTIMATED = "estimated"
const val CERTAINTY_MIXED = "mixed"

internal const val SOURCE_TASK = "task"
internal const val SOURCE_REPLACEMENT = "replacement"
internal const val STATE_COUNTED = "counted"
internal const val STATE_POSSIBLE = "possible"
internal const val STATE_NO_AMOUNT = "no_amount"
internal const val STATE_DUPLICATE = "duplicate"
internal const val STATE_EXCLUDED = "excluded"

/** What a line is about. A source or area of a newer server is shown as it is. */
fun forecastAreaLabel(area: String): String = if (area in CostForecastItem.AREA_VALUES) tr("forecast_area_$area") else area

internal fun sourceLabel(source: String): String = if (source in CostForecastItem.SOURCE_VALUES) tr("forecast_source_$source") else source

internal fun keyOf(item: CostForecastItem): String = "${item.source}:${item.ref}"

internal fun certaintyOf(item: CostForecastItem): String =
    when (item.payments.count { it.certain }) {
        0 -> CERTAINTY_ESTIMATED
        item.payments.size -> CERTAINTY_CERTAIN
        else -> CERTAINTY_MIXED
    }

internal fun totalOf(month: CostForecastMonth): Long = month.certainMinor + month.estimatedMinor

/** The month the screen opens with (`YYYY-MM`): the first one with a payment, or else the first. */
internal fun firstMonth(months: List<CostForecastMonth>): String =
    (months.firstOrNull { totalOf(it) > 0 } ?: months.firstOrNull())?.month.orEmpty()

private val chartSteps = listOf(10L, 15L, 20L, 30L, 40L, 50L, 60L, 80L, 100L)

/** A round amount at or above the highest month: the line at the top of the chart. */
internal fun chartTop(months: List<CostForecastMonth>): Long {
    val highest = months.maxOfOrNull(::totalOf) ?: 0L
    if (highest <= 0) return 0
    var power = 1L
    while (power * 10 <= highest) power *= 10
    return chartSteps.map { (it * power + 5) / 10 }.first { it >= highest }
}

/** "Januar 2027", of a month or a date in it. */
internal fun monthTitle(month: String): String = "${monthName(monthNumber(month))} ${month.take(4)}"

internal fun monthNumber(month: String): Int =
    month
        .drop(5)
        .take(2)
        .toIntOrNull()
        ?.coerceIn(1, 12) ?: 1

/** The part of a month that is inside the forecast, for the first and the last one: "ab 29.12.2026". */
internal fun monthPart(month: CostForecastMonth): String =
    when {
        !month.from.endsWith("-01") -> tr("forecast_month_from", "date" to Dates.format(month.from))
        Dates.addDays(month.to, 1).endsWith("-01") -> ""
        else -> tr("forecast_month_to", "date" to Dates.format(month.to))
    }

/** A month in words, for its column in the chart. */
internal fun monthSummary(
    month: CostForecastMonth,
    currency: String,
): String {
    val title = monthTitle(month.month)
    val total = totalOf(month)
    if (total == 0L) return tr("forecast_month_nothing", "month" to title)
    val amount = Money.format(total, currency)
    return if (month.estimatedMinor == 0L) {
        tr("forecast_month_certain", "month" to title, "amount" to amount)
    } else {
        tr(
            "forecast_month_estimated",
            "month" to title,
            "amount" to amount,
            "estimated" to Money.format(month.estimatedMinor, currency),
        )
    }
}

/** What the amount of a line is based on: "Geschätzt nach den letzten 3 Zahlungen". */
internal fun basisText(item: CostForecastItem): String {
    val certainty = certaintyOf(item)
    if (certainty == CERTAINTY_CERTAIN) return if (item.source == "bill") tr("forecast_basis_bill") else tr("forecast_certain")
    val count = item.basedOn ?: 1L
    val from =
        when (item.basis) {
            "fixed" -> tr("forecast_basis_premium")
            "expected" -> tr("forecast_basis_expected")
            "past_payments" -> tr("forecast_basis_past_payments", "count" to count)
            "past_costs" -> tr("forecast_basis_past_costs", "count" to count)
            "parts" -> tr("forecast_basis_parts")
            "purchase_price" -> tr("forecast_basis_purchase_price")
            else -> return tr("forecast_estimated")
        }
    return if (certainty == CERTAINTY_MIXED) {
        tr("forecast_partly_estimated_from", "from" to from)
    } else {
        tr("forecast_estimated_from", "from" to from)
    }
}

/** When it is paid: "12 × CHF 50.00, nächste am 01.01.2027". */
internal fun rhythmText(item: CostForecastItem): String {
    val first = item.payments.firstOrNull() ?: return ""
    if (item.source == SOURCE_REPLACEMENT) return tr("forecast_about", "month" to monthTitle(first.date))
    val date = Dates.format(first.date)
    val count = item.payments.size
    if (count == 1) return tr("forecast_once", "date" to date)
    return if (item.payments.all { it.amountMinor == first.amountMinor }) {
        tr("forecast_times", "count" to count, "amount" to Money.format(first.amountMinor ?: 0, item.currency), "date" to date)
    } else {
        tr("forecast_payments", "count" to count, "date" to date)
    }
}

/** How old a device is and how long it lasts: "Seit 01.03.2010, hält üblicherweise 15 Jahre". */
internal fun lifeText(item: CostForecastItem): String {
    val life = item.life ?: return ""
    val key = if (life.entered) "forecast_life_entered" else "forecast_life_usual"
    return tr(key, "since" to Dates.format(life.since), "count" to life.years)
}

/** Why a line is in no total; empty for one that is not left out. */
internal fun leftOutText(item: CostForecastItem): String =
    when (item.state) {
        STATE_DUPLICATE ->
            item.duplicateOf?.let { tr("forecast_reason_duplicate", "title" to it.title, "source" to sourceLabel(it.source)) }.orEmpty()
        STATE_EXCLUDED -> tr("forecast_reason_excluded")
        "other_currency" -> tr("forecast_reason_other_currency", "currency" to item.currency)
        "not_expense" -> tr("forecast_reason_not_expense")
        else -> ""
    }

/** The screen a line comes from; null for a source of a newer server. */
internal fun linkOf(item: CostForecastItem): AppLink? =
    when (item.source) {
        "recurring" -> AppLink(LINK_RECURRING, item.ref)
        "insurance" -> AppLink(LINK_POLICY, item.ref)
        "history" -> item.entryId?.let { AppLink(LINK_COST, it) }
        SOURCE_REPLACEMENT -> AppLink(LINK_ASSET, item.ref)
        SOURCE_TASK, "bill" -> AppLink(LINK_TASK, item.ref)
        else -> null
    }

private val shownStates = setOf(STATE_COUNTED, STATE_POSSIBLE, STATE_NO_AMOUNT)

/** One thing that costs, ready to show. */
data class ForecastLine(
    val key: String,
    val source: String,
    val ref: String,
    val title: String,
    /** The sum of its payments, or "Preis unbekannt". */
    val amount: String,
    /** The amount is known and counts, now or when the device fails: it stands out. */
    val strong: Boolean,
    /** A `CERTAINTY_` value; empty for a line without an amount and for one that is left out. */
    val certainty: String,
    /** Under the title, one line each: where the amount comes from, how old the device is, when it is paid. */
    val basis: String,
    val life: String,
    val rhythm: String,
    /** Why it is left out, with what it is: "Frühere Zahlungen · Schon enthalten in ..."; empty for a line that is not. */
    val reason: String,
    val link: AppLink?,
    val canExclude: Boolean,
    /** "Trotzdem zählen" or "Wieder mitzählen"; null when nothing the household decides would count it. */
    val countLabel: String?,
    /** "Lebensdauer und Preis" or "Erwartete Kosten"; null for a line whose values are not entered here. */
    val editLabel: String?,
    /** Only the price is missing: the row asks for it with a button. */
    val asksPrice: Boolean,
)

internal fun lineOf(item: CostForecastItem): ForecastLine {
    val leftOut = item.state !in shownStates
    val amount = item.amountMinor?.let { if (item.payments.isEmpty()) it else item.totalMinor }
    val editLabel =
        when {
            leftOut -> null
            item.source == SOURCE_REPLACEMENT -> tr("forecast_edit_device")
            item.source == SOURCE_TASK -> tr("forecast_edit_task")
            else -> null
        }
    return ForecastLine(
        key = keyOf(item),
        source = item.source,
        ref = item.ref,
        title = item.title,
        amount = amount?.let { Money.format(it, item.currency) } ?: tr("forecast_basis_unknown"),
        strong = !leftOut && amount != null,
        certainty = if (leftOut || amount == null) "" else certaintyOf(item),
        basis = if (leftOut || amount == null) "" else basisText(item),
        life = if (leftOut) "" else lifeText(item),
        rhythm = if (leftOut) "" else rhythmText(item),
        reason =
            if (leftOut) {
                listOf(sourceLabel(item.source), leftOutText(item)).filter { it.isNotEmpty() }.joinToString(" · ")
            } else {
                ""
            },
        link = linkOf(item),
        canExclude = !leftOut,
        countLabel =
            when (item.state) {
                STATE_DUPLICATE -> tr("forecast_include")
                STATE_EXCLUDED -> tr("forecast_restore")
                else -> null
            },
        editLabel = editLabel,
        asksPrice = editLabel != null && amount == null,
    )
}

/** The lines of one area with their sum. */
data class ForecastAreaView(
    val area: String,
    val label: String,
    val total: String,
    val lines: List<ForecastLine>,
)

/** What counts, the largest area first and the largest line first. */
internal fun areasOf(forecast: CostForecast): List<ForecastAreaView> {
    val counted = forecast.items.filter { it.state == STATE_COUNTED }
    return forecast.areas
        .sortedByDescending { it.certainMinor + it.estimatedMinor }
        .map { area ->
            ForecastAreaView(
                area = area.area,
                label = forecastAreaLabel(area.area),
                total = Money.format(area.certainMinor + area.estimatedMinor, forecast.currency),
                lines = counted.filter { it.area == area.area }.sortedByDescending { it.totalMinor }.map(::lineOf),
            )
        }
}

/** One month in the chart. */
data class ForecastColumn(
    /** `YYYY-MM`. */
    val month: String,
    /** The first letter of the month: a column is narrow. */
    val initial: String,
    /** "’27" under the first column and every January, else empty. */
    val year: String,
    /** The heights of what is agreed and what is estimated (on top of it), each a part of the chart, 0 to 1. */
    val certain: Float,
    val estimated: Float,
    /** The month in words, for a screen reader. */
    val summary: String,
)

internal fun columnsOf(forecast: CostForecast): List<ForecastColumn> {
    val top = chartTop(forecast.months)
    val part = { value: Long -> if (top > 0) (value.toDouble() / top).toFloat() else 0f }
    return forecast.months.mapIndexed { index, month ->
        ForecastColumn(
            month = month.month,
            initial = monthName(monthNumber(month.month)).take(1),
            year = if (index == 0 || month.month.endsWith("-01")) "’" + month.month.substring(2, 4) else "",
            certain = part(month.certainMinor),
            estimated = part(month.estimatedMinor),
            summary = monthSummary(month, forecast.currency),
        )
    }
}

/** One payment of the chosen month. */
data class ForecastPaymentView(
    val key: String,
    /** "01.01." */
    val date: String,
    val title: String,
    val amount: String,
    val certainty: String,
    /** "Fest vereinbart" or "Geschätzt", for a screen reader. */
    val certaintyLabel: String,
    val link: AppLink?,
)

/** The chosen month under the chart. */
data class ForecastMonthView(
    /** `YYYY-MM`. */
    val month: String,
    val title: String,
    /** "ab 29.12.2026" when only a part of the month is in the forecast, else empty. */
    val part: String,
    val total: String,
    val payments: List<ForecastPaymentView>,
    val canPrevious: Boolean,
    val canNext: Boolean,
)

private data class Paid(
    val item: CostForecastItem,
    val key: String,
    val payment: CostForecastPayment,
)

/** The month [chosen], or the one the screen opens with; null for a forecast without months. */
internal fun monthOf(
    forecast: CostForecast,
    chosen: String?,
): ForecastMonthView? {
    val months = forecast.months
    val index = months.indexOfFirst { it.month == chosen }.takeIf { it >= 0 } ?: months.indexOfFirst { it.month == firstMonth(months) }
    val month = months.getOrNull(index) ?: return null
    val payments =
        forecast.items
            .filter { it.state == STATE_COUNTED }
            .flatMap { item -> item.payments.mapIndexed { i, payment -> Paid(item, "${keyOf(item)}:$i", payment) } }
            .filter { it.payment.date.startsWith(month.month) }
            .sortedWith(compareBy<Paid> { it.payment.date }.thenByDescending { it.payment.amountMinor ?: 0 })
            .map { (item, key, payment) ->
                ForecastPaymentView(
                    key = key,
                    date = Dates.short(payment.date),
                    title = item.title,
                    amount = Money.format(payment.amountMinor ?: 0, forecast.currency),
                    certainty = if (payment.certain) CERTAINTY_CERTAIN else CERTAINTY_ESTIMATED,
                    certaintyLabel = tr(if (payment.certain) "forecast_certain" else "forecast_estimated"),
                    link = linkOf(item),
                )
            }
    return ForecastMonthView(
        month = month.month,
        title = monthTitle(month.month),
        part = monthPart(month),
        total = Money.format(totalOf(month), forecast.currency),
        payments = payments,
        canPrevious = index > 0,
        canNext = index < months.lastIndex,
    )
}
