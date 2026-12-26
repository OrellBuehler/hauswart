package ch.orellbuehler.hauswart.feature.widgets

import ch.orellbuehler.hauswart.api.generated.Appointment
import ch.orellbuehler.hauswart.api.generated.Dashboard
import ch.orellbuehler.hauswart.api.generated.DashboardBalances
import ch.orellbuehler.hauswart.api.generated.DashboardTask
import ch.orellbuehler.hauswart.api.generated.Task
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.relativeDays
import ch.orellbuehler.hauswart.core.shortDate
import ch.orellbuehler.hauswart.feature.appointments.ApptWhen
import ch.orellbuehler.hauswart.feature.appointments.compareByStart
import ch.orellbuehler.hauswart.feature.appointments.endInstant
import ch.orellbuehler.hauswart.feature.appointments.formatAppointmentStart
import ch.orellbuehler.hauswart.feature.appointments.localDateOf
import ch.orellbuehler.hauswart.feature.appointments.spanOf
import ch.orellbuehler.hauswart.feature.appointments.startInstant
import ch.orellbuehler.hauswart.feature.appointments.whenOf
import ch.orellbuehler.hauswart.feature.costs.youWording
import ch.orellbuehler.hauswart.feature.tasks.assigneeLine
import ch.orellbuehler.hauswart.feature.tasks.currentAssigneeIdsOf
import ch.orellbuehler.hauswart.feature.tasks.odometerAssetOf
import ch.orellbuehler.hauswart.i18n.tr
import kotlin.math.abs

/** The most tasks a widget has room for. */
internal const val WIDGET_TASKS = 8

/** For how many days after today the widgets know what to show without the app being opened. */
internal const val WIDGET_DAYS = 6

private const val MAX_MOMENTS = 40

/** What the widgets are made of, as the app last knew it. */
internal class WidgetInput(
    val dashboard: Dashboard,
    /** The postponed tasks: they are due again on the day they were postponed to. */
    val snoozed: List<Task>,
    val appointments: List<Appointment>,
    /** Tasks with an action that waits in the outbox: settled for the person who took it. */
    val settled: Set<String>,
    val people: Map<String, String>,
    val timeZone: String,
    val now: Long,
)

private class Due(
    val id: String,
    val title: String,
    val place: List<String?>,
    val date: String?,
    /** The first day it is on the list; null for one that is on it already. */
    val since: String?,
    val overdue: Boolean,
    val occurrenceKey: String?,
    val needsReading: Boolean,
)

internal fun widgetSnapshot(input: WidgetInput): WidgetSnapshot {
    val zone = input.timeZone
    val today = localDateOf(input.now, zone)
    val due = dueTasks(input)
    val appointments = input.appointments.filter { it.status == "planned" }.sortedWith(compareByStart(zone))
    val start = midnight(today, zone)
    val end = midnight(Dates.addDays(today, WIDGET_DAYS + 1), zone)
    val days = (0..WIDGET_DAYS).map { midnight(Dates.addDays(today, it), zone) }
    val turns =
        appointments
            .flatMap { a -> whenOf(a, zone).let { listOf(startInstant(it, zone), endInstant(it, zone)) } }
            .filter { it > start && it < end }
            .sorted()
            .take(MAX_MOMENTS - days.size)
    val moments =
        (days + turns).distinct().sorted().map { from ->
            val day = localDateOf(from, zone)
            val tasks = due.filter { it.since == null || it.since <= day }.sortedBy { it.date ?: today }
            WidgetMoment(
                from = from,
                tasks = tasks.take(WIDGET_TASKS).map { taskOf(it, day) },
                taskCount = tasks.size,
                tasksText = if (tasks.isEmpty()) tr("dashboard_empty_title") else tr("m_reminder_tasks_due", "count" to tasks.size),
                appointment = nextAppointment(appointments, from, day, zone),
                stale = false,
            )
        }
    return WidgetSnapshot(WIDGET_VERSION, true, widgetLabels(), balanceOf(input.dashboard.balances), moments + staleMoment(end))
}

/** What the widgets show while nobody is signed in. */
internal fun signedOutSnapshot(): WidgetSnapshot = WidgetSnapshot(WIDGET_VERSION, false, widgetLabels(), null, emptyList())

/** What they show when the app has nothing to tell: it never reached the server. */
internal fun emptySnapshot(): WidgetSnapshot = WidgetSnapshot(WIDGET_VERSION, true, widgetLabels(), null, listOf(staleMoment(0L)))

private fun staleMoment(from: Long) = WidgetMoment(from, emptyList(), 0, "", null, true)

private fun midnight(
    date: String,
    timeZone: String,
): Long = startInstant(ApptWhen.AllDay(date, date), timeZone)

private fun dueTasks(input: WidgetInput): List<Due> {
    val upcoming = input.dashboard.upcoming
    val now = upcoming.overdue + upcoming.today + upcoming.signalBased.filter { it.status == "due" || it.status == "overdue" }
    // An estimated date is a guess about a counter: such a task is on the list once it is due, not because the day has come.
    val later = (upcoming.thisWeek + upcoming.later).filter { it.date != null && !it.estimated }
    val listed = now.map { dueOf(it, null) } + later.map { dueOf(it, it.date) }
    val postponed =
        input.snoozed.mapNotNull { task ->
            val state = task.state ?: return@mapNotNull null
            Due(
                id = task.id,
                title = task.title,
                place = listOf(task.roomName, assigneeLine(currentAssigneeIdsOf(state).mapNotNull { input.people[it] })),
                date = state.dueDate,
                since = task.snoozedUntil ?: return@mapNotNull null,
                overdue = false,
                occurrenceKey = state.occurrenceKey,
                needsReading = odometerAssetOf(task.trigger) != null,
            )
        }
    return (listed + postponed).filter { it.id !in input.settled }.distinctBy { it.id }
}

private fun dueOf(
    task: DashboardTask,
    since: String?,
) = Due(
    id = task.taskId,
    title = task.title,
    place = listOf(task.roomName, assigneeLine(task.assigneeNames ?: listOfNotNull(task.assigneeName))),
    date = task.date,
    since = since,
    overdue = task.status == "overdue",
    occurrenceKey = task.occurrenceKey,
    needsReading = task.odometerAssetId != null,
)

private fun taskOf(
    task: Due,
    day: String,
): WidgetTask {
    val late = task.date != null && task.date < day
    val detail = listOf(if (late) relativeDays(Dates.diffDays(day, requireNotNull(task.date))) else null) + task.place
    return WidgetTask(
        id = task.id,
        title = task.title,
        detail = detail.filterNot { it.isNullOrBlank() }.joinToString(" · "),
        overdue = late || task.overdue,
        occurrenceKey = task.occurrenceKey,
        checkable = !task.needsReading,
    )
}

/** The first appointment that is not over. One that began on an earlier day (a holiday) only counts when no other follows. */
private fun nextAppointment(
    sorted: List<Appointment>,
    at: Long,
    day: String,
    timeZone: String,
): WidgetAppointment? {
    val open = sorted.filter { endInstant(whenOf(it, timeZone), timeZone) > at }
    val next = open.firstOrNull { spanOf(it, timeZone).first >= day } ?: open.firstOrNull() ?: return null
    val span = spanOf(next, timeZone)
    val running = startInstant(whenOf(next, timeZone), timeZone) <= at && !(next.allDay && span.first == day)
    val whenText =
        if (running) {
            val until = if (span.last == day) span.endTime ?: tr("m_relative_today") else shortDate(span.last, day)
            tr("appointment_ongoing") + " · " + tr("appointment_until", "when" to until)
        } else {
            formatAppointmentStart(next.allDay, next.startsAt, next.startDate, timeZone, day)
        }
    return WidgetAppointment(next.id, next.title, whenText, next.location.orEmpty())
}

private fun balanceOf(balances: DashboardBalances?): WidgetBalance? {
    if (balances == null || (!balances.hasActivity && balances.suggestedPaymentCount == 0L)) return null
    val wording = youWording(balances.myBalanceMinor, balances.currency)
    if (balances.myBalanceMinor == 0L) return WidgetBalance(wording.text, "", wording.text, wording.tone)
    return WidgetBalance(
        label = tr(if (balances.myBalanceMinor > 0) "m_widget_you_get" else "m_widget_you_owe"),
        amount = Money.format(abs(balances.myBalanceMinor), balances.currency),
        text = wording.text,
        tone = wording.tone,
    )
}

private fun widgetLabels() =
    WidgetLabels(
        today = tr("dashboard_today"),
        nextAppointment = tr("m_widget_next_appointment"),
        noAppointment = tr("appointments_empty_upcoming_title"),
        balance = tr("costs_balance"),
        noBalance = tr("m_widget_no_balance"),
        complete = tr("task_complete"),
        signIn = tr("m_widget_sign_in"),
        stale = tr("m_widget_stale"),
    )
