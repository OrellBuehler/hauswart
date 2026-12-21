package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.Settlement
import ch.orellbuehler.hauswart.api.generated.SettlementsCreateRequest
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.OutboxRequest
import ch.orellbuehler.hauswart.offline.sendOrQueue
import kotlinx.serialization.json.JsonObject

/*
 * The actions of the costs that are kept on the device without a server and sent when it answers again, besides the entry itself
 * (see `Outbox.submitCost`): a payment between two people (`POST /settlements`, one request; the server's `idempotencyKey` field is
 * the key of the item, so a repeat does its work once). It names the screen as `settlements/new`, which the balances show as a row
 * of its own; the balances do not count it until it is sent. The date is the one of the form (it is never left to the server).
 * Editing and deleting a payment, books, tags, budgets, recurring costs, moving entries and imports stay online-only.
 */

internal const val PAYMENTS_NEW = "settlements/new"

/** `POST /settlements`: sent, or kept on the device. [amount] and [name] only make the line of the waiting list. */
internal suspend fun newPaymentDelivery(
    app: HauswartApp,
    body: SettlementsCreateRequest,
    key: String,
    amount: String,
    name: String,
): Delivery<Settlement> {
    val request =
        OutboxRequest(
            path = "/api/v1/settlements",
            body = ApiHttp.JSON.encodeToJsonElement(SettlementsCreateRequest.serializer(), body) as JsonObject,
            topics = listOf("costs"),
            label = OutboxLabel("m_outbox_label_payment", mapOf("amount" to amount, "name" to name)),
            key = key,
            keyInBody = true,
            target = PAYMENTS_NEW,
            invalidates = costsOf(body.bookId),
        )
    return sendOrQueue(app, request, Settlement.serializer()) { app.api.costs.settlementsCreate(body) }
}

/** What the copy of the ledgers fetches again after something was written to [bookId]: that book and the union (every book when it is not known). */
internal fun costsOf(bookId: String?): String = "costs/${bookId.takeUnless { it.isNullOrEmpty() } ?: "all"}"

/** What a waiting review of the entry [id] names: the detail screen of the entry shows that it waits. */
internal fun reviewTarget(id: String) = "costs/review/$id"

/**
 * `POST /costs/{id}/review`: sent, or kept on the device. The server clears the flag and stamps the time it arrives; sending it twice
 * changes nothing ("a retry is harmless"), so a blind repeat is safe.
 */
internal suspend fun reviewDelivery(
    app: HauswartApp,
    id: String,
    title: String,
    bookId: String,
): Delivery<CostEntry> {
    val request =
        OutboxRequest(
            path = "/api/v1/costs/${ApiHttp.segment(id)}/review",
            body = JsonObject(emptyMap()),
            topics = listOf("costs"),
            label = OutboxLabel("m_outbox_label_cost_review", mapOf("title" to title)),
            target = reviewTarget(id),
            invalidates = costsOf(bookId),
        )
    return sendOrQueue(app, request, CostEntry.serializer()) { app.api.costs.costsReview(id) }
}
