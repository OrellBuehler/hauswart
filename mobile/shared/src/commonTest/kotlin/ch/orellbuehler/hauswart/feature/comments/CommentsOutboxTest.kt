package ch.orellbuehler.hauswart.feature.comments

import ch.orellbuehler.hauswart.feature.defects.commentJson
import ch.orellbuehler.hauswart.feature.defects.defectDetailJson
import ch.orellbuehler.hauswart.feature.defects.defectJson
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.offline.collectTopics
import ch.orellbuehler.hauswart.offline.sendUntil
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Comments on a task and on a defect: through the outbox, waiting as bubbles offline, sent once, called directly on an older server. */
class CommentsOutboxTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val outbox = app.outbox

    @AfterTest
    fun tearDown() = server.close()

    private fun page(vararg items: String) = """{"items":[${items.joinToString(",")}],"nextCursor":null}"""

    private suspend fun setup(features: List<String>? = SYNC_FEATURES) {
        server.household(features = features)
        server.on("GET", "/api/v1/defects", page(defectJson("d1", 1, "Scratch in the floor")))
        server.on("GET", "/api/v1/defects/d1", defectDetailJson("d1", 1, "Scratch in the floor"))
        server.on("GET", "/api/v1/comments", page())
        app.household.get()
    }

    @Test
    fun aCommentOnlineIsSentUnderItsKeyTellsOnceAndLeavesNothingBehind() =
        runTest {
            setup()
            server.on("POST", "/api/v1/comments", commentJson("c1", "Looks bad", "task", "t1"), HttpStatusCode.Created)
            val store = CommentsStore(app, "task", "t1")
            store.await { !it.loading }
            val (job, seen) = collectTopics(app)
            store.add("Looks bad")
            assertEquals(1, store.await { it.added == 1 }.added)
            seen.awaitValue { "comments" in it }
            assertEquals(listOf("comments"), seen.value.filter { it != "reconnected" })
            val sent = server.requestsTo("POST", "/api/v1/comments").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals("task", sent.json["entityType"]?.jsonPrimitive?.content)
            assertEquals("Looks bad", sent.json["bodyMd"]?.jsonPrimitive?.content)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertTrue(store.value.waiting.isEmpty())
            job.cancel()
            store.close()
        }

    @Test
    fun aCommentOnADefectEnteredOfflineWaitsAsABubbleAndIsSentOnce() =
        runTest {
            setup()
            val store = CommentsStore(app, "defect", "d1")
            store.await { !it.loading }
            val defect = DefectDetailHolder.open(app)
            server.offline = true
            store.add("Called the landlord")
            val waiting = store.await { it.waiting.isNotEmpty() && it.added == 1 }
            assertEquals("Called the landlord", waiting.waiting.single().body)
            assertTrue(
                waiting.waiting
                    .single()
                    .row.canDiscard,
            )
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("comments/defect/d1", item.target)
            assertTrue(
                item.label
                    ?.text()
                    .orEmpty()
                    .contains("Called the landlord"),
            )
            // the defect's own actions are not marked as waiting by a comment
            assertNull(defect.waitingTextOf())

            server.on("POST", "/api/v1/comments", commentJson("c9", "Called the landlord"), HttpStatusCode.Created)
            server.on("GET", "/api/v1/comments", page(commentJson("c9", "Called the landlord")))
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            val shown = store.await { it.waiting.isEmpty() && it.rows.any { r -> r.id == "c9" } }
            assertNull(shown.offlineText)
            assertEquals(1, server.requestsTo("POST", "/api/v1/comments").size)
            assertEquals(item.key, server.requestsTo("POST", "/api/v1/comments").single().headers["idempotency-key"])
            store.close()
        }

    @Test
    fun twoWaitingCommentsKeepTheOrderTheyWereWrittenIn() =
        runTest {
            setup()
            val store = CommentsStore(app, "task", "t1")
            store.await { !it.loading }
            server.offline = true
            store.add("First")
            store.await { it.waiting.size == 1 && it.added == 1 }
            store.add("Second")
            val both = store.await { it.waiting.size == 2 && it.added == 2 }
            assertEquals(listOf("First", "Second"), both.waiting.map { it.body })
            assertEquals(
                listOf("First", "Second"),
                outbox.state.value.items
                    .map { it.label?.text().orEmpty() }
                    .map { text -> listOf("First", "Second").first { it in text } },
            )
            store.close()
        }

    @Test
    fun aSectionOfADefectThatSavedNothingOfflineStillOffersTheComposerWhenTheServerIsKnownToQueue() =
        runTest {
            setup()
            val store = CommentsStore(app, "defect", "d1")
            store.await { !it.loading }
            assertTrue(store.value.canCompose)
            store.close()
            server.offline = true
            val unknown = CommentsStore(app, "task", "never-opened")
            val state = unknown.await { !it.loading }
            assertNotNull(state.error)
            assertTrue(state.canCompose, "a comment could be queued, so the composer is there")
            unknown.close()
        }

    @Test
    fun aCommentOnATaskEnteredOfflineWaitsAndTheSectionThenShowsTheServersComment() =
        runTest {
            setup()
            val store = CommentsStore(app, "task", "t1")
            store.await { !it.loading }
            server.offline = true
            store.add("Filter is changed")
            assertEquals(
                "Filter is changed",
                store
                    .await { it.waiting.isNotEmpty() && it.added == 1 }
                    .waiting
                    .single()
                    .body,
            )
            server.on("POST", "/api/v1/comments", commentJson("c9", "Filter is changed", "task", "t1"), HttpStatusCode.Created)
            server.on("GET", "/api/v1/comments", page(commentJson("c9", "Filter is changed", "task", "t1")))
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            assertEquals(listOf("c9"), store.await { it.waiting.isEmpty() && it.rows.isNotEmpty() }.rows.map { it.id })
            store.close()
        }

    @Test
    fun aCommentTheServerRefusesAfterwardsShowsItsReasonAndCanBeDiscarded() =
        runTest {
            setup()
            val store = CommentsStore(app, "defect", "d1")
            store.await { !it.loading }
            server.offline = true
            store.add("Hello")
            store.await { it.waiting.isNotEmpty() && it.added == 1 }
            server.onError("POST", "/api/v1/comments", HttpStatusCode.BadRequest, "invalid_request", "Too long")
            server.offline = false
            outbox.sendNow()
            outbox.state.awaitValue { it.items.singleOrNull()?.status == STATUS_REJECTED }
            val refused =
                store.await {
                    it.waiting
                        .singleOrNull()
                        ?.row
                        ?.rejected == true
                }
            assertTrue(
                refused.waiting
                    .single()
                    .row.canRetry,
            )
            store.discardWaiting(
                refused.waiting
                    .single()
                    .row.id,
            )
            store.await { it.waiting.isEmpty() }
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }

    @Test
    fun aSectionWhoseCommentsWereNeverKeptSaysSoWithoutAnErrorScreenAndWithoutAFalseNoComments() =
        runTest {
            setup()
            server.offline = true
            val store = CommentsStore(app, "task", "t7")
            val state = store.await { !it.loading }
            assertEquals(tr("m_offline_unavailable"), state.error?.message)
            assertTrue(state.rows.isEmpty())
            store.close()
        }

    @Test
    fun theCommentsOfASectionSeenOnlineAreShownOfflineWithTheNote() =
        runTest {
            setup()
            server.on("GET", "/api/v1/comments", page(commentJson("c1", "Seen", "task", "t1")))
            val online = CommentsStore(app, "task", "t1")
            online.await { it.rows.isNotEmpty() }
            online.close()
            server.offline = true
            val store = CommentsStore(app, "task", "t1")
            val state = store.await { !it.loading && it.rows.isNotEmpty() }
            assertNull(state.error)
            assertTrue(state.offlineText.orEmpty().isNotBlank(), state.toString())
            store.close()
        }

    @Test
    fun anOlderServerIsCalledDirectlyForAComment() =
        runTest {
            setup(features = null)
            server.on("POST", "/api/v1/comments", commentJson("c1", "Looks bad", "task", "t1"), HttpStatusCode.Created)
            val store = CommentsStore(app, "task", "t1")
            store.await { !it.loading }
            val (job, seen) = collectTopics(app)
            store.add("Looks bad")
            store.await { it.added == 1 }
            seen.awaitValue { "comments" in it }
            assertNull(server.requestsTo("POST", "/api/v1/comments").single().headers["idempotency-key"])
            assertEquals(listOf("comments"), seen.value.filter { it != "reconnected" })
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            store.close()
        }
}

private class DefectDetailHolder(
    private val store: ch.orellbuehler.hauswart.feature.defects.DefectDetailStore,
) {
    fun waitingTextOf(): String? = store.value.waitingText

    companion object {
        suspend fun open(app: ch.orellbuehler.hauswart.HauswartApp): DefectDetailHolder {
            val store =
                ch.orellbuehler.hauswart.feature.defects
                    .DefectDetailStore(app, "d1")
            store.await { it.view != null }
            return DefectDetailHolder(store)
        }
    }
}
