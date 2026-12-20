package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.AssetNote
import ch.orellbuehler.hauswart.api.generated.Room
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the screens of rooms, devices and the other areas that name them keep for reading without a connection (see `OfflineReads` and
 * `offline/Replica.kt`): the keys of the answers, the calls that fetch them whole and the sources that keep them current. Only what
 * screens of the areas already converted read is here; the inventory screens themselves are not converted yet.
 */
internal object InventoryKeys : KeyGroup() {
    val ROOMS = key("rooms.all", ListSerializer(Room.serializer()))
    val ASSETS = key("assets.all", ListSerializer(Asset.serializer()))
    val OPEN_NOTES = family("assetnotes.", ListSerializer(AssetNote.serializer()))
}

internal val ROOMS_SERIALIZER = InventoryKeys.ROOMS.serializer
internal val ASSETS_SERIALIZER = InventoryKeys.ASSETS.serializer
internal val OPEN_NOTES_SERIALIZER = InventoryKeys.OPEN_NOTES.serializer

/** The open notes of one device or plant (a task's completion offers them to be resolved). */
internal fun assetNotesKey(assetId: String) = InventoryKeys.OPEN_NOTES.of(assetId, "open")

/** Every room. */
internal suspend fun fetchAllRooms(app: HauswartApp): List<Room> =
    fetchAll { cursor ->
        val page = app.api.rooms.roomsList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/** Every device, plant and vehicle an entry can be tied to. */
internal suspend fun fetchAllAssets(app: HauswartApp): List<Asset> =
    fetchAll { cursor ->
        val page = app.api.assets.assetsList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/** The notes of a device that are still open. */
internal suspend fun fetchOpenNotes(
    app: HauswartApp,
    assetId: String,
): List<AssetNote> =
    fetchAll { cursor ->
        val page = app.api.assetNotes.assetNotesList(assetId, cursor = cursor, limit = 200, status = "open")
        page.items to page.nextCursor
    }

internal val ROOMS_SOURCE =
    ReplicaSource("rooms", setOf("rooms"), keysOf(InventoryKeys.ROOMS)) {
        keep(InventoryKeys.ROOMS, fetchAllRooms(app))
    }

internal val ASSETS_SOURCE =
    ReplicaSource("assets", setOf("assets"), keysOf(InventoryKeys.ASSETS)) {
        keep(InventoryKeys.ASSETS, fetchAllAssets(app))
    }
