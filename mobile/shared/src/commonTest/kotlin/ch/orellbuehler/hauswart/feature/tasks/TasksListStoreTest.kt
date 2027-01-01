package ch.orellbuehler.hauswart.feature.tasks

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Task
import ch.orellbuehler.hauswart.api.generated.TaskState
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TasksListStoreTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun setup() {
        server.household(features = SYNC_FEATURES)
        server.places()
        server.tasks(
            taskJson(
                "t1",
                "Clean filter",
                status = "overdue",
                dueDate = "2026-11-01",
                roomId = "r1",
                roomName = "Kitchen",
                assignee = "u1",
            ),
            taskJson("t2", "Water plants", status = "ok", dueDate = "2026-12-24", category = "plant", description = "Every Friday"),
            taskJson("t3", "Service car", status = "due", dueDate = "2026-11-20", trigger = ODOMETER, assetId = "a1", assetName = "Car"),
            taskJson("t4", "Paused", status = "snoozed", dueDate = null, snoozedUntil = "2099-01-01"),
        )
    }

    @Test
    fun groupsByStatusInTheWebOrder() =
        runTest {
            setup()
            val store = TasksListStore(app)
            val state = store.await { !it.loading }
            assertNull(state.error)
            assertEquals(listOf("overdue", "due", "ok", "snoozed"), state.groups.map { it.key })
            assertEquals(4, state.total)
            assertEquals(4, state.shown)
            assertEquals(
                "Kitchen",
                state.groups
                    .first()
                    .rows
                    .first()
                    .place,
            )
            assertEquals(
                "Anna",
                state.groups
                    .first()
                    .rows
                    .first()
                    .assigneeNames,
            )
            assertTrue(
                state.groups
                    .flatMap { it.rows }
                    .first { it.id == "t3" }
                    .needsReading,
            )
            assertEquals(2, state.rooms.size)
            store.close()
        }

    @Test
    fun filtersNarrowTheRowsOnTheDevice() =
        runTest {
            setup()
            val store = TasksListStore(app)
            store.await { !it.loading }

            store.search("friday")
            assertEquals(
                listOf("t2"),
                store
                    .await { it.query == "friday" }
                    .groups
                    .flatMap { it.rows }
                    .map { it.id },
            )

            store.search("")
            store.setCategory("plant")
            assertEquals(
                listOf("t2"),
                store
                    .await { it.category == "plant" }
                    .groups
                    .flatMap { it.rows }
                    .map { it.id },
            )

            store.setCategory("")
            store.setMine(true)
            val mine = store.await { it.mine }
            assertEquals(listOf("t1"), mine.groups.flatMap { it.rows }.map { it.id })
            assertEquals(1, mine.filterCount)

            store.resetFilters()
            val due = store.setViewAndAwait()
            assertEquals(
                listOf("t1", "t3", "t2", "t4"),
                due.groups
                    .single()
                    .rows
                    .map { it.id },
            )
            store.close()
        }

    @Test
    fun aCountOfTheDashboardOpensTheListWithItsTasks() =
        runTest {
            setup()
            val today = Dates.today("Europe/Zurich")
            server.tasks(
                taskJson("t1", "Late", status = "overdue", dueDate = Dates.addDays(today, -1)),
                taskJson("t2", "Now", status = "due", dueDate = today),
                taskJson("t3", "Paused", status = "snoozed", dueDate = Dates.addDays(today, -1), snoozedUntil = "2099-01-01"),
                taskJson("t4", "Far off", status = "ok", dueDate = Dates.addDays(today, 8)),
            )
            val store = TasksListStore(app, DUE_OVERDUE)
            val late = store.await { !it.loading }
            assertEquals(listOf("t1"), late.groups.flatMap { it.rows }.map { it.id })
            assertEquals(1, late.filterCount)
            assertEquals(tr("dashboard_overdue") + " · " + tr("tasks_count", "count" to 1), late.summary)

            store.setDue(DUE_TODAY)
            val now = store.await { it.due == DUE_TODAY && it.summary != late.summary }
            assertEquals(listOf("t2"), now.groups.flatMap { it.rows }.map { it.id })

            store.resetFilters()
            val all = store.await { it.shown == 4 }
            assertEquals("", all.due)
            assertEquals(tr("tasks_count", "count" to 4), all.summary)
            store.close()
        }

    @Test
    fun theDuePeriodFollowsTheDateTheTaskIsShownWith() {
        val monday = "2026-10-05"

        fun period(
            date: String?,
            status: String = "ok",
            kind: String = "exact",
        ) = duePeriodOf(
            TaskState(
                status = status,
                dueDate = date,
                dueKind = kind,
                occurrenceKey = "k",
                windowStart = null,
                progress = null,
                estimate = null,
                missedCount = 0,
                reasons = emptyList(),
                currentAssigneeUserId = null,
                evaluatedAt = "2026-10-05T00:00:00.000Z",
            ),
            monday,
        )
        assertEquals(DUE_OVERDUE, period("2026-10-04"))
        assertEquals(DUE_TODAY, period(monday))
        assertEquals(DUE_THIS_WEEK, period("2026-10-11"))
        assertNull(period("2026-10-12"))
        assertNull(period(null))
        assertNull(period("2026-10-04", status = "snoozed"))
        assertEquals(DUE_TODAY, period("2026-10-04", kind = "estimated"))
    }

    @Test
    fun aRowCarriesItsCommentCountAndTheNextAppointment() =
        runTest {
            server.household(features = SYNC_FEATURES)
            server.places()
            server.tasks(
                taskJson(
                    "t1",
                    "Clean filter",
                    commentCount = 3,
                    nextAppointment = """{"id":"ap1","allDay":false,"startsAt":"2099-05-04T07:30:00.000Z","startDate":null}""",
                ),
                taskJson("t2", "Water plants"),
            )
            val store = TasksListStore(app)
            val rows = store.await { !it.loading }.groups.flatMap { it.rows }
            val busy = rows.first { it.id == "t1" }
            assertEquals(3, busy.commentCount)
            assertEquals("3 Kommentare", busy.commentsLabel)
            val chip = assertNotNull(busy.appointment)
            assertEquals("ap1", chip.id)
            assertTrue(chip.text.contains("04.05.2099"), chip.text)
            assertTrue(chip.text.endsWith("09:30"), chip.text)
            assertEquals("Termin: " + chip.text, chip.label)
            val quiet = rows.first { it.id == "t2" }
            assertEquals(0, quiet.commentCount)
            assertEquals("", quiet.commentsLabel)
            assertNull(quiet.appointment)
            store.close()
        }

    private suspend fun TasksListStore.setViewAndAwait(): TasksListState {
        setView(VIEW_DUE)
        return await { it.view == VIEW_DUE && !it.mine }
    }

    @Test
    fun archivedTasksAreAskedForOnTheServer() =
        runTest {
            setup()
            val store = TasksListStore(app)
            store.await { !it.loading }
            store.setArchived(true)
            server.awaitRequest("GET", "/api/v1/tasks") { "includeArchived=true" in it.query }
            store.close()
        }

    @Test
    fun aQuickCompletionSendsAKeyAndOffersUndo() =
        runTest {
            setup()
            server.on(
                "POST",
                "/api/v1/tasks/t2/complete",
                """{"completion":${completionJson("c1", "t2")},"task":${taskJson("t2", "Water plants")},"serviceLog":null}""",
                HttpStatusCode.Created,
            )
            server.on("DELETE", "/api/v1/completions/c1", "{}", HttpStatusCode.NoContent)
            val store = TasksListStore(app)
            store.await { !it.loading }
            store.complete("t2")
            val done = store.await { it.notice != null }
            assertEquals("Erledigt: «Water plants»", done.notice?.message)
            val body = server.requestsTo("POST", "/api/v1/tasks/t2/complete").single().json
            assertTrue(body["idempotencyKey"]!!.jsonPrimitive.content.length >= 8)
            val undo = assertNotNull(done.notice?.undo)
            assertEquals("c1", undo.completionId)
            store.undo(undo)
            store.await { it.notice?.undo == null && it.notice != null }
            assertEquals(1, server.requestsTo("DELETE", "/api/v1/completions/c1").size)
            store.close()
        }

    @Test
    fun aTaskSomebodyElseFinishedSaysSoWithoutUndo() =
        runTest {
            setup()
            server.on(
                "POST",
                "/api/v1/tasks/t2/complete",
                """{"completion":${completionJson(
                    "c1",
                    "t2",
                )},"task":${taskJson("t2", "Water plants")},"serviceLog":null,"alreadySettled":true}""",
            )
            val store = TasksListStore(app)
            store.await { !it.loading }
            store.complete("t2")
            val done = store.await { it.notice != null }
            assertEquals("«Water plants» war schon abgeschlossen.", done.notice?.message)
            assertNull(done.notice?.undo)
            store.close()
        }

    @Test
    fun aRowOffersWhatIsLeftToDo() {
        fun offers(
            reasons: String,
            archived: Boolean = false,
        ): Pair<Boolean, Boolean> {
            val json = taskJson("t1", "Mount roof box", archived = archived).replace("\"never_completed\"", reasons)
            val row = taskRowOf(ApiHttp.JSON.decodeFromString(Task.serializer(), json), "2026-11-20", emptyMap(), "Europe/Zurich")
            return row.canComplete to row.canSkip
        }
        assertEquals(true to true, offers(""))
        assertEquals(true to true, offers("\"period_satisfied\""))
        assertEquals(false to false, offers("\"completed\""))
        assertEquals(false to false, offers("\"acknowledged\""))
        assertEquals(true to false, offers("\"skipped\""))
        assertEquals(false to false, offers("", archived = true))
    }

    @Test
    fun aFailedQuickCompletionShowsTheError() =
        runTest {
            setup()
            server.onError("POST", "/api/v1/tasks/t2/complete", HttpStatusCode.InternalServerError, "internal_error")
            val store = TasksListStore(app)
            store.await { !it.loading }
            store.complete("t2")
            val state = store.await { it.actionError != null }
            assertNull(state.busyId)
            assertNull(state.notice)
            store.close()
        }

    @Test
    fun unsnoozeSendsANullDateAndRemembersTheOldOne() =
        runTest {
            setup()
            server.on("POST", "/api/v1/tasks/t4/snooze", taskJson("t4", "Paused"))
            val store = TasksListStore(app)
            store.await { !it.loading }
            store.unsnooze("t4")
            val state = store.await { it.notice != null }
            assertEquals("2099-01-01", state.notice?.undo?.previous)
            assertEquals(
                "null",
                server
                    .requestsTo("POST", "/api/v1/tasks/t4/snooze")
                    .single()
                    .json["until"]
                    .toString(),
            )
            store.close()
        }

    @Test
    fun aFailedLoadSetsTheError() =
        runTest {
            server.household(features = SYNC_FEATURES)
            server.onError("GET", "/api/v1/tasks", HttpStatusCode.InternalServerError, "internal_error")
            val store = TasksListStore(app)
            val state = store.await { !it.loading }
            assertNotNull(state.error)
            store.close()
        }

    @Test
    fun aSharedTaskBelongsToEachOfItsPeople() =
        runTest {
            server.household(features = SYNC_FEATURES)
            server.places()
            server.on(
                "GET",
                "/api/v1/users/directory",
                """{"items":[{"id":"u1","displayName":"Anna","ownershipBps":5000},{"id":"u2","displayName":"Ben","ownershipBps":5000}],"nextCursor":null}""",
            )
            server.tasks(
                taskJson("t1", "Wash windows", assignees = listOf("u2", "u1")),
                taskJson("t2", "Bins", assignee = "u1"),
                taskJson("t3", "Boiler", assignees = listOf("u2")),
                taskJson("t4", "Nobody"),
            )
            val store = TasksListStore(app)
            val rows =
                store
                    .await { !it.loading }
                    .groups
                    .flatMap { it.rows }
                    .associateBy { it.id }
            assertEquals("Ben, Anna", rows.getValue("t1").assigneeNames)
            assertEquals("Anna", rows.getValue("t2").assigneeNames)
            assertNull(rows.getValue("t4").assigneeNames)
            store.setMine(true)
            val mine = store.await { it.mine }
            assertEquals(
                setOf("t1", "t2"),
                mine.groups
                    .flatMap { it.rows }
                    .map { it.id }
                    .toSet(),
            )
            store.close()
        }
}
