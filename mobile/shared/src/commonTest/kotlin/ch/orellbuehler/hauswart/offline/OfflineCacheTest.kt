package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.User
import ch.orellbuehler.hauswart.testing.TestApp
import kotlinx.coroutines.test.runTest
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private val STRING_LIST = ListSerializer(String.serializer())

private object TestKeys : KeyGroup() {
    val K = key("k", STRING_LIST)
    val ONE = key("one", STRING_LIST)
    val TWO = key("two", STRING_LIST)
}

class OfflineCacheTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val strings = ListSerializer(String.serializer())

    @AfterTest
    fun tearDown() = server.close()

    private val owner get() = assertNotNull(app.offlineOwner())

    private fun fileOf(key: String) = Path(server.offlineDirectory, "cache", "$key.json")

    @Test
    fun anAnswerComesBackWithTheTimeItWasKept() =
        runTest {
            assertTrue(app.offline.save("costs.books", strings, listOf("a", "b"), owner))
            val kept = assertNotNull(app.offline.load("costs.books", strings))
            assertEquals(listOf("a", "b"), kept.value)
            assertTrue(kept.savedAt > 0)
            assertNull(app.offline.load("costs.other", strings))
        }

    @Test
    fun anAnswerOfAnotherUserIsNeverShownAndIsRemoved() =
        runTest {
            app.offline.save("costs.books", strings, listOf("a"), owner)
            assertTrue(SystemFileSystem.exists(fileOf("costs.books")))
            app.session.signIn("hw_other", User(id = "u2", username = "ben", displayName = "Ben", role = "member", locale = "de"))
            assertNull(app.offline.load("costs.books", strings))
            assertFalse(SystemFileSystem.exists(fileOf("costs.books")))
        }

    @Test
    fun anAnswerOfAnotherServerIsNeverShown() =
        runTest {
            app.offline.save("costs.books", strings, listOf("a"), owner)
            app.session.setServer("https://other.example.org")
            app.session.signIn("hw_other", User(id = "u1", username = "anna", displayName = "Anna", role = "admin", locale = "de"))
            assertNull(app.offline.load("costs.books", strings))
        }

    @Test
    fun aFileOfAnotherVersionOrADamagedOneIsNoAnswer() =
        runTest {
            val text = """{"version":2,"owner":"$owner","savedAt":1,"data":["a"]}"""
            OfflineFiles.write(fileOf("costs.books"), text.encodeToByteArray())
            assertNull(app.offline.load("costs.books", strings))
            OfflineFiles.write(fileOf("costs.books"), "{broken".encodeToByteArray())
            assertNull(app.offline.load("costs.books", strings))
        }

    @Test
    fun nothingIsKeptForNobodyOrForAnotherOwner() =
        runTest {
            assertFalse(app.offline.save("costs.books", strings, listOf("a"), "https://home.example.org|someone-else"))
            app.signedOut()
            assertFalse(app.offline.save("costs.books", strings, listOf("a"), "https://home.example.org|u1"))
            assertNull(app.offline.load("costs.books", strings))
        }

    @Test
    fun aWriteOrRemovalThatIsNoLongerValidIsRefusedUnderTheLock() =
        runTest {
            assertFalse(app.offline.save("costs.books", strings, listOf("a"), owner) { false })
            assertNull(app.offline.load("costs.books", strings))
            app.offline.save("costs.books", strings, listOf("a"), owner)
            app.offline.remove("costs.books") { false }
            assertTrue(app.offline.has("costs.books"))
            app.offline.remove("costs.books")
            assertFalse(app.offline.has("costs.books"))
        }

    @Test
    fun theSweepNeverRemovesWhatItIsToldToProtect() =
        runTest {
            app.offline.clock = { 1_000_000_000_000L }
            app.offline.save("kept.one", strings, listOf("a"), owner)
            app.offline.save("other.one", strings, listOf("a"), owner)
            val later = 1_000_000_000_000L + 200L * 24 * 60 * 60 * 1000
            assertEquals(1, app.offline.sweep(now = later, protectedKeys = listOf("kept.one")))
            assertTrue(app.offline.has("kept.one"))
            assertFalse(app.offline.has("other.one"))
        }

    @Test
    fun signingOutEmptiesTheCache() =
        runTest {
            app.offline.save("costs.books", strings, listOf("a"), owner)
            app.signedOut()
            server.awaitUntil { !SystemFileSystem.exists(fileOf("costs.books")) }
        }

    @Test
    fun signingOutEmptiesTheCacheAlthoughACarModelCannotBeDeleted() =
        runTest {
            app.offline.save("costs.books", strings, listOf("a"), owner)
            val stuck = Path(server.modelDirectory, "stuck")
            SystemFileSystem.createDirectories(Path(stuck, "inside"))
            app.signedOut()
            server.awaitUntil { !SystemFileSystem.exists(fileOf("costs.books")) }
            assertTrue(SystemFileSystem.exists(stuck))
        }

    @Test
    fun aKeyWithOddCharactersStaysInsideTheFolder() =
        runTest {
            assertTrue(app.offline.save("costs.list.../../x y", strings, listOf("a"), owner))
            assertEquals(listOf("a"), app.offline.load("costs.list.../../x y", strings)?.value)
            val inside = SystemFileSystem.list(Path(server.offlineDirectory, "cache")).map { it.name }
            assertEquals(1, inside.size)
            assertFalse(inside.single().contains('/'))
        }

    @Test
    fun aReadKeepsWhatTheServerSaid() =
        runTest {
            val reads = app.reads()
            assertEquals(listOf("a"), reads.read(TestKeys.K) { listOf("a") })
            assertNull(reads.staleSince)
            assertNull(reads.hint())
            assertEquals(listOf("a"), app.offline.load("k", strings)?.value)
        }

    @Test
    fun withoutTheServerTheLastAnswerIsReadAndTheScreenIsToldHowOldItIs() =
        runTest {
            app.reads().read(TestKeys.K) { listOf("a") }
            val reads = app.reads()
            assertEquals(listOf("a"), reads.read(TestKeys.K) { throw ApiException(0, ApiException.NETWORK, "offline") })
            assertNotNull(reads.staleSince)
            assertTrue(reads.hint().orEmpty().isNotBlank())
        }

    @Test
    fun aGatewayAnswerCountsAsNoServerToo() =
        runTest {
            app.reads().read(TestKeys.K) { listOf("a") }
            val reads = app.reads()
            assertEquals(listOf("a"), reads.read(TestKeys.K) { throw ApiException(503, "internal", "Service Unavailable") })
        }

    @Test
    fun onceTheServerIsFoundGoneTheOtherReadsOfThePassDoNotWaitForIt() =
        runTest {
            app.reads().read(TestKeys.ONE) { listOf("a") }
            app.reads().read(TestKeys.TWO) { listOf("b") }
            val reads = app.reads()
            var asked = 0
            val one =
                reads.read(TestKeys.ONE) {
                    asked++
                    throw ApiException(0, ApiException.NETWORK, "offline")
                }
            val two =
                reads.read(TestKeys.TWO) {
                    asked++
                    listOf("never")
                }
            assertEquals(listOf("a"), one)
            assertEquals(listOf("b"), two)
            assertEquals(1, asked)
        }

    @Test
    fun withNothingKeptTheFailureIsTheScreensToShow() =
        runTest {
            val reads = app.reads()
            val failure =
                assertFailsWith<ApiException> { reads.read(TestKeys.K) { throw ApiException(0, ApiException.NETWORK, "offline") } }
            assertEquals(ApiException.NETWORK, failure.code)
        }

    @Test
    fun anAnswerOfTheServerThatIsNoSilenceIsNotHiddenByTheCache() =
        runTest {
            app.reads().read(TestKeys.K) { listOf("a") }
            val reads = app.reads()
            val failure = assertFailsWith<ApiException> { reads.read(TestKeys.K) { throw ApiException(403, "forbidden", "No") } }
            assertEquals("forbidden", failure.code)
            assertNull(reads.staleSince)
        }

    private fun files() = SystemFileSystem.list(Path(server.offlineDirectory, "cache")).map { it.name }.filter { it.endsWith(".json") }

    @Test
    fun keysThatLookAlikeNeverShareAFile() =
        runTest {
            val keys = listOf("a b", "a/b", "a_b", "A.b", "a.b", "x".repeat(150) + "1", "x".repeat(150) + "2")
            keys.forEachIndexed { i, key -> assertTrue(app.offline.save(key, strings, listOf("v$i"), owner)) }
            keys.forEachIndexed { i, key -> assertEquals(listOf("v$i"), app.offline.load(key, strings)?.value, key) }
            assertEquals(keys.size, files().size)
        }

    @Test
    fun aKeyThatNeedsNoChangeKeepsItsOldFileName() =
        runTest {
            app.offline.save("tasks.detail.t-1", strings, listOf("a"), owner)
            assertTrue(SystemFileSystem.exists(fileOf("tasks.detail.t-1")))
        }

    @Test
    fun filesNotUsedFor90DaysAreRemovedAndUsedOnesStay() =
        runTest {
            var now = 1_000_000_000_000L
            app.offline.clock = { now }
            app.offline.save("old.one", strings, listOf("a"), owner)
            app.offline.save("read.one", strings, listOf("a"), owner)
            app.offline.save("written.one", strings, listOf("a"), owner)
            assertEquals(0, app.offline.sweep())
            val day = 24L * 60 * 60 * 1000
            now += 60 * day
            app.offline.load("read.one", strings)
            app.offline.save("written.one", strings, listOf("b"), owner)
            now += 40 * day
            assertEquals(1, app.offline.sweep())
            assertFalse(SystemFileSystem.exists(fileOf("old.one")))
            assertTrue(SystemFileSystem.exists(fileOf("read.one")))
            assertTrue(SystemFileSystem.exists(fileOf("written.one")))
            now += 100 * day
            assertEquals(2, app.offline.sweep())
        }

    @Test
    fun theSweepKeepsTheIndexOfTheReplicaAndCountsAFileItDoesNotKnowFromNow() =
        runTest {
            app.offline.clock = { 5_000_000_000_000L }
            OfflineFiles.write(fileOf("strange.one"), "{}".encodeToByteArray())
            app.offline.save("replica", strings, listOf("i"), owner)
            assertEquals(0, app.offline.sweep(now = 5_000_000_000_000L + 100L * 24 * 60 * 60 * 1000 - 1))
            assertEquals(1, app.offline.sweep(now = 5_000_000_000_000L + 200L * 24 * 60 * 60 * 1000))
            assertTrue(SystemFileSystem.exists(fileOf("replica")))
        }
}
