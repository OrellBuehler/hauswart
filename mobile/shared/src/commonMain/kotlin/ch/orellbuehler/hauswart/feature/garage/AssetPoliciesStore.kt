package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.insurance.insurancePerLabel
import ch.orellbuehler.hauswart.feature.insurance.insuranceTypeLabel
import ch.orellbuehler.hauswart.i18n.tr

/** One insurance policy that covers the asset; a tap opens the policy. */
data class AssetPolicyRow(
    val id: String,
    val title: String,
    /** The insurer and the type: "Beispiel Versicherung · Vollkasko". */
    val subtitle: String,
    /** "Kündigung bis 30.09.2027"; null without a deadline. */
    val deadline: String?,
    /** "CHF 70.00 pro Monat". */
    val premium: String,
)

data class AssetPoliciesState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val rows: List<AssetPolicyRow> = emptyList(),
)

/** The active insurance policies of an asset (`GET /assets/{id}/insurance-policies`), for the car's "Papers" screen. */
class AssetPoliciesStore(
    private val app: HauswartApp,
    private val assetId: String,
) : Store<AssetPoliciesState>(AssetPoliciesState()) {
    private var loaded = false

    init {
        onChange(app, "insurance", "assets") { load() }
        load()
    }

    fun refresh() {
        load()
    }

    private fun load() {
        update { it.copy(loading = !loaded, error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            val policies =
                fetchAll { cursor ->
                    val page = app.api.insurance.assetInsurancePoliciesList(assetId, cursor = cursor, limit = 200)
                    page.items to page.nextCursor
                }
            loaded = true
            update {
                it.copy(
                    loading = false,
                    rows =
                        policies.map { p ->
                            AssetPolicyRow(
                                id = p.id,
                                title = p.title,
                                subtitle = listOfNotNull(p.insurerName, insuranceTypeLabel(p.type)).joinToString(" · "),
                                deadline = p.cancellationDeadline?.let { d -> tr("garage_status_cancel_by", "date" to Dates.format(d)) },
                                premium = Money.format(p.premiumMinor, p.currency) + " " + insurancePerLabel(p.premiumPeriod),
                            )
                        },
                )
            }
        }
    }
}
