package ch.orellbuehler.hauswart.feature.tasks

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Task
import ch.orellbuehler.hauswart.api.generated.TaskState
import ch.orellbuehler.hauswart.api.generated.TasksCompleteRequest
import ch.orellbuehler.hauswart.api.generated.TasksCompleteResponse
import ch.orellbuehler.hauswart.api.generated.TasksSnoozeRequest
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.dashboard.TONE_NORMAL
import ch.orellbuehler.hauswart.feature.dashboard.taskTone
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.inventory.fetchAllAssets
import ch.orellbuehler.hauswart.feature.inventory.fetchAllRooms
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.sendOrQueue
import kotlinx.coroutines.launch

const val VIEW_STATUS = "status"
const val VIEW_DUE = "due"
const val VIEW_TITLE = "title"

private val STATUS_ORDER = listOf("overdue", "due", "open", "ok", "unknown", "snoozed")

/** What a screen says after a write: [message] with an optional way back. */
data class TaskNotice(
    val message: String,
    val undo: UndoToken?,
)

/** How to take back a completion (kind `completion`) or a snooze (kind `snooze`, [previous] is the date before). */
data class UndoToken(
    val kind: String,
    val completionId: String,
    val taskId: String,
    val previous: String?,
)

internal suspend fun runUndo(
    app: HauswartApp,
    token: UndoToken,
) {
    if (token.kind == "completion") {
        app.api.tasks.completionsUndo(token.completionId)
    } else {
        app.api.tasks.tasksSnooze(token.taskId, TasksSnoozeRequest(until = token.previous))
    }
    app.changed("tasks", "parts", "assets")
}

/**
 * Completes a task without a dialog (not for one that asks for an odometer reading) for the occurrence the screen showed
 * ([occurrenceKey]; a completion that waits settles that one, whoever settled it since). [shown] gets the notice with its
 * way back; the other screens are told by the outbox (or, without one, by [sendOrQueue]) when the server took it, which is
 * before [shown] runs. A completion kept on the device says so, without a way back.
 */
internal suspend fun completeWithoutDialog(
    app: HauswartApp,
    taskId: String,
    title: String,
    occurrenceKey: String?,
    shown: (TaskNotice) -> Unit,
) {
    val key = newIdempotencyKey()
    val body = TasksCompleteRequest(occurrenceKey = occurrenceToSend(occurrenceKey))
    val request =
        taskRequest(
            taskId,
            "complete",
            title,
            TasksCompleteRequest.serializer(),
            body,
            listOf("tasks", "parts"),
            key,
            true,
        )
    val delivery =
        sendOrQueue(app, request, TasksCompleteResponse.serializer()) {
            app.api.tasks.tasksComplete(taskId, body.copy(idempotencyKey = key))
        }
    when (delivery) {
        is Delivery.Sent -> shown(finishedNotice("toast_completed", title, delivery.value))
        Delivery.Queued -> shown(TaskNotice(tr("m_outbox_queued_task"), null))
    }
}

/**
 * What a completion or skip says ([key]), with its way back. An occurrence that was settled before says so instead, without a way back:
 * that would take back what somebody else did.
 */
internal fun finishedNotice(
    key: String,
    title: String,
    answer: TasksCompleteResponse,
): TaskNotice =
    if (answer.alreadySettled == true) {
        TaskNotice(tr("toast_already_settled", "title" to title), null)
    } else {
        TaskNotice(tr(key, "title" to title), UndoToken("completion", answer.completion.id, answer.completion.taskId, null))
    }

data class TaskGroup(
    val key: String,
    val title: String,
    val tone: String,
    val rows: List<TaskRow>,
)

data class TasksListState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val query: String = "",
    val status: String = "",
    /** [DUE_OVERDUE], [DUE_TODAY] or [DUE_THIS_WEEK]: the tasks behind a count of the dashboard; empty for all. */
    val due: String = "",
    val category: String = "",
    val mine: Boolean = false,
    val roomId: String = "",
    val assetId: String = "",
    val archived: Boolean = false,
    val view: String = VIEW_STATUS,
    val groups: List<TaskGroup> = emptyList(),
    val total: Int = 0,
    val shown: Int = 0,
    /** "3 tasks", with the due filter in front when one is set ("Overdue · 3 tasks"). */
    val summary: String = "",
    val rooms: List<ChoiceOption> = emptyList(),
    val assets: List<ChoiceOption> = emptyList(),
    val today: String = "",
    /** The task a quick action is running for. */
    val busyId: String? = null,
    val notice: TaskNotice? = null,
    val actionError: UiError? = null,
    /** "Offline. Stand: ..." while the list is the last answer kept on the device, else null. */
    val offlineText: String? = null,
) {
    /** How many of the filters in the filter panel are set. */
    val filterCount: Int
        get() = listOf(status, due, category, roomId, assetId).count { it.isNotEmpty() } + (if (mine) 1 else 0) + (if (archived) 1 else 0)

    val filtered: Boolean get() = filterCount > 0 || query.isNotBlank()
}

fun taskStatusOptions(): List<ChoiceOption> =
    listOf(ChoiceOption("", tr("tasks_filter_all"))) +
        TaskState.STATUS_VALUES.map {
            ChoiceOption(
                it,
                ch.orellbuehler.hauswart.feature.dashboard
                    .taskStatusLabel(it),
            )
        }

private fun dueLabel(due: String): String =
    when (due) {
        DUE_OVERDUE -> tr("dashboard_overdue")
        DUE_TODAY -> tr("dashboard_today")
        else -> tr("dashboard_this_week")
    }

fun taskDueOptions(): List<ChoiceOption> =
    listOf(ChoiceOption("", tr("tasks_filter_all"))) +
        listOf(DUE_OVERDUE, DUE_TODAY, DUE_THIS_WEEK).map { ChoiceOption(it, dueLabel(it)) }

fun taskCategoryFilterOptions(): List<ChoiceOption> = listOf(ChoiceOption("", tr("tasks_filter_all"))) + categoryOptions()

fun taskViewOptions(): List<ChoiceOption> = listOf(VIEW_STATUS, VIEW_DUE, VIEW_TITLE).map { ChoiceOption(it, tr("tasks_view_$it")) }

/** [due] is the due filter the list starts with: a count of the dashboard opens it with its own, everything else with none. */
class TasksListStore(
    private val app: HauswartApp,
    due: String = "",
) : Store<TasksListState>(TasksListState(due = due)) {
    private var all: List<Task> = emptyList()
    private var people: Map<String, String> = emptyMap()
    private var placesLoaded = false

    init {
        onChange(app, "tasks") { load() }
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect { if (all.isNotEmpty()) show() }
        }
        load()
    }

    fun refresh() {
        load()
    }

    fun search(query: String) {
        update { it.copy(query = query) }
        show()
    }

    fun setStatus(value: String) = filter { it.copy(status = value) }

    fun setDue(value: String) = filter { it.copy(due = value) }

    fun setCategory(value: String) = filter { it.copy(category = value) }

    fun setMine(value: Boolean) = filter { it.copy(mine = value) }

    fun setRoom(value: String) = filter { it.copy(roomId = value) }

    fun setAsset(value: String) = filter { it.copy(assetId = value) }

    fun setView(value: String) = filter { it.copy(view = value) }

    fun setArchived(value: Boolean) {
        update { it.copy(archived = value) }
        load()
    }

    fun resetFilters() {
        update { it.copy(query = "", status = "", due = "", category = "", mine = false, roomId = "", assetId = "") }
        if (current.archived) setArchived(false) else show()
    }

    private fun filter(transform: (TasksListState) -> TasksListState) {
        update(transform)
        show()
    }

    private fun load() {
        update { it.copy(loading = all.isEmpty() && it.total == 0, error = null) }
        launch({ e -> update { it.copy(loading = false, error = e) } }) {
            val household = app.household.get()
            people = household.members.associate { it.id to it.name }
            val includeArchived = current.archived
            val reads = app.reads()
            all =
                reads.read(if (includeArchived) TaskKeys.ARCHIVED else TaskKeys.LIST) {
                    fetchAllTasks(app, includeArchived)
                }
            if (!placesLoaded) {
                val rooms = reads.read(InventoryKeys.ROOMS) { fetchAllRooms(app) }
                val assets = reads.read(InventoryKeys.ASSETS) { fetchAllAssets(app) }
                placesLoaded = true
                update {
                    it.copy(
                        rooms = listOf(ChoiceOption("", tr("tasks_filter_all"))) + rooms.map { r -> ChoiceOption(r.id, r.name) },
                        assets = listOf(ChoiceOption("", tr("tasks_filter_all"))) + assets.map { a -> ChoiceOption(a.id, a.name) },
                    )
                }
            }
            update { it.copy(offlineText = reads.hint()) }
            update { it.copy(today = app.household.today()) }
            show()
            update { it.copy(loading = false) }
        }
    }

    private fun show() {
        val s = current
        val today = app.household.today()
        val me = app.session.user?.id
        val needle = s.query.trim().lowercase()
        val rows =
            all
                .filter { t ->
                    (s.status.isEmpty() || (t.state?.status ?: "unknown") == s.status) &&
                        (s.due.isEmpty() || t.state?.let { duePeriodOf(it, today) } == s.due) &&
                        (s.category.isEmpty() || t.category == s.category) &&
                        (!s.mine || (me != null && me in currentAssigneeIdsOf(t.state))) &&
                        (s.roomId.isEmpty() || t.roomId == s.roomId) &&
                        (s.assetId.isEmpty() || t.assetId == s.assetId) &&
                        (needle.isEmpty() || t.title.lowercase().contains(needle) || t.descriptionMd.lowercase().contains(needle))
                }.map {
                    taskRowOf(it, today, people, app.household.timezone).copy(
                        waitingText = taskWaitingText(app, it.id),
                        refusedText = taskRefusedText(app, it.id, withReason = false),
                    )
                }
        val groups =
            when (s.view) {
                VIEW_STATUS ->
                    STATUS_ORDER.mapNotNull { status ->
                        val members = rows.filter { it.status == status }
                        if (members.isEmpty()) {
                            null
                        } else {
                            TaskGroup(
                                status,
                                ch.orellbuehler.hauswart.feature.dashboard
                                    .taskStatusLabel(status),
                                taskTone(status),
                                members,
                            )
                        }
                    }
                VIEW_DUE -> listOf(TaskGroup("all", "", TONE_NORMAL, rows.sortedWith(compareBy({ it.sortDate }, { it.title.lowercase() }))))
                else -> listOf(TaskGroup("all", "", TONE_NORMAL, rows.sortedBy { it.title.lowercase() }))
            }.filter { it.rows.isNotEmpty() }
        val count = tr("tasks_count", "count" to rows.size)
        val summary = if (s.due.isEmpty()) count else dueLabel(s.due) + " · " + count
        update { it.copy(groups = groups, total = all.size, shown = rows.size, summary = summary, today = today) }
    }

    /** Completes the task without a dialog (not for a task that asks for an odometer reading). */
    fun complete(taskId: String) {
        val task = all.firstOrNull { it.id == taskId } ?: return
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
                task.title,
                task.state?.occurrenceKey,
            ) { notice -> update { it.copy(busyId = null, notice = notice) } }
        }
    }

    fun unsnooze(taskId: String) {
        val task = all.firstOrNull { it.id == taskId } ?: return
        if (current.busyId != null) return
        update { it.copy(busyId = taskId, actionError = null) }
        launch({ e -> update { it.copy(busyId = null, actionError = e) } }) {
            app.api.tasks.tasksSnooze(taskId, TasksSnoozeRequest(until = null))
            update {
                it.copy(
                    busyId = null,
                    notice = TaskNotice(tr("toast_unsnoozed", "title" to task.title), UndoToken("snooze", "", taskId, task.snoozedUntil)),
                )
            }
            app.changed("tasks")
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
}
