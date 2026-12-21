package ch.orellbuehler.hauswart.feature.tasks

import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.STATUS_REJECTED
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The task actions against a current server, which is the production path: they go through the outbox, and what a screen sees
 * (the answer, the undo, the topics, the errors) is what it was before the outbox existed. Plus what is new: the occurrence
 * and the time they were entered for, and what a screen says about an action that waits or was refused.
 */
class TaskOutboxTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val outbox = app.outbox

    @AfterTest
    fun tearDown() = server.close()

    private val completed = """{"completion":${completionJson("c1")},"task":${taskJson("t1", "Clean filter")},"serviceLog":null}"""

    private fun setup(
        features: List<String>? = SYNC_FEATURES,
        task: String = taskJson("t1", "Clean filter"),
    ) {
        server.household(features = features)
        server.on("GET", "/api/v1/tasks/t1", detailJson(task))
        server.tasks(task)
        server.places()
        server.on("GET", "/api/v1/completions", page())
        server.on("GET", "/api/v1/tasks/t1/parts", page())
    }

    private fun vehicle() =
        """{"assetId":"a1","plate":null,"vin":null,"registrationNumber":null,"firstRegistration":null,"fuelType":null,"tireSizeSummer":null,
            "tireSizeWinter":null,"location":null,"odometerUnit":"km","notes":null,"odometer":null,"costBookId":null,
            "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}"""

    /** Every topic the app is told, in order. */
    private fun CoroutineScope.topics(): Pair<Job, MutableStateFlow<List<String>>> {
        val seen = MutableStateFlow(emptyList<String>())
        return launch(Dispatchers.Unconfined) { app.changes.collect { t -> seen.update { it + t } } } to seen
    }

    private fun completeBody() = server.requestsTo("POST", "/api/v1/tasks/t1/complete").single()

    @Test
    fun theDialogCompletesThroughTheOutboxWithTheSameAnswerUndoAndTopics() =
        runTest {
            setup()
            server.on("POST", "/api/v1/tasks/t1/complete", completed, HttpStatusCode.Created)
            server.on("DELETE", "/api/v1/completions/c1", "{}", HttpStatusCode.NoContent)
            val (job, seen) = topics()
            val store = TaskActionStore(app, "t1", ACTION_COMPLETE)
            val form = assertNotNull(store.await { !it.loading }.initial)
            store.save(form)
            val done = store.await { it.notice != null }
            assertEquals(tr("toast_completed", "title" to "Clean filter"), done.notice?.message)
            val undo = assertNotNull(done.notice?.undo)
            assertEquals("c1", undo.completionId)
            assertEquals(listOf("tasks", "parts", "assets"), seen.value)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            val sent = completeBody()
            assertEquals("k1", (sent.json["occurrenceKey"] as JsonPrimitive).content)
            assertNull(sent.json["completedAt"])
            assertEquals(sent.headers["idempotency-key"], (sent.json["idempotencyKey"] as JsonPrimitive).content)
            runUndo(app, undo)
            assertEquals(1, server.requestsTo("DELETE", "/api/v1/completions/c1").size)
            job.cancel()
            store.close()
        }

    @Test
    fun skippingAndSnoozingGoThroughTheOutboxToo() =
        runTest {
            setup()
            server.on("POST", "/api/v1/tasks/t1/skip", completed.replace("\"c1\"", "\"c9\""), HttpStatusCode.Created)
            server.on("POST", "/api/v1/tasks/t1/snooze", taskJson("t1", "Clean filter"))
            val (job, seen) = topics()
            val skip = TaskActionStore(app, "t1", ACTION_SKIP)
            skip.save(assertNotNull(skip.await { !it.loading }.initial))
            val skipped = skip.await { it.notice != null }
            assertEquals("c9", skipped.notice?.undo?.completionId)
            assertEquals(listOf("tasks"), seen.value)
            val sent = server.requestsTo("POST", "/api/v1/tasks/t1/skip").single()
            assertEquals("k1", (sent.json["occurrenceKey"] as JsonPrimitive).content)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )

            val snooze = TaskActionStore(app, "t1", ACTION_SNOOZE)
            snooze.save(assertNotNull(snooze.await { !it.loading }.initial))
            val snoozed = snooze.await { it.notice != null }
            assertEquals("snooze", snoozed.notice?.undo?.kind)
            assertEquals(listOf("tasks", "tasks"), seen.value)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            skip.close()
            snooze.close()
        }

    @Test
    fun aRefusedReadingArrivesAsTheSameFieldErrorAndNothingIsLeftBehind() =
        runTest {
            setup(task = taskJson("t1", "Service car", trigger = ODOMETER, assetId = "a1", assetName = "Car"))
            server.on("GET", "/api/v1/assets/a1/vehicle", vehicle())
            val (job, seen) = topics()
            val store = TaskActionStore(app, "t1", ACTION_COMPLETE)
            val form = assertNotNull(store.await { !it.loading }.initial)
            for ((code, key) in listOf(
                "lower_than_previous" to "vehicle_odometer_refused_lower",
                "higher_than_next" to "vehicle_odometer_refused_higher",
            )) {
                server.onError(
                    "POST",
                    "/api/v1/tasks/t1/complete",
                    HttpStatusCode.BadRequest,
                    "invalid_request",
                    details =
                        """{"code":"$code","field":"counterValue","reading":{"value":50000,"date":"2026-10-01"},
                            "body":{"fieldErrors":{"counterValue":["no"]}}}""",
                )
                store.save(form.withField("odometer", "40000"))
                val state = store.await { it.error != null && !it.saving }
                assertEquals(
                    tr(key, "value" to "50'000 km", "date" to "01.10.2026"),
                    state.fieldErrors["odometer"],
                )
                assertEquals("invalid_request", state.error?.code)
                assertTrue(
                    outbox.state.value.items
                        .isEmpty(),
                )
            }
            assertTrue(seen.value.isEmpty())
            job.cancel()
            store.close()
        }

    @Test
    fun aValidationRefusalIsShownAsBeforeAndNothingIsLeftBehind() =
        runTest {
            setup()
            server.onError(
                "POST",
                "/api/v1/tasks/t1/complete",
                HttpStatusCode.BadRequest,
                "invalid_request",
                "Invalid",
                """{"body":{"fieldErrors":{"date":["Bad day"]},"formErrors":[]}}""",
            )
            val (job, seen) = topics()
            val store = TaskActionStore(app, "t1", ACTION_COMPLETE)
            store.save(assertNotNull(store.await { !it.loading }.initial))
            val state = store.await { it.error != null && !it.saving }
            assertEquals("invalid_request", state.error?.code)
            assertNull(state.notice)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertTrue(seen.value.isEmpty())
            job.cancel()
            store.close()
        }

    @Test
    fun theListCompletesThroughTheOutboxForTheOccurrenceItShowed() =
        runTest {
            setup()
            server.on("POST", "/api/v1/tasks/t1/complete", completed, HttpStatusCode.Created)
            server.on("DELETE", "/api/v1/completions/c1", "{}", HttpStatusCode.NoContent)
            val (job, seen) = topics()
            val store = TasksListStore(app)
            store.await { !it.loading }
            store.complete("t1")
            val done = store.await { it.notice != null }
            assertEquals("c1", done.notice?.undo?.completionId)
            assertEquals(listOf("tasks", "parts"), seen.value)
            assertEquals("k1", (completeBody().json["occurrenceKey"] as JsonPrimitive).content)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            store.undo(assertNotNull(done.notice?.undo))
            store.await { it.notice != null && it.notice?.undo == null }
            assertEquals(1, server.requestsTo("DELETE", "/api/v1/completions/c1").size)
            job.cancel()
            store.close()
        }

    @Test
    fun theDetailCompletesThroughTheOutboxToo() =
        runTest {
            setup()
            server.on("POST", "/api/v1/tasks/t1/complete", completed, HttpStatusCode.Created)
            val (job, seen) = topics()
            val store = TaskDetailStore(app, "t1")
            store.await { !it.loading }
            seen.update { emptyList() }
            store.complete()
            val done = store.await { it.notice != null }
            assertEquals("c1", done.notice?.undo?.completionId)
            assertEquals("k1", (completeBody().json["occurrenceKey"] as JsonPrimitive).content)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            assertEquals(listOf("tasks", "parts"), seen.value)
            job.cancel()
            store.close()
        }

    @Test
    fun anOlderServerIsCalledDirectlyAndNothingIsQueued() =
        runTest {
            setup(features = null)
            server.on("POST", "/api/v1/tasks/t1/complete", completed, HttpStatusCode.Created)
            val (job, seen) = topics()
            val store = TasksListStore(app)
            store.await { !it.loading }
            seen.update { emptyList() }
            store.complete("t1")
            store.await { it.notice != null }
            val sent = completeBody()
            assertNull(sent.headers["idempotency-key"])
            seen.awaitValue { it.size >= 2 }
            assertEquals(listOf("tasks", "parts"), seen.value)
            assertTrue(
                outbox.state.value.items
                    .isEmpty(),
            )
            job.cancel()
            store.close()
        }

    @Test
    fun anActionEnteredOfflineWaitsAndSaysSoUntilItIsThrough() =
        runTest {
            setup()
            val store = TasksListStore(app)
            store.await { !it.loading }
            server.offline = true
            store.complete("t1")
            val queued = store.await { it.notice != null }
            assertEquals(tr("m_outbox_queued_task"), queued.notice?.message)
            val row =
                store
                    .await { s ->
                        s.groups
                            .flatMap { it.rows }
                            .single()
                            .waitingText != null
                    }.groups
                    .flatMap { it.rows }
                    .single()
            assertEquals(tr("m_outbox_waiting"), row.waitingText)
            assertNull(row.refusedText)
            // the same action is not taken twice
            store.complete("t1")
            assertEquals("outbox_waiting", store.await { it.actionError != null }.actionError?.code)
            assertEquals(1, outbox.state.value.items.size)
            store.close()
        }

    @Test
    fun anActionTheServerRefusedDoesNotLookLikeWaitingAndCanBeDoneAgain() =
        runTest {
            setup()
            val detail = TaskDetailStore(app, "t1")
            detail.await { !it.loading }
            val list = TasksListStore(app)
            list.await { !it.loading }
            val skip = TaskActionStore(app, "t1", ACTION_SKIP)
            val form = assertNotNull(skip.await { !it.loading }.initial)
            server.offline = true
            skip.save(form)
            skip.await { it.notice != null }
            server.offline = false
            server.onError("POST", "/api/v1/tasks/t1/skip", HttpStatusCode.BadRequest, "invalid_request", "Nein")
            outbox.sendNow()
            outbox.state.awaitValue { it.items.singleOrNull()?.status == STATUS_REJECTED && it.sendingId == null }
            assertNull(taskWaitingText(app, "t1"))
            assertEquals(tr("m_outbox_task_refused"), taskRefusedText(app, "t1", withReason = false))
            val reason = assertNotNull(taskRefusedText(app, "t1", withReason = true))
            assertTrue(reason.startsWith(tr("m_outbox_task_refused_reason", "message" to "").trimEnd()), reason)
            val shown = detail.await { it.refusedText != null && it.waitingText == null }
            assertEquals(reason, shown.refusedText)
            val row =
                list
                    .await { s ->
                        s.groups
                            .flatMap { it.rows }
                            .single()
                            .refusedText != null
                    }.groups
                    .flatMap { it.rows }
                    .single()
            assertNull(row.waitingText)
            assertEquals(tr("m_outbox_task_refused"), row.refusedText)

            // the actions are offered again, and one that goes through is not blocked by the refused one
            server.on("POST", "/api/v1/tasks/t1/skip", completed, HttpStatusCode.Created)
            val again = TaskActionStore(app, "t1", ACTION_SKIP)
            again.save(assertNotNull(again.await { !it.loading }.initial))
            assertNotNull(again.await { it.notice != null }.notice?.undo)
            detail.close()
            list.close()
            skip.close()
            again.close()
        }

    @Test
    fun anActionEnteredOnMondayIsRecordedForMondayWhenItIsSentLater() =
        runTest {
            setup()
            server.on("POST", "/api/v1/tasks/t1/complete", completed, HttpStatusCode.Created)
            val base = 1_800_000_000_000L
            outbox.clock = { base }
            val store = TasksListStore(app)
            store.await { !it.loading }
            server.offline = true
            store.complete("t1")
            store.await { it.notice != null }
            val item =
                outbox.state.value.items
                    .single()
            assertEquals("k1", (item.body!!["occurrenceKey"] as JsonPrimitive).content)
            assertNull(item.body!!["completedAt"])
            server.offline = false
            outbox.clock = { base + 2 * 24 * 3_600_000L }
            outbox.sendNow()
            outbox.state.awaitValue { it.items.isEmpty() }
            val sent = completeBody()
            assertEquals(item.createdAt, (sent.json["completedAt"] as JsonPrimitive).content)
            assertEquals("k1", (sent.json["occurrenceKey"] as JsonPrimitive).content)
            assertEquals(item.key, (sent.json["idempotencyKey"] as JsonPrimitive).content)
            store.close()
        }
}
