package ch.orellbuehler.hauswart.feature.vehicles

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.FuelLogsListResponse
import ch.orellbuehler.hauswart.api.generated.InsurancePolicy
import ch.orellbuehler.hauswart.api.generated.OdometerListResponse
import ch.orellbuehler.hauswart.api.generated.TireSet
import ch.orellbuehler.hauswart.api.generated.TireSetDetail
import ch.orellbuehler.hauswart.api.generated.Vehicle
import ch.orellbuehler.hauswart.api.generated.VehicleStats
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.costs.CostKeys
import ch.orellbuehler.hauswart.feature.costs.fetchAllBooks
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.inventory.assetStamp
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Detail
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineCache
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the vehicle screens keep for reading without a connection (see `OfflineReads` and `offline/Replica.kt`), per vehicle:
 *
 * - `vehicles.detail.<id>`, `vehicles.odometer.<id>` (the first page of the readings), `vehicles.fuel.<id>` (the first page of the
 *   fuel log): kept again when the vehicle's row of the asset list changed (its plate and newest reading move with it).
 * - `vehicles.stats.<id>.all` and `vehicles.stats.<id>.<year>` (the year of the day), `vehicles.tires.<id>` (every set, retired ones
 *   too), `vehicles.tireset.<id>` (a set with its history): the statistics and the age of a set follow the date, so they are fetched
 *   again on every new day.
 * - `vehicles.policies.<id>`: the active insurance policies of the vehicle, again when the token of `insurance` moves.
 *
 * Another year of the statistics, further pages of the readings and of the fuel log need the server. The fuel form's cost books
 * are read through the cost screens' own key (`costs.books`); without it the form offers none.
 */
internal object VehicleKeys : KeyGroup() {
    val DETAIL = family("vehicles.detail.", Vehicle.serializer())
    val ODOMETER = family("vehicles.odometer.", OdometerListResponse.serializer())
    val FUEL = family("vehicles.fuel.", FuelLogsListResponse.serializer())
    val STATS = family("vehicles.stats.", VehicleStats.serializer())
    val TIRES = family("vehicles.tires.", ListSerializer(TireSet.serializer()))
    val TIRE_SET = family("vehicles.tireset.", TireSetDetail.serializer())
    val POLICIES = family("vehicles.policies.", ListSerializer(InsurancePolicy.serializer()))
}

internal const val ODOMETER_PAGE = 20L
internal const val FUEL_PAGE = 20L

/** How many vehicles the rolling revalidation of a full pass fetches again (three requests each). */
internal const val VEHICLE_QUOTA = 1

internal fun vehicleKey(vehicleId: String) = VehicleKeys.DETAIL.of(vehicleId)

internal fun odometerKey(vehicleId: String) = VehicleKeys.ODOMETER.of(vehicleId)

internal fun fuelKey(vehicleId: String) = VehicleKeys.FUEL.of(vehicleId)

/** The statistics of a vehicle for [year]; null: for all time. */
internal fun statsKey(
    vehicleId: String,
    year: Int?,
) = VehicleKeys.STATS.of(vehicleId, year?.toString() ?: "all")

internal fun tiresKey(vehicleId: String) = VehicleKeys.TIRES.of(vehicleId)

internal fun tireSetKey(setId: String) = VehicleKeys.TIRE_SET.of(setId)

internal fun policiesKey(vehicleId: String) = VehicleKeys.POLICIES.of(vehicleId)

internal suspend fun fetchTireSets(
    app: HauswartApp,
    vehicleId: String,
): List<TireSet> =
    fetchAll { cursor ->
        val page = app.api.vehicles.tireSetsList(vehicleId, cursor = cursor, limit = 200, includeRetired = true)
        page.items to page.nextCursor
    }

internal suspend fun fetchPolicies(
    app: HauswartApp,
    assetId: String,
): List<InsurancePolicy> =
    fetchAll { cursor ->
        val page = app.api.insurance.assetInsurancePoliciesList(assetId, cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

internal suspend fun OfflineReads.vehicle(
    app: HauswartApp,
    id: String,
): Vehicle = read(vehicleKey(id)) { app.api.vehicles.vehiclesGet(id) }

/** The first page of the readings (what the screens ask for first); further pages are online only. */
internal suspend fun OfflineReads.odometerPage(
    app: HauswartApp,
    id: String,
): OdometerListResponse = read(odometerKey(id)) { app.api.vehicles.odometerList(id, limit = ODOMETER_PAGE) }

internal suspend fun OfflineReads.fuelPage(
    app: HauswartApp,
    id: String,
): FuelLogsListResponse = read(fuelKey(id)) { app.api.vehicles.fuelLogsList(id, limit = FUEL_PAGE) }

internal suspend fun OfflineReads.stats(
    app: HauswartApp,
    id: String,
    year: Int?,
): VehicleStats = read(statsKey(id, year)) { app.api.vehicles.vehicleStats(id, year = year?.toLong()) }

internal suspend fun OfflineReads.tireSets(
    app: HauswartApp,
    id: String,
): List<TireSet> = read(tiresKey(id)) { fetchTireSets(app, id) }

internal suspend fun OfflineReads.policies(
    app: HauswartApp,
    id: String,
): List<InsurancePolicy> = read(policiesKey(id)) { fetchPolicies(app, id) }

/** The cost books for a form, whole; without the server and without a copy of them none (the form works without). */
internal suspend fun OfflineReads.booksOrNone(app: HauswartApp): List<CostBook> =
    try {
        read(CostKeys.BOOKS) { fetchAllBooks(app) }
    } catch (e: ApiException) {
        if (e.isUnreachable) emptyList() else throw e
    }

/** The name of an asset for the label of a waiting action, from the copy of the asset list; a neutral word ("Eintrag") when the copy has none, never an empty name. */
internal suspend fun assetNameOf(
    app: HauswartApp,
    id: String,
): String =
    app.offline
        .load(InventoryKeys.ASSETS_ALL.name, InventoryKeys.ASSETS_ALL.serializer)
        ?.value
        ?.firstOrNull { it.id == id }
        ?.name
        ?.ifEmpty { null }
        ?: tr("m_outbox_entry_title")

private fun tireStamp(set: TireSet): String =
    OfflineCache.hashOf(ApiHttp.JSON.encodeToString(TireSet.serializer(), set.copy(ageYears = null)))

/**
 * The vehicles (the assets of kind `vehicle` of the list [InventoryKeys.ASSETS_ALL] holds): per vehicle, three groups of details.
 *
 * - `vehicles`: the details, the first page of the readings and of the fuel log (three requests), again when the vehicle's row of
 *   the asset list changed (plate, newest reading) plus [VEHICLE_QUOTA] vehicle on every full run. A fill that somebody else logged
 *   without a reading on the row is seen after at most (vehicles / quota) runs; the person's own writes are seen at once.
 * - `vehicles-dated`: the statistics for all time and for the year of the day, and the tire sets (three requests), again on every new
 *   day (their numbers follow the date: the age of a set, the year, the next tasks) and whenever the `vehicles` token moves.
 * - `vehicle-tire-sets`: a tire set with its history (one request), again when the set's row changed (not its age) and on
 *   a new day for a set in use that has a DOT code.
 * - `vehicle-papers`: the active policies of the vehicle (one request), again when the token of `insurance` moves.
 *
 * Archived vehicles only keep the first group. First pass for three vehicles: 3 x (3 + 3 + 1 + sets) requests.
 */
internal val VEHICLES_SOURCE =
    ReplicaSource(
        name = "vehicles",
        topics = setOf("vehicles", "assets", "insurance"),
        keys =
            keysOf(
                VehicleKeys.DETAIL,
                VehicleKeys.ODOMETER,
                VehicleKeys.FUEL,
                VehicleKeys.STATS,
                VehicleKeys.TIRES,
                VehicleKeys.TIRE_SET,
                VehicleKeys.POLICIES,
            ),
    ) {
        val assets = kept(InventoryKeys.ASSETS_ALL)
        if (assets == null) {
            markFailed()
            return@ReplicaSource
        }
        val cars = assets.filter { it.kind == "vehicle" }
        details(
            "vehicles",
            cars.map {
                Detail(
                    it.id,
                    assetStamp(it),
                    if (it.archivedAt ==
                        null
                    ) {
                        0
                    } else {
                        1
                    },
                    rolling = it.archivedAt == null,
                )
            },
            minOf(rollingQuota(), VEHICLE_QUOTA),
        ) { id ->
            keep(vehicleKey(id), app.api.vehicles.vehiclesGet(id))
            keep(odometerKey(id), app.api.vehicles.odometerList(id, limit = ODOMETER_PAGE))
            keep(fuelKey(id), app.api.vehicles.fuelLogsList(id, limit = FUEL_PAGE))
        }
        val inUse = cars.filter { it.archivedAt == null }
        val stamp = stampOf("vehicles")
        val tires = mutableMapOf<String, List<TireSet>>()
        details("vehicles-dated", inUse.map { Detail(it.id, stamp) }) { id ->
            keep(statsKey(id, null), app.api.vehicles.vehicleStats(id))
            keep(statsKey(id, today.take(4).toInt()), app.api.vehicles.vehicleStats(id, year = today.take(4).toLong()))
            val sets = fetchTireSets(app, id)
            keep(tiresKey(id), sets)
            tires[id] = sets
            dayDependent()
        }
        val sets = inUse.flatMap { car -> (tires[car.id] ?: kept(tiresKey(car.id)).orEmpty()) }
        details("vehicle-tire-sets", sets.map { Detail(it.id, tireStamp(it)) }) { id ->
            keep(tireSetKey(id), app.api.vehicles.tireSetsGet(id))
            val set = sets.firstOrNull { it.id == id }
            if (set != null && set.retiredAt == null && set.dot != null) dayDependent()
        }
        val papers = stampOf("insurance")
        details("vehicle-papers", inUse.map { Detail(it.id, papers) }) { id ->
            keep(policiesKey(id), fetchPolicies(app, id))
        }
    }
