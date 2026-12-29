package ch.orellbuehler.hauswart.feature.forecast

import ch.orellbuehler.hauswart.api.generated.CostForecast
import ch.orellbuehler.hauswart.api.generated.CostForecastAreasItem
import ch.orellbuehler.hauswart.api.generated.CostForecastAssetsWithoutDateItem
import ch.orellbuehler.hauswart.api.generated.CostForecastItem
import ch.orellbuehler.hauswart.api.generated.CostForecastItemDuplicateOf
import ch.orellbuehler.hauswart.api.generated.CostForecastLife
import ch.orellbuehler.hauswart.api.generated.CostForecastMonth
import ch.orellbuehler.hauswart.api.generated.CostForecastPayment
import kotlinx.serialization.json.Json

internal fun pay(
    date: String,
    amount: Long?,
    certain: Boolean = true,
) = CostForecastPayment(date = date, amountMinor = amount, certain = certain)

internal fun forecastItem(
    ref: String = "r1",
    source: String = "recurring",
    title: String = "Internet",
    area: String = "regular",
    state: String = "counted",
    duplicateOf: CostForecastItemDuplicateOf? = null,
    choice: String? = null,
    basis: String = "fixed",
    basedOn: Long? = null,
    currency: String = "CHF",
    amount: Long? = 5000,
    payments: List<CostForecastPayment> = listOf(pay("2027-01-01", 5000), pay("2027-02-01", 5000)),
    total: Long = payments.sumOf { it.amountMinor ?: 0 },
    entryId: String? = null,
    life: CostForecastLife? = null,
) = CostForecastItem(
    source = source,
    ref = ref,
    title = title,
    payee = null,
    area = area,
    category = "subscriptions",
    state = state,
    duplicateOf = duplicateOf,
    choice = choice,
    basis = basis,
    basedOn = basedOn,
    currency = currency,
    amountMinor = amount,
    payments = payments,
    totalMinor = total,
    assetId = null,
    assetName = null,
    entryId = entryId,
    life = life,
)

internal fun forecastMonth(
    month: String,
    certain: Long = 0,
    estimated: Long = 0,
    from: String = "$month-01",
    to: String = "$month-28",
) = CostForecastMonth(month = month, from = from, to = to, certainMinor = certain, estimatedMinor = estimated)

internal fun forecastArea(
    area: String,
    certain: Long,
    estimated: Long = 0,
) = CostForecastAreasItem(area = area, certainMinor = certain, estimatedMinor = estimated)

internal fun forecast(
    months: List<CostForecastMonth> = listOf(forecastMonth("2026-12"), forecastMonth("2027-01")),
    areas: List<CostForecastAreasItem> = emptyList(),
    items: List<CostForecastItem> = emptyList(),
    withoutDate: List<CostForecastAssetsWithoutDateItem> = emptyList(),
    certain: Long = 0,
    estimated: Long = 0,
    possible: Long = 0,
) = CostForecast(
    from = "2026-12-29",
    to = "2027-12-28",
    currency = "CHF",
    certainMinor = certain,
    estimatedMinor = estimated,
    possibleMinor = possible,
    months = months,
    areas = areas,
    items = items,
    assetsWithoutDate = withoutDate,
)

internal fun forecastJson(forecast: CostForecast = forecast()): String = Json.encodeToString(CostForecast.serializer(), forecast)
