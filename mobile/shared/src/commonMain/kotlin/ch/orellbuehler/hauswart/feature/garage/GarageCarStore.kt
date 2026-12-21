package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Appointment
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.AssetsUpdateRequest
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.FuelLog
import ch.orellbuehler.hauswart.api.generated.InsurancePolicy
import ch.orellbuehler.hauswart.api.generated.Task
import ch.orellbuehler.hauswart.api.generated.TireSet
import ch.orellbuehler.hauswart.api.generated.Vehicle
import ch.orellbuehler.hauswart.api.generated.VehicleStats
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.appointments.AppointmentKeys
import ch.orellbuehler.hauswart.feature.appointments.plannedOf
import ch.orellbuehler.hauswart.feature.costs.costCategoryLabel
import ch.orellbuehler.hauswart.feature.inventory.InventoryNotice
import ch.orellbuehler.hauswart.feature.inventory.TaskLine
import ch.orellbuehler.hauswart.feature.inventory.asset
import ch.orellbuehler.hauswart.feature.inventory.assetNotesKey
import ch.orellbuehler.hauswart.feature.inventory.assets
import ch.orellbuehler.hauswart.feature.inventory.fetchOpenNotes
import ch.orellbuehler.hauswart.feature.inventory.sortTasks
import ch.orellbuehler.hauswart.feature.inventory.taskLine
import ch.orellbuehler.hauswart.feature.inventory.tasks
import ch.orellbuehler.hauswart.feature.outbox.hintsFor
import ch.orellbuehler.hauswart.feature.vehicles.VehicleKeys
import ch.orellbuehler.hauswart.feature.vehicles.findExistingVehicleTask
import ch.orellbuehler.hauswart.feature.vehicles.fuelPage
import ch.orellbuehler.hauswart.feature.vehicles.odometerText
import ch.orellbuehler.hauswart.feature.vehicles.policies
import ch.orellbuehler.hauswart.feature.vehicles.stats
import ch.orellbuehler.hauswart.feature.vehicles.vehicle
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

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
    /** What the vehicle's details say about its 3D model; null for none (an older server leaves the field out). */
    val model: CarModelSummary? = null,
)

data class GarageCarState(
    val loading: Boolean = true,
    /**
     * The car could not be read; a car that is none (another kind of asset, a missing one) is `not_found`. With a [car] it
     * is a reload that failed (the data shown is the last one) or, with code `partial`, one that read only part of it.
     */
    val error: UiError? = null,
    val car: CarHeader? = null,
    val parts: List<GaragePartRow> = emptyList(),
    val tasks: List<TaskLine> = emptyList(),
    val bills: List<CarBill> = emptyList(),
    /**
     * The bills could not be read ("Ohne Verbindung nicht verfügbar" offline, the costs are not on the device; a short failure text
     * when the server answered with an error): the screen says that instead of "no bills yet", which would be untrue.
     */
    val billsUnavailable: String? = null,
    val busy: Boolean = false,
    val actionError: UiError? = null,
    val notice: InventoryNotice? = null,
    /** The car was archived or deleted: the screen closes, like the web page goes back to the Garage. */
    val left: Boolean = false,
    /** The asset is no vehicle (any more): [car] is cleared and the screen opens the asset's own page instead. */
    val notVehicle: Boolean = false,
    /** "Offline. Stand: ..." while the screen is the copy on the device, else null; the bills are not copied and stay out then. */
    val offlineText: String? = null,
    /** "Wartet auf den Versand" while a fill, reading, service entry or note of the car waits in the outbox. */
    val waitingText: String? = null,
    /** An entry of the car was refused by the server and is still in the outbox (with the reason). */
    val refusedText: String? = null,
)

/** One car: the header, the part menu with its status lines, and what the overview shows (tasks and latest bills). */
class GarageCarStore(
    private val app: HauswartApp,
    private val id: String,
) : Store<GarageCarState>(GarageCarState()) {
    private var job: Job? = null

    init {
        onChange(app, "assets", "vehicles", "tasks", "costs", "appointments", "insurance") { if (!current.left) load() }
        load()
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect {
                val (waiting, refused) = hintsFor(app, "assets/$id")
                update { s -> s.copy(waitingText = waiting, refusedText = refused) }
            }
        }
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
        job?.cancel()
        update { it.copy(loading = it.car == null, error = null) }
        job =
            launch({ e -> update { it.copy(loading = false, error = e) } }) {
                app.household.get()
                val today = app.household.today()
                val zone = app.household.timezone
                val api = app.api
                val reads = app.reads()
                val data =
                    coroutineScope {
                        val asset = async { reads.asset(app, id) }
                        val details = async { attempt { reads.vehicle(app, id) } }
                        val tasks = async { optional { reads.tasks(app, assetId = id) } }
                        val appointments =
                            async {
                                optional {
                                    reads.readPart(
                                        AppointmentKeys.PLANNED,
                                        {
                                            fetchAll { cursor ->
                                                val page =
                                                    api.appointments.appointmentsList(
                                                        cursor = cursor,
                                                        limit = 200,
                                                        assetId = id,
                                                        status = "planned",
                                                    )
                                                page.items to page.nextCursor
                                            }
                                        },
                                        { planned -> plannedOf(planned, "", id, "") },
                                    )
                                }
                            }
                        val sets =
                            async {
                                optional {
                                    reads.readPart(
                                        VehicleKeys.TIRES.of(id),
                                        {
                                            fetchAll { cursor ->
                                                val page = api.vehicles.tireSetsList(id, cursor = cursor, limit = 200)
                                                page.items to page.nextCursor
                                            }
                                        },
                                        { all -> all.filter { it.retiredAt == null } },
                                    )
                                }
                            }
                        val fills = async { optional { reads.fuelPage(app, id).items } }
                        val stats = async { optional { reads.stats(app, id, null) } }
                        val policies = async { optional { reads.policies(app, id) } }
                        val notes = async { optional { reads.read(assetNotesKey(id)) { fetchOpenNotes(app, id) } } }
                        val accessories = async { optional { reads.assets(app, parentAssetId = id, includeArchived = true) } }
                        val bills = async { optional { api.costs.costsList(limit = GARAGE_LATEST_BILLS.toLong(), assetId = id).items } }
                        CarData(
                            asset.await(),
                            details.await(),
                            tasks.await(),
                            appointments.await(),
                            sets.await(),
                            fills.await(),
                            stats.await(),
                            policies.await(),
                            notes.await()?.size,
                            accessories.await(),
                            bills.await(),
                        )
                    }
                val offline = reads.hint()
                if (data.asset.kind != "vehicle") {
                    update {
                        it.copy(
                            loading = false,
                            error = UiError(tr("m_error_not_found"), "not_found"),
                            car = null,
                            parts = emptyList(),
                            tasks = emptyList(),
                            bills = emptyList(),
                            notVehicle = true,
                        )
                    }
                    return@launch
                }
                val details = data.details.getOrThrow()
                val unit = details.odometerUnit
                val reading = details.odometer
                val mounted = data.sets?.firstOrNull { it.mounted }
                val fuelType = details.fuelType
                val parts =
                    listOf(
                        "overview" to
                            if (data.tasks == null || data.appointments == null) {
                                unavailableStatus()
                            } else {
                                overviewStatus(
                                    data.tasks,
                                    data.appointments.map { AppointmentStart(it.allDay, it.startsAt, it.startDate) },
                                    today,
                                    zone,
                                )
                            },
                        "tires" to
                            if (data.sets == null) {
                                unavailableStatus()
                            } else {
                                tiresStatus(
                                    mounted?.let { MountedTire(it.season, it.treadDepthMm, it.treadWarning) },
                                    data.sets.count { it.retiredAt == null },
                                )
                            },
                        "service" to
                            if (data.tasks == null || data.openNotes == null) {
                                unavailableStatus()
                            } else {
                                serviceStatus(findExistingVehicleTask("service", data.tasks, id), data.openNotes, unit, today)
                            },
                        "energy" to
                            if (data.fills == null || data.stats == null) {
                                unavailableStatus()
                            } else {
                                energyStatus(fuelType, data.fills.map { FillDay(it.date, it.unit) }, data.stats.consumption, unit, today)
                            },
                        "papers" to
                            if (data.policies == null) {
                                unavailableStatus()
                            } else {
                                papersStatus(data.policies.map { PolicyDeadline(it.archivedAt != null, it.cancellationDeadline) }, today)
                            },
                        "accessories" to
                            if (data.accessories == null) unavailableStatus() else accessoriesStatus(data.accessories, today),
                    ).map { (part, line) -> GaragePartRow(part, garagePartLabel(part, fuelType), line.text, line.tone) }
                update {
                    it.copy(
                        loading = false,
                        error = if (data.incomplete(offline != null)) UiError(tr("m_garage_incomplete"), "partial") else null,
                        offlineText = offline,
                        notVehicle = false,
                        car =
                            CarHeader(
                                id = data.asset.id,
                                name = data.asset.name,
                                plate = details.plate?.takeIf { p -> p.isNotBlank() },
                                archived = data.asset.archivedAt != null,
                                unit = unit,
                                odometer = reading?.let { r -> odometerText(r.value, r.unit) },
                                odometerDate = reading?.let { r -> tr("vehicle_odometer_as_of", "date" to Dates.format(r.date)) },
                                fuelType = fuelType,
                                model = details.model?.let { m -> CarModelSummary(m.filename, m.size, m.updatedAt) },
                            ),
                        parts = parts,
                        tasks = sortTasks(data.tasks.orEmpty()).map(::taskLine),
                        bills = data.bills.orEmpty().map(::billRow),
                        billsUnavailable =
                            if (data.bills != null) {
                                null
                            } else if (offline != null) {
                                tr("m_offline_unavailable")
                            } else {
                                tr("m_garage_incomplete")
                            },
                    )
                }
            }
    }
}

/** What a part of the screen needs beyond the asset and its vehicle details: null when it could not be read. */
private suspend fun <T> optional(block: suspend () -> T): T? =
    try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }

private suspend fun <T> attempt(block: suspend () -> T): Result<T> =
    try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Result.failure(e)
    }

/**
 * Everything one load read. The asset is required, so are the vehicle details of an asset that is a vehicle (an asset that
 * is none has no details to read); everything else is null when its request failed.
 */
private class CarData(
    val asset: Asset,
    val details: Result<Vehicle>,
    val tasks: List<Task>?,
    val appointments: List<Appointment>?,
    val sets: List<TireSet>?,
    val fills: List<FuelLog>?,
    val stats: VehicleStats?,
    val policies: List<InsurancePolicy>?,
    val openNotes: Int?,
    val accessories: List<Asset>?,
    val bills: List<CostEntry>?,
) {
    /** Something could not be read; offline the bills are not part of the copy and their section just stays empty. */
    fun incomplete(offline: Boolean): Boolean =
        tasks == null ||
            appointments == null ||
            sets == null ||
            fills == null ||
            stats == null ||
            policies == null ||
            openNotes == null ||
            accessories == null ||
            (bills == null && !offline)
}

private fun billRow(entry: CostEntry): CarBill =
    CarBill(
        id = entry.id,
        title = entry.title,
        meta = "${Dates.format(entry.date)} · ${costCategoryLabel(entry.category)}",
        amount = Money.format(entry.amountMinor, entry.currency),
        refund = entry.amountMinor < 0,
    )
