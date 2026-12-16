package ch.orellbuehler.hauswart.feature.markdown

import ch.orellbuehler.hauswart.feature.applink.LINK_DOC
import ch.orellbuehler.hauswart.feature.docs.DOC_LINK_APP
import ch.orellbuehler.hauswart.feature.docs.DOC_LINK_ATTACHMENT
import ch.orellbuehler.hauswart.feature.docs.DOC_LINK_EXTERNAL
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class MarkdownLinkStoreTest {
    private val server = TestApp().also { it.signIn("https://home.example.org") }

    @AfterTest
    fun tearDown() = server.close()

    private fun meta(
        id: String,
        filename: String,
        mime: String,
    ) = """{"id":"$id","ownerType":"task","ownerId":"t1","filename":"$filename","mime":"$mime","size":9,"width":null,"height":null,
        "caption":null,"guestVisible":false,"url":"/api/v1/attachments/$id/content","thumbUrl":null,
        "uploadedBy":null,"createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}"""

    @Test
    fun linksAreSortedWithTheServerOfTheSession() {
        val store = MarkdownLinkStore(server.app)
        assertEquals(DOC_LINK_EXTERNAL, store.linkTarget("https://example.org/a").kind)
        assertEquals(DOC_LINK_APP, store.linkTarget("https://home.example.org/docs/boiler").kind)
        assertEquals(LINK_DOC, store.linkTarget("/docs/boiler").link?.kind)
        assertEquals("abc", store.linkTarget("/api/v1/attachments/abc/content").value)
        assertEquals(DOC_LINK_ATTACHMENT, store.linkTarget("/api/v1/attachments/abc/content").kind)
        store.close()
    }

    @Test
    fun anAttachmentIsFetchedForTheViewer() =
        runTest {
            server.on("GET", "/api/v1/attachments/a1", meta("a1", "manual.pdf", "application/pdf"))
            server.on("GET", "/api/v1/attachments/a1/content", "PDFBYTES")
            val store = MarkdownLinkStore(server.app)
            store.openAttachment("a1")
            val opened = assertNotNull(store.await { it.opened != null }.opened)
            assertEquals("manual.pdf", opened.file.name)
            assertEquals("application/pdf", opened.file.mime)
            assertContentEquals("PDFBYTES".encodeToByteArray(), opened.file.bytes)
            assertFalse(store.value.opening)
            store.clearOpened()
            assertNull(store.value.opened)
            store.close()
        }

    @Test
    fun aMissingAttachmentIsAnErrorTheScreenCanDismiss() =
        runTest {
            server.onError("GET", "/api/v1/attachments/a1", HttpStatusCode.NotFound, "not_found")
            val store = MarkdownLinkStore(server.app)
            store.openAttachment("a1")
            val state = store.await { it.error != null }
            assertEquals(tr("m_error_not_found"), state.error?.message)
            assertFalse(state.opening)
            assertNull(state.opened)
            store.dismissError()
            assertNull(store.value.error)
            store.close()
        }
}
