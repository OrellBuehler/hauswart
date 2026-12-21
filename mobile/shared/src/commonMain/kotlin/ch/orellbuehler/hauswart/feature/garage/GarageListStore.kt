package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.VehicleStats
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.inventory.assets
import ch.orellbuehler.hauswart.feature.vehicles.odometerText
import ch.orellbuehler.hauswart.feature.vehicles.stats
import ch.orellbuehler.hauswart.feature.vehicles.tireSeasonLabel
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

/** As many cars as the list reads statistics for, like the web (a household has a few; a further one shows without). */
const val GARAGE_MAX_STATS = 8

/** One car of the list. [tire] and [nextTask] come from the car's statistics and are null without them. */
data class CarRow(
    val id: String,
    val name: String,
    val plate: String?,
    /** "45'200 km", or the words for "no reading yet". */
    val odometer: String,
    val archived: Boolean,
    /** "Winterreifen" (the mounted tire season); null when none is mounted or the statistics are not there. */
    val tire: String?,
    /** The next task and when it is due; null when nothing is due or the statistics are not there. */
    val nextTask: String?,
    val nextTaskTone: String?,
    /** The car's statistics could not be read (the rest of the row is still right). */
    val statsFailed: Boolean,
)

data class GarageListState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val cars: List<CarRow> = emptyList(),
    /** Every car of the household, archived ones included: zero means the Garage is empty. */
    val carCount: Int = 0,
    val hasArchived: Boolean = false,
    val showArchived: Boolean = false,
    /** "3 Fahrzeuge". */
    val countText: String = "",
    /** "Offline. Stand: ..." while the list is the copy on the device, else null. */
    val offlineText: String? = null,
) {
    /** Cars exist but none is shown: all of them are archived. */
    val onlyArchived: Boolean get() = carCount > 0 && cars.isEmpty() && !showArchived
}

/** The Garage: the household's vehicles with odometer, mounted tires and next task. */
class GarageListStore(
    private val app: HauswartApp,
) : Store<GarageListState>(GarageListState()) {
    private var all: List<CarRow> = emptyList()
    private var job: Job? = null

    init {
        onChange(app, "assets", "vehicles", "tasks") { load() }
        load()
    }

    fun refresh() {
        load()
    }

    fun setShowArchived(value: Boolean) {
        update { it.copy(showArchived = value) }
        show()
    }

    private fun load() {
        job?.cancel()
        update { it.copy(loading = all.isEmpty(), error = null) }
        job = launch({ e -> update { it.copy(loading = false, error = e) } }) { read() }
    }

    private suspend fun read() {
        val reads = app.reads()
        val cars = reads.assets(app, kind = "vehicle", includeArchived = true).sortedBy { it.name.lowercase() }
        val withStats =
            cars
                .filter { it.archivedAt == null }
                .take(GARAGE_MAX_STATS)
                .map { it.id }
                .toSet()
        all =
            coroutineScope {
                cars
                    .map { car ->
                        async {
                            if (car.id !in withStats) {
                                carRow(car, null, failed = false)
                            } else {
                                try {
                                    carRow(car, reads.stats(app, car.id, null), failed = false)
                                } catch (e: kotlin.coroutines.cancellation.CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    carRow(car, null, failed = true)
                                }
                            }
                        }
                    }.map { it.await() }
            }
        show()
        update { it.copy(loading = false, offlineText = reads.hint()) }
    }

    private fun show() {
        val shown = if (current.showArchived) all else all.filter { !it.archived }
        update {
            it.copy(
                cars = shown,
                carCount = all.size,
                hasArchived = all.any { c -> c.archived },
                countText = tr("garage_count", "count" to shown.size),
            )
        }
    }
}

private fun carRow(
    car: Asset,
    stats: VehicleStats?,
    failed: Boolean,
): CarRow {
    val reading = car.vehicle?.odometer
    val next = stats?.nextTasks?.firstOrNull()
    val whenText = next?.let { nextTaskWhen(it.status, it.date, it.estimated) }
    return CarRow(
        id = car.id,
        name = car.name,
        plate = car.vehicle?.plate?.takeIf { it.isNotBlank() },
        odometer = reading?.let { odometerText(it.value, it.unit) } ?: tr("garage_card_odometer_none"),
        archived = car.archivedAt != null,
        tire = stats?.tireSet?.let { tireSeasonLabel(it.season) },
        nextTask =
            if (stats == null) {
                null
            } else if (next == null) {
                tr("garage_card_no_tasks")
            } else {
                "${next.title} · ${whenText?.text}"
            },
        nextTaskTone = whenText?.tone,
        statsFailed = failed,
    )
}
