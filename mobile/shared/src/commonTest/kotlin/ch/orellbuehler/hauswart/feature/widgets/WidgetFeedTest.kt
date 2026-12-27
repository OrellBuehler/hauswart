package ch.orellbuehler.hauswart.feature.widgets

import ch.orellbuehler.hauswart.feature.reminders.zonedMillis
import ch.orellbuehler.hauswart.feature.tasks.SYNC_FEATURES
import ch.orellbuehler.hauswart.feature.tasks.TaskKeys
import ch.orellbuehler.hauswart.feature.tasks.completeWithoutDialog
import ch.orellbuehler.hauswart.feature.tasks.taskJson
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.testing.TestApp
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class WidgetFeedTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private var now = at("2026-11-21", "09:00")
    private val feed = WidgetFeed(app) { now }

    @BeforeTest
    fun german() {
        I18n.locale = "de"
        server.household(features = SYNC_FEATURES)
        appointments()
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun at(
        day: String,
        time: String,
    ): Long = requireNotNull(zonedMillis(day, time, "Europe/Zurich"))

    private fun task(
        id: String,
        date: String?,
        status: String = "ok",
        room: String? = null,
        assignee: String? = null,
        estimated: Boolean = false,
        odometer: String? = null,
    ): String {
        fun text(value: String?) = if (value == null) "null" else "\"$value\""
        return """{"taskId":"$id","title":"Task $id","category":"cleaning","priority":"normal","assetId":null,"assetName":null,
            "roomId":null,"roomName":${text(room)},"assigneeUserId":null,"assigneeName":${text(assignee)},"status":"$status",
            "dueKind":"exact","date":${text(date)},"estimated":$estimated,"estimate":null,"progress":null,"openNoteCount":0,
            "odometerAssetId":${text(odometer)},"nextAppointment":null,"occurrenceKey":"k-$id"}"""
    }

    private fun dashboard(
        overdue: List<String> = emptyList(),
        today: List<String> = emptyList(),
        week: List<String> = emptyList(),
        signal: List<String> = emptyList(),
        balances: String = "null",
    ) = server.on(
        "GET",
        "/api/v1/dashboard",
        """{"today":"2026-11-21","generatedAt":"2026-11-21T08:00:00.000Z",
        "counts":{"overdue":0,"today":0,"thisWeek":0,"preparations":0},
        "upcoming":{"overdue":$overdue,"today":$today,"thisWeek":$week,"later":[],"signalBased":$signal},
        "preparations":[],"recentCompletions":[],"openDefects":[],"expiringWarranties":[],"orderNow":[],
        "costsYearToDate":{"year":2026,"currency":"CHF","totalMinor":0,"byCategory":[],"byBook":[]},
        "balances":$balances,"budgetAlerts":null,"pendingFinanceSuggestions":0,"reviewNeededCount":0,"pendingReceiptCount":0}""",
    )

    private fun balances(minor: Int) =
        """{"currency":"CHF","myBalanceMinor":$minor,"hasActivity":true,"suggestedPayments":[],"suggestedPaymentCount":0}"""

    private fun timed(
        id: String,
        start: String,
        end: String,
        location: String = "null",
    ) = appointment(id, false, start, end, location)

    private fun allDay(
        id: String,
        start: String,
        end: String,
    ) = appointment(id, true, start, end, "null")

    private fun appointment(
        id: String,
        allDay: Boolean,
        start: String,
        end: String,
        location: String,
    ): String {
        val span =
            if (allDay) {
                """"startsAt":null,"endsAt":null,"startDate":"$start","endDate":"$end""""
            } else {
                """"startsAt":"$start","endsAt":"$end","startDate":null,"endDate":null"""
            }
        return """{"id":"$id","title":"Visit $id","notes":null,"location":$location,"allDay":$allDay,$span,"taskId":null,"taskTitle":null,
            "occurrenceKey":null,"assetId":null,"assetName":null,"contactId":null,"contactName":null,"status":"planned",
            "commentCount":0,"createdByUserId":null,"createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}"""
    }

    private fun appointments(vararg items: String) =
        server.on("GET", "/api/v1/appointments", """{"items":${items.toList()},"nextCursor":null}""")

    /** What a widget draws at that time: the last moment that began. */
    private fun WidgetSnapshot.shown(
        day: String,
        time: String,
    ): WidgetMoment = moments.last { it.from <= at(day, time) }

    private fun ids(moment: WidgetMoment) = moment.tasks.map { it.id }

    @Test
    fun listsWhatIsDueAndAddsATaskOnTheDayItBecomesDue() =
        runTest {
            dashboard(
                overdue = listOf(task("late", "2026-11-19", "overdue", room = "Küche", assignee = "Anna")),
                today = listOf(task("now", "2026-11-21", "due")),
                week = listOf(task("soon", "2026-11-23"), task("guess", "2026-11-22", estimated = true)),
                signal = listOf(task("worn", null, "due"), task("fine", null, "ok")),
            )
            val snapshot = feed.fresh()
            assertTrue(snapshot.signedIn)
            val today = snapshot.shown("2026-11-21", "09:00")
            assertEquals(listOf("late", "now", "worn"), ids(today))
            assertEquals("vor 2 Tagen · Küche · Anna", today.tasks.first().detail)
            assertTrue(today.tasks.first().overdue)
            assertFalse(today.tasks[1].overdue)
            assertEquals("", today.tasks[1].detail)
            assertEquals("3 Aufgaben sind fällig", today.tasksText)
            assertEquals("k-now", today.tasks[1].occurrenceKey)

            val monday = snapshot.shown("2026-11-23", "00:00")
            assertEquals(listOf("late", "now", "worn", "soon"), ids(monday))
            assertEquals("vor 2 Tagen", monday.tasks[1].detail)
            assertTrue(monday.tasks[1].overdue)
        }

    @Test
    fun saysThatNothingIsDueAndLaterThatItNoLongerKnows() =
        runTest {
            dashboard()
            val snapshot = feed.fresh()
            assertEquals("Alles erledigt", snapshot.shown("2026-11-27", "23:59").tasksText)
            assertFalse(snapshot.shown("2026-11-27", "23:59").stale)
            assertTrue(snapshot.shown("2026-11-28", "00:00").stale)
        }

    @Test
    fun keepsTheCountWhenThereAreMoreTasksThanRoom() =
        runTest {
            dashboard(today = (1..12).map { task("t$it", "2026-11-21", "due") })
            val today = feed.fresh().shown("2026-11-21", "09:00")
            assertEquals(WIDGET_TASKS, today.tasks.size)
            assertEquals(12, today.taskCount)
        }

    @Test
    fun aTaskThatAsksForAReadingHasNoButton() =
        runTest {
            dashboard(today = listOf(task("oil", "2026-11-21", "due", odometer = "a1")))
            assertFalse(
                feed
                    .fresh()
                    .shown("2026-11-21", "09:00")
                    .tasks
                    .single()
                    .checkable,
            )
        }

    @Test
    fun aPostponedTaskComesBackOnItsDay() =
        runTest {
            dashboard()
            val tasks = listOf(taskJson("t9", "Water plants", status = "snoozed", dueDate = "2026-11-20", snoozedUntil = "2026-11-22"))
            app.offline.save(
                TaskKeys.LIST.name,
                TaskKeys.LIST.serializer,
                tasks.map { Json { ignoreUnknownKeys = true }.decodeFromString(it) },
                requireNotNull(app.offlineOwner()),
            )
            val snapshot = feed.fresh()
            assertEquals(emptyList(), ids(snapshot.shown("2026-11-21", "23:00")))
            assertEquals(listOf("t9"), ids(snapshot.shown("2026-11-22", "00:00")))
        }

    @Test
    fun theAppointmentFollowsTheClock() =
        runTest {
            dashboard()
            appointments(
                timed("a1", "2026-11-21T13:00:00.000Z", "2026-11-21T14:00:00.000Z", "\"Dorfplatz 1\""),
                timed("a2", "2026-11-22T08:00:00.000Z", "2026-11-22T09:00:00.000Z"),
            )
            val snapshot = feed.fresh()
            val morning = assertNotNull(snapshot.shown("2026-11-21", "09:00").appointment)
            assertEquals("a1", morning.id)
            assertEquals("Heute, 14:00", morning.whenText)
            assertEquals("Dorfplatz 1", morning.place)
            assertEquals("Läuft · bis 15:00", snapshot.shown("2026-11-21", "14:30").appointment?.whenText)
            assertEquals("Morgen, 09:00", snapshot.shown("2026-11-21", "15:00").appointment?.whenText)
            assertEquals("Heute, 09:00", snapshot.shown("2026-11-22", "00:00").appointment?.whenText)
            assertNull(snapshot.shown("2026-11-22", "10:00").appointment)
        }

    @Test
    fun aHolidayDoesNotHideWhatComesDuringIt() =
        runTest {
            dashboard()
            appointments(allDay("h", "2026-11-20", "2026-11-25"), timed("a", "2026-11-23T08:00:00.000Z", "2026-11-23T09:00:00.000Z"))
            val snapshot = feed.fresh()
            assertEquals("a", snapshot.shown("2026-11-21", "09:00").appointment?.id)
            val afterwards = assertNotNull(snapshot.shown("2026-11-24", "09:00").appointment)
            assertEquals("h", afterwards.id)
            assertEquals("Läuft · bis 25.11.", afterwards.whenText)
            assertEquals("Läuft · bis heute", snapshot.shown("2026-11-25", "09:00").appointment?.whenText)
        }

    @Test
    fun anAllDayAppointmentIsTodayUntilTheDayEnds() =
        runTest {
            dashboard()
            appointments(allDay("d", "2026-11-22", "2026-11-22"))
            val snapshot = feed.fresh()
            assertEquals("Morgen", snapshot.shown("2026-11-21", "09:00").appointment?.whenText)
            assertEquals("Heute", snapshot.shown("2026-11-22", "18:00").appointment?.whenText)
            assertNull(snapshot.shown("2026-11-23", "00:00").appointment)
        }

    @Test
    fun saysWhoOwesWhat() =
        runTest {
            dashboard(balances = balances(-1250))
            assertEquals(WidgetBalance("Du schuldest", "CHF 12.50", "Du schuldest CHF 12.50", "overdue"), feed.fresh().balance)
            dashboard(balances = balances(1250))
            assertEquals("Du bekommst", feed.fresh().balance?.label)
            dashboard(balances = balances(0))
            assertEquals("", feed.fresh().balance?.amount)
            dashboard()
            assertNull(feed.fresh().balance)
        }

    @Test
    fun aCompletionThatWaitsTakesTheTaskAwayWithoutTheServer() =
        runTest {
            dashboard(today = listOf(task("t1", "2026-11-21", "due"), task("t2", "2026-11-21", "due")))
            feed.fresh()
            server.offline = true
            completeWithoutDialog(app, "t1", "Task t1", "k-t1") {}
            assertEquals(listOf("t2"), ids(feed.fresh().shown("2026-11-21", "09:00")))
        }

    @Test
    fun startedWithoutAConnectionItShowsWhatTheDeviceKept() =
        runTest {
            dashboard(today = listOf(task("t1", "2026-11-21", "due")))
            appointments(timed("a1", "2026-11-21T13:00:00.000Z", "2026-11-21T14:00:00.000Z"))
            feed.fresh()
            app.household.clear()
            server.offline = true
            val today = feed.fresh().shown("2026-11-21", "09:00")
            assertEquals(listOf("t1"), ids(today))
            assertEquals("a1", today.appointment?.id)
        }

    @Test
    fun withoutAnythingKeptItAsksToOpenTheApp() =
        runTest {
            server.offline = true
            val snapshot = feed.fresh()
            assertTrue(snapshot.signedIn)
            assertTrue(snapshot.moments.single().stale)
        }

    @Test
    fun signedOutItHoldsNothingOfTheHousehold() =
        runTest {
            dashboard(today = listOf(task("t1", "2026-11-21", "due")), balances = balances(1250))
            feed.fresh()
            app.signedOut()
            val snapshot = feed.kept()
            assertFalse(snapshot.signedIn)
            assertNull(snapshot.balance)
            assertEquals(emptyList(), snapshot.moments)
            assertEquals("Öffne hauswart und melde dich an.", snapshot.labels.signIn)
        }

    @Test
    fun watchingHandsOverANewTextAfterAChangeAndAfterSigningOut() =
        runTest {
            dashboard()
            val texts = mutableListOf<String>()
            val watching = feed.watch { texts += it }
            server.awaitUntil {
                app.outbox.state.value.items
                    .isEmpty()
            }
            dashboard(today = listOf(task("t1", "2026-11-21", "due")))
            testScheduler.runCurrent()
            app.changed("tasks")
            testScheduler.advanceUntilIdle()
            server.awaitUntil { texts.any { "Task t1" in it } }
            app.signedOut()
            server.awaitUntil { texts.last().contains("\"signedIn\":false") }
            watching.cancel()
        }

    /** The widget reads these names (`WidgetSnapshot.swift`): renaming one here needs the same change there and a new [WIDGET_VERSION]. */
    @Test
    fun theTextHasTheNamesTheWidgetReads() =
        runTest {
            dashboard(today = listOf(task("t1", "2026-11-21", "due")), balances = balances(1250))
            appointments(timed("a1", "2026-11-21T13:00:00.000Z", "2026-11-21T14:00:00.000Z"))
            val root = Json.parseToJsonElement(WidgetFeed.encode(feed.fresh())).jsonObject
            assertEquals(setOf("version", "signedIn", "labels", "balance", "moments"), root.keys)
            assertEquals(
                setOf("today", "nextAppointment", "noAppointment", "balance", "noBalance", "complete", "signIn", "stale"),
                root.getValue("labels").jsonObject.keys,
            )
            assertEquals(setOf("label", "amount", "text", "tone"), root.getValue("balance").jsonObject.keys)
            val moment =
                root
                    .getValue("moments")
                    .jsonArray
                    .first()
                    .jsonObject
            assertEquals(setOf("from", "tasks", "taskCount", "tasksText", "appointment", "stale"), moment.keys)
            assertEquals(
                setOf("id", "title", "detail", "overdue", "occurrenceKey", "checkable"),
                moment
                    .getValue("tasks")
                    .jsonArray
                    .first()
                    .jsonObject.keys,
            )
            assertEquals(setOf("id", "title", "whenText", "place"), moment.getValue("appointment").jsonObject.keys)
        }
}
