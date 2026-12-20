package ch.orellbuehler.hauswart.feature.comments

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Comment
import ch.orellbuehler.hauswart.api.generated.CommentsCreateRequest
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.feature.contacts.ContactKeys
import ch.orellbuehler.hauswart.feature.defects.DefectKeys
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.outbox.requestOf
import ch.orellbuehler.hauswart.feature.parts.PartKeys
import ch.orellbuehler.hauswart.feature.tasks.TaskKeys
import ch.orellbuehler.hauswart.offline.Delivery
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.OutboxLabel
import ch.orellbuehler.hauswart.offline.sendOrQueue
import kotlinx.serialization.builtins.ListSerializer

/*
 * The comments section of a thing (the section every commentable screen embeds). `comments.<entityType>.<entityId>` is the whole list of
 * the thing's comments as the section shows them (the same call as online, so the key answers one question). **When it is kept:**
 * a defect's comments are copied by the replica together with the defect's details (the discussion of a defect matters most), but only
 * when the row says there are some (`commentCount` above 0: no request otherwise); for every other kind the list is kept when the section
 * was shown once online. A comment is written offline as a request (target `comments/<entityType>/<entityId>`, not the thing's own
 * target: a waiting comment must not make a task say "waiting" and hide its quick actions), shown under the comments as waiting and
 * sent in the order it was written. The server stamps `createdAt` when it receives the comment: a discussion written offline is dated by
 * the time of sending, and in the order of sending.
 */

/**
 * The kinds of thing whose comments and files the replica copies together with the thing itself (the defects): their section says nothing
 * about how old the copy is, because the screen of the thing already does (one "Offline. Stand" line, not one per section). A kind that is
 * kept only when its section was shown has its own age and says it.
 */
internal val OWNERS_COPIED_WITH_HOST: Set<String> = setOf("defect")

internal object CommentKeys : KeyGroup() {
    val OF = family("comments.", ListSerializer(Comment.serializer()))
}

internal fun commentsKey(
    ownerType: String,
    ownerId: String,
) = CommentKeys.OF.of(ownerType, ownerId)

internal fun commentsTarget(
    ownerType: String,
    ownerId: String,
) = "comments/$ownerType/$ownerId"

/** Every comment of a thing, deleted ones as placeholders. */
internal suspend fun fetchAllComments(
    app: HauswartApp,
    ownerType: String,
    ownerId: String,
): List<Comment> =
    fetchAll { cursor ->
        val page = app.api.comments.commentsList(cursor = cursor, limit = 200, entityType = ownerType, entityId = ownerId)
        page.items to page.nextCursor
    }

internal suspend fun OfflineReads.comments(
    app: HauswartApp,
    ownerType: String,
    ownerId: String,
): List<Comment> = read(commentsKey(ownerType, ownerId)) { fetchAllComments(app, ownerType, ownerId) }

/** The start of a comment as one line, for the list of what waits. */
internal fun commentExcerpt(text: String): String {
    val line = text.trim().replace(Regex("\\s+"), " ")
    return if (line.length <= EXCERPT) line else line.take(EXCERPT - 1) + "…"
}

private const val EXCERPT = 60

/**
 * The name of the thing a comment is for, as far as the device's copy knows it (a defect's title, a task's, a device's, a part's, a room's, a
 * person's), for the label of a waiting comment; null for a kind whose list is not kept.
 */
internal suspend fun commentOwnerName(
    app: HauswartApp,
    ownerType: String,
    ownerId: String,
): String? =
    when (ownerType) {
        "defect" ->
            app.offline
                .load(DefectKeys.LIST.name, DefectKeys.LIST.serializer)
                ?.value
                ?.firstOrNull { it.id == ownerId }
                ?.title
        "task" ->
            app.offline
                .load(TaskKeys.LIST.name, TaskKeys.LIST.serializer)
                ?.value
                ?.firstOrNull { it.id == ownerId }
                ?.title
        "asset" ->
            app.offline
                .load(InventoryKeys.ASSETS_ALL.name, InventoryKeys.ASSETS_ALL.serializer)
                ?.value
                ?.firstOrNull {
                    it.id ==
                        ownerId
                }?.name
        "room" ->
            app.offline
                .load(InventoryKeys.ROOMS.name, InventoryKeys.ROOMS.serializer)
                ?.value
                ?.firstOrNull { it.id == ownerId }
                ?.name
        "part" ->
            app.offline
                .load(PartKeys.ALL.name, PartKeys.ALL.serializer)
                ?.value
                ?.firstOrNull { it.id == ownerId }
                ?.name
        "contact" ->
            app.offline
                .load(ContactKeys.ALL.name, ContactKeys.ALL.serializer)
                ?.value
                ?.firstOrNull { it.id == ownerId }
                ?.name
        else -> null
    }

/** `POST /comments`: sent, or kept on the device until the server can be reached. [key] is the composer's: the same text sent twice is one comment. */
internal suspend fun commentDelivery(
    app: HauswartApp,
    ownerType: String,
    ownerId: String,
    text: String,
    key: String,
): Delivery<Comment> {
    val body = CommentsCreateRequest(ownerType, ownerId, text)
    val name = commentOwnerName(app, ownerType, ownerId)
    val label =
        if (name == null) {
            OutboxLabel("m_outbox_label_comment_plain", mapOf("text" to commentExcerpt(text)))
        } else {
            OutboxLabel("m_outbox_label_comment", mapOf("name" to name, "text" to commentExcerpt(text)))
        }
    val request =
        requestOf(
            "/api/v1/comments",
            CommentsCreateRequest.serializer(),
            body,
            listOf("comments"),
            label,
            commentsTarget(ownerType, ownerId),
            key,
        )
    return sendOrQueue(app, request, Comment.serializer()) { app.api.comments.commentsCreate(body) }
}
