package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.TOPIC_RECONNECTED
import ch.orellbuehler.hauswart.api.generated.CompletionsListResponse
import ch.orellbuehler.hauswart.api.generated.TaskDetail
import ch.orellbuehler.hauswart.api.generated.User
import ch.orellbuehler.hauswart.feature.tasks.TASKS_SERIALIZER
import ch.orellbuehler.hauswart.feature.tasks.TaskKeys
import ch.orellbuehler.hauswart.feature.tasks.taskHistoryKey
import ch.orellbuehler.hauswart.feature.tasks.taskKey
import ch.orellbuehler.hauswart.feature.tasks.taskPartsKey
import ch.orellbuehler.hauswart.testing.TestApp
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TestTimeSource

internal object XKeys : KeyGroup() {
    val ONE = key("x.one", TASKS_SERIALIZER)
    val TWO = key("x.two", TASKS_SERIALIZER)
    val THREE = key("x.three", TASKS_SERIALIZER)
}

@OptIn(ExperimentalCoroutinesApi::class)
class ReplicaTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val world = ReplicaWorld(server)
    private var clockMs = 1_000_000L
    private val slept = mutableListOf<Long>()
    private val time = TestTimeSource()
    private val begin = time.markNow()

    private fun elapsedMs() = begin.elapsedNow().inWholeMilliseconds

    init {
        app.replica.clock = { clockMs }
        app.replica.useTimeSource(time)
        app.replica.sleep = {
            slept += it
            clockMs += it
            time += it.milliseconds
        }
        app.replica.detailQuota = 0
        world.publish()
    }

    @AfterTest
    fun tearDown() = server.close()

    private suspend fun pass() = app.replica.syncAndAwait()

    private val tasksDetail = "GET /api/v1/tasks/t1"

    @Test
    fun theFirstPassFetchesEverythingRegistered() =
        runTest {
            pass()
            val made = world.since(0)
            assertEquals(1, made.count { it == "GET /api/v1/sync/state" })
            listOf(
                "GET /api/v1/tasks",
                "GET /api/v1/tasks/t1",
                "GET /api/v1/tasks/t2",
                "GET /api/v1/tasks/t3",
                "GET /api/v1/tasks/t1/parts",
                "GET /api/v1/rooms",
                "GET /api/v1/assets",
                "GET /api/v1/contacts",
                "GET /api/v1/assets/a1/vehicle",
                "GET /api/v1/assets/a2/notes",
                "GET /api/v1/appointments",
                "GET /api/v1/costs/forecast",
                "GET /api/v1/dashboard",
                "GET /api/v1/notifications",
                "GET /api/v1/notifications/unread-count",
            ).forEach { assertTrue(it in made, "$it was not asked for: $made") }
            assertEquals(0, made.count { it == "GET /api/v1/completions" }, "the history is in the detail while it holds fewer than a page")
            val state = app.replica.state.value
            assertTrue(state.firstCopyDone)
            assertNotNull(state.lastSuccessAt)
            assertEquals(true, state.supported)
            assertEquals(0, state.problems)
            val list = app.offline.load(TaskKeys.LIST.name, TASKS_SERIALIZER)
            assertEquals(listOf("t1", "t2"), assertNotNull(list).value.map { it.id })
            assertTrue(app.offline.has(taskKey("t3").name))
        }

    @Test
    fun aSecondPassWithUnchangedTokensAsksOnlyForTheState() =
        runTest {
            pass()
            val before = server.requests.size
            pass()
            assertEquals(listOf("GET /api/v1/sync/state"), world.since(before))
        }

    @Test
    fun aChangedTokenFetchesOnlyTheSourcesOfThatTopic() =
        runTest {
            pass()
            var before = server.requests.size
            world.move("contacts")
            pass()
            assertEquals(listOf("GET /api/v1/sync/state", "GET /api/v1/emergency", "GET /api/v1/contacts"), world.since(before))

            before = server.requests.size
            world.move("notifications")
            pass()
            assertEquals(3, world.since(before).count { it.startsWith("GET /api/v1/notifications") })
            assertTrue("GET /api/v1/tasks" !in world.since(before))
        }

    @Test
    fun aSourceOfSeveralTopicsIsFetchedWhenAnyOfThemMoved() =
        runTest {
            pass()
            var before = server.requests.size
            world.move("vehicles")
            pass()
            // the vehicle's numbers and tire sets follow the vehicles' token; its details, readings and fills follow its row
            assertEquals(
                listOf(
                    "GET /api/v1/sync/state",
                    "GET /api/v1/assets/a1/vehicle/stats",
                    "GET /api/v1/assets/a1/vehicle/stats",
                    "GET /api/v1/assets/a1/tire-sets",
                ),
                world.since(before),
            )

            before = server.requests.size
            world.move("costs")
            pass()
            assertEquals(
                listOf(
                    "GET /api/v1/sync/state",
                    "GET /api/v1/cost-books",
                    "GET /api/v1/cost-tags",
                    "GET /api/v1/costs/exchange-rates",
                    "GET /api/v1/costs/recent-categories",
                    "GET /api/v1/costs",
                    "GET /api/v1/cost-budgets",
                    "GET /api/v1/costs/budgets/status",
                    "GET /api/v1/cost-recurrences",
                    "GET /api/v1/costs/forecast",
                    "GET /api/v1/integrations",
                    "GET /api/v1/finance/suggestions",
                    "GET /api/v1/dashboard",
                ),
                world.since(before),
            )

            before = server.requests.size
            world.move("parts")
            pass()
            assertEquals(
                listOf(
                    "GET /api/v1/sync/state",
                    "GET /api/v1/parts",
                    "GET /api/v1/parts/order-now",
                    "GET /api/v1/costs/forecast",
                    "GET /api/v1/dashboard",
                ),
                world.since(before),
            )
        }

    @Test
    fun onlyTheDetailsOfTasksThatChangedAreFetchedAgain() =
        runTest {
            pass()
            val before = server.requests.size
            world.updated["t2"] = "2026-11-21T09:00:00.000Z"
            world.move("tasks")
            pass()
            val made = world.since(before)
            assertTrue("GET /api/v1/tasks" in made)
            assertEquals(1, made.count { it == "GET /api/v1/tasks/t2" })
            assertEquals(0, made.count { it == tasksDetail })
            assertEquals(0, made.count { it == "GET /api/v1/tasks/t3" })
            assertEquals(
                "2026-11-21T09:00:00.000Z",
                app.offline
                    .load(taskKey("t2").name, TaskDetail.serializer())
                    ?.value
                    ?.updatedAt,
            )
        }

    @Test
    fun aTokenThatMovedForNothingTheRowsShowFetchesNoDetail() =
        runTest {
            pass()
            val before = server.requests.size
            world.move("tasks")
            pass()
            assertEquals(
                listOf(
                    "GET /api/v1/sync/state",
                    "GET /api/v1/tasks",
                    "GET /api/v1/hints",
                    "GET /api/v1/costs/forecast",
                    "GET /api/v1/dashboard",
                ),
                world.since(before),
            )
        }

    @Test
    fun aNewDayFetchesOnlyTheDetailsThatHavePreparationsAgain() =
        runTest {
            world.withPreparations += "t2"
            world.withPreparations += "t3"
            world.publish()
            pass()
            val before = server.requests.size
            world.today = "2026-11-22"
            world.move("tasks")
            pass()
            val made = world.since(before)
            assertEquals(0, made.count { it == tasksDetail }, "no preparations: the row says everything")
            assertEquals(1, made.count { it == "GET /api/v1/tasks/t2" })
            assertEquals(0, made.count { it == "GET /api/v1/tasks/t3" }, "an archived task follows its row only")
            val resumed = server.requests.size
            pass()
            assertEquals(listOf("GET /api/v1/sync/state"), world.since(resumed))
        }

    @Test
    fun theHistoryPageIsTheDetailsRecentCompletionsWhileTheyAreFewerThanAPage() =
        runTest {
            world.recentCompletions["t1"] = 3
            world.recentCompletions["t2"] = 20
            world.publish()
            pass()
            val made = world.requests()
            assertEquals(1, made.count { it == "GET /api/v1/completions" }, "only the full one asks for the page")
            val derived = app.offline.load(taskHistoryKey("t1").name, CompletionsListResponse.serializer())?.value
            assertEquals(listOf("r1", "r2", "r3"), assertNotNull(derived).items.map { it.id })
            assertNull(derived.nextCursor)
            val asked = app.offline.load(taskHistoryKey("t2").name, CompletionsListResponse.serializer())?.value
            assertEquals(listOf("c1"), assertNotNull(asked).items.map { it.id })
        }

    @Test
    fun theRollingQuotaFetchesTheOldestDetailsAgainOnAFullPassOnly() =
        runTest {
            world.ids += listOf("t4", "t5")
            world.publish()
            pass()
            app.replica.detailQuota = 2
            clockMs += 10_000
            var before = server.requests.size
            world.move("tasks")
            app.replica.sync(setOf("tasks"))
            app.replica.idle()
            assertEquals(
                0,
                world.since(before).count { it.startsWith("GET /api/v1/tasks/t") && it != "GET /api/v1/tasks" },
                "an own write's pass adds none",
            )

            before = server.requests.size
            world.move("tasks")
            pass()
            val first =
                world.since(before).filter {
                    it.startsWith("GET /api/v1/tasks/t") &&
                        !it.endsWith("/parts") &&
                        it != "GET /api/v1/tasks"
                }
            assertEquals(2, first.size, "two of the four tasks that are not archived: $first")
            clockMs += 10_000
            before = server.requests.size
            world.move("tasks")
            pass()
            val second =
                world.since(before).filter {
                    it.startsWith("GET /api/v1/tasks/t") &&
                        !it.endsWith("/parts") &&
                        it != "GET /api/v1/tasks"
                }
            assertEquals(2, second.size)
            assertTrue(first.none { it in second }, "the oldest first: the others now: $first then $second")
        }

    @Test
    fun anIdThatLeftTheListLosesItsDetailFiles() =
        runTest {
            pass()
            assertTrue(app.offline.has(taskKey("t2").name))
            assertTrue(app.offline.has(taskPartsKey("t2").name))
            world.ids.remove("t2")
            world.move("tasks")
            pass()
            assertFalse(app.offline.has(taskKey("t2").name))
            assertFalse(app.offline.has(taskPartsKey("t2").name))
            assertTrue(app.offline.has(taskKey("t1").name))
        }

    @Test
    fun noAnswerInTheMiddleKeepsTheOldTokensAndTheNextPassGoesOnWhereItStopped() =
        runTest {
            // t2 is overdue and goes first, t1 is due and comes second: the gateway fails on the second
            world.server.on("GET", "/api/v1/tasks/t1", "<html>gateway</html>", HttpStatusCode.BadGateway)
            pass()
            assertFalse(app.replica.state.value.firstCopyDone)
            val first = world.requests()
            assertEquals(1, first.count { it == "GET /api/v1/tasks/t2" })
            assertEquals(1, first.count { it == tasksDetail })
            assertTrue("GET /api/v1/contacts" !in first, "a pass stops at the first request without an answer")
            assertTrue(app.offline.has(taskKey("t2").name))

            world.publish()
            val before = server.requests.size
            pass()
            val made = world.since(before)
            assertEquals(0, made.count { it == "GET /api/v1/tasks/t2" }, "what was fetched stays")
            assertEquals(1, made.count { it == tasksDetail })
            assertTrue("GET /api/v1/contacts" in made)
            assertTrue(app.replica.state.value.firstCopyDone)
        }

    @Test
    fun aTooManyRequestsAnswerStopsThePassAndWaitsForTheTimeTheServerNamed() =
        runTest {
            server.onError(
                "GET",
                "/api/v1/tasks/t2",
                HttpStatusCode.TooManyRequests,
                "rate_limited",
                details = """{"retryAfterSeconds":30}""",
            )
            pass()
            assertEquals(30_000, app.replica.blockedForMs())
            val before = server.requests.size
            pass()
            assertEquals(emptyList(), world.since(before), "nothing is asked for while the server asked to wait")
            clockMs += 31_000
            time += 31_000.milliseconds
            world.publish()
            pass()
            assertTrue(app.replica.state.value.firstCopyDone)
        }

    @Test
    fun theRequestsOfTheReplicaStayWithinTheBudgetOfAMinute() =
        runTest {
            app.replica.budgetPerMinute = 5
            app.household.get()
            val before = server.requests.size
            val start = elapsedMs()
            pass()
            val total = server.requests.size - before
            assertTrue(total > 10, "the first pass makes more requests than the budget of a minute")
            assertEquals(total, app.replica.paced, "every request of the pass, the household's too, went through the budget")
            assertEquals(((total - 1) / 5) * 60_000L, elapsedMs() - start)
            assertTrue(slept.all { it in 1..60_000 })
        }

    @Test
    fun aClockSetBackDoesNotMakeTheReplicaSleep() =
        runTest {
            app.replica.budgetPerMinute = 5
            app.household.get()
            val wall = clockMs
            app.replica.clock = { wall - 10L * 24 * 3600 * 1000 }
            pass()
            assertTrue(slept.sum() <= 20 * 60_000L, "the waits follow the monotonic clock: ${slept.sum()}")
        }

    @Test
    fun aServerWithoutTheSyncFeatureGetsNoRequestOfTheReplica() =
        runTest {
            server.household(features = listOf("idempotency"))
            pass()
            assertEquals(emptyList(), world.since(0))
            assertEquals(false, app.replica.state.value.supported)
            assertFalse(app.replica.state.value.firstCopyDone)
        }

    @Test
    fun withoutAFolderNothingIsAskedFor() =
        runTest {
            val bare = TestApp(keepOffline = false).also { it.signIn() }
            try {
                ReplicaWorld(bare).publish()
                bare.app.replica.syncAndAwait()
                assertEquals(
                    emptyList(),
                    bare.requests.filter { it.path != "/api/v1/household" && it.path != "/api/v1/users/directory" },
                )
            } finally {
                bare.close()
            }
        }

    @Test
    fun aSignOutDuringAPassWritesNothingAfterwards() =
        runTest {
            val replica =
                Replica(
                    app,
                    listOf(
                        ReplicaSource("first", setOf("tasks"), keysOf(XKeys.ONE, XKeys.TWO)) {
                            keep(XKeys.ONE, emptyList())
                            app.signedOut()
                            keep(XKeys.TWO, emptyList())
                        },
                        ReplicaSource("second", setOf("contacts"), keysOf(XKeys.THREE)) {
                            keep(XKeys.THREE, emptyList())
                        },
                    ),
                )
            replica.clock = { clockMs }
            replica.sleep = { clockMs += it }
            replica.sync()
            replica.idle()
            server.signIn()
            assertNull(app.offline.load("x.two", TASKS_SERIALIZER))
            assertNull(app.offline.load("x.three", TASKS_SERIALIZER))
            assertNull(app.offline.load(Replica.INDEX_KEY, ReplicaIndex.serializer()))
        }

    @Test
    fun anotherPersonNeverReadsTheIndexOfTheFirst() =
        runTest {
            pass()
            assertNotNull(app.offline.load(Replica.INDEX_KEY, ReplicaIndex.serializer()))
            app.session.signOut()
            app.replica.release()
            app.session.signIn("hw_other", User(id = "u2", username = "ben", displayName = "Ben", role = "member", locale = "de"))
            assertNull(app.offline.load(Replica.INDEX_KEY, ReplicaIndex.serializer()))
            val before = server.requests.size
            pass()
            val made = world.since(before)
            assertTrue("GET /api/v1/tasks" in made, "the second person gets a copy of their own: $made")
            assertEquals(1, made.count { it == "GET /api/v1/tasks" })
        }

    @Test
    fun theIndexComesBackAfterARestart() =
        runTest {
            pass()
            val restarted = TestApp(offlineDirectory = server.offlineDirectory, settings = server.settings, secure = server.secure)
            try {
                ReplicaWorld(restarted).publish()
                restarted.app.replica.ensureLoaded()
                assertTrue(restarted.app.replica.state.value.firstCopyDone)
                restarted.app.replica.clock = { clockMs }
                restarted.app.replica.syncAndAwait()
                assertEquals(
                    listOf("GET /api/v1/sync/state"),
                    restarted.requests.map { "${it.method} ${it.path}" }.filter { !it.contains("household") && !it.contains("directory") },
                )
            } finally {
                restarted.close()
            }
        }

    @Test
    fun aPassForOneTopicLeavesTheOthersAlone() =
        runTest {
            pass()
            world.move("contacts", "notifications")
            val before = server.requests.size
            app.replica.sync(setOf("contacts"))
            app.replica.idle()
            val made = world.since(before)
            assertEquals(listOf("GET /api/v1/sync/state", "GET /api/v1/emergency", "GET /api/v1/contacts"), made)
        }

    @Test
    fun ownWritesStartAPassForTheirTopicAfterTheDebounce() =
        runTest {
            pass()
            world.move("contacts")
            app.replica.automatic = true
            val before = server.requests.size
            app.changed("contacts")
            runCurrent()
            app.replica.idle()
            assertEquals(listOf("GET /api/v1/sync/state", "GET /api/v1/emergency", "GET /api/v1/contacts"), world.since(before))
            assertTrue(slept.contains(app.replica.debounceMs))
        }

    @Test
    fun theConnectionComingBackStartsAFullPass() =
        runTest {
            pass()
            world.move("contacts", "rooms")
            app.replica.automatic = true
            val before = server.requests.size
            app.changed(TOPIC_RECONNECTED)
            runCurrent()
            app.replica.idle()
            val made = world.since(before)
            assertTrue("GET /api/v1/contacts" in made && "GET /api/v1/rooms" in made)
        }

    @Test
    fun askingForEverythingFetchesAllPartsAgainWhateverTheTokensSay() =
        runTest {
            pass()
            val before = server.requests.size
            app.replica.syncAll()
            app.replica.idle()
            val made = world.since(before)
            assertEquals(1, made.count { it == tasksDetail })
            assertEquals(1, made.count { it == "GET /api/v1/tasks/t3" })
            assertTrue("GET /api/v1/contacts" in made)
        }

    @Test
    fun theArchivedListIsTheOtherOneWithoutTheArchivedTasks() =
        runTest {
            pass()
            val all =
                app.offline
                    .load("tasks.list.archived", TASKS_SERIALIZER)
                    ?.value
                    .orEmpty()
            assertEquals(listOf("t1", "t2", "t3"), all.map { it.id })
            assertEquals(
                listOf("t1", "t2"),
                app.offline
                    .load(TaskKeys.LIST.name, TASKS_SERIALIZER)
                    ?.value
                    .orEmpty()
                    .map { it.id },
            )
        }
}
