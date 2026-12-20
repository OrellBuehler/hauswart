package ch.orellbuehler.hauswart.feature.attachments

import ch.orellbuehler.hauswart.feature.defects.attachmentJson
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.sendUntil
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** A photo or file added to something that exists: through the outbox, waiting as a tile offline, restart-safe, kept files served offline. */
class AttachmentsOutboxTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun page(vararg items: String) = """{"items":[${items.joinToString(",")}],"nextCursor":null}"""

    private suspend fun setup(features: List<String>? = SYNC_FEATURES) {
        server.household(features = features)
        server.on("GET", "/api/v1/attachments", page())
        app.household.get()
    }

    private val jpeg = byteArrayOf(-1, -40, -1, -32, 1, 2, 3)

    @Test
    fun aFileOnlineIsUploadedUnderItsKeyAndLeavesNothingInTheOutbox() =
        runTest {
            setup()
            server.on("POST", "/api/v1/attachments", attachmentJson("f1", "defect", "d1"), HttpStatusCode.Created)
            val store = AttachmentsStore(app, "defect", "d1")
            store.await { !it.loading }
            store.upload("a.jpg", "image/jpeg", jpeg)
            store.await { it.uploads.isEmpty() && server.requestsTo("POST", "/api/v1/attachments").isNotEmpty() }
            val sent = server.requestsTo("POST", "/api/v1/attachments").single()
            assertTrue(sent.headers["idempotency-key"] != null)
            assertTrue(
                app.outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }

    @Test
    fun aPhotoAddedOfflineWaitsAsATileAndIsSentOnceWhenTheConnectionIsBack() =
        runTest {
            setup()
            val store = AttachmentsStore(app, "defect", "d1")
            store.await { !it.loading }
            server.offline = true
            store.upload("a.jpg", "image/jpeg", jpeg)
            store.await { it.waiting.rows.isNotEmpty() && it.uploads.isEmpty() }
            val item =
                app.outbox.state.value.items
                    .single()
            assertEquals("attachments/defect/d1", item.target)
            assertTrue(item.standalone)

            server.on("POST", "/api/v1/attachments", attachmentJson("f9", "defect", "d1"), HttpStatusCode.Created)
            server.on("GET", "/api/v1/attachments", page(attachmentJson("f9", "defect", "d1")))
            server.offline = false
            app.outbox.sendUntil { it.items.isEmpty() }
            val sent = server.requestsTo("POST", "/api/v1/attachments").single()
            assertEquals("${item.key}:f0", sent.headers["idempotency-key"])
            store.await { it.waiting.rows.isEmpty() && it.rows.any { r -> r.id == "f9" } }
            store.close()
        }

    @Test
    fun aQueuedPhotoSurvivesARestartAndIsSentOnce() =
        runTest {
            setup()
            server.offline = true
            val store = AttachmentsStore(app, "task", "t1")
            store.await { !it.loading }
            store.upload("a.jpg", "image/jpeg", jpeg)
            store.await { it.waiting.rows.isNotEmpty() }
            val key =
                app.outbox.state.value.items
                    .single()
                    .key
            store.close()
            app.background.cancel()

            val again = TestApp(server.settings, server.secure, server.offlineDirectory)
            try {
                again.household(features = SYNC_FEATURES)
                again.on("POST", "/api/v1/attachments", attachmentJson("f9", "task", "t1"), HttpStatusCode.Created)
                again.app.outbox.ensureLoaded()
                again.app.outbox.sendUntil { it.items.isEmpty() }
                assertEquals(listOf("$key:f0"), again.requestsTo("POST", "/api/v1/attachments").map { it.headers["idempotency-key"] })
            } finally {
                again.close()
            }
        }

    @Test
    fun aThumbnailAndAFileOpenedOnceAreServedWithoutAConnection() =
        runTest {
            setup()
            server.on(
                "GET",
                "/api/v1/attachments",
                page(attachmentJson("f1", "defect", "d1"), attachmentJson("f2", "defect", "d1", "m.pdf", "application/pdf")),
            )
            server.on("GET", "/api/v1/attachments/f1/thumb", "THUMB")
            server.on("GET", "/api/v1/attachments/f1/content", "FILEBYTES")
            val online = AttachmentsStore(app, "defect", "d1")
            online.await { it.rows.size == 2 }
            online.requestThumbnail("f1")
            online.await { online.thumbnail("f1") != null }
            online.open("f1")
            online.await { it.opened != null }
            online.close()

            server.offline = true
            val store = AttachmentsStore(app, "defect", "d1")
            val state = store.await { !it.loading && it.rows.size == 2 }
            // the defect page says it for its sections, the files of a defect have no note of their own
            assertNull(state.offlineText, state.toString())
            assertNull(state.rows.first { it.id == "f1" }.unavailableText)
            assertEquals(tr("m_offline_unavailable"), state.rows.first { it.id == "f2" }.unavailableText)
            store.requestThumbnail("f1")
            store.await { store.thumbnail("f1") != null }
            assertContentEquals("THUMB".encodeToByteArray(), store.thumbnail("f1"))
            store.open("f1")
            assertContentEquals(
                "FILEBYTES".encodeToByteArray(),
                store
                    .await { it.opened != null }
                    .opened
                    ?.file
                    ?.bytes,
            )
            store.clearOpened()
            store.open("f2")
            assertEquals(tr("m_attach_not_kept"), store.await { it.actionError != null }.actionError?.message)
            store.close()
        }

    @Test
    fun aSectionNeverKeptSaysItIsNotAvailableWithoutAConnection() =
        runTest {
            setup()
            server.offline = true
            val store = AttachmentsStore(app, "task", "t9")
            val state = store.await { !it.loading }
            assertEquals(tr("m_offline_unavailable"), state.error?.message)
            assertTrue(state.rows.isEmpty())
            store.close()
        }

    @Test
    fun anOlderServerUploadsDirectly() =
        runTest {
            setup(features = null)
            server.on("POST", "/api/v1/attachments", attachmentJson("f1", "defect", "d1"), HttpStatusCode.Created)
            val store = AttachmentsStore(app, "defect", "d1")
            store.await { !it.loading }
            store.upload("a.jpg", "image/jpeg", jpeg)
            store.await { server.requestsTo("POST", "/api/v1/attachments").isNotEmpty() }
            assertNull(server.requestsTo("POST", "/api/v1/attachments").single().headers["idempotency-key"])
            assertTrue(
                app.outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }
}
