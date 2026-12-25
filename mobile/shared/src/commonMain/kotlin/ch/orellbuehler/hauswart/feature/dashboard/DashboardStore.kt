package ch.orellbuehler.hauswart.feature.dashboard

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Dashboard
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.notifications.NotificationKeys
import ch.orellbuehler.hauswart.feature.notifications.fetchUnreadCount
import ch.orellbuehler.hauswart.feature.tasks.TaskNotice
import ch.orellbuehler.hauswart.feature.tasks.UndoToken
import ch.orellbuehler.hauswart.feature.tasks.completeWithoutDialog
import ch.orellbuehler.hauswart.feature.tasks.runUndo
import ch.orellbuehler.hauswart.feature.tasks.taskRefusedText
import ch.orellbuehler.hauswart.feature.tasks.taskWaitingText
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

data class DashboardState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val dashboard: Dashboard? = null,
    val unreadNotifications: Long = 0,
    val householdName: String = "",
    /** "Hallo Anna" */
    val greeting: String = "",
    val laterExpanded: Boolean = false,
    /** What the screen shows of [dashboard]: sections, cards and their texts, ready to render. */
    val view: DashboardView? = null,
    /** The task a quick action is running for. */
    val busyId: String? = null,
    val notice: TaskNotice? = null,
    val actionError: UiError? = null,
    /** "Offline. Stand: ..." while the screen shows the last answer kept on the device, else null. */
    val offlineText: String? = null,
    /** The entries of the add button. */
    val addActions: List<AddAction> = emptyList(),
)

class DashboardStore(
    private val app: HauswartApp,
) : Store<DashboardState>(DashboardState(addActions = addActions(emptyList()))) {
    init {
        onChange(app, "tasks", "appointments", "defects", "parts", "costs", "assets", "notifications") { load() }
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect {
                val view = current.view ?: return@collect
                update { it.copy(view = withOutboxHints(view)) }
            }
        }
        load()
    }

    /** [view] with what waits in the outbox (or was refused) said on the rows of the tasks it concerns. */
    private fun withOutboxHints(view: DashboardView): DashboardView =
        view.copy(
            sections =
                view.sections.map { section ->
                    if (section.id == SECTION_PREPARATIONS) {
                        section
                    } else {
                        section.copy(
                            items =
                                section.items.map {
                                    it.copy(
                                        waitingText = taskWaitingText(app, it.id),
                                        refusedText = taskRefusedText(app, it.id, withReason = false),
                                    )
                                },
                        )
                    }
                },
        )

    fun refresh() {
        load()
    }

    /** Shows every later task instead of the first few, or folds them again. */
    fun toggleLater() {
        val expanded = !current.laterExpanded
        val dashboard = current.dashboard ?: return
        val view = withOutboxHints(dashboardView(dashboard, expanded, app.household.timezone))
        update { it.copy(laterExpanded = expanded, view = view) }
    }

    /** Completes the task without a dialog (not for a task whose row says it [TaskItem.needsReading]). */
    fun complete(taskId: String) {
        val item = itemOf(taskId) ?: return
        if (current.busyId != null) return
        if (taskWaitingText(app, taskId) != null) {
            update { it.copy(actionError = UiError(tr("m_outbox_waiting"), "outbox_waiting")) }
            return
        }
        update { it.copy(busyId = taskId, actionError = null) }
        launch({ e -> update { it.copy(busyId = null, actionError = e) } }) {
            completeWithoutDialog(
                app,
                taskId,
                item.title,
                item.occurrenceKey,
            ) { notice -> update { it.copy(busyId = null, notice = notice) } }
        }
    }

    /** Shows what a dialog did (the dialog's store reports it, the screen hands it on). */
    fun announce(notice: TaskNotice) {
        update { it.copy(notice = notice) }
    }

    fun undo(token: UndoToken) {
        update { it.copy(notice = null) }
        launch({ e -> update { it.copy(actionError = e) } }) {
            runUndo(app, token)
            update { it.copy(notice = TaskNotice(tr("toast_undone"), null)) }
        }
    }

    fun consumeNotice() {
        update { it.copy(notice = null) }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    private fun itemOf(taskId: String): TaskItem? =
        current.view
            ?.sections
            ?.filter { it.id != SECTION_PREPARATIONS }
            ?.flatMap { it.items }
            ?.firstOrNull { it.id == taskId }

    private fun load() {
        update { it.copy(loading = it.dashboard == null, error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            val household = app.household.get()
            val reads = app.reads()
            val (dashboard, unread, cars) =
                coroutineScope {
                    val dashboard = async { reads.read(DashboardKeys.DASHBOARD) { app.api.dashboard.dashboard() } }
                    val unread = async { reads.read(NotificationKeys.UNREAD_COUNT) { fetchUnreadCount(app) }.count }
                    val cars = async { reads.carsOrNone(app) }
                    Triple(dashboard.await(), unread.await(), cars.await())
                }
            val user = app.session.user
            val view = withOutboxHints(dashboardView(dashboard, current.laterExpanded, app.household.timezone))
            update {
                it.copy(
                    loading = false,
                    dashboard = dashboard,
                    unreadNotifications = unread,
                    householdName = household.name,
                    greeting = tr("dashboard_greeting", "name" to (user?.displayName?.ifBlank { null } ?: user?.username ?: "")),
                    view = view,
                    offlineText = reads.hint(),
                    addActions = addActions(cars),
                )
            }
        }
    }
}
