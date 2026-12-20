package ch.orellbuehler.hauswart.feature.parts

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Part
import ch.orellbuehler.hauswart.api.generated.PartsCreateRequest
import ch.orellbuehler.hauswart.api.generated.PartsOrderedRequest
import ch.orellbuehler.hauswart.api.generated.PartsStockRequest
import ch.orellbuehler.hauswart.feature.outbox.hintsFor
import ch.orellbuehler.hauswart.feature.outbox.requestOf
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.sendOrQueue

/*
 * The actions of spare parts that are kept on the device without a server and sent when it answers again: a stock change
 * (`POST /parts/{id}/stock`), "ordered" (`POST /parts/{id}/ordered`, with a quantity) and a new part (`POST /parts`). An action
 * of a part names it as `parts/<id>`, a new part the list as `parts/new`. Only "ordered" is not offered a second time while it
 * waits: a second stock change is a second booking.
 *
 * The server stamps a stock movement and an order mark with the time it receives them (`PartMovement.at`, `orderedAt`): the
 * request has no date to pin, so a change entered offline is recorded as of when it is sent.
 */

internal const val PARTS_NEW = "parts/new"

internal const val ORDERED_LABEL = "m_outbox_label_ordered"

internal fun partTarget(partId: String) = "parts/$partId"

internal fun withHints(
    app: HauswartApp,
    row: PartRow,
): PartRow {
    val (waiting, refused) = hintsFor(app, partTarget(row.id))
    return row.copy(waitingText = waiting, refusedText = refused)
}

/** `POST /parts/{id}/ordered` (qty greater than zero): sent, or kept on the device. */
internal suspend fun orderedDelivery(
    app: HauswartApp,
    partId: String,
    name: String,
    qty: Long,
): Delivery<Part> {
    val body = PartsOrderedRequest(qty = qty)
    val request =
        requestOf(
            "/api/v1/parts/${ApiHttp.segment(partId)}/ordered",
            PartsOrderedRequest.serializer(),
            body,
            listOf("parts"),
            OutboxLabel(ORDERED_LABEL, mapOf("name" to name)),
            partTarget(partId),
        )
    return sendOrQueue(app, request, Part.serializer()) { app.api.parts.partsOrdered(partId, body) }
}

/** `POST /parts/{id}/stock`: sent, or kept on the device. [topics] are told when it got through. */
internal suspend fun stockDelivery(
    app: HauswartApp,
    partId: String,
    name: String,
    body: PartsStockRequest,
    topics: List<String>,
): Delivery<Part> {
    val request =
        requestOf(
            "/api/v1/parts/${ApiHttp.segment(partId)}/stock",
            PartsStockRequest.serializer(),
            body,
            topics,
            OutboxLabel("m_outbox_label_stock", mapOf("name" to name, "delta" to signed(body.delta))),
            partTarget(partId),
        )
    return sendOrQueue(app, request, Part.serializer()) { app.api.parts.partsStock(partId, body) }
}

/** `POST /parts` for a new part: sent, or kept on the device, to show above the list as a row of its own. */
internal suspend fun newPartDelivery(
    app: HauswartApp,
    body: PartsCreateRequest,
): Delivery<Part> {
    val request =
        requestOf(
            "/api/v1/parts",
            PartsCreateRequest.serializer(),
            body,
            listOf("parts"),
            OutboxLabel("m_outbox_label_part_new", mapOf("name" to body.name)),
            PARTS_NEW,
        )
    return sendOrQueue(app, request, Part.serializer()) { app.api.parts.partsCreate(body) }
}

private fun signed(delta: Long): String = if (delta > 0) "+$delta" else delta.toString()
