package ch.orellbuehler.hauswart.feature.reminders

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.uiErrorOf
import ch.orellbuehler.hauswart.feature.applink.AppLink
import ch.orellbuehler.hauswart.feature.applink.LINK_TASK
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.tasks.completeWithoutDialog
import ch.orellbuehler.hauswart.feature.tasks.completionWaits
import ch.orellbuehler.hauswart.feature.tasks.snoozeTask
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** The reminder whose button was pressed, as its notification carries it: the task, its title and what [PlannedReminder] says about both. */
data class PressedReminder(
    val taskId: String,
    val title: String,
    val occurrenceKey: String?,
    val actions: List<String>,
)

/** What the platform does after a button: [plan] replaces what is pending, and [notice] (the action failed) is shown at once. */
data class ReminderActionResult(
    val plan: List<PlannedReminder>,
    val notice: PlannedReminder?,
)

/**
 * The buttons of a task's reminder, pressed while the app is closed: "done" completes the occurrence the reminder is about,
 * "tomorrow" postpones the task until tomorrow, for everybody, as the dialog of the task does. Both go through the outbox, so
 * without the server they are kept and sent later. The kept plan follows at once: the task's reminders go, and a postponed
 * task gets its reminder for tomorrow, also when no new plan can be made before then.
 */
class ReminderActions(
    private val app: HauswartApp,
    private val clock: () -> Long = ::nowMillis,
) {
    /** With the real clock; Swift cannot use the default argument above. */
    constructor(app: HauswartApp) : this(app, ::nowMillis)

    private val sync = ReminderSync(app, clock)
    private val prefs = ReminderPrefs(app.settings)

    /** Never throws: a failure comes back as [ReminderActionResult.notice], and the plan stays as it was. */
    suspend fun perform(
        action: String,
        pressed: PressedReminder,
    ): ReminderActionResult {
        if (!app.session.state.value.signedIn) return ReminderActionResult(emptyList(), sync.sessionEndedNotice())
        return try {
            app.household.recall()
            when (action) {
                REMINDER_DONE -> {
                    app.outbox.ensureLoaded()
                    if (!completionWaits(app, pressed.taskId)) {
                        completeWithoutDialog(app, pressed.taskId, pressed.title, pressed.occurrenceKey) {}
                    }
                    ReminderActionResult(planWithout(pressed.taskId, null), null)
                }
                REMINDER_TOMORROW -> {
                    val zone = (app.household.info.value ?: app.household.get()).timezone
                    val tomorrow = Dates.addDays(dateOfMillis(clock(), zone), 1)
                    snoozeTask(app, pressed.taskId, pressed.title, tomorrow)
                    ReminderActionResult(planWithout(pressed.taskId, postponed(pressed, tomorrow, zone)), null)
                }
                else -> ReminderActionResult(sync.stored(), null)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            ReminderActionResult(sync.stored(), failure(action, pressed, e))
        }
    }

    /** [perform] without suspending, for Swift: [onDone] gets the result on the main thread. */
    fun run(
        action: String,
        pressed: PressedReminder,
        onDone: (ReminderActionResult) -> Unit,
    ) {
        app.background.launch { onDone(perform(action, pressed)) }
    }

    private fun postponed(
        pressed: PressedReminder,
        day: String,
        timeZone: String,
    ): PlannedReminder? {
        val shown =
            PlannedReminder("", 0L, "", pressed.title, AppLink(LINK_TASK, pressed.taskId), pressed.actions, pressed.occurrenceKey)
        return ReminderPlanner.postponed(shown, day, prefs.settings(), timeZone)
    }

    /** The kept plan without the reminders of the task and with [added], kept again. */
    private fun planWithout(
        taskId: String,
        added: PlannedReminder?,
    ): List<PlannedReminder> {
        if (!prefs.settings().enabled) return emptyList()
        val link = AppLink(LINK_TASK, taskId)
        val plan =
            (sync.stored().filter { it.link != link } + listOfNotNull(added))
                .sortedWith(compareBy({ it.fireAt }, { it.id }))
                .take(MAX_PLANNED_REMINDERS)
        prefs.savePlan(plan)
        return plan
    }

    private fun failure(
        action: String,
        pressed: PressedReminder,
        e: Exception,
    ): PlannedReminder {
        val key = if (action == REMINDER_DONE) "m_reminder_done_failed" else "m_reminder_tomorrow_failed"
        return PlannedReminder(
            id = "failed:${pressed.taskId}",
            fireAt = 0L,
            title = tr(key, "title" to pressed.title),
            body = uiErrorOf(e).message,
            link = AppLink(LINK_TASK, pressed.taskId),
        )
    }
}
