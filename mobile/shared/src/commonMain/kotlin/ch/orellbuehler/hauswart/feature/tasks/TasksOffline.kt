package ch.orellbuehler.hauswart.feature.tasks

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CompletionsListResponse
import ch.orellbuehler.hauswart.api.generated.Task
import ch.orellbuehler.hauswart.api.generated.TaskDetail
import ch.orellbuehler.hauswart.api.generated.TaskPart
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.inventory.assetNotesKey
import ch.orellbuehler.hauswart.feature.inventory.fetchOpenNotes
import ch.orellbuehler.hauswart.feature.vehicles.VehicleKeys
import ch.orellbuehler.hauswart.feature.vehicles.vehicleKey
import ch.orellbuehler.hauswart.offline.Detail
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineCache
import ch.orellbuehler.hauswart.offline.Replica
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the screens of tasks keep for reading without a connection (see `OfflineReads` and `offline/Replica.kt`): the keys of
 * the answers, the calls that fetch them and the sources that keep them current.
 *
 * - `tasks.list` and `tasks.list.archived`: every task (the second with the archived ones), whole.
 * - `tasks.detail.<id>`, `tasks.completions.<id>` (the first page of the history), `tasks.parts.<id>`: what the detail screen reads.
 *   The detail also serves the dialog of complete, skip and snooze.
 * - `vehicles.detail.<id>` and `assetnotes.<id>.open`, `contacts.all`: what the dialog reads of other areas (their keys are defined
 *   by those areas, [TASK_ACTIONS_SOURCE] keeps the first two current, the contacts have a source of their own).
 *
 * The serializers are made in [TaskKeys] and only named below it: a group that read a top-level value of its file would be a cycle with
 * the sources of the file, which read the group.
 */
internal object TaskKeys : KeyGroup() {
    val LIST = key("tasks.list", ListSerializer(Task.serializer()))
    val ARCHIVED = key("tasks.list.archived", ListSerializer(Task.serializer()))
    val DETAIL = family("tasks.detail.", TaskDetail.serializer())
    val HISTORY = family("tasks.completions.", CompletionsListResponse.serializer())
    val PARTS = family("tasks.parts.", ListSerializer(TaskPart.serializer()))
}

internal val TASKS_SERIALIZER = TaskKeys.LIST.serializer
internal val TASK_PARTS_SERIALIZER = TaskKeys.PARTS.serializer

internal fun taskKey(taskId: String) = TaskKeys.DETAIL.of(taskId)

internal fun taskHistoryKey(taskId: String) = TaskKeys.HISTORY.of(taskId)

internal fun taskPartsKey(taskId: String) = TaskKeys.PARTS.of(taskId)

/** How many completions the first page of a task's history holds (the server's `RECENT_COMPLETIONS_IN_DETAIL` is the same number, since the endpoint exists). */
internal const val HISTORY_PAGE = 20L

/** Every task; with [includeArchived] the archived ones too. */
internal suspend fun fetchAllTasks(
    app: HauswartApp,
    includeArchived: Boolean,
): List<Task> =
    fetchAll { cursor ->
        val page = app.api.tasks.tasksList(cursor = cursor, limit = 200, includeArchived = if (includeArchived) true else null)
        page.items to page.nextCursor
    }

/** The first page of the history of a task. */
internal suspend fun fetchTaskHistory(
    app: HauswartApp,
    taskId: String,
): CompletionsListResponse = app.api.tasks.completionsList(taskId = taskId, limit = HISTORY_PAGE)

/** The spare parts linked to a task. */
internal suspend fun fetchTaskParts(
    app: HauswartApp,
    taskId: String,
): List<TaskPart> =
    fetchAll { cursor ->
        val page = app.api.parts.taskPartsList(taskId, cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/**
 * What a task looked like in the list when its details were fetched: the row without `evaluatedAt` (the evaluator sets it every
 * five minutes whether or not the verdict changed, and no screen shows it). A detail is fetched again when this differs: the task
 * was edited, its state (due date, status, occurrence), its counts or its assignment changed.
 */
internal fun taskStamp(task: Task): String =
    OfflineCache.hashOf(ApiHttp.JSON.encodeToString(Task.serializer(), task.copy(state = task.state?.copy(evaluatedAt = ""))))

/** What is more likely to be opened comes first when the budget does not last: overdue, due, open, the rest, snoozed, archived. */
internal fun taskRank(task: Task): Int =
    if (task.archivedAt != null) {
        ARCHIVED_RANK
    } else {
        when (task.state?.status) {
            "overdue" -> 0
            "due" -> 1
            "open" -> 2
            "ok" -> 3
            "snoozed" -> 5
            else -> 4
        }
    }

private const val ARCHIVED_RANK = 9

/**
 * The tasks: both lists (one request: the list without the archived ones is the other without them) and, per task, its detail and
 * its spare parts (two requests; the first page of the history is the detail's `recentCompletions` when those are fewer than a
 * page, and one more request when they fill it). **The detail rule:**
 *
 * - a task's details are fetched when it has none, when its row changed ([taskStamp]: every write of a task changes its row, so
 *   the person's own writes are seen at once);
 * - for a task that is not archived and has preparations (their state follows the date, the only part of a detail that does),
 *   once on every new day;
 * - plus the [Replica.DETAIL_QUOTA] details of tasks that are not archived that were fetched longest ago, on every full run of this
 *   source (the tokens of `tasks` move with the date, so at least once a day; the pass of an own write adds none). That bounds the age of what the row cannot show: the
 *   steps' text when their count stays (the server does not touch the task's row for them) and the stock of a linked part (it is a
 *   change of the `parts` topic): at most (tasks / quota) runs. "Jetzt abgleichen" fetches everything.
 *
 * Archived tasks are fetched when missing or changed only. See "The copy on the device" in `mobile/CLAUDE.md`.
 */
internal val TASKS_SOURCE =
    ReplicaSource(
        name = "tasks",
        topics = setOf("tasks"),
        keys = keysOf(TaskKeys.LIST, TaskKeys.ARCHIVED, TaskKeys.DETAIL, TaskKeys.HISTORY, TaskKeys.PARTS),
    ) {
        val all = fetchAllTasks(app, includeArchived = true)
        keep(TaskKeys.ARCHIVED, all)
        keep(TaskKeys.LIST, all.filter { it.archivedAt == null })
        details("tasks", all.map { Detail(it.id, taskStamp(it), taskRank(it), rolling = it.archivedAt == null) }, rollingQuota()) { id ->
            val detail = app.api.tasks.tasksGet(id)
            keep(taskKey(id), detail)
            keep(taskHistoryKey(id), historyOf(app, id, detail))
            keep(taskPartsKey(id), fetchTaskParts(app, id))
            if (detail.archivedAt == null && detail.preparations.isNotEmpty()) dayDependent()
        }
    }

/**
 * The first page of a task's history. The detail carries the newest [HISTORY_PAGE] completions of the task with the same filter
 * (not revoked), order (newest first) and shape as `GET /completions?taskId=`, so when it holds fewer there are no more and the
 * page is the detail's list with no cursor; a full list may have more behind it and the page is asked for.
 */
internal suspend fun historyOf(
    app: HauswartApp,
    taskId: String,
    detail: TaskDetail,
): CompletionsListResponse =
    if (detail.recentCompletions.size < HISTORY_PAGE) {
        CompletionsListResponse(items = detail.recentCompletions, nextCursor = null)
    } else {
        fetchTaskHistory(app, taskId)
    }

/**
 * What the dialog of a task reads of other areas: the vehicle of a task that counts an odometer (fetched again whenever the
 * `vehicles` token moves), and the open notes of the device of a task that has some (fetched again when the number of open notes
 * of the task, or the `assets` token, changes). Both are short lists. Runs after [TASKS_SOURCE] and reads the list it kept.
 */
internal val TASK_ACTIONS_SOURCE =
    ReplicaSource(
        name = "task-actions",
        topics = setOf("tasks", "assets", "vehicles"),
        keys = keysOf(VehicleKeys.DETAIL, InventoryKeys.OPEN_NOTES),
    ) {
        val tasks = kept(TaskKeys.LIST).orEmpty()
        val vehicles = tasks.mapNotNull { odometerAssetOf(it.trigger) }.distinct()
        val vehicleStamp = stampOf("vehicles")
        details("task-vehicles", vehicles.map { Detail(it, vehicleStamp) }) { id ->
            keep(vehicleKey(id), app.api.vehicles.vehiclesGet(id))
        }
        val notes =
            tasks
                .filter { it.assetId != null && it.openNoteCount > 0 }
                .distinctBy { it.assetId }
                .map { Detail(requireNotNull(it.assetId), stampOf("assets") + "|" + it.openNoteCount) }
        details("task-notes", notes) { id ->
            keep(assetNotesKey(id), fetchOpenNotes(app, id))
        }
    }
