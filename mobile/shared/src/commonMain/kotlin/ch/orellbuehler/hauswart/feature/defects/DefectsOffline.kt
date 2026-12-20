package ch.orellbuehler.hauswart.feature.defects

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Defect
import ch.orellbuehler.hauswart.api.generated.DefectDetail
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.attachments.attachmentsKey
import ch.orellbuehler.hauswart.feature.attachments.fetchAllAttachments
import ch.orellbuehler.hauswart.feature.attachments.forgetFiles
import ch.orellbuehler.hauswart.feature.comments.commentsKey
import ch.orellbuehler.hauswart.feature.comments.fetchAllComments
import ch.orellbuehler.hauswart.offline.Detail
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineCache
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the screens of the defects keep for reading without a connection (see `OfflineReads` and `offline/Replica.kt`):
 *
 * - `defects.all`: every defect with every status, as `GET /defects` answers without a filter (the list screen filters, searches and
 *   sorts itself, so one whole list answers every question it asks).
 * - `defects.detail.<id>`: a defect with its history (`GET /defects/{id}`; the status sheet reads the same).
 * - `comments.defect.<id>` and `attachments.defect.<id>`: the discussion and the list of files of a defect, kept with its details (the
 *   keys are made by the groups of the comments and files sections, which every other kind of thing keeps when the section was shown).
 *
 * The form's choices (rooms, devices, people, the household's handover date) are the whole lists of their own areas.
 */
internal object DefectKeys : KeyGroup() {
    val LIST = key("defects.all", ListSerializer(Defect.serializer()))
    val DETAIL = family("defects.detail.", DefectDetail.serializer())
}

internal fun defectDetailKey(id: String) = DefectKeys.DETAIL.of(id)

/** Every defect, whatever its status. */
internal suspend fun fetchAllDefects(app: HauswartApp): List<Defect> =
    fetchAll { cursor ->
        val page = app.api.defects.defectsList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

internal suspend fun OfflineReads.defects(app: HauswartApp): List<Defect> = read(DefectKeys.LIST) { fetchAllDefects(app) }

internal suspend fun OfflineReads.defectDetail(
    app: HauswartApp,
    id: String,
): DefectDetail = read(defectDetailKey(id)) { app.api.defects.defectsGet(id) }

/**
 * What a defect looked like in the list when its details were fetched: the whole row. Every edit and status change moves `updatedAt`, a
 * comment `commentCount`; the names of its room, device and contact and the costs booked against it are in the row too. **What the row
 * cannot show:** a correspondence entry or a file that somebody else added, the text of a comment that was edited, the caption of a file
 * (none of them touches the row). Those are seen by the person's own writes ([ch.orellbuehler.hauswart.offline.Replica.invalidate]),
 * by "Jetzt abgleichen", and by the rolling revalidation of [DEFECT_QUOTA] defects (the ones fetched longest ago) in every full pass.
 */
internal fun defectStamp(defect: Defect): String = OfflineCache.hashOf(ApiHttp.JSON.encodeToString(Defect.serializer(), defect))

/**
 * How many defects the rolling revalidation of a full pass fetches again although their row did not change (see [defectStamp]): what a
 * row cannot show is at most (defects / this) full passes old. A full pass is the app coming forward or starting, the connection back,
 * a moved `defects` token and "Jetzt abgleichen".
 */
internal const val DEFECT_QUOTA = 4

/** The whole list: one request (more for a household with over 200 defects). */
internal val DEFECTS_SOURCE =
    ReplicaSource("defects", setOf("defects"), keysOf(DefectKeys.LIST)) {
        keep(DefectKeys.LIST, fetchAllDefects(app))
    }

/**
 * The keys of a defect's discussion and files that this source writes: only the defect's own (`comments.defect.<id>`,
 * `attachments.defect.<id>`), not the families of every other kind of thing, which are kept when their section was shown. A narrower
 * list matters: the age shown for a key is the later of its own `savedAt` and when the source that owns it was last found current.
 */
internal val DEFECT_OWNED_KEYS = listOf("comments.defect.*", "attachments.defect.*")

/**
 * The details of every defect: its history, its discussion (only when the row says there are comments: `commentCount`) and its list of
 * files, so up to three requests each. **The detail rule:** a defect is fetched when it has no details yet or its row changed
 * ([defectStamp]); on top of that [DEFECT_QUOTA] defects, the ones fetched longest ago, are fetched again in every full pass. It is not
 * fetched for every move of the `defects` token: that token also moves for tasks, users, rooms, devices, contacts, the service log and
 * every cost table, and the defects that need attention would be read again each time. Defects that need attention come first. The
 * person's own writes (`defects/<id>`, also a comment or a file on a defect) are seen at the next pass whatever the row says. The files
 * themselves are not copied, only the list; a file that left the list is removed from the device with the rest of what is kept of it.
 */
internal val DEFECT_DETAILS_SOURCE =
    ReplicaSource(
        name = "defect-details",
        topics = setOf("defects"),
        keys = keysOf(DefectKeys.DETAIL) + DEFECT_OWNED_KEYS,
    ) {
        val defects = kept(DefectKeys.LIST)
        if (defects == null) {
            markFailed()
            return@ReplicaSource
        }
        val byId = defects.associateBy { it.id }
        val wanted =
            defects.map {
                Detail(it.id, defectStamp(it), if (isActiveDefectStatus(it.status)) 0 else 1, rolling = true)
            }
        details("defects", wanted, minOf(rollingQuota(), DEFECT_QUOTA)) { id ->
            keep(defectDetailKey(id), app.api.defects.defectsGet(id))
            val count = byId[id]?.commentCount ?: 0L
            keep(commentsKey("defect", id), if (count > 0) fetchAllComments(app, "defect", id) else emptyList())
            val before = kept(attachmentsKey("defect", id)).orEmpty()
            val files = fetchAllAttachments(app, "defect", id)
            keep(attachmentsKey("defect", id), files)
            forgetFiles(app, before.map { it.id } - files.map { it.id }.toSet())
        }
    }
