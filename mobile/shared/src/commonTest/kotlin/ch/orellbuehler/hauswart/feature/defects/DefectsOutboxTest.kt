package ch.orellbuehler.hauswart.feature.defects

import ch.orellbuehler.hauswart.feature.files.formatBytes
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.roomJson
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.DraftFiles
import ch.orellbuehler.hauswart.offline.OfflineFiles
import ch.orellbuehler.hauswart.offline.OutboxItem
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.offline.collectTopics
import ch.orellbuehler.hauswart.offline.rejectionTextOf
import ch.orellbuehler.hauswart.offline.sendUntil
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** New defects with photos, status changes and correspondence: through the outbox, kept offline, sent once, called directly on an older server. */
class DefectsOutboxTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val outbox = app.outbox

    @AfterTest
    fun tearDown() = server.close()

    private fun page(vararg items: String) = """{"items":[${items.joinToString(",")}],"nextCursor":null}"""

    private fun setup(features: List<String>? = SYNC_FEATURES) {
        server.household(features = features)
        server.on("GET", "/api/v1/defects", page(defectJson("d1", 1, "Scratch in the floor")))
        server.on("GET", "/api/v1/defects/d1", defectDetailJson("d1", 1, "Scratch in the floor"))
        server.on("GET", "/api/v1/rooms", page(roomJson("r1", "Kitchen")))
        server.on("GET", "/api/v1/assets", page(assetJson("a1", "Boiler")))
        server.on("GET", "/api/v1/contacts", page())
        server.on("GET", "/api/v1/comments", page())
        server.on("GET", "/api/v1/attachments", page())
    }

    private val jpeg = byteArrayOf(-1, -40, -1, -32, 1, 2, 3)

    @Test
    fun aStatusChangeGoesThroughTheOutboxPinnedToTheDateOfTheForm() =
        runTest {
            setup()
            server.on("POST", "/api/v1/defects/d1/status", defectDetailJson("d1", status = "reported"))
            val store = DefectStatusStore(app, "d1", "reported")
            val initial = assertNotNull(store.await { it.initial != null }.initial)
            val (job, seen) = collectTopics(app)
            store.save(initial.copy(text = "Told the landlord"))
            val done = store.await { it.done }
            assertEquals(false, done.queued)
            assertEquals(defectStatusToast("reported"), done.doneMessage)
            seen.awaitValue { "tasks" in it }
            assertEquals(listOf("defects", "tasks"), seen.value.filter { it != "reconnected" })
            val sent = server.requestsTo("POST", "/api/v1/defects/d1/status").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals("reported", sent.json["status"]?.jsonPrimitive?.content)
            assertEquals(initial.date, sent.json["reportedOn"]?.jsonPrimitive?.content)
            assertEquals("Told the landlord", sent.json["note"]?.jsonPrimitive?.content)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            store.close()
        }

    @Test
    fun aStatusChangeTheServerRefusesIsTheErrorOfTheSheetAndLeavesNothingBehind() =
        runTest {
            setup()
            server.onError("POST", "/api/v1/defects/d1/status", HttpStatusCode.Conflict, "conflict", "Already has this status")
            val store = DefectStatusStore(app, "d1", "reported")
            val initial = assertNotNull(store.await { it.initial != null }.initial)
            store.save(initial)
            assertEquals("Already has this status", store.await { it.error != null }.error?.message)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }

    @Test
    fun aStatusChangeEnteredOfflineWaitsOnTheDefectAndIsSentOnceAfterwards() =
        runTest {
            setup()
            val detail = DefectDetailStore(app, "d1")
            detail.await { it.view != null }
            val store = DefectStatusStore(app, "d1", "in_progress")
            val initial = assertNotNull(store.await { it.initial != null }.initial)
            server.offline = true
            store.save(initial)
            val done = store.await { it.done }
            assertTrue(done.queued)
            assertEquals(tr("m_outbox_queued_change"), done.doneMessage)
            val waiting = detail.await { it.statusWaiting }
            assertEquals(tr("m_outbox_waiting"), waiting.waitingText)
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("defects/d1", item.target)
            assertEquals(
                tr("m_outbox_label_defect_status", "title" to "Scratch in the floor", "status" to defectStatusLabel("in_progress")),
                item.label?.text(),
            )

            // a second change is not offered while one waits
            val again = DefectStatusStore(app, "d1", "reported")
            again.await { it.initial != null }
            again.save(assertNotNull(again.value.initial))
            assertEquals(tr("m_outbox_waiting"), again.await { it.error != null }.error?.message)

            server.on("POST", "/api/v1/defects/d1/status", defectDetailJson("d1", status = "in_progress"))
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            val sent = server.requestsTo("POST", "/api/v1/defects/d1/status").single()
            assertEquals(item.key, sent.headers["idempotency-key"])
            assertEquals("in_progress", sent.json["status"]?.jsonPrimitive?.content)
            assertTrue(!detail.await { !it.statusWaiting && it.waitingText == null }.statusWaiting)
            detail.close()
            store.close()
            again.close()
        }

    @Test
    fun aStatusChangeTheServerRefusesAfterwardsShowsOnTheDefectWithItsReason() =
        runTest {
            setup()
            val detail = DefectDetailStore(app, "d1")
            detail.await { it.view != null }
            val store = DefectStatusStore(app, "d1", "reported")
            val initial = assertNotNull(store.await { it.initial != null }.initial)
            server.offline = true
            store.save(initial)
            store.await { it.done }
            server.onError("POST", "/api/v1/defects/d1/status", HttpStatusCode.Conflict, "conflict", "Defect is already reported")
            server.offline = false
            outbox.sendUntil { it.items.singleOrNull()?.status == STATUS_REJECTED }
            val state = detail.await { it.refusedText != null }
            assertTrue(state.refusedText.orEmpty().contains("Defect is already reported"))
            // the refused item stays under the defect, and a new status can be chosen again
            assertTrue(!state.statusWaiting)
            detail.close()
            store.close()
        }

    private fun requestsOfTheDefect() =
        server.requests
            .filter { it.method != "GET" && it.path.startsWith("/api/v1/defects/d1") }
            .map { it.method + " " + it.path.removePrefix("/api/v1/defects/d1") }

    @Test
    fun aResolutionThatChangedIsSentAfterTheFixedStatusAsOnTheWeb() =
        runTest {
            setup()
            server.on("POST", "/api/v1/defects/d1/status", defectDetailJson("d1", status = "fixed"))
            server.on("PATCH", "/api/v1/defects/d1", defectJson("d1", resolution = "Replaced the board"))
            val store = DefectStatusStore(app, "d1", "fixed")
            val initial = assertNotNull(store.await { it.initial != null }.initial)
            store.save(initial.copy(text = "Replaced the board"))
            val done = store.await { it.done }
            assertEquals(false, done.queued)
            assertEquals(defectStatusToast("fixed"), done.doneMessage)
            assertEquals(listOf("POST /status", "PATCH "), requestsOfTheDefect())
            val patch = server.requestsTo("PATCH", "/api/v1/defects/d1").single()
            assertEquals("Replaced the board", patch.json["resolutionMd"]?.jsonPrimitive?.content)
            assertNull(patch.headers["idempotency-key"])
            assertEquals(
                initial.date,
                server
                    .requestsTo("POST", "/api/v1/defects/d1/status")
                    .single()
                    .json["fixedOn"]
                    ?.jsonPrimitive
                    ?.content,
            )
            store.close()
        }

    @Test
    fun aResolutionThatFailsAfterTheStatusChangedIsANoticeNotAnError() =
        runTest {
            setup()
            server.on("POST", "/api/v1/defects/d1/status", defectDetailJson("d1", status = "fixed"))
            server.onError("PATCH", "/api/v1/defects/d1", HttpStatusCode.Forbidden, "forbidden", "Not allowed")
            val store = DefectStatusStore(app, "d1", "fixed")
            val initial = assertNotNull(store.await { it.initial != null }.initial)
            store.save(initial.copy(text = "Replaced the board"))
            val done = store.await { it.done }
            assertNull(done.error)
            assertEquals(tr("defect_resolution_failed", "error" to "Not allowed"), done.doneMessage)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            store.close()
        }

    @Test
    fun aFixedStatusWithTheResolutionAsItWasIsKeptOfflineAndNothingIsPatched() =
        runTest {
            setup()
            val store = DefectStatusStore(app, "d1", "fixed")
            val initial = assertNotNull(store.await { it.initial != null }.initial)
            server.offline = true
            store.save(initial)
            val done = store.await { it.done }
            assertTrue(done.queued)
            assertTrue(!done.resolutionNeedsConnection)
            assertEquals(tr("m_outbox_queued_change"), done.doneMessage)
            server.on("POST", "/api/v1/defects/d1/status", defectDetailJson("d1", status = "fixed"))
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            assertEquals(listOf("POST /status"), requestsOfTheDefect())
            store.close()
        }

    @Test
    fun aChangedResolutionOfflineSaysItNeedsAConnectionAndKeepsOnlyTheStatusWhenAsked() =
        runTest {
            setup()
            val store = DefectStatusStore(app, "d1", "fixed")
            val initial = assertNotNull(store.await { it.initial != null }.initial)
            val form = initial.copy(text = "Replaced the board")
            server.offline = true
            store.save(form)
            val asked = store.await { it.resolutionNeedsConnection }
            assertTrue(!asked.saving && !asked.done)
            // nothing was kept before the person decided
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            store.dismissResolutionNotice()
            assertTrue(!store.value.resolutionNeedsConnection)
            store.save(form)
            store.await { it.resolutionNeedsConnection }
            store.saveWithoutResolution(form)
            val done = store.await { it.done }
            assertTrue(done.queued)
            assertEquals(tr("m_defect_resolution_not_saved"), done.doneMessage)
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("defects/d1", item.target)
            server.on("POST", "/api/v1/defects/d1/status", defectDetailJson("d1", status = "fixed"))
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            assertEquals(listOf("POST /status"), requestsOfTheDefect())
            val sent = server.requestsTo("POST", "/api/v1/defects/d1/status").single()
            assertEquals("Replaced the board", sent.json["note"]?.jsonPrimitive?.content)
            store.close()
        }

    @Test
    fun aCorrespondenceEntryEnteredOfflineIsSentOnce() =
        runTest {
            setup()
            val store = DefectCorrespondenceStore(app, "d1")
            app.household.get()
            server.offline = true
            store.save(DefectCorrespondenceForm(body = "Letter sent", reference = "R-1"))
            assertTrue(store.await { it.done }.queued)
            server.on(
                "POST",
                "/api/v1/defects/d1/events",
                """{"id":"e9","defectId":"d1","at":"2026-11-02T09:00:00.000Z","userId":null,"userName":null,"type":"correspondence","fromStatus":null,"toStatus":null,"bodyMd":"Letter sent","externalRef":"R-1"}""",
                HttpStatusCode.Created,
            )
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            val sent = server.requestsTo("POST", "/api/v1/defects/d1/events").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals("R-1", sent.json["externalRef"]?.jsonPrimitive?.content)
            store.close()
        }

    @Test
    fun anOlderServerIsCalledDirectlyForAStatusChangeAndAnEntry() =
        runTest {
            setup(features = null)
            server.on("POST", "/api/v1/defects/d1/status", defectDetailJson("d1", status = "reported"))
            server.on(
                "POST",
                "/api/v1/defects/d1/events",
                """{"id":"e9","defectId":"d1","at":"2026-11-02T09:00:00.000Z","userId":null,"userName":null,"type":"correspondence","fromStatus":null,"toStatus":null,"bodyMd":"x","externalRef":null}""",
                HttpStatusCode.Created,
            )
            val status = DefectStatusStore(app, "d1", "reported")
            val initial = assertNotNull(status.await { it.initial != null }.initial)
            val (job, seen) = collectTopics(app)
            status.save(initial)
            status.await { it.done }
            seen.awaitValue { "tasks" in it }
            assertNull(server.requestsTo("POST", "/api/v1/defects/d1/status").single().headers["idempotency-key"])
            assertEquals(listOf("defects", "tasks"), seen.value.filter { it != "reconnected" })
            val entry = DefectCorrespondenceStore(app, "d1")
            entry.save(DefectCorrespondenceForm(body = "x"))
            assertEquals(false, entry.await { it.done }.queued)
            assertNull(server.requestsTo("POST", "/api/v1/defects/d1/events").single().headers["idempotency-key"])
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            status.close()
            entry.close()
        }

    @Test
    fun aNewDefectWithoutPhotosWaitsAsARowAboveTheListAndHidesTheEmptyState() =
        runTest {
            setup()
            server.on("GET", "/api/v1/defects", page())
            val list = DefectsListStore(app)
            assertTrue(list.await { !it.loading }.showEmpty)
            val store = DefectEditStore(app, null, null, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            server.offline = true
            store.save(blank.copy(title = "Dripping tap"))
            assertTrue(store.await { it.queued }.queued)
            assertNull(store.value.savedId)
            val state = list.await { it.pending.rows.isNotEmpty() }
            assertTrue(!state.showEmpty)
            server.on("POST", "/api/v1/defects", defectJson("d9", 9, "Dripping tap"), HttpStatusCode.Created)
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            val sent = server.requestsTo("POST", "/api/v1/defects").single()
            assertEquals("Dripping tap", sent.json["title"]?.jsonPrimitive?.content)
            assertEquals(blank.discoveredOn, sent.json["discoveredOn"]?.jsonPrimitive?.content)
            list.close()
            store.close()
        }

    private val drafts get() = Path(server.offlineDirectory, "drafts")

    private fun draftFiles() = OfflineFiles.list(drafts).map { it.name }

    private fun blobs() = OfflineFiles.list(Path(server.offlineDirectory, "outbox")).filter { it.name.endsWith(".bin") }

    private suspend fun DefectEditStore.photo(
        name: String,
        bytes: ByteArray = jpeg,
    ) {
        val before = value.photos.size
        addPhoto(name, "image/jpeg", bytes)
        await { it.photos.size > before }
    }

    @Test
    fun aNewDefectWithTwoPhotosOfflineWaitsAndIsCreatedOnceThenTheTwoPhotosGoToIt() =
        runTest {
            setup()
            val list = DefectsListStore(app)
            list.await { !it.loading }
            val store = DefectEditStore(app, null, null, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            assertTrue(store.value.photosEnabled)
            store.photo("a.jpg")
            store.photo("b.jpg")
            // the bytes are on the device, not in the store: only names, types, sizes and paths are in its state
            assertEquals(2, draftFiles().size)
            assertEquals(listOf("a.jpg", "b.jpg"), store.value.photos.map { it.name })
            assertEquals(listOf(jpeg.size.toLong(), jpeg.size.toLong()), store.value.photos.map { it.size })
            server.offline = true
            store.save(blank.copy(title = "Dripping tap"))
            assertTrue(store.await { it.queued }.queued)
            // handed to the outbox by moving: nothing is left in the drafts, the two files are in the outbox
            assertEquals(emptyList(), draftFiles())
            assertEquals(2, blobs().size)
            assertTrue(store.value.photos.isEmpty())
            val row =
                list
                    .await { it.pending.rows.isNotEmpty() }
                    .pending.rows
                    .single()
            assertTrue(row.title.contains("Dripping tap"))

            server.on("POST", "/api/v1/defects", defectJson("d9", 9, "Dripping tap"), HttpStatusCode.Created)
            server.on("POST", "/api/v1/attachments", attachmentJson("f1", ownerId = "d9"), HttpStatusCode.Created)
            server.offline = false
            outbox.sendUntil { it.items.isEmpty() }
            val key = server.requestsTo("POST", "/api/v1/defects").single().headers["idempotency-key"]
            val uploads = server.requestsTo("POST", "/api/v1/attachments")
            assertEquals(listOf("$key:f0", "$key:f1"), uploads.map { it.headers["idempotency-key"] })
            assertTrue(uploads.all { "d9" in it.body })
            list.close()
            store.close()
        }

    @Test
    fun aNewDefectWhoseCreateGotThroughAndWhosePhotosWaitIsOnlyTheRealDefectWithAHintOnIt() =
        runTest {
            setup()
            server.on("POST", "/api/v1/defects", defectJson("d9", 9, "Dripping tap"), HttpStatusCode.Created)
            server.offline = false
            val list = DefectsListStore(app)
            list.await { !it.loading }
            val store = DefectEditStore(app, null, null, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            store.photo("a.jpg")
            // the create is answered, the photo upload gets no answer: the item stays, partial
            server.on("POST", "/api/v1/attachments", "gateway", HttpStatusCode.ServiceUnavailable)
            store.save(blank.copy(title = "Dripping tap"))
            store.await { it.queued }
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("d9", item.createdId)
            server.on("GET", "/api/v1/defects", page(defectJson("d9", 9, "Dripping tap")))
            list.refresh()
            val shown = list.await { it.rows.map { r -> r.id } == listOf("d9") }
            // one row, the defect; no second "new defect" row for the same thing
            assertEquals(listOf("d9"), shown.rows.map { it.id })
            assertTrue(shown.pending.rows.isEmpty(), shown.pending.toString())
            assertEquals(tr("m_outbox_waiting"), shown.rows.single().waitingText)
            list.close()
            store.close()
        }

    @Test
    fun aNewDefectWithAPhotoOnlineClosesTheFormOnTheDefect() =
        runTest {
            setup()
            server.on("POST", "/api/v1/defects", defectJson("d9", 9, "Dripping tap"), HttpStatusCode.Created)
            server.on("POST", "/api/v1/attachments", attachmentJson("f1", ownerId = "d9"), HttpStatusCode.Created)
            val store = DefectEditStore(app, null, null, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            store.photo("a.jpg")
            store.save(blank.copy(title = "Dripping tap"))
            assertEquals("d9", store.await { it.savedId != null }.savedId)
            assertEquals(1, server.requestsTo("POST", "/api/v1/attachments").size)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertEquals(emptyList(), draftFiles())
            store.close()
        }

    @Test
    fun aPhotoTheServerRefusesLeavesTheDefectCreatedAndTheReasonUnderIt() =
        runTest {
            setup()
            server.on("POST", "/api/v1/defects", defectJson("d9", 9, "Dripping tap"), HttpStatusCode.Created)
            server.onError("POST", "/api/v1/attachments", HttpStatusCode.BadRequest, "invalid_request", "Not an image")
            val store = DefectEditStore(app, null, null, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            store.photo("a.jpg")
            store.save(blank.copy(title = "Dripping tap"))
            assertEquals("d9", store.await { it.savedId != null }.savedId)
            val item: OutboxItem =
                outbox.state.value.items
                    .single()
            assertEquals(STATUS_REJECTED, item.status)
            assertEquals("d9", item.createdId)
            server.on("GET", "/api/v1/defects/d9", defectDetailJson("d9", 9, "Dripping tap"))
            val detail = DefectDetailStore(app, "d9")
            val shown = detail.await { it.refusedText != null }
            val reason = tr("m_outbox_photos_missing", "message" to tr("m_error_invalid_request"))
            assertEquals(reason, rejectionTextOf(item))
            assertEquals(tr("m_outbox_task_refused_reason", "message" to reason), shown.refusedText)
            detail.close()
            store.close()
        }

    @Test
    fun aCreateTheServerRefusesGivesThePhotosBackToTheFormToCorrectAndSendAgain() =
        runTest {
            setup()
            server.onError("POST", "/api/v1/defects", HttpStatusCode.Conflict, "conflict", "Title is too long")
            val store = DefectEditStore(app, null, null, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            store.photo("a.jpg")
            store.save(blank.copy(title = "Dripping tap"))
            assertEquals("Title is too long", store.await { it.error != null }.error?.message)
            // nothing is waiting, and the photo is still the form's: on the device, in its list
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertEquals(1, store.value.photos.size)
            assertEquals(1, draftFiles().size)
            assertEquals(emptyList(), blobs())
            server.on("POST", "/api/v1/defects", defectJson("d9", 9, "Dripping tap"), HttpStatusCode.Created)
            server.on("POST", "/api/v1/attachments", attachmentJson("f1", ownerId = "d9"), HttpStatusCode.Created)
            store.save(blank.copy(title = "Tap"))
            assertEquals("d9", store.await { it.savedId != null }.savedId)
            assertEquals(1, server.requestsTo("POST", "/api/v1/attachments").size)
            store.close()
        }

    @Test
    fun photosThatAreNotImagesOrTooManyAreNotTakenAndSayWhy() =
        runTest {
            setup()
            val store = DefectEditStore(app, null, null, null)
            store.await { it.initial != null }
            store.addPhoto("x.exe", "application/x-msdownload", jpeg)
            assertEquals(tr("attach_error_unsupported_type"), store.await { it.photoError != null }.photoError)
            assertTrue(store.value.photos.isEmpty())
            // a refused file is not left behind
            assertEquals(emptyList(), draftFiles())
            repeat(DEFECT_PHOTOS_MAX) { store.photo("p$it.jpg") }
            assertEquals(DEFECT_PHOTOS_MAX, store.value.photos.size)
            store.addPhoto("more.jpg", "image/jpeg", jpeg)
            assertEquals(
                tr("m_defect_photos_max", "count" to DEFECT_PHOTOS_MAX),
                store.await { it.photoError == tr("m_defect_photos_max", "count" to DEFECT_PHOTOS_MAX) }.photoError,
            )
            assertEquals(DEFECT_PHOTOS_MAX, draftFiles().size)
            store.removePhoto(0)
            assertEquals(DEFECT_PHOTOS_MAX - 1, store.value.photos.size)
            // removing a photo deletes its file
            assertEquals(DEFECT_PHOTOS_MAX - 1, draftFiles().size)
            store.discardPhotos()
            assertEquals(emptyList(), draftFiles())
            assertTrue(store.value.photos.isEmpty())
            store.close()
        }

    @Test
    fun theSumOfThePhotosAndWhatAlreadyWaitsIsCheckedWhenAPhotoIsAddedNotWhenTheFormIsSaved() =
        runTest {
            setup()
            val store = DefectEditStore(app, null, null, null)
            store.await { it.initial != null }
            outbox.blobCap = jpeg.size * 2L + 1
            store.photo("a.jpg")
            store.photo("b.jpg")
            store.addPhoto("c.jpg", "image/jpeg", jpeg)
            val state = store.await { it.photoError != null }
            assertEquals(2, state.photos.size)
            assertEquals(tr("m_defect_photos_total", "max" to formatBytes(outbox.blobCap)), state.photoError)
            assertEquals(2, draftFiles().size)
            store.close()
        }

    @Test
    fun anOutboxThatCannotTakeTheItemWhileTheServerAnswersSendsTheDefectAndItsPhotosDirectly() =
        runTest {
            setup()
            server.on("POST", "/api/v1/defects", defectJson("d9", 9, "Dripping tap"), HttpStatusCode.Created)
            server.on("POST", "/api/v1/attachments", attachmentJson("f1", ownerId = "d9"), HttpStatusCode.Created)
            val store = DefectEditStore(app, null, null, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            store.photo("a.jpg")
            store.photo("b.jpg")
            outbox.blobCap = 1
            store.save(blank.copy(title = "Dripping tap"))
            assertEquals("d9", store.await { it.savedId != null }.savedId)
            val key = server.requestsTo("POST", "/api/v1/defects").single().headers["idempotency-key"]
            assertNotNull(key)
            assertEquals(
                listOf("$key:f0", "$key:f1"),
                server.requestsTo("POST", "/api/v1/attachments").map { it.headers["idempotency-key"] },
            )
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertEquals(emptyList(), draftFiles())
            assertEquals(emptyList(), blobs())
            store.close()
        }

    @Test
    fun aDirectSendWhoseSecondPhotoFailsIsRepeatedWithoutASecondDefect() =
        runTest {
            setup()
            server.on("POST", "/api/v1/defects", defectJson("d9", 9, "Dripping tap"), HttpStatusCode.Created)
            server.on("POST", "/api/v1/attachments", attachmentJson("f1", ownerId = "d9"), HttpStatusCode.Created)
            val store = DefectEditStore(app, null, null, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            store.photo("a.jpg")
            outbox.blobCap = 1
            server.onError("POST", "/api/v1/attachments", HttpStatusCode.InternalServerError, "internal", "Disk full")
            val form = blank.copy(title = "Dripping tap")
            store.save(form)
            store.await { it.error != null }
            // the photo is still the form's; saving again repeats the same keys
            assertEquals(1, store.value.photos.size)
            server.on("POST", "/api/v1/attachments", attachmentJson("f1", ownerId = "d9"), HttpStatusCode.Created)
            store.save(form)
            assertEquals("d9", store.await { it.savedId != null }.savedId)
            val keys = server.requestsTo("POST", "/api/v1/defects").map { it.headers["idempotency-key"] }
            assertEquals(2, keys.size)
            assertEquals(1, keys.toSet().size)
            assertEquals(emptyList(), draftFiles())
            store.close()
        }

    @Test
    fun aFullOutboxWithNoAnswerFromTheServerSaysWhyAndKeepsThePhotos() =
        runTest {
            setup()
            val store = DefectEditStore(app, null, null, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            store.photo("a.jpg")
            outbox.blobCap = 1
            server.offline = true
            store.save(blank.copy(title = "Dripping tap"))
            assertEquals(tr("m_outbox_full_bytes"), store.await { it.error != null }.error?.message)
            assertEquals(1, store.value.photos.size)
            assertEquals(1, draftFiles().size)
            store.close()
        }

    @Test
    fun aPhotoThatArrivesBeforeTheFormHasLoadedIsNotDropped() =
        runTest {
            setup()
            val path = assertNotNull(app.drafts.write("photo.jpg", jpeg))
            val store = DefectEditStore(app, null, null, null)
            // the store is brand new, as after the app was recreated: the camera's file is adopted all the same, and only once
            store.adoptPhoto(path)
            store.adoptPhoto(path)
            val state = store.await { it.photos.isNotEmpty() && it.initial != null }
            assertEquals(listOf(path), state.photos.map { it.path })
            assertEquals("photo.jpg", state.photos.single().name)
            assertTrue(state.photosEnabled)
            store.close()
        }

    @Test
    fun aDraftOfAFormNobodySavedIsRemovedWhenTheAppStartsOnceItIsADayOld() =
        runTest {
            // the app's own start sweeps the folder too: let it finish before anything is written, or it meets a file half written
            server.awaitUntil { app.drafts.sweeps > 0 }
            val recent = assertNotNull(app.drafts.write("recent.jpg", jpeg))
            app.drafts.clock = { 1_000L }
            val old = assertNotNull(app.drafts.write("older.jpg", jpeg))
            app.drafts.clock = { nowMillis() }
            // what a crash left half written goes too, once it cannot be a file that is being written
            val half = Path(drafts, "${nowMillis() - DraftFiles.PART_AGE_MS - 1_000}-9-x.jpg.part")
            SystemFileSystem.sink(half).buffered().use { it.write(jpeg) }
            val restarted = TestApp(offlineDirectory = server.offlineDirectory, settings = server.settings, secure = server.secure)
            try {
                server.awaitUntil { draftFiles() == listOf(Path(recent).name) }
                assertTrue(!SystemFileSystem.exists(Path(old)) && !SystemFileSystem.exists(half))
            } finally {
                restarted.close()
            }
        }

    @Test
    fun signingOutRemovesTheDrafts() =
        runTest {
            setup()
            assertNotNull(app.drafts.write("photo.jpg", jpeg))
            app.signOut()
            server.awaitUntil { draftFiles().isEmpty() }
        }

    @Test
    fun anOlderServerOffersNoPhotosAndCreatesTheDefectDirectly() =
        runTest {
            setup(features = null)
            server.on("POST", "/api/v1/defects", defectJson("d9", 9, "Dripping tap"), HttpStatusCode.Created)
            val store = DefectEditStore(app, null, null, null)
            val blank = assertNotNull(store.await { it.initial != null }.initial)
            assertTrue(!store.value.photosEnabled)
            store.save(blank.copy(title = "Dripping tap"))
            assertEquals("d9", store.await { it.savedId != null }.savedId)
            assertNull(server.requestsTo("POST", "/api/v1/defects").single().headers["idempotency-key"])
            store.close()
        }
}
