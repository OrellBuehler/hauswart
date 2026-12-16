package ch.orellbuehler.hauswart.feature.markdown

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.docs.DocLinkTarget
import ch.orellbuehler.hauswart.feature.docs.OpenedDocFile
import ch.orellbuehler.hauswart.feature.files.FilePayload

data class MarkdownLinkState(
    /** An attachment is being fetched. */
    val opening: Boolean = false,
    /** The file of the attachment a tap asked for; the app shows it with the system viewer and calls [MarkdownLinkStore.clearOpened]. */
    val opened: OpenedDocFile? = null,
    val error: UiError? = null,
)

/**
 * What a tap on a link in a Markdown text does, for [MarkdownText] of both apps: [linkTarget] says what a link is (the same sorting
 * as in documentation pages), and an attachment is fetched here. One store per text; it does nothing until a link is tapped.
 */
class MarkdownLinkStore(
    private val app: HauswartApp,
) : Store<MarkdownLinkState>(MarkdownLinkState()) {
    fun linkTarget(url: String): DocLinkTarget = classifyMarkdownLink(url, app.session.serverUrl)

    fun openAttachment(id: String) {
        if (current.opening) return
        update { it.copy(opening = true, error = null) }
        launch({ e -> update { it.copy(opening = false, error = e) } }) {
            val meta = app.api.attachments.attachmentsGet(id)
            val body = app.api.attachments.attachmentsContent(id, null)
            val mime = meta.mime.ifEmpty { body.contentType.orEmpty() }
            update { it.copy(opening = false, opened = OpenedDocFile(FilePayload(meta.filename, mime, body.bytes))) }
        }
    }

    fun clearOpened() {
        update { it.copy(opened = null) }
    }

    fun dismissError() {
        update { it.copy(error = null) }
    }
}
