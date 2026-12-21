package ch.orellbuehler.hauswart.feature.appointments

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Appointment
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the screens of appointments keep for reading without a connection (see `OfflineReads` and `offline/Replica.kt`):
 *
 * - `appointments.list.upcoming` and `appointments.list.past`: the lists of the two views, with the windows of the day they were
 *   fetched on ([viewRange]). The window moves with the day, so the source is `daily`: it is fetched again on every new day.
 * - `appointments.planned`: every planned appointment whatever its date, for the cards of a task, a device and a contact.
 *
 * A single appointment is not fetched on its own: the list item and the detail are the same answer, so the detail screen takes
 * its appointment out of these lists when the server cannot be reached ([findAppointment]), and the card of an owner filters
 * the planned ones ([plannedOf]).
 */
internal object AppointmentKeys : KeyGroup() {
    val UPCOMING = key("appointments.list.upcoming", ListSerializer(Appointment.serializer()))
    val PAST = key("appointments.list.past", ListSerializer(Appointment.serializer()))
    val PLANNED = key("appointments.planned", ListSerializer(Appointment.serializer()))
}

internal val APPOINTMENTS_SERIALIZER = AppointmentKeys.PLANNED.serializer

internal fun appointmentsKeyOf(view: String) = if (view == "upcoming") AppointmentKeys.UPCOMING else AppointmentKeys.PAST

/** The appointments of [view] (`upcoming` or `past`) as of [today]. */
internal suspend fun fetchAppointmentsOf(
    app: HauswartApp,
    view: String,
    today: String,
): List<Appointment> {
    val (from, to) = viewRange(view, today)
    return fetchAll { cursor ->
        val page = app.api.appointments.appointmentsList(cursor = cursor, limit = 200, from = from, to = to)
        page.items to page.nextCursor
    }
}

/** Every planned appointment, from any day. */
internal suspend fun fetchPlannedAppointments(app: HauswartApp): List<Appointment> =
    fetchAll { cursor ->
        val page = app.api.appointments.appointmentsList(cursor = cursor, limit = 200, status = "planned")
        page.items to page.nextCursor
    }

/** The planned appointments of the owner whose id is not empty (one of [taskId], [assetId], [contactId]). */
internal fun plannedOf(
    planned: List<Appointment>,
    taskId: String,
    assetId: String,
    contactId: String,
): List<Appointment> =
    planned.filter {
        it.status == "planned" &&
            (taskId.isEmpty() || it.taskId == taskId) &&
            (assetId.isEmpty() || it.assetId == assetId) &&
            (contactId.isEmpty() || it.contactId == contactId)
    }

/** [id] out of the kept lists (the first that holds it), for a detail screen without the server. */
internal fun findAppointment(
    lists: List<List<Appointment>>,
    id: String,
): Appointment? = lists.firstNotNullOfOrNull { list -> list.firstOrNull { it.id == id } }

internal val APPOINTMENTS_SOURCE =
    ReplicaSource(
        name = "appointments",
        topics = setOf("appointments"),
        keys = keysOf(AppointmentKeys.UPCOMING, AppointmentKeys.PAST, AppointmentKeys.PLANNED),
        daily = true,
    ) {
        keep(AppointmentKeys.UPCOMING, fetchAppointmentsOf(app, "upcoming", today))
        keep(AppointmentKeys.PAST, fetchAppointmentsOf(app, "past", today))
        keep(AppointmentKeys.PLANNED, fetchPlannedAppointments(app))
    }
