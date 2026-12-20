package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.AssetNote
import ch.orellbuehler.hauswart.api.generated.AssetNotesCreateRequest
import ch.orellbuehler.hauswart.api.generated.AssetServiceLogCreateRequest
import ch.orellbuehler.hauswart.api.generated.AssetsCreateRequest
import ch.orellbuehler.hauswart.api.generated.Room
import ch.orellbuehler.hauswart.api.generated.RoomsCreateRequest
import ch.orellbuehler.hauswart.api.generated.ServiceLogEntry
import ch.orellbuehler.hauswart.feature.outbox.requestOf
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.sendOrQueue

/*
 * The actions of the inventory that are kept on the device without a server and sent when it answers again: a service entry
 * (`POST /assets/{id}/service-log`), a note (`POST /assets/{id}/notes`) and a new device, plant or room. The first two name
 * their asset as `assets/<id>`, a create the list as `assets/new/<kind>` or `rooms/new`, which that list shows as rows of
 * their own. Edits, deletes, links and everything of a vehicle stay online-only.
 *
 * Dates: a service entry carries the date the form holds (the form starts with the day of the household, the request has no
 * other); a note has none, the server stamps it when it receives it.
 */

internal const val ROOMS_NEW = "rooms/new"

internal fun newAssetTarget(kind: String) = "assets/new/${if (kind == "plant") "plant" else "device"}"

internal suspend fun serviceEntryDelivery(
    app: HauswartApp,
    assetId: String,
    body: AssetServiceLogCreateRequest,
): Delivery<ServiceLogEntry> {
    val request =
        requestOf(
            "/api/v1/assets/${ApiHttp.segment(assetId)}/service-log",
            AssetServiceLogCreateRequest.serializer(),
            body,
            listOf("assets"),
            OutboxLabel("m_outbox_label_service", mapOf("title" to body.title, "name" to assetNameOf(app, assetId))),
            "assets/$assetId",
        )
    return sendOrQueue(app, request, ServiceLogEntry.serializer()) { app.api.serviceLog.assetServiceLogCreate(assetId, body) }
}

internal suspend fun assetNoteDelivery(
    app: HauswartApp,
    assetId: String,
    body: AssetNotesCreateRequest,
): Delivery<AssetNote> {
    val request =
        requestOf(
            "/api/v1/assets/${ApiHttp.segment(assetId)}/notes",
            AssetNotesCreateRequest.serializer(),
            body,
            listOf("assets"),
            OutboxLabel("m_outbox_label_note", mapOf("name" to assetNameOf(app, assetId))),
            "assets/$assetId",
        )
    return sendOrQueue(app, request, AssetNote.serializer()) { app.api.assetNotes.assetNotesCreate(assetId, body) }
}

/** A new device or plant (not a vehicle, not one with a watering plan: that needs the id of the new asset for a second request). */
internal suspend fun newAssetDelivery(
    app: HauswartApp,
    body: AssetsCreateRequest,
    key: String? = null,
): Delivery<Asset> {
    val plant = body.kind == "plant"
    val request =
        requestOf(
            "/api/v1/assets",
            AssetsCreateRequest.serializer(),
            body,
            listOf("assets"),
            OutboxLabel(if (plant) "m_outbox_label_plant_new" else "m_outbox_label_device_new", mapOf("name" to body.name)),
            newAssetTarget(body.kind.orEmpty()),
            key,
        )
    return sendOrQueue(app, request, Asset.serializer()) { app.api.assets.assetsCreate(body) }
}

/**
 * The create of an asset that is followed by a second request (a plant's watering plan, a vehicle): sent directly, under [key], and
 * never kept for later. If the request was carried out and only its answer got lost, the same key on the later queued create of the
 * plant alone ([newAssetDelivery]) makes the server answer with the plant it already made.
 */
internal suspend fun createAssetNow(
    app: HauswartApp,
    body: AssetsCreateRequest,
    key: String,
): Asset =
    app.http.json(
        "POST",
        "/api/v1/assets",
        emptyList(),
        AssetsCreateRequest.serializer(),
        body,
        Asset.serializer(),
        listOf(ApiHttp.IDEMPOTENCY_KEY to key),
    )

internal suspend fun newRoomDelivery(
    app: HauswartApp,
    body: RoomsCreateRequest,
): Delivery<Room> {
    val request =
        requestOf(
            "/api/v1/rooms",
            RoomsCreateRequest.serializer(),
            body,
            listOf("rooms"),
            OutboxLabel("m_outbox_label_room_new", mapOf("name" to body.name)),
            ROOMS_NEW,
        )
    return sendOrQueue(app, request, Room.serializer()) { app.api.rooms.roomsCreate(body) }
}

/** The name of an asset for a label: see [ch.orellbuehler.hauswart.feature.vehicles.assetNameOf]. */
internal suspend fun assetNameOf(
    app: HauswartApp,
    id: String,
): String =
    ch.orellbuehler.hauswart.feature.vehicles
        .assetNameOf(app, id)
