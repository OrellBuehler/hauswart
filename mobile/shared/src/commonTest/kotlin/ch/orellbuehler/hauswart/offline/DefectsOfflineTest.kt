package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.feature.attachments.AttachmentKeys
import ch.orellbuehler.hauswart.feature.attachments.AttachmentsStore
import ch.orellbuehler.hauswart.feature.comments.CommentKeys
import ch.orellbuehler.hauswart.feature.comments.CommentsStore
import ch.orellbuehler.hauswart.feature.defects.DefectCorrespondenceForm
import ch.orellbuehler.hauswart.feature.defects.DefectCorrespondenceStore
import ch.orellbuehler.hauswart.feature.defects.DefectDetailStore
import ch.orellbuehler.hauswart.feature.defects.DefectEditStore
import ch.orellbuehler.hauswart.feature.defects.DefectStatusStore
import ch.orellbuehler.hauswart.feature.defects.DefectsListStore
import ch.orellbuehler.hauswart.feature.defects.attachmentJson
import ch.orellbuehler.hauswart.feature.defects.commentJson
import ch.orellbuehler.hauswart.feature.defects.defectDetailJson
import ch.orellbuehler.hauswart.feature.defects.defectJson
import ch.orellbuehler.hauswart.feature.documentlinks.DocumentLinksStore
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.tasks.page
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TestTimeSource

/**
 * The defect screens, with their comments and files, open without a connection from what a pass of the replica kept although nobody ever
 * opened them (the second app has the folder of the first and no connection at all); and the copy of about twenty defects stays cheap.
 */
class DefectsOfflineTest {
    private val first = TestApp().also { it.signIn() }
    private val second = TestApp(offlineDirectory = first.offlineDirectory, settings = first.settings, secure = first.secure)

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @AfterTest
    fun tearDown() {
        second.close()
        first.close()
    }

    private suspend fun copyThenGoOffline() {
        ReplicaWorld(first).publish()
        first.app.replica.syncAndAwait()
        assertTrue(first.app.replica.state.value.firstCopyDone)
        second.offline = true
    }

    @Test
    fun theDefectScreensOpenFromTheCopyWithTheirDiscussionAndFiles() =
        runTest {
            copyThenGoOffline()
            val list = DefectsListStore(second.app)
            val listed = list.await { !it.loading && it.total > 0 }
            assertNull(listed.error)
            assertTrue(listed.offlineText.orEmpty().isNotBlank())
            assertEquals(listOf("d1"), listed.rows.map { it.id })
            assertEquals(2, listed.total)

            val detail = DefectDetailStore(second.app, "d1")
            val shown = detail.await { it.view != null }
            assertTrue(shown.offlineText.orEmpty().isNotBlank())
            assertEquals("Scratch in the floor", shown.view?.title)
            val closed = DefectDetailStore(second.app, "d2")
            assertEquals("Old stain", closed.await { it.view != null }.view?.title)

            val status = DefectStatusStore(second.app, "d1", "reported")
            val sheet = status.await { it.initial != null }
            assertNull(sheet.loadError)
            assertTrue(sheet.offlineText.orEmpty().isNotBlank())

            val form = DefectEditStore(second.app, null, null, null)
            val choices = form.await { it.initial != null }
            assertNull(choices.loadError)
            assertTrue(choices.offlineText.orEmpty().isNotBlank())
            assertTrue(choices.rooms.any { it.label == "Kitchen" })

            val comments = CommentsStore(second.app, "defect", "d1")
            val discussion = comments.await { !it.loading }
            assertNull(discussion.error)
            assertEquals(listOf("cm1"), discussion.rows.map { it.id })
            // the defect's screen says how old the copy is; the thread of the same defect does not say it a second time
            assertNull(discussion.offlineText)
            val quiet = CommentsStore(second.app, "defect", "d2")
            val none = quiet.await { !it.loading }
            assertNull(none.error)
            assertTrue(none.rows.isEmpty())

            val files = AttachmentsStore(second.app, "defect", "d1")
            val kept = files.await { !it.loading }
            assertNull(kept.error)
            assertEquals(listOf("at1"), kept.rows.map { it.id })
            assertEquals(tr("m_offline_unavailable"), kept.rows.single().unavailableText)
            listOf(list, detail, closed, status, form, comments, quiet, files).forEach { it.close() }
        }

    @Test
    fun aStatusChangeOnADefectOpenedFromTheCopyWaitsAndACorrespondenceEntryToo() =
        runTest {
            copyThenGoOffline()
            val detail = DefectDetailStore(second.app, "d1")
            detail.await { it.view != null }
            val status = DefectStatusStore(second.app, "d1", "reported")
            val initial = assertNotNull(status.await { it.initial != null }.initial)
            status.save(initial)
            assertTrue(status.await { it.done }.queued)
            assertEquals(tr("m_outbox_waiting"), detail.await { it.statusWaiting }.waitingText)
            val entry = DefectCorrespondenceStore(second.app, "d1")
            entry.save(DefectCorrespondenceForm(body = "Letter"))
            assertTrue(entry.await { it.done }.queued)
            assertEquals(
                tr("m_outbox_waiting_count", "count" to 2),
                detail
                    .await {
                        it.waitingText ==
                            tr("m_outbox_waiting_count", "count" to 2)
                    }.waitingText,
            )
            detail.close()
            status.close()
            entry.close()
        }

    @Test
    fun theCommentsOfAnotherKindAreKeptOnlyWhenTheSectionWasSeenAndOtherwiseSayTheyAreNotAvailable() =
        runTest {
            copyThenGoOffline()
            val task = CommentsStore(second.app, "task", "t1")
            val state = task.await { !it.loading }
            assertEquals(tr("m_offline_unavailable"), state.error?.message)
            assertTrue(state.rows.isEmpty())
            task.close()
        }

    @Test
    fun theDocumentLinksOfAThingDoNotTakeItsScreenDownWithoutAConnection() =
        runTest {
            copyThenGoOffline()
            val links = DocumentLinksStore(second.app, "defect", "d1")
            val state = links.await { !it.loading }
            assertNull(state.error)
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            links.close()
        }

    private fun defectRequests(
        world: ReplicaWorld,
        from: Int,
    ) = world.since(from).filter { "/defects" in it || "/comments" in it || "/attachments" in it }

    @Test
    fun theCopyOfTwentyDefectsStaysCheapAndDoesNotReadTheOpenOnesAgainForEveryMoveOfTheToken() =
        runTest {
            val world = ReplicaWorld(first)
            val ids = (1..20).map { "x$it" }
            val touched = mutableSetOf<String>()
            // x1..x8 need attention (x1..x4 have a comment), x9..x20 are closed
            world.extend = { server ->
                val rows =
                    ids.mapIndexed { n, id ->
                        defectJson(
                            id,
                            n + 1,
                            "Defect $id",
                            status = if (n < 8) "open" else "fixed",
                            comments = if (n < 4) 1 else 0,
                            updatedAt = if (id in touched) "2026-12-01T08:00:00.000Z" else "2026-11-01T08:00:00.000Z",
                        )
                    }
                server.on("GET", "/api/v1/defects", page(*rows.toTypedArray()))
                ids.forEachIndexed { n, id ->
                    server.on(
                        "GET",
                        "/api/v1/defects/$id",
                        defectDetailJson(
                            id,
                            n + 1,
                            "Defect $id",
                            status =
                                if (n <
                                    8
                                ) {
                                    "open"
                                } else {
                                    "fixed"
                                },
                        ),
                    )
                }
                server.on("GET", "/api/v1/comments", page(commentJson("cm1", "Called")))
                server.on("GET", "/api/v1/attachments", page(attachmentJson("at1")))
            }
            world.publish()
            val replica = first.app.replica
            var clockMs = 1_000_000L
            val time = TestTimeSource()
            replica.clock = { clockMs }
            replica.useTimeSource(time)
            replica.sleep = {
                clockMs += it
                time += it.milliseconds
            }
            var before = first.requests.size
            replica.syncAndAwait()
            val firstPass = defectRequests(world, before)
            // the list, then per defect its details and its files, and the discussion of the four that have one
            assertEquals(1 + 20 * 2 + 4, firstPass.size, firstPass.toString())

            before = first.requests.size
            replica.syncAndAwait()
            assertEquals(listOf("GET /api/v1/sync/state"), world.since(before))

            // defects are not date dependent: a new day moves no token of theirs
            world.today = "2026-11-22"
            world.move("tasks")
            before = first.requests.size
            replica.syncAndAwait()
            assertTrue(defectRequests(world, before).isEmpty(), defectRequests(world, before).toString())

            // the token moves (it also does for a task, a room or a cost) and no row changed: the list, and the four defects fetched longest
            // ago (x1..x4: open ones come first, they have a discussion) - not every open one
            clockMs += 60_000
            before = first.requests.size
            world.move("defects")
            replica.syncAndAwait()
            val moved = defectRequests(world, before)
            assertEquals(1 + 4 * 3, moved.size, moved.toString())
            assertEquals(
                listOf("x1", "x2", "x3", "x4"),
                moved.filter { it.startsWith("GET /api/v1/defects/x") }.map { it.substringAfterLast('/') },
            )

            // the next move takes the next four, x5..x8 (no discussion)
            clockMs += 60_000
            before = first.requests.size
            world.move("defects")
            replica.syncAndAwait()
            val next = defectRequests(world, before)
            assertEquals(1 + 4 * 2, next.size, next.toString())
            assertEquals(
                listOf("x5", "x6", "x7", "x8"),
                next.filter { it.startsWith("GET /api/v1/defects/x") }.map { it.substringAfterLast('/') },
            )

            // a row that changed is fetched at once, whatever the order of the quota: its details and its files, then the four after it
            clockMs += 60_000
            touched += "x15"
            before = first.requests.size
            world.move("defects")
            replica.syncAndAwait()
            val changed = defectRequests(world, before)
            assertEquals(1 + 2 + 4 * 2, changed.size, changed.toString())
            assertEquals(1, changed.count { it == "GET /api/v1/defects/x15" })
            assertEquals(
                setOf("x9", "x10", "x11", "x12", "x15"),
                changed.filter { it.startsWith("GET /api/v1/defects/x") }.map { it.substringAfterLast('/') }.toSet(),
            )
        }

    @Test
    fun theCommentsAndFilesOfOtherKindsKeepTheirOwnAgeAfterAPassOfTheReplica() =
        runTest {
            val old = nowMillis() - 10L * 24 * 60 * 60 * 1000
            first.app.offline.clock = { old }
            val owner = assertNotNull(first.app.offlineOwner())
            assertTrue(first.app.offline.save("comments.task.t1", CommentKeys.OF.serializer, emptyList(), owner))
            assertTrue(first.app.offline.save("attachments.asset.a1", AttachmentKeys.OF.serializer, emptyList(), owner))
            first.app.offline.clock = { nowMillis() }
            copyThenGoOffline()
            // the replica checked the defects' own threads, not the ones of a task or a device
            assertNotNull(second.app.replica.verifiedAt("comments.defect.d1"))
            assertNotNull(second.app.replica.verifiedAt("attachments.defect.d1"))
            assertNull(second.app.replica.verifiedAt("comments.task.t1"))
            assertNull(second.app.replica.verifiedAt("attachments.asset.a1"))
            val thread = CommentsStore(second.app, "task", "t1")
            val state = thread.await { !it.loading }
            assertNull(state.error)
            assertEquals(offlineHint(second.app, old), state.offlineText)
            val files = AttachmentsStore(second.app, "asset", "a1")
            assertEquals(offlineHint(second.app, old), files.await { !it.loading }.offlineText)
            // a defect's own thread says nothing: the defect's screen says how old the copy is
            val own = CommentsStore(second.app, "defect", "d1")
            assertNull(own.await { !it.loading }.offlineText)
            listOf(thread, files, own).forEach { it.close() }
        }

    @Test
    fun anOwnWriteToTheCommentsOrFilesOfADefectFetchesThatDefectAgainAndNoOther() =
        runTest {
            assertEquals("defects/x2", Replica.ownerOf("comments/defect/x2"))
            assertEquals("defects/x2", Replica.ownerOf("attachments/defect/x2"))
            assertEquals("comments/task/x2", Replica.ownerOf("comments/task/x2"))
            assertEquals("defects/x2", Replica.ownerOf("defects/x2"))

            for (target in listOf("comments/defect/x2", "attachments/defect/x2")) {
                val world = ReplicaWorld(first)
                world.extend = { server ->
                    val rows = listOf("x1", "x2", "x3").mapIndexed { n, id -> defectJson(id, n + 1, "Defect $id", status = "open") }
                    server.on("GET", "/api/v1/defects", page(*rows.toTypedArray()))
                    listOf("x1", "x2", "x3").forEachIndexed { n, id ->
                        server.on("GET", "/api/v1/defects/$id", defectDetailJson(id, n + 1, "Defect $id", status = "open"))
                    }
                    server.on("GET", "/api/v1/comments", page())
                    server.on("GET", "/api/v1/attachments", page())
                }
                world.publish()
                val replica = first.app.replica
                replica.syncAndAwait()
                replica.detailQuota = 0
                replica.invalidate(target)
                val before = first.requests.size
                world.move("defects")
                replica.syncAndAwait()
                val fetched = defectRequests(world, before).filter { it.startsWith("GET /api/v1/defects/x") }
                assertEquals(listOf("GET /api/v1/defects/x2"), fetched, target)
            }
        }
}
