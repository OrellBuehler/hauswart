package ch.orellbuehler.hauswart.feature.forecast

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.Patch
import ch.orellbuehler.hauswart.api.generated.AssetsUpdateRequest
import ch.orellbuehler.hauswart.api.generated.TasksUpdateRequest
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.costs.ParsedAmount
import ch.orellbuehler.hauswart.feature.costs.cleanAmount
import ch.orellbuehler.hauswart.feature.tasks.parseWhole
import ch.orellbuehler.hauswart.i18n.tr

/*
 * What people enter for the cost forecast: the expected cost of a task, how long a device lasts and what a new one costs. The
 * forms of both and the one of the forecast read the fields the same way (`src/lib/costs/forecast-values.ts` in the web app).
 */

/** The bounds of the server for a price and for a life. */
internal const val MAX_PRICE_MINOR = 100_000_000_000_000L
internal const val MAX_LIFE_YEARS = 100L

/** The text of a price field; empty without a price. */
internal fun priceText(
    minor: Long?,
    currency: String,
): String = minor?.let { Money.toInput(it, currency) }.orEmpty()

/** A price field read into minor units: null for an empty one, 0 is a price. */
internal fun parsePrice(
    text: String,
    currency: String,
): ParsedAmount {
    val cleaned = cleanAmount(text)
    if (cleaned.isEmpty()) return ParsedAmount(null, null)
    val minor = Money.parse(cleaned, currency)?.takeIf { it in 0..MAX_PRICE_MINOR }
    return ParsedAmount(minor, if (minor == null) tr("cost_amount_invalid", "decimals" to Money.exponent(currency)) else null)
}

/** What is wrong with a number of years; an empty field is fine. */
internal fun lifeYearsError(text: String): String? {
    if (text.isBlank()) return null
    val years = parseWhole(text) ?: return tr("field_number")
    return when {
        years < 1 -> tr("field_min", "min" to 1)
        years > MAX_LIFE_YEARS -> tr("field_max", "max" to MAX_LIFE_YEARS)
        else -> null
    }
}

/** The hint under the field for the years: what is usual, where the server knows it. */
internal fun lifeYearsHint(usual: Long?): String =
    listOfNotNull(tr("asset_expected_life_hint"), usual?.let { tr("asset_expected_life_usual", "count" to it) }).joinToString(" ")

/** The fields as typed; [years] is only asked for a device. */
data class ForecastValuesForm(
    val years: String = "",
    val price: String = "",
)

data class ForecastValuesState(
    /** "Lebensdauer und Preis" or "Erwartete Kosten". */
    val title: String,
    /** A device: its years are asked for as well. */
    val device: Boolean,
    val priceLabel: String,
    val priceHint: String,
    val loading: Boolean = true,
    val loadError: UiError? = null,
    val initial: ForecastValuesForm? = null,
    /** Behind the price. */
    val currency: String = "",
    val yearsHint: String = "",
    val saving: Boolean = false,
    val error: UiError? = null,
    /** Messages for `years` and `price`. */
    val fieldErrors: Map<String, String> = emptyMap(),
    val saved: Boolean = false,
)

/** Enters what a line of the forecast costs: of the source `task` (what doing it once costs) or `replacement` (a device). */
class ForecastValuesStore(
    private val app: HauswartApp,
    source: String,
    private val ref: String,
) : Store<ForecastValuesState>(startOf(source == SOURCE_REPLACEMENT)) {
    private val device = source == SOURCE_REPLACEMENT

    init {
        load()
    }

    fun retry() {
        load()
    }

    private fun load() {
        update { it.copy(loading = true, loadError = null) }
        launch({ e -> update { it.copy(loading = false, loadError = e) } }) {
            app.household.get()
            if (device) {
                val asset = app.api.assets.assetsGet(ref)
                val currency = asset.replacementCostCurrency ?: app.household.currency
                val form =
                    ForecastValuesForm(asset.expectedLifeYears?.toString().orEmpty(), priceText(asset.replacementCostMinor, currency))
                update {
                    it.copy(loading = false, currency = currency, yearsHint = lifeYearsHint(asset.usualLifeYears), initial = form)
                }
            } else {
                val task = app.api.tasks.tasksGet(ref)
                val currency = task.expectedCostCurrency ?: app.household.currency
                update {
                    it.copy(
                        loading = false,
                        currency = currency,
                        initial = ForecastValuesForm(price = priceText(task.expectedCostMinor, currency)),
                    )
                }
            }
        }
    }

    fun save(form: ForecastValuesForm) {
        if (current.saving || current.initial == null) return
        val price = parsePrice(form.price, current.currency)
        val errors =
            buildMap {
                price.error?.let { put("price", it) }
                if (device) lifeYearsError(form.years)?.let { put("years", it) }
            }
        update { it.copy(fieldErrors = errors, error = null, saving = errors.isEmpty()) }
        if (errors.isNotEmpty()) return
        launch(::failed) {
            val minor = Patch.of(price.minor)
            val currency = Patch.of(current.currency.takeIf { price.minor != null })
            if (device) {
                app.api.assets.assetsUpdate(
                    ref,
                    AssetsUpdateRequest(
                        expectedLifeYears = Patch.of(parseWhole(form.years)),
                        replacementCostMinor = minor,
                        replacementCostCurrency = currency,
                    ),
                )
            } else {
                app.api.tasks.tasksUpdate(ref, TasksUpdateRequest(expectedCostMinor = minor, expectedCostCurrency = currency))
            }
            app.changed(if (device) "assets" else "tasks")
            update { it.copy(saving = false, saved = true) }
        }
    }

    private fun failed(e: UiError) {
        val fields =
            buildMap {
                (e.fields["replacementCostMinor"] ?: e.fields["expectedCostMinor"])?.let { put("price", it) }
                e.fields["expectedLifeYears"]?.let { put("years", it) }
            }
        update { it.copy(saving = false, fieldErrors = fields, error = if (fields.isEmpty()) e else null) }
    }

    private companion object {
        fun startOf(device: Boolean) =
            ForecastValuesState(
                title = tr(if (device) "forecast_edit_device" else "forecast_edit_task"),
                device = device,
                priceLabel = tr(if (device) "asset_replacement_cost_label" else "task_expected_cost_label"),
                priceHint = tr(if (device) "asset_replacement_cost_hint" else "task_expected_cost_hint"),
            )
    }
}
