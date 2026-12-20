package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.feature.outbox.PendingStore
import ch.orellbuehler.hauswart.feature.tasks.ACTION_COMPLETE
import ch.orellbuehler.hauswart.feature.tasks.ACTION_SKIP
import ch.orellbuehler.hauswart.feature.tasks.ACTION_SNOOZE
import ch.orellbuehler.hauswart.feature.tasks.TaskActionStore
import ch.orellbuehler.hauswart.feature.tasks.completionJson
import ch.orellbuehler.hauswart.feature.tasks.detailJson
import ch.orellbuehler.hauswart.feature.tasks.taskJson
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.io.files.Path
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

@Serializable
private class Made(
    val id: String,
)

class OutboxRequestTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val outbox = app.outbox
    private val extra = mutableListOf<TestApp>()

    @AfterTest
    fun tearDown() {
        extra.forEach { it.app.background.cancel() }
        server.close()
    }

    private fun request(
        key: String = "request-key-0001",
        title: String = "Tropft",
        topics: List<String> = listOf("defects"),
        keyInBody: Boolean = false,
        target: String? = "defects/d0",
        uploads: List<OutboxUpload> = emptyList(),
        stampField: String? = null,
        withStampedField: Boolean = false,
    ) = OutboxRequest(
        path = "/api/v1/defects",
        body =
            buildJsonObject {
                put("title", title)
                if (withStampedField) put("completedAt", "2020-01-10T11:00:00Z")
            },
        topics = topics,
        label = OutboxLabel("m_outbox_label_task_complete", mapOf("title" to title)),
        key = key,
        keyInBody = keyInBody,
        target = target,
        uploads = uploads,
        stampField = stampField,
    )

    private fun posts() = server.requestsTo("POST", "/api/v1/defects")

    private fun photo(name: String) = OutboxUpload("defect", name, "image/jpeg", byteArrayOf(1, 2, 3))

    private fun restart(): TestApp {
        server.app.background.cancel()
        val again = TestApp(server.settings, server.secure, server.offlineDirectory)
        extra += again
        return again
    }

    @Test
    fun aRequestIsSentOnceWithItsKeyInTheHeader() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            assertNotNull(outbox.add(request()))
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            val sent = posts().single()
            assertEquals("request-key-0001", sent.headers["idempotency-key"])
            assertEquals("Tropft", sent.json["title"]!!.let { (it as JsonPrimitive).content })
            assertNull(sent.json["idempotencyKey"])
        }

    @Test
    fun theKeyGoesIntoTheBodyToo() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            outbox.add(request(keyInBody = true))
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            val sent = posts().single()
            assertEquals("request-key-0001", (sent.json["idempotencyKey"] as JsonPrimitive).content)
            assertEquals("request-key-0001", sent.headers["idempotency-key"])
        }

    @Test
    fun itemsOfAllKindsGoInTheOrderTheyWereMade() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            server.on("POST", "/api/v1/costs", costEntry("c1"), HttpStatusCode.Created)
            outbox.add(request(key = "request-key-0001", title = "eins"))
            outbox.addCost(
                ch.orellbuehler.hauswart.api.generated.CostsCreateRequest(
                    bookId = "b1",
                    date = "2026-11-12",
                    title = "zwei",
                    amountMinor = 500,
                    currency = "CHF",
                    category = "gifts",
                    paidByUserId = "u1",
                    splitMode = "equal",
                    participantIds = listOf("u1"),
                ),
                "cost-key-000002",
            )
            outbox.add(request(key = "request-key-0003", title = "drei"))
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(
                listOf("POST /api/v1/defects", "POST /api/v1/costs", "POST /api/v1/defects"),
                server.requests.filter { it.method == "POST" }.map { "${it.method} ${it.path}" },
            )
        }

    @Test
    fun aReplayCountsAsSent() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.OK)
            outbox.add(request())
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(1, posts().size)
        }

    @Test
    fun aRequestThatIsStillRunningOnTheServerStaysPendingAndHoldsTheNextWait() =
        runTest {
            server.onError(
                "POST",
                "/api/v1/defects",
                HttpStatusCode.Conflict,
                "conflict",
                "busy",
                """{"code":"idempotency_in_progress","retryAfterSeconds":7}""",
            )
            val id = assertNotNull(outbox.add(request()))
            // keeping it plans the plain wait; the answer of the server stretches the next one to what it asked for
            assertEquals(5_000L, outbox.lastWaitMs)
            outbox.sendNow()
            // the server's seven seconds, less what has passed since: more than the plain five
            server.awaitUntil { (outbox.lastWaitMs ?: 0L) > 6_000L }
            outbox.state.awaitValue { it.sendingId == null }
            val item = assertNotNull(outbox.itemOf(id))
            assertEquals(STATUS_PENDING, item.status)
            assertNull(item.rejection)
            assertTrue(outbox.state.value.unreachable)
            assertTrue(assertNotNull(outbox.lastWaitMs) in 6_000L..7_000L)
        }

    @Test
    fun aKeyThatStandsForAnotherRequestIsRefusedWithItsOwnText() =
        runTest {
            server.onError(
                "POST",
                "/api/v1/defects",
                HttpStatusCode.Conflict,
                "conflict",
                "Conflict",
                """{"code":"idempotency_key_reused"}""",
            )
            val id = assertNotNull(outbox.add(request()))
            outbox.sendNow()
            outbox.state.awaitValue { it.items.single().status == STATUS_REJECTED }
            assertEquals(tr("m_outbox_request_key_reused"), rejectionTextOf(assertNotNull(outbox.itemOf(id))))
            // the same key would get the same answer and a new one could do it twice: the person checks, then discards
            assertEquals(Change.Gone, outbox.retry(id))
            val store = PendingStore(app)
            val row = store.await { it.rows.size == 1 }.rows.single()
            assertTrue(row.rejected && !row.canRetry && row.canDiscard)
            assertEquals(1, posts().size)
            assertEquals(Change.Done, outbox.discard(id))
            store.close()
        }

    @Test
    fun aPhotoRefusedAfterTheCreateKeepsTheItemAndSaysTheEntryExists() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            server.onError("POST", "/api/v1/attachments", HttpStatusCode.BadRequest, "invalid_request", "Zu gross")
            val topics = MutableStateFlow(emptyList<String>())
            val job = launch(Dispatchers.Default) { app.changes.collect { t -> topics.update { it + t } } }
            val id = assertNotNull(outbox.add(request(uploads = listOf(photo("a.jpg"), photo("b.jpg")))))
            outbox.sendNow()
            outbox.state.awaitValue { it.items.singleOrNull()?.status == STATUS_REJECTED && it.sendingId == null }
            val item = assertNotNull(outbox.itemOf(id))
            assertEquals("d1", item.createdId)
            assertEquals(0, item.uploaded)
            // told as soon as the entry existed, not only when the pictures were through
            topics.awaitValue { "defects" in it }
            assertEquals(tr("m_outbox_photos_missing", "message" to assertNotNull(item.rejection).message), rejectionTextOf(item))
            val store = PendingStore(app)
            val row = store.await { it.rows.size == 1 }.rows.single()
            assertEquals(tr("m_outbox_discard_photos_text"), row.discardText)
            assertTrue(row.canRetry)
            // no loop on its own: one create, one refused upload, however long it waits
            outbox.sendNow()
            server.awaitRequest("POST", "/api/v1/attachments")
            outbox.state.awaitValue { it.sendingId == null }
            assertEquals(1, posts().size)
            // sent again by the person: the entry is not created a second time
            outbox.retry(id)
            outbox.sendNow()
            server.awaitUntil { server.requestsTo("POST", "/api/v1/attachments").size >= 2 }
            outbox.state.awaitValue { it.sendingId == null }
            assertEquals(1, posts().size)
            store.close()
            job.cancel()
        }

    @Test
    fun discardingAnItemWithFilesDeletesThem() =
        runTest {
            val id = assertNotNull(outbox.add(request(uploads = listOf(photo("a.jpg"), photo("b.jpg")))))
            val folder = Path(server.offlineDirectory, "outbox")
            assertEquals(2, OfflineFiles.list(folder).count { it.name.endsWith(".bin") })
            assertEquals(Change.Done, outbox.discard(id))
            assertEquals(0, OfflineFiles.list(folder).count { it.name.endsWith(".bin") })
            assertTrue(posts().isEmpty())
        }

    @Test
    fun aFullOutboxStillSendsDirectlyWhileTheServerAnswers() =
        runTest {
            server.household(features = listOf("idempotency", "sync"))
            repeat(MAX_ITEMS) { assertNotNull(outbox.add(request(key = "full-key-${it.toString().padStart(4, '0')}"))) }
            val direct = sendOrQueue(app, request(key = "request-key-9999"), Made.serializer(), online("direct"))
            assertEquals("direct", assertIs<Delivery.Sent<Made>>(direct).value.id)
            assertEquals(MAX_ITEMS, outbox.state.value.items.size)
            val e =
                assertFailsWith<ApiException> {
                    sendOrQueue(app, request(key = "request-key-9998"), Made.serializer()) {
                        throw ApiException(0, ApiException.NETWORK, "down")
                    }
                }
            assertEquals("outbox_full", e.code)
        }

    @Test
    fun anItemThatWaitedLongCarriesTheTimeItWasMade() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            val base = 1_800_000_000_000L
            outbox.clock = { base }
            val id = assertNotNull(outbox.add(request(keyInBody = true, stampField = "completedAt")))
            val made = assertNotNull(outbox.itemOf(id)).createdAt
            outbox.clock = { base + 10 * 60_000 }
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(made, (posts().single().json["completedAt"] as JsonPrimitive).content)
        }

    @Test
    fun anItemSentPromptlyIsSentAsItWas() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            val base = 1_800_000_000_000L
            outbox.clock = { base }
            outbox.add(request(keyInBody = true, stampField = "completedAt"))
            outbox.clock = { base + 60_000 }
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertNull(posts().single().json["completedAt"])
        }

    @Test
    fun aTimeThePersonChoseIsNeverReplacedAndAHeaderKeyIsNeverStamped() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            val base = 1_800_000_000_000L
            outbox.clock = { base }
            outbox.add(request(key = "request-key-0001", keyInBody = true, stampField = "completedAt", withStampedField = true))
            // the header's key compares the body: a body that differs between two attempts would be another request
            outbox.add(request(key = "request-key-0002", keyInBody = false, stampField = "completedAt"))
            outbox.clock = { base + 10 * 60_000 }
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            val sent = posts()
            assertEquals("2020-01-10T11:00:00Z", (sent[0].json["completedAt"] as JsonPrimitive).content)
            assertNull(sent[1].json["completedAt"])
        }

    @Test
    fun aTimeTheServerTakesForTheFutureIsSentWithoutIt() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            server.onBody(
                "POST",
                "/api/v1/defects",
                "completedAt",
                """{"error":{"code":"invalid_request","message":"Invalid","details":{"body":{"fieldErrors":{"completedAt":["Must not be in the future"]}}}}}""",
                HttpStatusCode.BadRequest,
            )
            val base = 1_800_000_000_000L
            outbox.clock = { base }
            outbox.add(request(keyInBody = true, stampField = "completedAt"))
            outbox.clock = { base + 10 * 60_000 }
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            val sent = posts()
            assertEquals(2, sent.size)
            assertTrue("completedAt" in sent[0].json)
            assertNull(sent[1].json["completedAt"])
        }

    @Test
    fun theTopicsAreToldWhenItGotThrough() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            val seen = mutableListOf<String>()
            val job = launch(Dispatchers.Unconfined) { app.changes.collect { seen += it } }
            outbox.add(request(topics = listOf("defects", "tasks")))
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            server.awaitUntil { seen.containsAll(listOf("defects", "tasks")) }
            job.cancel()
        }

    @Test
    fun aRestartKeepsTheItemAndItsKey() =
        runTest {
            server.offline = true
            val result = outbox.submit(request())
            assertEquals(Submitted.Queued, result)
            val again = restart()
            again.app.outbox.ensureLoaded()
            val item =
                again.app.outbox.state.value.items
                    .single()
            assertEquals("request-key-0001", item.key)
            assertEquals(KIND_REQUEST, item.kind)
            assertEquals("defects/d0", item.target)
            again.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            again.app.outbox.sendNow()
            again.app.outbox.state
                .awaitValue { it.items.isEmpty() }
            assertEquals("request-key-0001", again.requestsTo("POST", "/api/v1/defects").single().headers["idempotency-key"])
        }

    @Test
    fun filesGoAfterTheCreateEachUnderItsOwnKey() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            server.on("POST", "/api/v1/attachments", """{"id":"f"}""", HttpStatusCode.Created)
            outbox.add(request(uploads = listOf(photo("a.jpg"), photo("b.jpg"))))
            outbox.sendNow()
            // first the requests (recorded before the answer), then the state; the files go after the item left the state
            server.awaitUntil { server.requestsTo("POST", "/api/v1/attachments").size >= 2 }
            outbox.state.awaitValue { it.items.isEmpty() }
            val uploads = server.requestsTo("POST", "/api/v1/attachments")
            assertEquals(listOf("request-key-0001:f0", "request-key-0001:f1"), uploads.map { it.headers["idempotency-key"] })
            assertTrue(uploads.all { "d1" in it.body })
            server.awaitUntil {
                OfflineFiles.list(Path(server.offlineDirectory, "outbox")).none { it.name.endsWith(".bin") }
            }
        }

    @Test
    fun aRestartBetweenTheCreateAndTheFilesGoesOnWithoutAnotherCreate() =
        runTest {
            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            server.on("POST", "/api/v1/attachments", "gateway", HttpStatusCode.ServiceUnavailable)
            val result = outbox.submit(request(uploads = listOf(photo("a.jpg"), photo("b.jpg"))))
            assertEquals(Submitted.Queued, result)
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("d1", item.createdId)
            assertEquals(0, item.uploaded)

            val again = restart()
            again.app.outbox.ensureLoaded()
            again.on("POST", "/api/v1/attachments", """{"id":"f"}""", HttpStatusCode.Created)
            again.app.outbox.sendNow()
            again.app.outbox.state
                .awaitValue { it.items.isEmpty() }
            assertTrue(again.requestsTo("POST", "/api/v1/defects").isEmpty())
            assertEquals(
                listOf("request-key-0001:f0", "request-key-0001:f1"),
                again.requestsTo("POST", "/api/v1/attachments").map { it.headers["idempotency-key"] },
            )
        }

    @Test
    fun aFileOfTheOldFormatStillLoads() =
        runTest {
            val folder = Path(server.offlineDirectory, "outbox")
            val text =
                """{"version":1,"owner":"https://home.example.org|u1","items":[{"id":"o-1","kind":"cost","key":"old-key-00001",
                "createdAt":"2026-11-01T10:00:00Z","request":{"title":"alt"}}]}"""
            assertTrue(OfflineFiles.write(Path(folder, "outbox.json"), text.encodeToByteArray()))
            outbox.ensureLoaded()
            val item =
                outbox.state.value.items
                    .single()
            assertEquals(KIND_COST, item.kind)
            assertNull(item.path)
            assertTrue(item.files.isEmpty())
            assertEquals(STATUS_PENDING, item.status)
        }

    private suspend fun awaited(done: CompletableDeferred<Int>): Int =
        withContext(Dispatchers.Default) {
            withTimeout(60.seconds) { done.await() }
        }

    private fun online(value: String = "d9") = suspend { Made(value) }

    @Test
    fun aServerWithoutTheFeatureNeverQueues() =
        runTest {
            server.household()
            server.offline = true
            assertFailsWith<ApiException> {
                sendOrQueue(app, request(), Made.serializer()) { throw ApiException(0, ApiException.NETWORK, "down") }
            }
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertTrue(server.requests.isEmpty())
        }

    @Test
    fun aServerWithoutTheFeatureCallsTheStoresOwnCall() =
        runTest {
            server.household()
            val delivery = sendOrQueue(app, request(), Made.serializer(), online("direct"))
            assertEquals("direct", assertIs<Delivery.Sent<Made>>(delivery).value.id)
            assertTrue(posts().isEmpty())
        }

    @Test
    fun aSuccessReturnsTheDecodedAnswer() =
        runTest {
            server.household(features = listOf("idempotency", "sync"))
            server.on("POST", "/api/v1/defects", """{"id":"d7","title":"x"}""", HttpStatusCode.Created)
            val delivery = sendOrQueue(app, request(), Made.serializer(), online())
            assertEquals("d7", assertIs<Delivery.Sent<Made>>(delivery).value.id)
            assertEquals("request-key-0001", posts().single().headers["idempotency-key"])
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
        }

    @Test
    fun noAnswerKeepsItOnTheDeviceUnderTheSameKey() =
        runTest {
            server.household(features = listOf("idempotency", "sync"))
            app.household.get()
            server.offline = true
            val delivery = sendOrQueue(app, request(), Made.serializer(), online())
            assertEquals(Delivery.Queued, delivery)
            assertEquals(
                "request-key-0001",
                outbox.state.value.items
                    .single()
                    .key,
            )
        }

    @Test
    fun aRefusalIsThrownAndNothingStays() =
        runTest {
            server.household(features = listOf("idempotency", "sync"))
            server.onError("POST", "/api/v1/defects", HttpStatusCode.BadRequest, "invalid_request", "Titel fehlt")
            val e = assertFailsWith<ApiException> { sendOrQueue(app, request(), Made.serializer(), online()) }
            assertEquals("invalid_request", e.code)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
        }

    @Test
    fun theFeaturesAreReadFromTheHousehold() =
        runTest {
            server.household(features = listOf("idempotency", "sync"))
            assertTrue(app.household.supports("idempotency"))
            assertTrue(app.household.idempotency)
            assertTrue(app.household.sync)
        }

    private fun taskSetup() {
        server.household(features = listOf("idempotency", "sync"))
        server.on("GET", "/api/v1/tasks/t1", detailJson(taskJson("t1", "Clean filter")))
    }

    private val completed = """{"completion":${completionJson("c1")},"task":${taskJson("t1", "Clean filter")},"serviceLog":null}"""

    @Test
    fun aCompletionMadeOfflineIsSentWithItsKeyWhenTheConnectionIsBack() =
        runTest {
            taskSetup()
            val store = TaskActionStore(app, "t1", ACTION_COMPLETE)
            val form = assertNotNull(store.await { !it.loading }.initial)
            server.offline = true
            store.save(form.withField("note", "done"))
            val state = store.await { it.notice != null }
            assertEquals(tr("m_outbox_queued_task"), state.notice?.message)
            assertNull(state.notice?.undo)
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("tasks/t1", item.target)
            assertEquals(listOf("tasks", "parts", "assets"), item.topics)

            server.offline = false
            server.on("POST", "/api/v1/tasks/t1/complete", completed, HttpStatusCode.Created)
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            val sent = server.requestsTo("POST", "/api/v1/tasks/t1/complete").last()
            assertEquals(item.key, (sent.json["idempotencyKey"] as JsonPrimitive).content)
            assertEquals(item.key, sent.headers["idempotency-key"])
            assertEquals("done", (sent.json["note"] as JsonPrimitive).content)
            store.close()
        }

    @Test
    fun aSkipAndASnoozeMadeOfflineAreKeptAndSent() =
        runTest {
            taskSetup()
            val skip = TaskActionStore(app, "t1", ACTION_SKIP)
            val skipForm = assertNotNull(skip.await { !it.loading }.initial)
            val snooze = TaskActionStore(app, "t1", ACTION_SNOOZE)
            val snoozeForm = assertNotNull(snooze.await { !it.loading }.initial)
            server.offline = true
            skip.save(skipForm)
            skip.await { it.notice != null }
            outbox.state.awaitValue { it.items.size == 1 }
            // the same task has an action waiting: the dialog does not take another one
            snooze.save(snoozeForm)
            val refused = snooze.await { it.error != null }
            assertEquals(tr("m_outbox_waiting"), refused.error?.message)
            assertEquals(1, outbox.state.value.items.size)

            server.offline = false
            server.on("POST", "/api/v1/tasks/t1/skip", completed, HttpStatusCode.Created)
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertEquals(1, server.requestsTo("POST", "/api/v1/tasks/t1/skip").size)
            skip.close()
            snooze.close()
        }

    @Test
    fun aSnoozeMadeOfflineIsQueued() =
        runTest {
            taskSetup()
            val store = TaskActionStore(app, "t1", ACTION_SNOOZE)
            val form = assertNotNull(store.await { !it.loading }.initial)
            server.offline = true
            store.save(form)
            store.await { it.notice != null }
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("/api/v1/tasks/t1/snooze", item.path)
            assertEquals(form.date, (item.body!!["until"] as JsonPrimitive).content)
            store.close()
        }

    @Test
    fun thePendingScreenListsEverythingAndRetriesAndDiscards() =
        runTest {
            server.onError("POST", "/api/v1/defects", HttpStatusCode.BadRequest, "invalid_request", "Titel fehlt")
            val id = assertNotNull(outbox.add(request()))
            val store = PendingStore(app)
            store.await { !it.loading && it.rows.isNotEmpty() }
            outbox.sendNow()
            val rejected = store.await { it.rows.singleOrNull()?.rejected == true }
            val row = rejected.rows.single()
            assertEquals(id, row.id)
            assertTrue(row.canRetry)
            assertTrue(!row.canEdit)

            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            store.retry(id)
            store.await { it.rows.isEmpty() }
            assertEquals(2, posts().size)

            server.on("POST", "/api/v1/defects", "gateway", HttpStatusCode.ServiceUnavailable)
            val second = assertNotNull(outbox.add(request(key = "request-key-0002")))
            store.await { it.rows.size == 1 && it.canSendNow }
            store.discard(second)
            store.await { it.rows.isEmpty() }
            store.close()
        }

    @Test
    fun thePendingScreenIsNeverEmptyForAFrameWhileItemsAreRead() =
        runTest {
            server.offline = true
            assertEquals(Submitted.Queued, outbox.submit(request()))
            val again = restart()
            val store = PendingStore(again.app)
            // loading ends together with the first rows
            assertEquals(1, store.await { !it.loading }.rows.size)
            store.close()
        }

    @Test
    fun sendAndWaitReportsWhatIsStillWaiting() =
        runTest {
            server.on("POST", "/api/v1/defects", "gateway", HttpStatusCode.ServiceUnavailable)
            outbox.add(request())
            val first = CompletableDeferred<Int>()
            outbox.sendAndWait { first.complete(it) }
            assertEquals(1, awaited(first))

            server.on("POST", "/api/v1/defects", """{"id":"d1"}""", HttpStatusCode.Created)
            val second = CompletableDeferred<Int>()
            outbox.sendAndWait { second.complete(it) }
            assertEquals(0, awaited(second))
        }

    @Test
    fun aRefusedItemIsNotCountedAsWaiting() =
        runTest {
            server.onError("POST", "/api/v1/defects", HttpStatusCode.BadRequest, "invalid_request", "Titel fehlt")
            outbox.add(request())
            assertEquals(0, outbox.sendAndCount())
            assertEquals(1, outbox.state.value.items.size)
        }

    @Test
    fun filesAloneGoToAThingThatExistsWithoutAnyCreate() =
        runTest {
            server.on("POST", "/api/v1/attachments", """{"id":"f"}""", HttpStatusCode.Created)
            val request =
                OutboxRequest(
                    path = "",
                    body = buildJsonObject { },
                    topics = listOf("defects"),
                    label = OutboxLabel("m_outbox_label_attachment_plain", mapOf("file" to "a.jpg")),
                    key = "request-key-0002",
                    target = "attachments/defect/d7",
                    uploads = listOf(photo("a.jpg")),
                    existingId = "d7",
                )
            assertNotNull(outbox.add(request))
            assertTrue(
                outbox.state.value.items
                    .single()
                    .standalone,
            )
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            assertTrue(posts().isEmpty())
            val sent = server.requestsTo("POST", "/api/v1/attachments").single()
            assertEquals("request-key-0002:f0", sent.headers["idempotency-key"])
            assertTrue("d7" in sent.body)
        }

    @Test
    fun morePictureBytesThanTheCapAreNotKeptAndTheBlobIsGone() =
        runTest {
            val big = OutboxUpload("defect", "big.jpg", "image/jpeg", ByteArray(1024))
            // the cap is checked against what is held: fill it with a request that claims the size through many uploads
            val sizes = (MAX_BLOB_BYTES / (8L * 1024 * 1024)).toInt() + 1
            val chunk = ByteArray(8 * 1024 * 1024)
            var full: Submitted = Submitted.Queued
            server.offline = true
            for (n in 0 until sizes) {
                full =
                    outbox.submit(
                        request(
                            key = "request-key-b${n.toString().padStart(3, '0')}",
                            target = null,
                            uploads = listOf(OutboxUpload("defect", "c$n.jpg", "image/jpeg", chunk)),
                        ),
                    )
                if (full == Submitted.FullBytes) break
            }
            assertEquals(Submitted.FullBytes, full)
            assertEquals(
                Submitted.FullBytes,
                outbox.submit(
                    request(
                        key = "request-key-b999",
                        target = null,
                        uploads = listOf(big, big, OutboxUpload("defect", "c.jpg", "image/jpeg", chunk)),
                    ),
                ),
            )
            assertTrue(bytesHeld(outbox.state.value.items) <= MAX_BLOB_BYTES)
            val folder = Path(server.offlineDirectory, "outbox")
            assertEquals(
                outbox.state.value.items
                    .sumOf { it.files.size },
                OfflineFiles.list(folder).count { it.name.endsWith(".bin") },
            )
        }
}
