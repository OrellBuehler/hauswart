package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.Task
import ch.orellbuehler.hauswart.api.generated.VehicleStatsConsumptionItem
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.formatNumber
import ch.orellbuehler.hauswart.core.shortDate
import ch.orellbuehler.hauswart.feature.appointments.formatAppointmentStart
import ch.orellbuehler.hauswart.feature.dashboard.TONE_DUE
import ch.orellbuehler.hauswart.feature.dashboard.TONE_MUTED
import ch.orellbuehler.hauswart.feature.dashboard.TONE_OVERDUE
import ch.orellbuehler.hauswart.feature.inventory.WARRANTY_EXPIRING_DAYS
import ch.orellbuehler.hauswart.feature.inventory.shownDate
import ch.orellbuehler.hauswart.feature.inventory.shownDateIsEstimate
import ch.orellbuehler.hauswart.feature.inventory.sortTasks
import ch.orellbuehler.hauswart.feature.inventory.warrantyInfoOf
import ch.orellbuehler.hauswart.feature.vehicles.consumptionText
import ch.orellbuehler.hauswart.feature.vehicles.odometerText
import ch.orellbuehler.hauswart.feature.vehicles.tireSeasonLabel
import ch.orellbuehler.hauswart.i18n.tr

/**
 * The one status line under each row of the part menu, as `lib/garage/status.ts` words it for the web: pure
 * functions, what they know of the day comes in as `today`, the text is already worded. The tone is one of the
 * dashboard tones: [TONE_MUTED] (plain), [TONE_DUE] (warning), [TONE_OVERDUE] (danger). Dates are the app's short
 * dates ("21.11."), not the web's "21. Nov.".
 */
data class PartStatus(
    val text: String,
    val tone: String = TONE_MUTED,
)

private const val SEPARATOR = " · "

/** A cancellation deadline this close (days) is worth a warning: the reminder task prepares it 30 days ahead. */
const val CANCELLATION_WARNING_DAYS = 30

private fun status(
    parts: List<String>,
    tone: String = TONE_MUTED,
) = PartStatus(parts.joinToString(SEPARATOR), tone)

/** The line of a part whose data could not be read: nothing is claimed about it. */
fun unavailableStatus(): PartStatus = PartStatus(tr("m_garage_part_unavailable"))

private fun day(
    date: String,
    today: String,
): String = shortDate(date, today)

/** The start of an appointment: the fields of the status line need nothing else. */
data class AppointmentStart(
    val allDay: Boolean,
    val startsAt: String?,
    val startDate: String?,
)

private fun needsAction(task: Task): Boolean = task.state?.status.let { it == "due" || it == "open" }

private fun taskDay(
    state: ch.orellbuehler.hauswart.api.generated.TaskState,
    today: String,
): String? {
    val date = shownDate(state) ?: return null
    return if (shownDateIsEstimate(state)) {
        tr("due_estimated_date", "date" to day(date, today))
    } else {
        tr("garage_status_until", "date" to day(date, today))
    }
}

/**
 * Overview: what the car needs next. A task that is overdue or due comes first (the most urgent one is named, the
 * others counted), then the next planned appointment ([appointments] soonest first, as the API lists them), then the
 * next task that has a date.
 */
fun overviewStatus(
    tasks: List<Task>,
    appointments: List<AppointmentStart>,
    today: String,
    timeZone: String,
): PartStatus {
    val sorted = sortTasks(tasks)
    val overdue = sorted.filter { it.state?.status == "overdue" }
    val urgent = overdue + sorted.filter(::needsAction)
    val first = urgent.firstOrNull()
    if (first != null) {
        val text =
            when (first.state?.status) {
                "overdue" -> tr("garage_status_task_overdue", "title" to first.title)
                "due" -> tr("garage_status_task_due", "title" to first.title)
                else -> tr("garage_status_task_due_soon", "title" to first.title)
            }
        val more = urgent.size - 1
        return status(
            if (more > 0) listOf(text, tr("garage_status_more", "count" to more)) else listOf(text),
            if (overdue.isNotEmpty()) TONE_OVERDUE else TONE_DUE,
        )
    }
    val appointment = appointments.firstOrNull()
    if (appointment != null) {
        val whenText = formatAppointmentStart(appointment.allDay, appointment.startsAt, appointment.startDate, timeZone, today)
        return status(listOf(tr("garage_status_next_appointment", "when" to whenText)))
    }
    for (task in sorted) {
        val date = task.state?.let { shownDate(it) }
        if (date != null) {
            return status(listOf(tr("garage_status_next_task", "title" to task.title, "date" to day(date, today))))
        }
    }
    return status(listOf(tr("garage_status_nothing_due")))
}

/** The mounted tire set as the status line needs it. */
data class MountedTire(
    val season: String,
    val treadDepthMm: Double?,
    val treadWarning: Boolean,
)

/** Tires: the mounted set's season and tread depth, with the warning below the limit. [sets] counts the sets that are not retired. */
fun tiresStatus(
    mounted: MountedTire?,
    sets: Int,
): PartStatus {
    if (mounted == null) {
        return status(listOf(tr(if (sets > 0) "garage_status_tires_unmounted" else "garage_status_tires_none")))
    }
    val season = tireSeasonLabel(mounted.season)
    val depth = mounted.treadDepthMm ?: return status(listOf(tr("garage_status_tires_mounted", "season" to season)))
    val depthText = formatNumber(depth)
    return if (mounted.treadWarning) {
        status(listOf(tr("garage_status_tires_tread_warning", "season" to season, "depth" to depthText)), TONE_DUE)
    } else {
        status(listOf(tr("garage_status_tires_tread", "season" to season, "depth" to depthText)))
    }
}

/**
 * Engine and service: how far the service task is from falling due, in distance and date, and the open notes to
 * mention at the appointment. [task] is the vehicle's service task, null when it has none.
 */
fun serviceStatus(
    task: Task?,
    openNotes: Int,
    unit: String,
    today: String,
): PartStatus {
    val notes = if (openNotes > 0) listOf(tr("garage_status_notes", "count" to openNotes)) else emptyList()
    if (task == null) return status(listOf(tr("garage_status_service_none")) + notes)
    val state = task.state ?: return status(listOf(tr("garage_status_service_set_up")) + notes)
    if (state.status == "overdue") return status(listOf(tr("due_overdue")) + notes, TONE_OVERDUE)
    if (state.status == "due") return status(listOf(tr("due_due")) + notes, TONE_DUE)
    val parts = mutableListOf<String>()
    if (state.status == "open") parts += tr("due_open")
    // Math.round of the web: halves go up (kotlin.math.round goes to the even one)
    val remaining = state.progress?.let { kotlin.math.floor(it.target - it.current + 0.5).toLong() } ?: 0L
    if (remaining > 0) parts += tr("garage_status_in_distance", "distance" to odometerText(remaining.toDouble(), unit))
    taskDay(state, today)?.let { parts += it }
    if (parts.isEmpty()) parts += tr("garage_status_service_set_up")
    return status(parts + notes, if (state.status == "open") TONE_DUE else TONE_MUTED)
}

/** One fill-up or charge of the fuel log, as far as the status line needs it. */
data class FillDay(
    val date: String,
    val unit: String,
)

/**
 * Tank or battery: the average consumption and the day of the last fill (or charge). [logs] are the fills in any
 * order, [consumption] the averages per unit of the vehicle's statistics.
 */
fun energyStatus(
    fuelType: String?,
    logs: List<FillDay>,
    consumption: List<VehicleStatsConsumptionItem>,
    odometerUnit: String,
    today: String,
): PartStatus {
    val last = logs.fold<FillDay, FillDay?>(null) { newest, log -> if (newest == null || log.date > newest.date) log else newest }
    val charging = if (last != null) last.unit == "kWh" else hasBattery(fuelType)
    if (last == null) {
        return status(listOf(tr(if (charging) "garage_status_energy_none_charge" else "garage_status_energy_none_fuel")))
    }
    val average =
        consumption.firstOrNull { it.unit == last.unit && it.averagePer100 != null }
            ?: consumption.firstOrNull { it.averagePer100 != null }
    val parts = mutableListOf<String>()
    val per100 = average?.averagePer100
    if (average != null && per100 != null) {
        parts += tr("garage_status_energy_average", "value" to consumptionText(per100, average.unit, odometerUnit))
    }
    val date = day(last.date, today)
    parts += tr(if (charging) "garage_status_energy_last_charge" else "garage_status_energy_last_fuel", "date" to date)
    return status(parts)
}

/** An insurance policy as the status line needs it. */
data class PolicyDeadline(
    val archived: Boolean,
    val cancellationDeadline: String?,
)

/** Body and papers: how many active policies cover the vehicle and the nearest cancellation deadline that has not passed. */
fun papersStatus(
    policies: List<PolicyDeadline>,
    today: String,
): PartStatus {
    val active = policies.filter { !it.archived }
    if (active.isEmpty()) return status(listOf(tr("garage_status_policies_none")))
    val parts = mutableListOf(tr("garage_status_policies", "count" to active.size))
    val deadline =
        active
            .mapNotNull { it.cancellationDeadline }
            .filter { it >= today }
            .minOrNull() ?: return status(parts)
    parts += tr("garage_status_cancel_by", "date" to day(deadline, today))
    return status(parts, if (Dates.diffDays(today, deadline) <= CANCELLATION_WARNING_DAYS) TONE_DUE else TONE_MUTED)
}

/**
 * Accessories: how many belong to the car (the archived ones do not count) and, when one's warranty runs out within
 * [WARRANTY_EXPIRING_DAYS], the nearest of those, with a warning. A plant has no warranty.
 */
fun accessoriesStatus(
    accessories: List<Asset>,
    today: String,
): PartStatus {
    val active = accessories.filter { it.archivedAt == null }
    if (active.isEmpty()) return status(listOf(tr("garage_status_accessories")))
    val parts = mutableListOf(tr("garage_accessories_count", "count" to active.size))
    val expiring =
        active
            .filter { it.kind != "plant" }
            .mapNotNull {
                val warranty = warrantyInfoOf(it, today)
                val until = warranty.until
                if (warranty.status == "expiring" && until != null) it.name to until else null
            }.minByOrNull { it.second } ?: return status(parts)
    parts += tr("garage_status_accessories_warranty", "title" to expiring.first, "date" to day(expiring.second, today))
    return status(parts, TONE_DUE)
}

/** A task of a car's statistics (`nextTasks`) as the car's card in the list words it. */
fun nextTaskWhen(
    status: String,
    date: String?,
    estimated: Boolean,
): PartStatus {
    if (status == "overdue") return PartStatus(tr("due_overdue"), TONE_OVERDUE)
    if (status == "due") return PartStatus(tr("due_due"), TONE_DUE)
    val text =
        when {
            date == null -> tr("due_unknown")
            estimated -> tr("due_estimated_date", "date" to Dates.format(date))
            else -> Dates.format(date)
        }
    return PartStatus(text, if (status == "open") TONE_DUE else TONE_MUTED)
}
