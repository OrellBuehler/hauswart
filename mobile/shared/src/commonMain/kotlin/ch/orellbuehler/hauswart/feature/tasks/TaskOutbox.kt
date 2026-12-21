package ch.orellbuehler.hauswart.feature.tasks

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.feature.outbox.pendingFor
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.OutboxRequest
import ch.orellbuehler.hauswart.offline.STATUS_PENDING
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.offline.rejectionTextOf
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
): String? = if (app.pendingFor(taskTarget(taskId)).any { it.status == STATUS_PENDING }) tr("m_outbox_waiting") else null

/**
 * "Konnte nicht gesendet werden" (with the reason when [withReason]) while no action of the task waits but one was refused by the
 * server and is still in the outbox; null otherwise. The person finds it under "Noch nicht gesendet".
 */
internal fun taskRefusedText(
    app: HauswartApp,
    taskId: String,
    withReason: Boolean,
): String? {
    val items = app.pendingFor(taskTarget(taskId))
    if (items.any { it.status == STATUS_PENDING }) return null
    val refused = items.firstOrNull { it.status == STATUS_REJECTED } ?: return null
    return if (withReason) tr("m_outbox_task_refused_reason", "message" to rejectionTextOf(refused)) else tr("m_outbox_task_refused")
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
