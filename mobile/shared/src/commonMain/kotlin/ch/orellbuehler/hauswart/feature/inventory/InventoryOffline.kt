package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.AssetContact
import ch.orellbuehler.hauswart.api.generated.AssetNote
import ch.orellbuehler.hauswart.api.generated.AssetPart
import ch.orellbuehler.hauswart.api.generated.AssetServiceLogListResponse
import ch.orellbuehler.hauswart.api.generated.Hint
import ch.orellbuehler.hauswart.api.generated.Room
import ch.orellbuehler.hauswart.api.generated.Task
import ch.orellbuehler.hauswart.api.generated.Warranty
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.contacts.ContactKeys
import ch.orellbuehler.hauswart.feature.parts.PartKeys
import ch.orellbuehler.hauswart.feature.tasks.TaskKeys
import ch.orellbuehler.hauswart.offline.Detail
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineCache
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the screens of rooms, devices, plants and warranties keep for reading without a connection (see `OfflineReads` and
 * `offline/Replica.kt`): the keys of the answers, the calls that fetch them whole and the sources that keep them current.
 *
 * - `rooms.all`, `assets.all` (not archived) and `assets.all.archived` (every device, plant and vehicle): whole lists. An asset's
 *   own page is its row of the second, so it needs no request of its own; so do the lists a screen filters (a room's devices, a
 *   vehicle's accessories, the plants).
 * - `warranties.all` and `hints.all`: whole lists (the hints of the not archived assets, as `GET /hints` answers them).
 * - `assetnotes.<id>.open`, `assets.servicelog.<id>` (the first page), `assets.contacts.<id>`, `assets.parts.<id>`: what an asset's
 *   page shows below its facts, kept per asset by [ASSET_DETAILS_SOURCE].
 *
 * The serializers are made in [InventoryKeys] and only named below it: a group that read a top-level value of its file would be a
 * cycle with the sources of the file, which read the group.
 */
internal object InventoryKeys : KeyGroup() {
    val ROOMS = key("rooms.all", ListSerializer(Room.serializer()))
    val ASSETS = key("assets.all", ListSerializer(Asset.serializer()))
    val ASSETS_ALL = key("assets.all.archived", ListSerializer(Asset.serializer()))
    val WARRANTIES = key("warranties.all", ListSerializer(Warranty.serializer()))
    val HINTS = key("hints.all", ListSerializer(Hint.serializer()))
    val OPEN_NOTES = family("assetnotes.", ListSerializer(AssetNote.serializer()))
    val SERVICE_LOG = family("assets.servicelog.", AssetServiceLogListResponse.serializer())
    val CONTACTS = family("assets.contacts.", ListSerializer(AssetContact.serializer()))
    val PARTS = family("assets.parts.", ListSerializer(AssetPart.serializer()))
}

internal val ROOMS_SERIALIZER = InventoryKeys.ROOMS.serializer
internal val ASSETS_SERIALIZER = InventoryKeys.ASSETS.serializer
internal val OPEN_NOTES_SERIALIZER = InventoryKeys.OPEN_NOTES.serializer

/** The open notes of one device or plant (a task's completion offers them to be resolved). */
internal fun assetNotesKey(assetId: String) = InventoryKeys.OPEN_NOTES.of(assetId, "open")

internal fun serviceLogKey(assetId: String) = InventoryKeys.SERVICE_LOG.of(assetId)

internal fun assetContactsKey(assetId: String) = InventoryKeys.CONTACTS.of(assetId)

internal fun assetPartsKey(assetId: String) = InventoryKeys.PARTS.of(assetId)

/** How many entries the first page of an asset's service log holds. */
internal const val SERVICE_LOG_PAGE = 20L

/** Every room. */
internal suspend fun fetchAllRooms(app: HauswartApp): List<Room> =
    fetchAll { cursor ->
        val page = app.api.rooms.roomsList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/** Every device, plant and vehicle an entry can be tied to (not the archived ones). */
internal suspend fun fetchAllAssets(app: HauswartApp): List<Asset> =
    fetchAll { cursor ->
        val page = app.api.assets.assetsList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/** Every device, plant and vehicle, the archived ones too. */
internal suspend fun fetchAllAssetsWithArchived(app: HauswartApp): List<Asset> =
    fetchAll { cursor ->
        val page = app.api.assets.assetsList(cursor = cursor, limit = 200, includeArchived = true)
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

/** The hints of the assets that are not archived (the plants screen reads them for every plant at once). */
internal suspend fun fetchAllHints(app: HauswartApp): List<Hint> =
    fetchAll { cursor ->
        val page = app.api.hints.hintsList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/** Every warranty with its status as of today. */
internal suspend fun fetchAllWarranties(app: HauswartApp): List<Warranty> =
    fetchAll { cursor ->
        val page = app.api.warranties.warrantiesList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/** The people linked to a device. */
internal suspend fun fetchAssetContacts(
    app: HauswartApp,
    assetId: String,
): List<AssetContact> =
    fetchAll { cursor ->
        val page = app.api.contacts.assetContactsList(assetId, cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/** The spare parts linked to a device. */
internal suspend fun fetchAssetParts(
    app: HauswartApp,
    assetId: String,
): List<AssetPart> =
    fetchAll { cursor ->
        val page = app.api.parts.assetPartsList(assetId, cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/** The rooms as the screens list them. */
internal suspend fun OfflineReads.rooms(app: HauswartApp): List<Room> =
    read(InventoryKeys.ROOMS) { fetchAllRooms(app) }.sortedWith(compareBy({ it.sortOrder }, { it.name.lowercase() }))

/**
 * The assets a screen asks the server for with these filters (see [fetchAssets]); without the server they are taken out of the
 * whole list the copy holds, with the same rules the server applies (archived ones only when asked for).
 */
internal suspend fun OfflineReads.assets(
    app: HauswartApp,
    roomId: String? = null,
    kind: String? = null,
    includeArchived: Boolean? = null,
    parentAssetId: String? = null,
): List<Asset> =
    readPart(
        InventoryKeys.ASSETS_ALL,
        { fetchAssets(app, roomId, kind, includeArchived, parentAssetId) },
        { all ->
            all.filter {
                (roomId == null || it.roomId == roomId) &&
                    (kind == null || it.kind == kind) &&
                    (parentAssetId == null || it.parentAssetId == parentAssetId) &&
                    (includeArchived == true || it.archivedAt == null)
            }
        },
    )

/** One asset: from the server, else its row of the whole list; not there is the failure the screen shows. */
internal suspend fun OfflineReads.asset(
    app: HauswartApp,
    id: String,
): Asset = readPart(InventoryKeys.ASSETS_ALL, { app.api.assets.assetsGet(id) }, { all -> all.firstOrNull { it.id == id } })

/** The tasks a screen asks the server for with these filters; without the server, taken out of the list of tasks that are not archived. */
internal suspend fun OfflineReads.tasks(
    app: HauswartApp,
    assetId: String? = null,
    category: String? = null,
): List<Task> =
    readPart(
        TaskKeys.LIST,
        { fetchTasks(app, assetId, category) },
        { all -> all.filter { (assetId == null || it.assetId == assetId) && (category == null || it.category == category) } },
    )

/**
 * The people linked to an asset. Online from the server; without it the links the copy holds, with each person as the copy of all
 * contacts has it now (the link rows embed the whole contact, which changes with the contacts, not with the asset): a person
 * who is gone from the contacts is gone from the list.
 */
internal suspend fun OfflineReads.assetContacts(
    app: HauswartApp,
    assetId: String,
): List<AssetContact> =
    readPart(InventoryKeys.CONTACTS.of(assetId), { fetchAssetContacts(app, assetId) }) { links ->
        val people =
            app.offline
                .load(ContactKeys.ALL.name, ContactKeys.ALL.serializer)
                ?.value
                ?.associateBy { it.id }
        if (people == null) {
            links
        } else {
            links.mapNotNull { link -> people[link.contactId]?.let { link.copy(contact = it) } }
        }
    }

/** The spare parts linked to an asset; offline the part of each link is the one the copy of all parts holds now (see [assetContacts]). */
internal suspend fun OfflineReads.assetParts(
    app: HauswartApp,
    assetId: String,
): List<AssetPart> =
    readPart(InventoryKeys.PARTS.of(assetId), { fetchAssetParts(app, assetId) }) { links ->
        val parts =
            app.offline
                .load(PartKeys.ALL.name, PartKeys.ALL.serializer)
                ?.value
                ?.associateBy { it.id }
        if (parts == null) {
            links
        } else {
            links.mapNotNull { link -> parts[link.partId]?.let { link.copy(part = it) } }
        }
    }

/** The hints of one asset; the copy has those of the assets that are not archived (the whole list the plants screen reads). */
internal suspend fun OfflineReads.hintsOf(
    app: HauswartApp,
    assetId: String,
): List<Hint> =
    readPart(
        InventoryKeys.HINTS,
        {
            fetchAll { cursor ->
                val page = app.api.hints.assetHintsList(assetId, cursor = cursor, limit = 200)
                page.items to page.nextCursor
            }
        },
        { all ->
            val known = app.offline.load(InventoryKeys.ASSETS_ALL.name, InventoryKeys.ASSETS_ALL.serializer)?.value
            if (known?.firstOrNull { it.id == assetId }?.archivedAt != null) null else all.filter { it.assetId == assetId }
        },
    )

/**
 * What an asset looked like in the list when its details were fetched: the whole row (its `updatedAt` moves with every edit of the
 * asset, `commentCount` with every comment, a vehicle's `vehicle` with its plate and newest reading). A detail is fetched again when
 * this differs.
 */
internal fun assetStamp(asset: Asset): String = OfflineCache.hashOf(ApiHttp.JSON.encodeToString(Asset.serializer(), asset))

/** How many assets the rolling revalidation of a full pass fetches again (four requests each). */
internal const val ASSET_QUOTA = 3

internal val ROOMS_SOURCE =
    ReplicaSource("rooms", setOf("rooms"), keysOf(InventoryKeys.ROOMS)) {
        keep(InventoryKeys.ROOMS, fetchAllRooms(app))
    }

/** Both lists of assets from one request: the archived ones are in the answer, and the list without them is the other without them. */
internal val ASSETS_SOURCE =
    ReplicaSource("assets", setOf("assets"), keysOf(InventoryKeys.ASSETS, InventoryKeys.ASSETS_ALL)) {
        val all = fetchAllAssetsWithArchived(app)
        keep(InventoryKeys.ASSETS_ALL, all)
        keep(InventoryKeys.ASSETS, all.filter { it.archivedAt == null })
    }

/** The warranties list: one request, again on every new day (the status counts the days left). */
internal val WARRANTIES_SOURCE =
    ReplicaSource("warranties", setOf("assets"), keysOf(InventoryKeys.WARRANTIES)) {
        keep(InventoryKeys.WARRANTIES, fetchAllWarranties(app))
    }

/**
 * The hints of every asset (one request) and, per asset, what its page shows below the facts: the open notes, the first page of the
 * service log, the linked people and spare parts (four requests). **The detail rule:** an asset's details are fetched when it has
 * none and when its row changed ([assetStamp]: an edit, a comment, a vehicle's newest reading), plus the [ASSET_QUOTA] assets that
 * are not archived and were fetched longest ago on every full run (the token of `assets` carries the date, so there is one at least
 * daily). The tasks' token is a topic too, because the count of open notes of the tasks of an asset is part of the version. Nothing in them follows the date. **Accepted staleness:** a note, a service entry, a link to a person or a part that
 * somebody else added does not change the asset's row, so it is seen after at most (assets / quota) full runs; the person's own
 * writes are seen at once (the screen reads again after them). "Jetzt abgleichen" fetches everything. The hints of archived assets
 * are not copied (`GET /hints` leaves them out); their section says it cannot load.
 */
internal val ASSET_DETAILS_SOURCE =
    ReplicaSource(
        name = "asset-details",
        topics = setOf("assets", "tasks"),
        keys =
            keysOf(
                InventoryKeys.HINTS,
                InventoryKeys.OPEN_NOTES,
                InventoryKeys.SERVICE_LOG,
                InventoryKeys.CONTACTS,
                InventoryKeys.PARTS,
            ),
    ) {
        keep(InventoryKeys.HINTS, fetchAllHints(app))
        val assets = kept(InventoryKeys.ASSETS_ALL)
        if (assets == null) {
            markFailed()
            return@ReplicaSource
        }
        // the open notes of the asset are what a task's completion offers to resolve, and they do not change the asset's row: the count the
        // tasks of the asset carry is part of the version, so a note somebody else added or resolved is fetched without waiting for the quota
        val openNotes =
            kept(TaskKeys.LIST)
                .orEmpty()
                .filter { it.assetId != null }
                .groupBy { it.assetId }
                .mapValues { (_, tasks) -> tasks.maxOf { it.openNoteCount } }
        val wanted =
            assets.map {
                Detail(
                    it.id,
                    assetStamp(it) + "|" + (openNotes[it.id] ?: 0),
                    if (it.archivedAt ==
                        null
                    ) {
                        0
                    } else {
                        1
                    },
                    rolling = it.archivedAt == null,
                )
            }
        details("assets", wanted, minOf(rollingQuota(), ASSET_QUOTA)) { id ->
            keep(assetNotesKey(id), fetchOpenNotes(app, id))
            keep(serviceLogKey(id), app.api.serviceLog.assetServiceLogList(id, limit = SERVICE_LOG_PAGE))
            keep(assetContactsKey(id), fetchAssetContacts(app, id))
            keep(assetPartsKey(id), fetchAssetParts(app, id))
        }
    }
