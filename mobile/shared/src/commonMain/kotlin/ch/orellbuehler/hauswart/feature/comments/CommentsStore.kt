package ch.orellbuehler.hauswart.feature.comments

import ch.orellbuehler.hauswart.FEATURE_IDEMPOTENCY
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.Comment
import ch.orellbuehler.hauswart.api.generated.CommentsUpdateRequest
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.costs.newIdempotencyKey
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.files.relativeInstant
import ch.orellbuehler.hauswart.feature.outbox.Lingering
import ch.orellbuehler.hauswart.feature.outbox.PendingRowView
import ch.orellbuehler.hauswart.feature.outbox.discardPending
import ch.orellbuehler.hauswart.feature.outbox.pendingFor
import ch.orellbuehler.hauswart.feature.outbox.pendingRowOf
import ch.orellbuehler.hauswart.feature.outbox.retryPending
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.Delivery
import kotlinx.coroutines.launch
import kotlinx.serialization.json.jsonPrimitive

/** The longest comment the server takes. */
const val COMMENT_MAX_LENGTH = 10_000

/** One comment as the screen shows it. */
data class CommentRow(
    val id: String,
    val author: String,
    /** "5 minutes ago". */
    val whenText: String,
    /** The full date and time, for a long press or an accessibility label. */
    val whenFull: String,
    val edited: Boolean,
    /** The comment's Markdown source; the apps show it with their Markdown text. */
    val body: String,
    /** Gone: the thread keeps a placeholder ("Comment deleted") in its place. */
    val deleted: Boolean,
    val canEdit: Boolean,
    val canDelete: Boolean,
)

/** A comment that was written without the server and waits in the outbox (or was refused): [row] says where it stands. */
data class CommentWaitingRow(
    val row: PendingRowView,
    /** The text as the person wrote it. */
    val body: String,
)

data class CommentsState(
    val loading: Boolean = true,
    /** Also "Ohne Verbindung nicht verfügbar" when there is no connection and no copy of the comments on the device. */
    val error: UiError? = null,
    val rows: List<CommentRow> = emptyList(),
    /** "Offline. Stand: ..." while [rows] are the copy on the device, else null. */
    val offlineText: String? = null,
    /** Comments written here that wait in the outbox, after the others, oldest first. */
    val waiting: List<CommentWaitingRow> = emptyList(),
    /**
     * The composer is offered: the thread was read, or it could not be for want of a connection and a comment can still be kept on the
     * device (the server takes the `Idempotency-Key`). One rule for both apps; a thread that failed for another reason has none.
     */
    val canCompose: Boolean = false,
    /** Comments that are not deleted. */
    val count: Int = 0,
    val adding: Boolean = false,
    val addError: UiError? = null,
    /** How many comments this screen added so far; a change tells the composer to empty. */
    val added: Int = 0,
    /** The comment whose edit is being saved. */
    val savingId: String? = null,
    val editError: UiError? = null,
    /** How many edits were saved so far; a change tells the editor to close. */
    val edited: Int = 0,
    val deletingId: String? = null,
    /** A failed delete; the comment is still shown. */
    val actionError: UiError? = null,
)

/**
 * The comments of one owner (`ownerType` + `ownerId`, the comments registry's entity type and id, e.g. `task` and a task id): list, add, edit
 * and delete. Used by [CommentsSection] on the detail screens of every commentable entity.
 */
class CommentsStore(
    private val app: HauswartApp,
    private val ownerType: String,
    private val ownerId: String,
) : Store<CommentsState>(CommentsState()) {
    private var comments: List<Comment> = emptyList()
    private var key = newIdempotencyKey()

    // A comment that was sent stays in the waiting list, as "being sent", until the reload that brings it into the thread has landed.
    private val lingering =
        Lingering<CommentWaitingRow>(
            idOf = { it.row.id },
            asSending = {
                it.copy(
                    row =
                        it.row.copy(
                            sending = true,
                            rejected = false,
                            canRetry = false,
                            canDiscard = false,
                            status = tr("m_outbox_sending"),
                        ),
                )
            },
        )

    init {
        onChange(app, "comments") { load() }
        load()
        scope.launch {
            app.outbox.ensureLoaded()
            app.outbox.state.collect { update { s -> s.copy(waiting = lingering.show(waitingRows())) } }
        }
    }

    private fun waitingRows(): List<CommentWaitingRow> {
        val state = app.outbox.state.value
        return app.pendingFor(commentsTarget(ownerType, ownerId)).map { item ->
            CommentWaitingRow(
                pendingRowOf(app, item, state),
                item.body
                    ?.get("bodyMd")
                    ?.jsonPrimitive
                    ?.content
                    .orEmpty(),
            )
        }
    }

    fun retryWaiting(id: String) {
        launch({ e -> update { it.copy(actionError = e) } }) { app.retryPending(id) }
    }

    fun discardWaiting(id: String) {
        lingering.discarded(id)
        launch({ e -> update { it.copy(actionError = e) } }) { app.discardPending(id) }
    }

    fun refresh() {
        load()
    }

    /** Adds [text] (trimmed) as a new comment. Nothing happens for blank text. */
    fun add(text: String) {
        val body = text.trim()
        if (body.isEmpty() || current.adding) return
        if (body.length > COMMENT_MAX_LENGTH) {
            update { it.copy(addError = UiError(tr("field_too_long", "max" to COMMENT_MAX_LENGTH), "invalid_request")) }
            return
        }
        update { it.copy(adding = true, addError = null) }
        launch({ e -> update { it.copy(adding = false, addError = e) } }) {
            // Written to the device first when the server can be reached or not; the key is the composer's, so a repeat is one comment.
            when (val delivery = commentDelivery(app, ownerType, ownerId, body, key)) {
                is Delivery.Sent -> {
                    val created = delivery.value
                    comments = comments.filterNot { it.id == created.id } + created
                    lingering.clear()
                    show()
                    update { it.copy(waiting = lingering.show(waitingRows())) }
                }
                Delivery.Queued -> Unit
            }
            key = newIdempotencyKey()
            update { it.copy(adding = false, added = it.added + 1) }
        }
    }

    /** Saves the edited [text] of comment [id]; the same text again just closes the editor. */
    fun edit(
        id: String,
        text: String,
    ) {
        val body = text.trim()
        val old = comments.firstOrNull { it.id == id } ?: return
        if (body.isEmpty() || current.savingId != null) return
        if (body == old.bodyMd) {
            update { it.copy(editError = null, edited = it.edited + 1) }
            return
        }
        if (body.length > COMMENT_MAX_LENGTH) {
            update { it.copy(editError = UiError(tr("field_too_long", "max" to COMMENT_MAX_LENGTH), "invalid_request")) }
            return
        }
        update { it.copy(savingId = id, editError = null) }
        launch({ e -> update { it.copy(savingId = null, editError = e) } }) {
            val saved = app.api.comments.commentsUpdate(id, CommentsUpdateRequest(body))
            comments = comments.map { if (it.id == saved.id) saved else it }
            show()
            update { it.copy(savingId = null, edited = it.edited + 1) }
            app.changed("comments")
        }
    }

    fun delete(id: String) {
        if (current.deletingId != null) return
        update { it.copy(deletingId = id, actionError = null) }
        launch({ e -> update { it.copy(deletingId = null, actionError = e) } }) {
            app.api.comments.commentsDelete(id)
            comments =
                comments.map {
                    if (it.id == id) it.copy(bodyMd = "", deleted = true, canEdit = false, canDelete = false) else it
                }
            show()
            update { it.copy(deletingId = null) }
            app.changed("comments")
        }
    }

    fun dismissEditError() {
        update { it.copy(editError = null) }
    }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    private fun load() {
        update { it.copy(loading = comments.isEmpty() && it.rows.isEmpty(), error = null) }
        // what left the outbox is noted before this reload is counted: the outbox tells the change right after it let the comment go,
        // and the reload that follows may begin before this store has seen that it left
        update { it.copy(waiting = lingering.show(waitingRows())) }
        val number = lingering.started()
        launch({ e -> update { it.copy(loading = false, error = e, canCompose = false) } }) {
            val reads = app.reads()
            try {
                comments = reads.comments(app, ownerType, ownerId)
                app.household.get()
            } catch (e: ApiException) {
                // No connection and nothing kept: the section says so, it is not "no comments"; a comment can still wait for the server.
                if (!e.isUnreachable) throw e
                val queueable = app.household.supports(FEATURE_IDEMPOTENCY)
                update {
                    it.copy(
                        loading = false,
                        error = UiError(tr("m_offline_unavailable"), ApiException.NETWORK),
                        canCompose = queueable,
                    )
                }
                return@launch
            }
            show()
            update {
                it.copy(
                    loading = false,
                    offlineText = if (ownerType in OWNERS_COPIED_WITH_HOST) null else reads.hint(),
                    canCompose = true,
                )
            }
            lingering.landed(number)
            update { it.copy(waiting = lingering.show(waitingRows())) }
        }
    }

    private fun show() {
        val zone = app.household.timezone
        val now = nowMillis()
        val rows =
            comments.map { c ->
                CommentRow(
                    id = c.id,
                    author = c.author?.displayName?.takeIf { it.isNotBlank() } ?: tr("comments_unknown_author"),
                    whenText = relativeInstant(c.createdAt, zone, now),
                    whenFull = Dates.dateTime(c.createdAt, zone),
                    edited = c.editedAt != null && !c.deleted,
                    body = c.bodyMd,
                    deleted = c.deleted,
                    canEdit = c.canEdit && !c.deleted,
                    canDelete = c.canDelete && !c.deleted,
                )
            }
        update { it.copy(rows = rows, count = rows.count { r -> !r.deleted }) }
    }
}
