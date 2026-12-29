package ch.orellbuehler.hauswart.feature.forecast

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.CostForecast
import ch.orellbuehler.hauswart.api.generated.CostForecastDecision
import ch.orellbuehler.hauswart.api.generated.CostForecastItem
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.costs.CostKeys
import ch.orellbuehler.hauswart.feature.costs.FORECAST_TOPICS
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.Job
import kotlin.math.roundToLong

/** A device the forecast says nothing about: nobody wrote down since when it is there. */
data class ForecastDevice(
    val id: String,
    val name: String,
)

data class ForecastState(
    /** "Offline. Stand: ..." while the screen comes from the copy on the device. */
    val offlineText: String? = null,
    val loading: Boolean = true,
    val error: UiError? = null,
    /** There is a forecast to show, also when the last reload failed. */
    val loaded: Boolean = false,
    /** The household has nothing the forecast could be made from. */
    val empty: Boolean = false,
    /** "29.12.2026 bis 28.12.2027". */
    val period: String = "",
    val total: String = "",
    val perMonth: String = "",
    val certain: String = "",
    val estimated: String = "",
    /** What devices past their life may add; null when there are none with a price. */
    val possibleNote: String? = null,
    /** The amount at the top line of the chart. */
    val chartTop: String = "",
    val columns: List<ForecastColumn> = emptyList(),
    val month: ForecastMonthView? = null,
    val areas: List<ForecastAreaView> = emptyList(),
    val noAmount: List<ForecastLine> = emptyList(),
    val possible: List<ForecastLine> = emptyList(),
    val undated: List<ForecastDevice> = emptyList(),
    val leftOut: List<ForecastLine> = emptyList(),
    /** "3 Einträge". */
    val leftOutCount: String = "",
    /** The line a decision is being saved for. */
    val busyKey: String? = null,
    /** A decision that could not be saved; the forecast is still shown. */
    val actionError: UiError? = null,
    /** What was decided ("«Boiler» zählt nicht mehr mit."), shown once. */
    val notice: String? = null,
)

/** What the next 12 months will cost, by month and by area, with what is left out and why. */
class ForecastStore(
    private val app: HauswartApp,
) : Store<ForecastState>(ForecastState()) {
    private var forecast: CostForecast? = null
    private var chosen: String? = null
    private var job: Job? = null

    init {
        onChange(app, *FORECAST_TOPICS) { load() }
        load()
    }

    fun refresh() {
        load()
    }

    /** Shows the payments of [month] (`YYYY-MM`). */
    fun selectMonth(month: String) {
        val known = forecast ?: return
        if (known.months.none { it.month == month }) return
        chosen = month
        update { it.copy(month = monthOf(known, month)) }
    }

    fun previousMonth() = step(-1)

    fun nextMonth() = step(1)

    private fun step(delta: Int) {
        val months = forecast?.months ?: return
        months.getOrNull(months.indexOfFirst { it.month == current.month?.month } + delta)?.let { selectMonth(it.month) }
    }

    /** Takes a line out of the totals. */
    fun exclude(key: String) = decide(key, "exclude", "forecast_excluded_toast")

    /** Counts a line that is left out: one the server took for a duplicate, or one somebody took out before. */
    fun count(key: String) {
        val duplicate = itemOf(key)?.state == STATE_DUPLICATE
        decide(key, if (duplicate) "include" else null, if (duplicate) "forecast_included_toast" else "forecast_restored_toast")
    }

    private fun decide(
        key: String,
        choice: String?,
        notice: String,
    ) {
        val item = itemOf(key) ?: return
        if (current.busyKey != null) return
        update { it.copy(busyKey = key, actionError = null) }
        launch({ e -> update { it.copy(busyKey = null, actionError = e) } }) {
            app.api.costs.costForecastChoose(CostForecastDecision(source = item.source, ref = item.ref, choice = choice))
            update { it.copy(busyKey = null, notice = tr(notice, "name" to item.title)) }
            app.changed("costs")
        }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    fun dismissNotice() {
        update { it.copy(notice = null) }
    }

    /** The values of a line were saved: says so once. */
    fun valuesSaved(title: String) {
        update { it.copy(notice = tr("forecast_values_saved_toast", "name" to title)) }
    }

    private fun itemOf(key: String): CostForecastItem? = forecast?.items?.firstOrNull { keyOf(it) == key }

    private fun load() {
        job?.cancel()
        update { it.copy(loading = !it.loaded, error = null) }
        job =
            launch({ e -> update { it.copy(loading = false, error = e) } }) {
                app.household.get()
                val reads = app.reads()
                val answer = reads.read(CostKeys.FORECAST) { app.api.costs.costForecastGet() }
                forecast = answer
                val hint = reads.hint()
                update { shown(it, answer).copy(loading = false, loaded = true, offlineText = hint) }
            }
    }

    private fun shown(
        before: ForecastState,
        forecast: CostForecast,
    ): ForecastState {
        val money = { minor: Long -> Money.format(minor, forecast.currency) }
        val total = forecast.certainMinor + forecast.estimatedMinor
        val lines = { state: String -> forecast.items.filter { it.state == state }.map(::lineOf) }
        val leftOut = forecast.items.map(::lineOf).filter { it.reason.isNotEmpty() }
        return before.copy(
            empty = forecast.items.isEmpty() && forecast.assetsWithoutDate.isEmpty(),
            period = tr("forecast_period", "from" to Dates.format(forecast.from), "to" to Dates.format(forecast.to)),
            total = money(total),
            perMonth = tr("forecast_per_month", "amount" to money((total / 12.0).roundToLong())),
            certain = money(forecast.certainMinor),
            estimated = money(forecast.estimatedMinor),
            possibleNote =
                if (forecast.possibleMinor > 0) tr("forecast_possible_note", "amount" to money(forecast.possibleMinor)) else null,
            chartTop = money(chartTop(forecast.months)),
            columns = columnsOf(forecast),
            month = monthOf(forecast, chosen),
            areas = areasOf(forecast),
            noAmount = lines(STATE_NO_AMOUNT),
            possible = lines(STATE_POSSIBLE),
            undated = forecast.assetsWithoutDate.map { ForecastDevice(it.id, it.name) },
            leftOut = leftOut,
            leftOutCount = tr("forecast_left_out_count", "count" to leftOut.size),
        )
    }
}
