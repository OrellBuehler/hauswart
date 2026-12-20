package ch.orellbuehler.hauswart.feature.defects

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Defect
import ch.orellbuehler.hauswart.api.generated.DefectDetail
import ch.orellbuehler.hauswart.api.generated.DefectEvent
import ch.orellbuehler.hauswart.api.generated.DefectsAddEventRequest
import ch.orellbuehler.hauswart.api.generated.DefectsStatusRequest
import ch.orellbuehler.hauswart.feature.outbox.hintsFor
import ch.orellbuehler.hauswart.feature.outbox.requestOf
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.OutboxRequest
import ch.orellbuehler.hauswart.offline.OutboxUpload
import ch.orellbuehler.hauswart.offline.sendOrQueue
import kotlinx.serialization.json.JsonObject

/*
 * The actions of defects that are kept on the device without a server and sent when it answers again: a new defect
 * (`POST /defects`, with its photos), a status change (`POST /defects/{id}/status`) and a correspondence entry
 * (`POST /defects/{id}/events`). Changing an existing thing stays online-only: the resolution text of "fixed" is a `PATCH` and is
 * never queued (see `DefectStatusStore`). An action of a defect names it as
 * `defects/<id>`, a new defect the list as `defects/new`. Comments and files of a defect have targets of their own (see
 * `commentsTarget` and `attachmentsTarget`), so that they do not hide the status buttons.
 *
 * Dates: what the person typed is sent as it is (`discoveredOn` of a new defect, `reportedOn` and `fixedOn` of a status change; the form
 * always fills them, nothing is left to the server's today). What the server stamps itself is the time of the history entries (every
 * status change and correspondence entry has `at`) and of the defect (`createdAt`): they say when it was sent, not when it was entered.
 *
 * A status change is a request, not a state: the server checks it against the status the defect has when the request arrives. When
 * someone else moved the defect in between, a change that is still allowed is applied (the history then shows both), one that no
 * longer is (the same status, or a step the machine does not know) is refused with its reason, and that shows on the defect.
 */

internal const val DEFECTS_NEW = "defects/new"

internal const val DEFECT_STATUS_LABEL = "m_outbox_label_defect_status"

internal fun defectTarget(id: String) = "defects/$id"

internal fun withHints(
    app: HauswartApp,
    row: DefectRow,
): DefectRow {
    val (waiting, refused) = hintsFor(app, defectTarget(row.id))
    return row.copy(waitingText = waiting, refusedText = refused)
}

/** The title of a defect as far as the device's copy knows it, for the labels of what waits. */
internal suspend fun defectTitleOf(
    app: HauswartApp,
    id: String,
): String {
    val detail = app.offline.load(DefectKeys.DETAIL.of(id).name, DefectKeys.DETAIL.serializer)?.value
    if (detail != null) return detail.title
    return app.offline
        .load(DefectKeys.LIST.name, DefectKeys.LIST.serializer)
        ?.value
        ?.firstOrNull { it.id == id }
        ?.title
        .orEmpty()
}

/** `POST /defects/{id}/status`: sent, or kept on the device. */
internal suspend fun statusDelivery(
    app: HauswartApp,
    id: String,
    title: String,
    body: DefectsStatusRequest,
): Delivery<DefectDetail> {
    val request =
        requestOf(
            "/api/v1/defects/${ApiHttp.segment(id)}/status",
            DefectsStatusRequest.serializer(),
            body,
            listOf("defects", "tasks"),
            OutboxLabel(DEFECT_STATUS_LABEL, mapOf("title" to title, "status" to defectStatusLabel(body.status))),
            defectTarget(id),
        )
    return sendOrQueue(app, request, DefectDetail.serializer()) { app.api.defects.defectsStatus(id, body) }
}

/** `POST /defects/{id}/events`: sent, or kept on the device. */
internal suspend fun eventDelivery(
    app: HauswartApp,
    id: String,
    title: String,
    body: DefectsAddEventRequest,
): Delivery<DefectEvent> {
    val request =
        requestOf(
            "/api/v1/defects/${ApiHttp.segment(id)}/events",
            DefectsAddEventRequest.serializer(),
            body,
            listOf("defects"),
            OutboxLabel("m_outbox_label_defect_event", mapOf("title" to title)),
            defectTarget(id),
        )
    return sendOrQueue(app, request, DefectEvent.serializer()) { app.api.defects.defectsAddEvent(id, body) }
}

/** The request of a new defect: [body] as the form built it (see `createDefectRaw`), the photos are sent to the defect once it exists. */
internal fun newDefectRequest(
    body: JsonObject,
    title: String,
    uploads: List<OutboxUpload>,
    key: String,
): OutboxRequest =
    requestOf(
        "/api/v1/defects",
        body,
        listOf("defects", "tasks"),
        OutboxLabel("m_outbox_label_defect_new", mapOf("title" to title)),
        DEFECTS_NEW,
        key,
    ).let {
        OutboxRequest(
            path = it.path,
            body = it.body,
            topics = it.topics,
            label = it.label,
            key = it.key,
            target = it.target,
            uploads = uploads,
        )
    }

/** `POST /defects` without photos: sent, or kept on the device, to show above the list as a row of its own. */
internal suspend fun newDefectDelivery(
    app: HauswartApp,
    body: JsonObject,
    title: String,
    key: String,
): Delivery<Defect> = sendOrQueue(app, newDefectRequest(body, title, emptyList(), key), Defect.serializer()) { createDefectRaw(app, body) }
