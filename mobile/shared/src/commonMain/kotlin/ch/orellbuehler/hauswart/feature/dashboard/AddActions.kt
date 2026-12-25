package ch.orellbuehler.hauswart.feature.dashboard

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.feature.inventory.assets
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.OfflineReads

const val ADD_COST = "cost"
const val ADD_RECEIPT = "receipt"
const val ADD_DEFECT = "defect"
const val ADD_TASK = "task"
const val ADD_ODOMETER = "odometer"

/** An entry of the add button of the dashboard. */
data class AddAction(
    val id: String,
    /** [ADD_COST], [ADD_RECEIPT], [ADD_DEFECT], [ADD_TASK] or [ADD_ODOMETER]; the screen maps it to the form it opens. */
    val kind: String,
    val label: String,
    /** The car whose odometer is read, for [ADD_ODOMETER]. */
    val carId: String? = null,
)

/** What can be added from the dashboard; every car has its own odometer entry, named after it when there are several. */
fun addActions(cars: List<Asset>): List<AddAction> =
    listOf(
        AddAction(ADD_COST, ADD_COST, tr("dashboard_costs_quick")),
        AddAction(ADD_RECEIPT, ADD_RECEIPT, tr("receipts_submit")),
        AddAction(ADD_DEFECT, ADD_DEFECT, tr("defect_new")),
        AddAction(ADD_TASK, ADD_TASK, tr("task_new")),
    ) +
        cars.sortedBy { it.name.lowercase() }.map { car ->
            AddAction(
                "$ADD_ODOMETER-${car.id}",
                ADD_ODOMETER,
                if (cars.size == 1) tr("vehicle_record_odometer") else tr("dashboard_add_odometer", "car" to car.name),
                car.id,
            )
        }

/** The household's cars; without the server and without a copy of them none (the dashboard shows without). */
internal suspend fun OfflineReads.carsOrNone(app: HauswartApp): List<Asset> =
    try {
        assets(app, kind = "vehicle")
    } catch (e: ApiException) {
        if (e.isUnreachable) emptyList() else throw e
    }
