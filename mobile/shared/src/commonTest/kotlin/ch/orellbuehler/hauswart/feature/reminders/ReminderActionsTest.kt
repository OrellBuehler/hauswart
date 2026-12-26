package ch.orellbuehler.hauswart.feature.reminders

import ch.orellbuehler.hauswart.feature.applink.AppLink
import ch.orellbuehler.hauswart.feature.applink.LINK_TASK
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.feature.tasks.completionJson
import ch.orellbuehler.hauswart.feature.tasks.taskJson
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ReminderActionsTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val prefs = ReminderPrefs(server.settings)

    // 2026-11-21 08:10 in Zurich: the reminders of eight o'clock are on screen.
    private val now = requireNotNull(zonedMillis("2026-11-21", "08:10", "Europe/Zurich"))
    private val actions = ReminderActions(app) { now }
    private val pressed = PressedReminder("t1", "Clean filter", "k1", listOf(REMINDER_DONE, REMINDER_TOMORROW))

    private val completed = """{"completion":${completionJson("c1")},"task":${taskJson("t1", "Clean filter")},"serviceLog":null}"""

    @BeforeTest
    fun german() {
        I18n.locale = "de"
        server.household(features = SYNC_FEATURES)
        prefs.save(ReminderSettings(enabled = true))
        prefs.savePlan(listOf(planned("t1", "2026-11-22"), planned("t2", "2026-11-23")))
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun planned(
        taskId: String,
        day: String,
    ) = PlannedReminder(
        "task:$taskId:$day:due",
        requireNotNull(zonedMillis(day, "08:00", "Europe/Zurich")),
        "Due",
        "Task $taskId",
        AppLink(LINK_TASK, taskId),
    )

    private suspend fun waiting() =
        app.outbox
            .also { it.ensureLoaded() }
            .state.value.items

    /** The app was started by the button without a connection, after it was used before: only the device's copy is there. */
    private suspend fun offlineWithACopy() {
        app.household.get()
        app.household.clear()
        server.offline = true
    }

    @Test
    fun doneCompletesTheOccurrenceOfTheReminderAndTakesItsRemindersAway() =
        runTest {
            server.on("POST", "/api/v1/tasks/t1/complete", completed, HttpStatusCode.Created)
            val result = actions.perform(REMINDER_DONE, pressed)
            assertNull(result.notice)
            assertEquals(listOf("task:t2:2026-11-23:due"), result.plan.map { it.id })
            assertEquals(result.plan, ReminderSync(app) { now }.stored())
            val sent = server.requestsTo("POST", "/api/v1/tasks/t1/complete").single()
            assertEquals("k1", (sent.json["occurrenceKey"] as JsonPrimitive).content)
        }

    @Test
    fun tomorrowPostponesTheTaskAndPlansItsReminder() =
        runTest {
            server.on("POST", "/api/v1/tasks/t1/snooze", taskJson("t1", "Clean filter"))
            val result = actions.perform(REMINDER_TOMORROW, pressed)
            assertNull(result.notice)
            val sent = server.requestsTo("POST", "/api/v1/tasks/t1/snooze").single()
            assertEquals("2026-11-22", (sent.json["until"] as JsonPrimitive).content)
            val again = result.plan.first()
            assertEquals("task:t1:2026-11-22:due", again.id)
            assertEquals(zonedMillis("2026-11-22", "08:00", "Europe/Zurich"), again.fireAt)
            assertEquals("Clean filter", again.body)
            assertEquals(pressed.actions, again.actions)
            assertEquals("k1", again.occurrenceKey)
            assertEquals(2, result.plan.size)
        }

    @Test
    fun withoutTheServerBothAreKeptForLater() =
        runTest {
            offlineWithACopy()
            assertNull(actions.perform(REMINDER_TOMORROW, pressed).notice)
            assertNull(actions.perform(REMINDER_DONE, pressed.copy(taskId = "t2")).notice)
            assertEquals(listOf("/api/v1/tasks/t1/snooze", "/api/v1/tasks/t2/complete"), waiting().map { it.path })
            assertEquals(listOf("task:t1:2026-11-22:due"), ReminderSync(app) { now }.stored().map { it.id })
        }

    @Test
    fun aCompletionThatWaitsIsNotMadeTwice() =
        runTest {
            offlineWithACopy()
            actions.perform(REMINDER_DONE, pressed)
            assertNull(actions.perform(REMINDER_DONE, pressed).notice)
            assertEquals(1, waiting().size)
        }

    @Test
    fun aRefusalIsSaidAndLeavesThePlan() =
        runTest {
            server.onError("POST", "/api/v1/tasks/t1/complete", HttpStatusCode.NotFound, "not_found")
            val result = actions.perform(REMINDER_DONE, pressed)
            val notice = assertNotNull(result.notice)
            assertEquals(tr("m_reminder_done_failed", "title" to "Clean filter"), notice.title)
            assertEquals(tr("m_error_not_found"), notice.body)
            assertEquals(AppLink(LINK_TASK, "t1"), notice.link)
            assertEquals(2, result.plan.size)
            assertTrue(waiting().isEmpty())
        }

    @Test
    fun withRemindersOffNothingIsPlannedForTomorrow() =
        runTest {
            prefs.save(ReminderSettings(enabled = false))
            server.on("POST", "/api/v1/tasks/t1/snooze", taskJson("t1", "Clean filter"))
            assertTrue(actions.perform(REMINDER_TOMORROW, pressed).plan.isEmpty())
        }

    @Test
    fun signedOutTheButtonAsksToSignIn() =
        runTest {
            app.session.signOut()
            val result = actions.perform(REMINDER_DONE, pressed)
            assertEquals(tr("m_session_ended_title"), result.notice?.title)
            assertTrue(server.requests.isEmpty())
        }

    @Test
    fun runHandsTheResultToTheCallback() =
        runTest {
            server.on("POST", "/api/v1/tasks/t1/complete", completed, HttpStatusCode.Created)
            val got = CompletableDeferred<ReminderActionResult>()
            actions.run(REMINDER_DONE, pressed) { got.complete(it) }
            val result = withContext(Dispatchers.Default) { withTimeout(60_000) { got.await() } }
            assertNull(result.notice)
        }
}
