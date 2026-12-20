package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.feature.contacts.ContactKeys
import ch.orellbuehler.hauswart.feature.tasks.TASKS_SERIALIZER
import ch.orellbuehler.hauswart.feature.tasks.TasksListStore
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlin.coroutines.ContinuationInterceptor
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TestTimeSource

internal object RKeys : KeyGroup() {
    val ONE = key("r.one", TASKS_SERIALIZER)
    val ITEMS = family("r.item.", TASKS_SERIALIZER)
}

/** Passes that go wrong, stop, run out of time or meet a session that ended: the replica ends them quietly and writes nothing it should not. */
class ReplicaRobustnessTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val world = ReplicaWorld(server)
    private var clockMs = 1_000_000L
    private val time = TestTimeSource()
    private val begin = time.markNow()
    private val day = 24L * 60 * 60 * 1000

    init {
        world.publish()
        configure(app.replica)
        app.replica.detailQuota = 0
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun configure(replica: Replica): Replica {
        replica.automatic = false
        replica.clock = { clockMs }
        replica.useTimeSource(time)
        replica.sleep = { ms ->
            clockMs += ms
            time += ms.milliseconds
        }
        return replica
    }

    private fun custom(vararg sources: ReplicaSource) = configure(Replica(app, sources.toList()))

    private fun elapsedMs() = begin.elapsedNow().inWholeMilliseconds

    private suspend fun index(): ReplicaIndex? = app.offline.load(Replica.INDEX_KEY, ReplicaIndex.serializer())?.value

    private val strings = ListSerializer(String.serializer())

    @Test
    fun aSourceThatThrowsDoesNotCrashThePassAndIsCounted() =
        runTest {
            val replica =
                custom(
                    ReplicaSource("bad", setOf("tasks"), keysOf(RKeys.ONE)) { throw SerializationException("Secret title in a message") },
                    ReplicaSource("worse", setOf("rooms"), emptyList<String>()) { error("boom") },
                    ReplicaSource("good", setOf("contacts"), keysOf(XKeys.THREE)) { keep(XKeys.THREE, emptyList()) },
                )
            replica.syncAndAwait()
            assertEquals(2, replica.state.value.problems)
            assertFalse(replica.state.value.firstCopyDone)
            assertFalse(replica.state.value.running)
            assertNotNull(app.offline.load(XKeys.THREE.name, TASKS_SERIALIZER), "the sources after a failing one still run")
            assertEquals("IllegalStateException", replica.lastProblem)
            assertTrue("Secret" !in replica.lastProblem.orEmpty(), "only the kind of the error is noted, never its text")
        }

    @Test
    fun anItemThatThrowsIsSkippedAndTheRestIsKept() =
        runTest {
            val replica =
                custom(
                    ReplicaSource("items", setOf("tasks"), keysOf(RKeys.ITEMS)) {
                        details("g", listOf(Detail("a", "1"), Detail("b", "1"))) { id ->
                            if (id == "a") throw SerializationException("bad file")
                            keep(RKeys.ITEMS.of(id), emptyList())
                        }
                    },
                )
            replica.syncAndAwait()
            assertEquals(1, replica.state.value.problems)
            assertEquals(setOf("g.b"), index()?.details?.keys?.toSet())
        }

    @Test
    fun theStandIsWhenTheCopyWasLastFoundCurrentNotWhenAFileWasWritten() =
        runTest {
            app.offline.clock = { 1_000L }
            app.replica.syncAndAwait()
            clockMs += 21 * day
            app.replica.syncAndAwait()
            server.offline = true
            val reads = app.reads()
            reads.read(ContactKeys.ALL) { throw ApiException(0, ApiException.NETWORK, "offline") }
            assertEquals(clockMs, reads.staleSince, "the list was checked now, although its file is three weeks old")

            val seen = CacheKey("costs.seen-only", ListSerializer(CostEntry.serializer()))
            app.offline.save(seen.name, seen.serializer, emptyList(), app.offlineOwner().orEmpty())
            val costs = app.reads()
            costs.read(seen) { throw ApiException(0, ApiException.NETWORK, "offline") }
            assertEquals(1_000L, costs.staleSince, "no source owns the key: the file's own time")
        }

    @Test
    fun theSweepKeepsWhatTheIndexCallsCurrentAndStillRemovesTheRest() =
        runTest {
            app.offline.clock = { 1_000L }
            app.replica.syncAndAwait()
            val owner = app.offlineOwner().orEmpty()
            app.offline.save("costs.old", strings, listOf("a"), owner)
            clockMs += 200 * day
            val before = server.requests.size
            app.replica.syncAndAwait()
            assertTrue(app.offline.has(ContactKeys.ALL.name), "read only by a dialog, but current")
            assertTrue(app.offline.has("tasks.detail.t1"))
            assertTrue(app.offline.has("dashboard"))
            assertFalse(app.offline.has("costs.old"), "what no source owns goes after 90 days")
            assertEquals(listOf("GET /api/v1/sync/state"), world.since(before))
        }

    @Test
    fun aSourceWhoseWholeListFileIsGoneIsFetchedAgainWhateverTheTokensSay() =
        runTest {
            app.replica.syncAndAwait()
            app.offline.remove(ContactKeys.ALL.name)
            val before = server.requests.size
            app.replica.syncAndAwait()
            assertEquals(listOf("GET /api/v1/sync/state", "GET /api/v1/contacts"), world.since(before))
            assertTrue(app.offline.has(ContactKeys.ALL.name))
        }

    @Test
    fun aPassStopsCleanlyAtItsDeadlineAndTheNextOneGoesOn() =
        runTest {
            app.household.get()
            app.replica.budgetPerMinute = 5
            val before = server.requests.size
            val start = elapsedMs()
            app.replica.syncAndAwait(deadlineSeconds = 90)
            assertTrue(elapsedMs() - start <= 90_000, "no wait past the deadline: ${elapsedMs() - start}")
            assertEquals(10, server.requests.size - before, "two windows of the budget fit into 90 seconds")
            assertFalse(app.replica.state.value.firstCopyDone)
            assertEquals(0, app.replica.state.value.problems, "stopping is no problem")
            val saved = assertNotNull(index(), "the index was written at the stop")
            assertTrue(saved.details.isNotEmpty() || saved.sources.isNotEmpty())

            app.replica.syncAndAwait()
            assertTrue(app.replica.state.value.firstCopyDone)
            assertEquals(1, world.requests().count { it == "GET /api/v1/tasks/t2" }, "what the first pass fetched stays")
        }

    @Test
    fun theIndexIsWrittenEveryFiveItems() =
        runTest {
            val seen = mutableListOf<Int>()
            val replica =
                custom(
                    ReplicaSource("items", setOf("tasks"), keysOf(RKeys.ITEMS)) {
                        details("g", (1..12).map { Detail("i$it", "1") }) { id ->
                            seen += index()?.details?.size ?: 0
                            keep(RKeys.ITEMS.of(id), emptyList())
                        }
                    },
                )
            replica.syncAndAwait()
            assertEquals(12, seen.size)
            assertEquals(0, seen[4])
            assertEquals(5, seen[5], "written after the fifth")
            assertEquals(10, seen[10])
        }

    @Test
    fun theIndexIsWrittenEveryFewSecondsToo() =
        runTest {
            val seen = mutableListOf<Int>()
            val replica =
                custom(
                    ReplicaSource("items", setOf("tasks"), keysOf(RKeys.ITEMS)) {
                        details("g", (1..4).map { Detail("i$it", "1") }) { id ->
                            seen += index()?.details?.size ?: 0
                            time += 6.seconds
                            keep(RKeys.ITEMS.of(id), emptyList())
                        }
                    },
                )
            replica.syncAndAwait()
            assertEquals(listOf(0, 1, 2, 3), seen, "after every item that took the time")
        }

    @Test
    fun stopEndsTheRunningPassAfterWritingTheIndexAndNextPassesAreNotAffected() =
        runTest {
            lateinit var replica: Replica
            var stopped = false
            replica =
                custom(
                    ReplicaSource("items", setOf("tasks"), keysOf(RKeys.ITEMS)) {
                        details("g", (1..10).map { Detail("i$it", "1") }) { id ->
                            if (id == "i3" && !stopped) {
                                stopped = true
                                replica.stop()
                            }
                            keep(RKeys.ITEMS.of(id), emptyList())
                        }
                    },
                )
            replica.syncAndAwait()
            assertEquals(setOf("g.i1", "g.i2"), index()?.details?.keys?.toSet(), "the item that was asked to stop at is not kept")
            assertFalse(replica.state.value.firstCopyDone)
            assertEquals(0, replica.state.value.problems)
            replica.syncAndAwait()
            assertEquals(10, index()?.details?.size)
            assertTrue(replica.state.value.firstCopyDone)
        }

    @Test
    fun aSessionThatEndedAndBeganAgainDuringAPassWritesNothingMore() =
        runTest {
            lateinit var replica: Replica
            replica =
                custom(
                    ReplicaSource("first", setOf("tasks"), keysOf(XKeys.ONE, XKeys.TWO)) {
                        keep(XKeys.ONE, emptyList())
                        app.session.signOut()
                        replica.release()
                        server.signIn()
                        keep(XKeys.TWO, emptyList())
                    },
                )
            replica.syncAndAwait()
            assertNull(app.offline.load(XKeys.TWO.name, TASKS_SERIALIZER), "the same person is back, but not the session the pass began in")
            assertNull(index())
            assertFalse(replica.state.value.firstCopyDone)
        }

    @Test
    fun aTopicWithoutATokenIsFetchedOncePerDayAndNoEmptyTokenIsStored() =
        runTest {
            world.tokens.remove("contacts")
            world.tokens["rooms"] = ""
            world.publish()
            app.replica.syncAndAwait()
            var before = server.requests.size
            app.replica.syncAndAwait()
            assertEquals(listOf("GET /api/v1/sync/state"), world.since(before), "the same day: nothing")
            val saved = assertNotNull(index())
            assertTrue(
                saved.sources
                    .getValue("contacts")
                    .tokens
                    .isEmpty(),
            )
            assertTrue(saved.sources.values.all { source -> source.tokens.values.none { it.isEmpty() } })

            world.today = "2026-11-22"
            world.publish()
            before = server.requests.size
            app.replica.syncAndAwait()
            val made = world.since(before)
            assertTrue("GET /api/v1/contacts" in made, "a new day: $made")
            assertTrue("GET /api/v1/rooms" in made)
            assertTrue("GET /api/v1/assets" !in made, "a topic with a token stays current")
        }

    @Test
    fun anItemWhoseFileCouldNotBeWrittenIsNotStampedAndIsFetchedAgain() =
        runTest {
            val fetched = mutableListOf<String>()
            val replica =
                custom(
                    ReplicaSource("items", setOf("tasks"), keysOf(RKeys.ITEMS)) {
                        details("g", listOf(Detail("a", "1"), Detail("b", "1"))) { id ->
                            fetched += id
                            keep(RKeys.ITEMS.of(id), emptyList())
                        }
                    },
                )
            app.offline.refuse = { it == "r.item.a" }
            replica.syncAndAwait()
            assertEquals(setOf("g.b"), index()?.details?.keys?.toSet())
            assertEquals(1, replica.state.value.problems)
            assertFalse(replica.state.value.firstCopyDone)

            app.offline.refuse = null
            fetched.clear()
            replica.syncAndAwait()
            assertEquals(listOf("a"), fetched)
            assertEquals(setOf("g.a", "g.b"), index()?.details?.keys?.toSet())
            assertTrue(replica.state.value.firstCopyDone)
        }

    @Test
    fun aServerErrorOnOneDetailLeavesThatItemUnstampedAndTheRestStamped() =
        runTest {
            server.onError("GET", "/api/v1/tasks/t1", HttpStatusCode.InternalServerError, "internal")
            app.replica.syncAndAwait()
            val saved = assertNotNull(index())
            assertFalse("tasks.t1" in saved.details)
            assertTrue("tasks.t2" in saved.details && "tasks.t3" in saved.details)
            assertEquals("internal", app.replica.lastProblem)
            assertTrue(app.offline.has(ContactKeys.ALL.name), "the other sources still ran")
            assertFalse(app.replica.state.value.firstCopyDone)
            assertFalse("tasks" in saved.sources, "the source is not done")

            world.publish()
            val before = server.requests.size
            app.replica.syncAndAwait()
            val made = world.since(before)
            assertEquals(1, made.count { it == "GET /api/v1/tasks/t1" })
            assertEquals(0, made.count { it == "GET /api/v1/tasks/t2" })
            assertTrue(app.replica.state.value.firstCopyDone)
        }

    @Test
    fun requestsForOnePassWhileOneRunsAreOneMorePassNotMany() =
        runTest {
            val entered = CompletableDeferred<Unit>()
            val gate = CompletableDeferred<Unit>()
            var runs = 0
            val replica =
                custom(
                    ReplicaSource("slow", setOf("tasks"), emptyList<String>()) {
                        if (runs++ == 0) {
                            entered.complete(Unit)
                            gate.await()
                        }
                    },
                )
            replica.sync()
            entered.await()
            repeat(4) { replica.sync() }
            gate.complete(Unit)
            replica.idle()
            assertEquals(2, world.requests().count { it == "GET /api/v1/sync/state" }, "the four asks while one ran are one more pass")
        }

    @Test
    fun theRequestsOfAStoreAreNeverPacedWhileAPassWaitsForItsBudget() =
        runTest {
            app.household.get()
            app.replica.budgetPerMinute = 1
            val parked = CompletableDeferred<Unit>()
            val gate = CompletableDeferred<Unit>()
            app.replica.sleep = { ms ->
                parked.complete(Unit)
                gate.await()
                time += ms.milliseconds
            }
            app.replica.sync()
            parked.await()
            val pacedBefore = app.replica.paced
            val store = TasksListStore(app)
            val state = store.await { !it.loading }
            assertNull(state.error)
            assertEquals(3, state.shown)
            assertEquals(pacedBefore, app.replica.paced, "the store's requests did not go through the budget")
            store.close()
            app.replica.stop()
            gate.complete(Unit)
            app.replica.idle()
        }

    @Test
    fun theHouseholdSourceDoesNotHoldTheHouseholdLockWhileItWaitsForItsBudget() =
        runTest {
            app.household.get()
            app.replica.budgetPerMinute = 1
            val parked = CompletableDeferred<Unit>()
            val gate = CompletableDeferred<Unit>()
            app.replica.sleep = { ms ->
                parked.complete(Unit)
                gate.await()
                time += ms.milliseconds
            }
            app.replica.sync()
            parked.await()
            withTimeout(5.seconds) { app.household.get() }
            app.replica.stop()
            gate.complete(Unit)
            app.replica.idle()
        }

    @Test
    fun aDroppedConnectionFailsTheHouseholdSourceInsteadOfStampingTheOldCopyCurrent() =
        runTest {
            app.replica.syncAndAwait()
            world.move("household")
            server.on("GET", "/api/v1/household", "<html>gateway</html>", HttpStatusCode.BadGateway)
            app.replica.syncAndAwait()
            assertEquals(
                "household0",
                index()
                    ?.sources
                    ?.get("household")
                    ?.tokens
                    ?.get("household"),
                "not stamped for the new token",
            )

            world.publish()
            val before = server.requests.size
            app.replica.syncAndAwait()
            assertTrue("GET /api/v1/household" in world.requests().drop(before))
            assertEquals(
                "household0x",
                index()
                    ?.sources
                    ?.get("household")
                    ?.tokens
                    ?.get("household"),
            )
        }

    @Test
    fun aPassDoesNotRunOnTheMainDispatcher() =
        runTest {
            var seen: Any? = null
            val replica =
                custom(
                    ReplicaSource("where", setOf("tasks"), emptyList<String>()) {
                        seen = currentCoroutineContext()[ContinuationInterceptor]
                    },
                )
            replica.syncAndAwait()
            assertEquals(Dispatchers.Default, seen)
            assertTrue(seen != Dispatchers.Main && seen != Dispatchers.Main.immediate)
        }

    @Test
    fun aSessionEndedOnAnotherThreadStopsThePassBeforeItsNextWrite() =
        runTest {
            val entered = CompletableDeferred<Unit>()
            val gate = CompletableDeferred<Unit>()
            val replica =
                custom(
                    ReplicaSource("first", setOf("tasks"), keysOf(XKeys.ONE, XKeys.TWO)) {
                        keep(XKeys.ONE, emptyList())
                        entered.complete(Unit)
                        gate.await()
                        keep(XKeys.TWO, emptyList())
                    },
                )
            replica.sync()
            entered.await()
            withContext(Dispatchers.Default) {
                app.session.signOut()
                replica.release()
            }
            server.signIn()
            gate.complete(Unit)
            replica.idle()
            assertNull(app.offline.load(XKeys.TWO.name, TASKS_SERIALIZER))
            assertNull(index())
        }

    @Test
    fun manyReadsFailingAtOnceKeepTheOldestStandAndTheFlag() =
        runTest {
            app.offline.clock = { 1_000L }
            app.replica.syncAndAwait()
            server.offline = true
            val reads = app.reads()
            coroutineScope {
                (1..40)
                    .map {
                        async(Dispatchers.Default) {
                            reads.read(ContactKeys.ALL) { throw ApiException(0, ApiException.NETWORK, "offline") }
                        }
                    }.awaitAll()
            }
            assertNotNull(reads.hint())
            assertNotNull(reads.staleSince)
        }
}
