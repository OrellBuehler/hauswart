package ch.orellbuehler.hauswart.feature.attachments

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Attachment
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineReads
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the files section of a thing keeps for reading without a connection: `attachments.<ownerType>.<ownerId>` is the whole list of the
 * thing's files (the rows, not the files). A defect's list is copied by the replica with the defect's details; every other kind is kept when the
 * section was shown (see `OfflineReads`). The files themselves are not part of the copy: see [attachmentThumbnail] and [attachmentContent].
 */
internal object AttachmentKeys : KeyGroup() {
    val OF = family("attachments.", ListSerializer(Attachment.serializer()))
}

internal fun attachmentsKey(
    ownerType: String,
    ownerId: String,
) = AttachmentKeys.OF.of(ownerType, ownerId)

/** Every file of a thing. */
internal suspend fun fetchAllAttachments(
    app: HauswartApp,
    ownerType: String,
    ownerId: String,
): List<Attachment> =
    fetchAll { cursor ->
        val page = app.api.attachments.attachmentsList(cursor = cursor, limit = 200, ownerType = ownerType, ownerId = ownerId)
        page.items to page.nextCursor
    }

internal suspend fun OfflineReads.attachments(
    app: HauswartApp,
    ownerType: String,
    ownerId: String,
): List<Attachment> = read(attachmentsKey(ownerType, ownerId)) { fetchAllAttachments(app, ownerType, ownerId) }

/** A file of an attachment: its [bytes] and the content type the server named (null from the device's copy when it did not). */
internal class AttachmentFile(
    val bytes: ByteArray,
    val type: String?,
)

private fun thumbKey(id: String) = "thumb.$id"

private fun contentKey(id: String) = "content.$id"

/** Removes the thumbnails and files kept for the attachments [ids]: they were deleted, or left a list the replica keeps. */
internal suspend fun forgetFiles(
    app: HauswartApp,
    ids: Collection<String>,
) {
    app.files.remove(ids.flatMap { listOf(thumbKey(it), contentKey(it)) })
}

/** [forgetFiles] for every file of the list kept under the cache key [name] (the details of a thing that is gone). */
internal suspend fun forgetFilesOf(
    app: HauswartApp,
    name: String,
) {
    val kept = app.offline.load(name, AttachmentKeys.OF.serializer)?.value ?: return
    forgetFiles(app, kept.map { it.id })
}

/** Whether the file of attachment [id] was kept: opening it works without a connection. */
internal suspend fun isContentKept(
    app: HauswartApp,
    id: String,
): Boolean = app.files.has(contentKey(id))

/**
 * The thumbnail (a WebP) of attachment [id]. An attachment never changes under its id, so one that was kept is served without asking
 * the server; otherwise it is fetched and kept. No answer from the server and nothing kept is the failure the caller shows.
 */
internal suspend fun attachmentThumbnail(
    app: HauswartApp,
    id: String,
): ByteArray {
    app.files.get(thumbKey(id))?.let { return it.bytes }
    val owner = app.offlineOwner()
    val bytes =
        app.api.attachments
            .attachmentsThumb(id)
            .bytes
    if (owner != null) app.files.put(thumbKey(id), bytes, owner, "image/webp")
    return bytes
}

/**
 * The file of attachment [id], from the device when it was opened before, else from the server (and then kept). [share] asks the
 * server for the download disposition; the bytes are the same, so one copy serves both.
 */
internal suspend fun attachmentContent(
    app: HauswartApp,
    id: String,
    share: Boolean,
): AttachmentFile {
    app.files.get(contentKey(id))?.let { return AttachmentFile(it.bytes, it.type) }
    val owner = app.offlineOwner()
    val body = app.api.attachments.attachmentsContent(id, if (share) "1" else null)
    if (owner != null) app.files.put(contentKey(id), body.bytes, owner, body.contentType)
    return AttachmentFile(body.bytes, body.contentType)
}
