package ch.orellbuehler.hauswart.feature.outbox

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Change
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.OutboxRequest
import ch.orellbuehler.hauswart.offline.STATUS_PENDING
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.offline.rejectionTextOf
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonObject

/*
 * What a screen says about the actions that wait in the outbox for the thing it shows. An action names its thing as its target
 * (`<kind>/<id>`: `tasks/<id>`, `assets/<id>`, `tire-sets/<id>`, `parts/<id>`); a create has no id yet and names the list it
 * belongs to (`assets/new/device`, `assets/new/plant`, `parts/new`, `rooms/new`), which that list shows as rows of its own.
 */

/**
 * "Wartet auf den Versand" while an action of [target] waits in the outbox or is on its way, "2 Änderungen warten auf den Versand" when
 * several do; null otherwise. A refused one does not wait.
 */
internal fun waitingTextFor(
    app: HauswartApp,
    target: String,
): String? {
    val waiting = app.pendingFor(target).count { it.status == STATUS_PENDING }
    return when {
        waiting == 0 -> null
        waiting == 1 -> tr("m_outbox_waiting")
        else -> tr("m_outbox_waiting_count", "count" to waiting)
    }
}

/**
 * "Konnte nicht gesendet werden" (with the reason when [withReason]) while an action of [target] was refused by the server and is still
 * in the outbox, "2 Änderungen konnten nicht gesendet werden" when several were; null otherwise. It is shown next to the waiting text,
 * not instead of it: both are true. The person finds the refused ones under "Noch nicht gesendet".
 */
internal fun refusedTextFor(
    app: HauswartApp,
    target: String,
    withReason: Boolean,
): String? {
    val refused = app.pendingFor(target).filter { it.status == STATUS_REJECTED }
    return when {
        refused.isEmpty() -> null
        refused.size > 1 -> tr("m_outbox_refused_count", "count" to refused.size)
        withReason -> tr("m_outbox_task_refused_reason", "message" to rejectionTextOf(refused.first()))
        else -> tr("m_outbox_task_refused")
    }
}

/** An action of [target] that is the one named by [labelKey] waits: what must not be offered a second time (an "ordered" mark). */
internal fun hasPendingLabeled(
    app: HauswartApp,
    target: String,
    labelKey: String,
): Boolean = app.pendingFor(target).any { it.status == STATUS_PENDING && it.label?.key == labelKey }

/** The waiting and refused hint of one thing, for the state of its screen. */
internal fun hintsFor(
    app: HauswartApp,
    target: String,
): Pair<String?, String?> = waitingTextFor(app, target) to refusedTextFor(app, target, withReason = true)

/**
 * The creates that wait for a list ([target] is the list's `.../new` name): their rows and whether "send now" is offered. A create that
 * got through (its photos are still on their way) is no row: the thing it made is in the list, and says what waits on its own row
 * (`defects/<id>`, see [pendingFor]).
 */
data class PendingGroup(
    val rows: List<PendingRowView> = emptyList(),
    val canSendNow: Boolean = false,
)

internal fun pendingGroupOf(
    app: HauswartApp,
    vararg targets: String,
): PendingGroup {
    val outbox = app.outbox.state.value
    val mine = outbox.items.filter { it.target in targets && it.id !in outbox.handed && !it.madeSomething() }
    return PendingGroup(
        rows = mine.map { pendingRowOf(app, it, outbox) },
        canSendNow = mine.any { it.status == STATUS_PENDING } && outbox.sending.isEmpty(),
    )
}

/** Sends a refused item again; false when the device could not keep the change. */
internal suspend fun HauswartApp.retryPending(id: String): Boolean =
    when (outbox.retry(id)) {
        Change.Done -> {
            outbox.sendNow()
            true
        }
        Change.WriteFailed -> false
        Change.Gone -> true
    }

/** Throws an item away; false when the device could not keep the change. */
internal suspend fun HauswartApp.discardPending(id: String): Boolean = outbox.discard(id) != Change.WriteFailed

/**
 * A create or quick action as a request the outbox keeps: the same body the store sent before, [target] to say what waits, [label]
 * for the list of what waits. It carries its key in the `Idempotency-Key` header only, so the body is the one the screen made and
 * is never changed at send time: whatever date the action is for is written into [body] when it is entered.
 */
internal fun <B> requestOf(
    path: String,
    serializer: KSerializer<B>,
    body: B,
    topics: List<String>,
    label: OutboxLabel,
    target: String,
    key: String? = null,
): OutboxRequest = requestOf(path, ApiHttp.JSON.encodeToJsonElement(serializer, body) as JsonObject, topics, label, target, key)

internal fun requestOf(
    path: String,
    body: JsonObject,
    topics: List<String>,
    label: OutboxLabel,
    target: String,
    key: String? = null,
    invalidates: String? = null,
): OutboxRequest =
    if (key == null) {
        OutboxRequest(path = path, body = body, topics = topics, label = label, target = target, invalidates = invalidates)
    } else {
        OutboxRequest(path = path, body = body, topics = topics, label = label, target = target, key = key, invalidates = invalidates)
    }
