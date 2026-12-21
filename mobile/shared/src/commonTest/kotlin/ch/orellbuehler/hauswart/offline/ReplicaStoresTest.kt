package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.feature.appointments.AppointmentDetailStore
import ch.orellbuehler.hauswart.feature.appointments.AppointmentsListStore
import ch.orellbuehler.hauswart.feature.appointments.AppointmentsSectionStore
import ch.orellbuehler.hauswart.feature.dashboard.DashboardStore
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.notifications.NotificationsStore
import ch.orellbuehler.hauswart.feature.tasks.ACTION_COMPLETE
import ch.orellbuehler.hauswart.feature.tasks.TaskActionStore
import ch.orellbuehler.hauswart.feature.tasks.TaskDetailStore
import ch.orellbuehler.hauswart.feature.tasks.TasksListStore
import ch.orellbuehler.hauswart.feature.tasks.completionJson
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The screens of the first areas open without a connection from what a pass of the replica kept, although nobody ever opened them:
 * a first app fills the copy, a second one on the same folder (the app after a restart) has no connection at all.
 */
class ReplicaStoresTest {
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

    private suspend fun copyThenGoOffline(
        prepare: ReplicaWorld.() -> Unit = {},
        afterPublish: () -> Unit = {},
    ) {
        ReplicaWorld(first).apply(prepare).publish()
        afterPublish()
        first.app.replica.syncAndAwait()
        assertTrue(first.app.replica.state.value.firstCopyDone)
        second.offline = true
    }

    @Test
    fun theTasksListOpensFromTheCopy() =
        runTest {
            copyThenGoOffline()
            val store = TasksListStore(second.app)
            val state = store.await { !it.loading }
            assertNull(state.error)
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            assertEquals(2, state.shown)
            assertEquals(listOf("Kitchen"), state.rooms.drop(1).map { it.label })
            assertEquals(2, state.assets.drop(1).size)
            store.setArchived(true)
            assertEquals(3, store.await { it.total == 3 }.shown)
            store.close()
        }

    @Test
    fun theTaskDetailOpensFromTheCopyWithHistoryAndParts() =
        runTest {
            copyThenGoOffline(prepare = { recentCompletions["t2"] = 1 })
            val store = TaskDetailStore(second.app, "t2")
            val state = store.await { !it.loading }
            assertNull(state.error)
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            val view = assertNotNull(state.view)
            assertEquals("Clean oven", view.title)
            assertEquals(1, view.history.size)
            store.close()
        }

    @Test
    fun theDialogOfATaskOpensFromTheCopyWithItsVehicleContactsAndNotes() =
        runTest {
            copyThenGoOffline()
            val odometer = TaskActionStore(second.app, "t1", ACTION_COMPLETE)
            val counting = odometer.await { !it.loading }
            assertNull(counting.loadError)
            assertTrue(counting.offlineText.orEmpty().isNotBlank())
            assertNotNull(counting.odometerLabel)
            assertTrue(counting.odometerHint.isNotBlank())
            odometer.close()

            val store = TaskActionStore(second.app, "t2", ACTION_COMPLETE)
            assertNull(store.await { !it.loading }.loadError)
            store.prepareServiceLog()
            val state = store.await { !it.logLoading && it.contacts.isNotEmpty() }
            assertNull(state.logError)
            assertEquals(2, state.contacts.size)
            assertEquals(1, state.notes.size)
            store.close()
        }

    @Test
    fun theDashboardOpensFromTheCopyWithTheUnreadCount() =
        runTest {
            copyThenGoOffline()
            val store = DashboardStore(second.app)
            val state = store.await { !it.loading }
            assertNull(state.error)
            assertEquals(2, state.unreadNotifications)
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            assertNotNull(state.view)
            store.close()
        }

    @Test
    fun theAppointmentsOpenFromTheCopy() =
        runTest {
            copyThenGoOffline()
            val list = AppointmentsListStore(second.app)
            val listed = list.await { !it.loading }
            assertNull(listed.error)
            assertTrue(listed.offlineText.orEmpty().isNotBlank())
            assertEquals(1, listed.total)
            list.close()

            val detail = AppointmentDetailStore(second.app, "ap1")
            val shown = detail.await { !it.loading }
            assertNull(shown.error)
            assertEquals("Service", shown.detail?.title)
            assertTrue(shown.offlineText.orEmpty().isNotBlank())
            detail.close()

            val card = AppointmentsSectionStore(second.app, "", "c1", "")
            val rows = card.await { !it.loading }
            assertNull(rows.error)
            assertEquals(listOf("ap1"), rows.rows.map { it.id })
            assertTrue(rows.offlineText.orEmpty().isNotBlank())
            card.close()

            val none = AppointmentsSectionStore(second.app, "", "a2", "")
            assertEquals(emptyList(), none.await { !it.loading }.rows)
            none.close()
        }

    @Test
    fun theNotificationsOpenFromTheCopy() =
        runTest {
            copyThenGoOffline()
            val store = NotificationsStore(second.app)
            val state = store.await { !it.loading }
            assertNull(state.error)
            assertEquals(1, state.rows.size)
            assertEquals(2, state.unreadCount)
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            store.setOnlyUnread(true)
            assertEquals(1, store.await { !it.loading && it.onlyUnread }.rows.size)
            store.close()
        }

    @Test
    fun noMoreIsOfferedWhileAListComesFromTheDevice() =
        runTest {
            copyThenGoOffline(
                prepare = { recentCompletions["t2"] = 20 },
                afterPublish = {
                    first.on("GET", "/api/v1/notifications", """{"items":[${ReplicaWorld.NOTIFICATION}],"nextCursor":"next"}""")
                    first.on("GET", "/api/v1/completions", """{"items":[${completionJson("c1", "t2")}],"nextCursor":"more"}""")
                },
            )
            val live = NotificationsStore(first.app)
            assertTrue(live.await { !it.loading }.hasMore, "online the next page is offered")
            live.close()
            val liveDetail = TaskDetailStore(first.app, "t2")
            assertTrue(liveDetail.await { !it.loading }.moreHistory)
            liveDetail.close()

            val notifications = NotificationsStore(second.app)
            val shown = notifications.await { !it.loading }
            assertTrue(shown.offlineText.orEmpty().isNotBlank())
            assertEquals(1, shown.rows.size)
            assertFalse(shown.hasMore, "the older pages are not on the device: no 'more' that can only fail")
            notifications.close()

            val detail = TaskDetailStore(second.app, "t2")
            val view = detail.await { !it.loading }
            assertTrue(view.offlineText.orEmpty().isNotBlank())
            assertEquals(1, assertNotNull(view.view).history.size)
            assertFalse(view.moreHistory)
            detail.close()
        }

    @Test
    fun offlineAfterMidnightTheCopyOfYesterdayIsStillShownWithItsStand() =
        runTest {
            copyThenGoOffline()
            second.app.replica.clock = { nowMillis() + 2L * 24 * 60 * 60 * 1000 }
            second.app.replica.syncAndAwait()
            assertEquals(0, second.requests.count { it.path == "/api/v1/tasks" }, "no answer ends the pass quietly")

            val appointments = AppointmentsListStore(second.app)
            val listed = appointments.await { !it.loading }
            assertNull(listed.error)
            assertTrue(listed.offlineText.orEmpty().isNotBlank())
            assertEquals(1, listed.total)
            appointments.close()

            val dashboard = DashboardStore(second.app)
            val home = dashboard.await { !it.loading }
            assertNull(home.error)
            assertTrue(home.offlineText.orEmpty().isNotBlank())
            assertNotNull(home.view)
            dashboard.close()
        }

    @Test
    fun aTaskOpenedFromTheCopyCanBeCompletedAndShowsThatItWaits() =
        runTest {
            copyThenGoOffline()
            val list = TasksListStore(second.app)
            val row =
                list
                    .await { !it.loading }
                    .groups
                    .flatMap { it.rows }
                    .first { it.id == "t2" }
            assertNull(row.waitingText)

            val detail = TaskDetailStore(second.app, "t2")
            assertNotNull(detail.await { !it.loading }.view)
            detail.complete()
            val done = detail.await { it.notice != null }
            assertEquals(tr("m_outbox_queued_task"), done.notice?.message)
            assertEquals(tr("m_outbox_waiting"), detail.await { it.waitingText != null }.waitingText)
            assertEquals(
                tr("m_outbox_waiting"),
                list
                    .await { s ->
                        s.groups
                            .flatMap { it.rows }
                            .first { it.id == "t2" }
                            .waitingText != null
                    }.groups
                    .flatMap { it.rows }
                    .first {
                        it.id ==
                            "t2"
                    }.waitingText,
            )
            assertEquals(1, second.app.outbox.pendingCount)

            // the connection is back: the item goes and the screens reload from the server, without the "offline" line and the "waiting" hint
            second.offline = false
            ReplicaWorld(second).publish()
            second.on(
                "POST",
                "/api/v1/tasks/t2/complete",
                """{"completion":${completionJson("c9", "t2")},"task":${ReplicaWorld(second).task("t2")}}""",
                HttpStatusCode.Created,
            )
            second.app.outbox.sendNow()
            second.awaitRequest("POST", "/api/v1/tasks/t2/complete")
            second.awaitUntil { second.app.outbox.pendingCount == 0 }
            val live = detail.await { !it.loading && it.offlineText == null && it.waitingText == null }
            assertNull(live.error)
            list.await { s -> !s.loading && s.offlineText == null && s.groups.flatMap { it.rows }.all { it.waitingText == null } }
            detail.close()
            list.close()
        }
}
