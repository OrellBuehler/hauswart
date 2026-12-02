package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.AssetsUpdateRequest
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.costs.costCategoryLabel
import ch.orellbuehler.hauswart.feature.inventory.InventoryNotice
import ch.orellbuehler.hauswart.feature.inventory.TaskLine
import ch.orellbuehler.hauswart.feature.inventory.fetchAssets
import ch.orellbuehler.hauswart.feature.inventory.fetchTasks
import ch.orellbuehler.hauswart.feature.inventory.sortTasks
import ch.orellbuehler.hauswart.feature.inventory.taskLine
import ch.orellbuehler.hauswart.feature.vehicles.findExistingVehicleTask
import ch.orellbuehler.hauswart.feature.vehicles.odometerText
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

/** How many of a vehicle's newest cost entries the car screen lists. */
const val GARAGE_LATEST_BILLS = 5

/** One row of the part menu: [part] is one of [GARAGE_PARTS], [status] the line under the label. */
data class GaragePartRow(
    val part: String,
    val label: String,
    val status: String,
    val tone: String,
)

/** One of the car's newest cost entries. */
data class CarBill(
    val id: String,
    val title: String,
    /** "21.11.2026 · Betrieb und Unterhalt". */
    val meta: String,
    val amount: String,
    val refund: Boolean,
)

/** What the header of the car screen shows. */
data class CarHeader(
    val id: String,
    val name: String,
    val plate: String?,
    val archived: Boolean,
    val unit: String,
    /** "45'200 km"; null before the first reading. */
    val odometer: String?,
    /** "Stand vom 21.11.2026". */
    val odometerDate: String?,
    val fuelType: String?,
)

data class GarageCarState(
    val loading: Boolean = true,
    /** The car could not be read; a car that is none (another kind of asset, a missing one) is `not_found`. */
    val error: UiError? = null,
    val car: CarHeader? = null,
    val parts: List<GaragePartRow> = emptyList(),
    val tasks: List<TaskLine> = emptyList(),
    val bills: List<CarBill> = emptyList(),
    val busy: Boolean = false,
    val actionError: UiError? = null,
    val notice: InventoryNotice? = null,
    /** The car was archived or deleted: the screen closes, like the web page goes back to the Garage. */
    val left: Boolean = false,
)

/** One car: the header, the part menu with its status lines, and what the overview shows (tasks and latest bills). */
class GarageCarStore(
    private val app: HauswartApp,
    private val id: String,
) : Store<GarageCarState>(GarageCarState()) {
    init {
        onChange(app, "assets", "vehicles", "tasks", "costs", "appointments", "insurance") { if (!current.left) load() }
        load()
    }

    fun refresh() {
        load()
    }

    fun toggleArchive() {
        val car = current.car ?: return
        if (current.busy) return
        val archive = !car.archived
        update { it.copy(busy = true, actionError = null) }
        launch({ e -> update { it.copy(busy = false, actionError = e) } }) {
            app.api.assets.assetsUpdate(id, AssetsUpdateRequest(archived = archive))
            update {
                it.copy(
                    busy = false,
                    left = archive,
                    notice =
                        InventoryNotice(
                            tr(
                                if (archive) "asset_archived_toast" else "asset_restored_toast",
                                "name" to car.name,
                            ),
                        ),
                )
            }
            app.changed("assets")
        }
    }

    fun delete() {
        val car = current.car ?: return
        if (current.busy) return
        update { it.copy(busy = true, actionError = null) }
        launch({ e -> update { it.copy(busy = false, actionError = e) } }) {
            app.api.assets.assetsDelete(id)
            update { it.copy(busy = false, left = true, notice = InventoryNotice(tr("asset_deleted_toast", "name" to car.name))) }
            app.changed("assets")
        }
    }

    fun dismissNotice() {
        update { it.copy(notice = null) }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    private fun load() {
        update { it.copy(loading = it.car == null, error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            app.household.get()
            val today = app.household.today()
            val zone = app.household.timezone
            val api = app.api
            val data =
                coroutineScope {
                    val asset = async { api.assets.assetsGet(id) }
                    val details = async { api.vehicles.vehiclesGet(id) }
                    val tasks = async { fetchTasks(app, assetId = id) }
                    val appointments =
                        async {
                            fetchAll { cursor ->
                                val page = api.appointments.appointmentsList(cursor = cursor, limit = 200, assetId = id, status = "planned")
                                page.items to page.nextCursor
                            }
                        }
                    val sets =
                        async {
                            fetchAll { cursor ->
                                val page = api.vehicles.tireSetsList(id, cursor = cursor, limit = 200)
                                page.items to page.nextCursor
                            }
                        }
                    val fills = async { api.vehicles.fuelLogsList(id, limit = 20).items }
                    val stats = async { api.vehicles.vehicleStats(id) }
                    val policies =
                        async {
                            fetchAll { cursor ->
                                val page = api.insurance.assetInsurancePoliciesList(id, cursor = cursor, limit = 200)
                                page.items to page.nextCursor
                            }
                        }
                    val notes =
                        async {
                            fetchAll { cursor ->
                                val page = api.assetNotes.assetNotesList(id, cursor = cursor, limit = 200, status = "open")
                                page.items to page.nextCursor
                            }
                        }
                    val accessories = async { fetchAssets(app, parentAssetId = id, includeArchived = true) }
                    val bills = async { api.costs.costsList(limit = GARAGE_LATEST_BILLS.toLong(), assetId = id).items }
                    CarData(
                        asset.await(),
                        details.await(),
                        tasks.await(),
                        appointments.await(),
                        sets.await(),
                        fills.await(),
                        stats.await(),
                        policies.await(),
                        notes.await().size,
                        accessories.await(),
                        bills.await(),
                    )
                }
            if (data.asset.kind != "vehicle") {
                update { it.copy(loading = false, error = UiError(tr("m_error_not_found"), "not_found")) }
                return@launch
            }
            val unit = data.details.odometerUnit
            val reading = data.details.odometer
            val mounted = data.sets.firstOrNull { it.mounted }
            val fuelType = data.details.fuelType
            val parts =
                listOf(
                    "overview" to
                        overviewStatus(
                            data.tasks,
                            data.appointments.map { AppointmentStart(it.allDay, it.startsAt, it.startDate) },
                            today,
                            zone,
                        ),
                    "tires" to
                        tiresStatus(
                            mounted?.let { MountedTire(it.season, it.treadDepthMm, it.treadWarning) },
                            data.sets.count {
                                it.retiredAt ==
                                    null
                            },
                        ),
                    "service" to serviceStatus(findExistingVehicleTask("service", data.tasks, id), data.openNotes, unit, today),
                    "energy" to energyStatus(fuelType, data.fills.map { FillDay(it.date, it.unit) }, data.stats.consumption, unit, today),
                    "papers" to papersStatus(data.policies.map { PolicyDeadline(it.archivedAt != null, it.cancellationDeadline) }, today),
                    "accessories" to accessoriesStatus(data.accessories, today),
                ).map { (part, line) -> GaragePartRow(part, garagePartLabel(part, fuelType), line.text, line.tone) }
            update {
                it.copy(
                    loading = false,
                    car =
                        CarHeader(
                            id = data.asset.id,
                            name = data.asset.name,
                            plate = data.details.plate?.takeIf { p -> p.isNotBlank() },
                            archived = data.asset.archivedAt != null,
                            unit = unit,
                            odometer = reading?.let { r -> odometerText(r.value, r.unit) },
                            odometerDate = reading?.let { r -> tr("vehicle_odometer_as_of", "date" to Dates.format(r.date)) },
                            fuelType = fuelType,
                        ),
                    parts = parts,
                    tasks = sortTasks(data.tasks).map(::taskLine),
                    bills = data.bills.map(::billRow),
                )
            }
        }
    }
}

private class CarData(
    val asset: Asset,
    val details: ch.orellbuehler.hauswart.api.generated.Vehicle,
    val tasks: List<ch.orellbuehler.hauswart.api.generated.Task>,
    val appointments: List<ch.orellbuehler.hauswart.api.generated.Appointment>,
    val sets: List<ch.orellbuehler.hauswart.api.generated.TireSet>,
    val fills: List<ch.orellbuehler.hauswart.api.generated.FuelLog>,
    val stats: ch.orellbuehler.hauswart.api.generated.VehicleStats,
    val policies: List<ch.orellbuehler.hauswart.api.generated.InsurancePolicy>,
    val openNotes: Int,
    val accessories: List<Asset>,
    val bills: List<CostEntry>,
)

private fun billRow(entry: CostEntry): CarBill =
    CarBill(
        id = entry.id,
        title = entry.title,
        meta = "${Dates.format(entry.date)} · ${costCategoryLabel(entry.category)}",
        amount = Money.format(entry.amountMinor, entry.currency),
        refund = entry.amountMinor < 0,
    )
