package ch.orellbuehler.hauswart.feature.tasks

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Task
import ch.orellbuehler.hauswart.api.generated.TasksSnoozeRequest
import ch.orellbuehler.hauswart.feature.outbox.refusedTextFor
import ch.orellbuehler.hauswart.feature.outbox.waitingTextFor
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.OutboxRequest
import ch.orellbuehler.hauswart.offline.STATUS_PENDING
import ch.orellbuehler.hauswart.offline.sendOrQueue
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonObject

/** What the outbox items of a task name as their target. */
internal fun taskTarget(taskId: String): String = "tasks/$taskId"

/**
 * "Wartet auf den Versand" while a completion, skip or snooze of the task waits in the outbox or is on its way; null otherwise.
 * An item the server refused does not wait (see [taskRefusedText]): the actions are offered again.
 */
internal fun taskWaitingText(
    app: HauswartApp,
    taskId: String,
): String? = waitingTextFor(app, taskTarget(taskId))

/**
 * "Konnte nicht gesendet werden" (with the reason when [withReason]) while no action of the task waits but one was refused by the
 * server and is still in the outbox; null otherwise. The person finds it under "Noch nicht gesendet".
 */
internal fun taskRefusedText(
    app: HauswartApp,
    taskId: String,
    withReason: Boolean,
): String? = refusedTextFor(app, taskTarget(taskId), withReason)

/** Whether a completion of the task waits in the outbox or is on its way (see [taskWaitingText]). */
internal fun completionWaits(
    app: HauswartApp,
    taskId: String,
): Boolean =
    app.outbox.state.value.items.any {
        it.target == taskTarget(taskId) && it.status == STATUS_PENDING && it.path?.endsWith("/complete") == true
    }

/** Postpones the task until [until], a day after today, for everybody; kept on the device when the server cannot be reached. */
internal suspend fun snoozeTask(
    app: HauswartApp,
    taskId: String,
    title: String,
    until: String,
): Delivery<Task> {
    val body = TasksSnoozeRequest(until = until)
    val request =
        taskRequest(taskId, "snooze", title, TasksSnoozeRequest.serializer(), body, listOf("tasks"), newIdempotencyKey(), false)
    return sendOrQueue(app, request, Task.serializer()) { app.api.tasks.tasksSnooze(taskId, body) }
}

/** The occurrence a client sends with a completion or skip: the one it showed, never the "none" placeholders of a task without one. */
internal fun occurrenceToSend(key: String?): String? = key?.takeIf { it.isNotEmpty() && it != "none" && it != "s:none" }

/**
 * `POST /tasks/{id}/<action>` (`complete`, `skip`, `snooze`) as a request the outbox can keep. Complete and skip carry their key in the
 * body field `idempotencyKey` ([keyInBody]) and, when the outbox sends them more than five minutes after they were entered, the
 * time they were entered as `completedAt` (`stampField`), so that an action of Monday is recorded for Monday; [body] is built
 * without both and names the occurrence it was entered for (`occurrenceKey`).
 */
internal fun <B> taskRequest(
    taskId: String,
    action: String,
    title: String,
    serializer: KSerializer<B>,
    body: B,
    topics: List<String>,
    key: String,
    keyInBody: Boolean,
): OutboxRequest =
    OutboxRequest(
        path = "/api/v1/tasks/${ApiHttp.segment(taskId)}/$action",
        body = ApiHttp.JSON.encodeToJsonElement(serializer, body) as JsonObject,
        topics = topics,
        label = OutboxLabel("m_outbox_label_task_$action", mapOf("title" to title)),
        key = key,
        keyInBody = keyInBody,
        target = taskTarget(taskId),
        stampField = if (keyInBody) "completedAt" else null,
    )
