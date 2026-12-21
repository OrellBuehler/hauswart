package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.testing.TestApp
import kotlinx.coroutines.test.runTest
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class OfflineFileCacheTest {
    private val server = TestApp().also { it.signIn() }
    private var owner: String? = "https://home.example.org|u1"

    @AfterTest
    fun tearDown() = server.close()

    private fun cache(
        max: Long = FILE_CACHE_MAX_BYTES,
        directory: String? = server.offlineDirectory.toString(),
    ) = OfflineFileCache(directory, { owner }, max)

    private fun bytes(
        size: Int,
        fill: Byte = 7,
    ) = ByteArray(size) { fill }

    @Test
    fun aFileKeptIsServedWithItsTypeAndSurvivesANewInstance() =
        runTest {
            val cache = cache()
            assertTrue(cache.put("content.a1", byteArrayOf(1, 2, 3), owner!!, "application/pdf"))
            val kept = assertNotNull(cache.get("content.a1"))
            assertContentEquals(byteArrayOf(1, 2, 3), kept.bytes)
            assertEquals("application/pdf", kept.type)
            assertTrue(cache.has("content.a1"))
            assertNull(cache.get("content.a2"))
            val again = cache()
            assertContentEquals(byteArrayOf(1, 2, 3), assertNotNull(again.get("content.a1")).bytes)
        }

    @Test
    fun theFileUsedLongestAgoGoesFirstWhenTheCapIsReached() =
        runTest {
            val cache = cache(max = 100)
            assertTrue(cache.put("a", bytes(40), owner!!))
            assertTrue(cache.put("b", bytes(40), owner!!))
            // a is used again, so b is the one used longest ago
            assertNotNull(cache.get("a"))
            assertTrue(cache.put("c", bytes(40), owner!!))
            assertTrue(cache.has("a"))
            assertFalse(cache.has("b"))
            assertTrue(cache.has("c"))
            assertTrue(cache.size() <= 100)
        }

    @Test
    fun aFileLargerThanTheCapIsNotKeptAndTheOthersStay() =
        runTest {
            val cache = cache(max = 100)
            assertTrue(cache.put("a", bytes(40), owner!!))
            assertFalse(cache.put("big", bytes(101), owner!!))
            assertTrue(cache.has("a"))
            assertFalse(cache.has("big"))
        }

    @Test
    fun anotherOwnerNeverReadsTheFilesAndTheyAreGoneForGood() =
        runTest {
            val cache = cache()
            assertTrue(cache.put("a", bytes(10), owner!!))
            owner = "https://home.example.org|u2"
            assertNull(cache.get("a"))
            assertFalse(cache.has("a"))
            assertFalse(cache.put("b", bytes(10), "https://home.example.org|u1"))
            owner = "https://home.example.org|u1"
            assertNull(cache().get("a"), "the first owner's files were deleted when the other one asked")
        }

    @Test
    fun nobodySignedInKeepsAndServesNothing() =
        runTest {
            val cache = cache()
            owner = null
            assertFalse(cache.put("a", bytes(10), "https://home.example.org|u1"))
            assertNull(cache.get("a"))
        }

    @Test
    fun signingOutWipesTheFiles() =
        runTest {
            val app = server.app
            val owner = assertNotNull(app.offlineOwner())
            assertTrue(app.files.put("content.a1", bytes(10), owner))
            assertTrue(app.files.has("content.a1"))
            app.files.clear()
            assertFalse(app.files.has("content.a1"))
            assertEquals(0, app.files.size())
        }

    @Test
    fun noFolderKeepsNothing() =
        runTest {
            val cache = cache(directory = null)
            assertFalse(cache.available)
            assertFalse(cache.put("a", bytes(10), owner!!))
            assertNull(cache.get("a"))
        }

    @Test
    fun aPartFileLeftByACrashIsNeverServedAndIsCleanedUp() =
        runTest {
            val cache = cache()
            assertTrue(cache.put("a", bytes(10), owner!!))
            val folder = Path(server.offlineDirectory, OfflineFileCache.FOLDER)
            val residue = Path(folder, "half-written.part")
            OfflineFiles.write(residue, bytes(5))
            assertTrue(OfflineFiles.exists(residue))
            val again = cache()
            assertFalse(again.has("half-written"))
            assertFalse(again.has("half-written.part"))
            assertNotNull(again.get("a"))
            assertTrue(again.put("b", bytes(10), owner!!))
            assertFalse(OfflineFiles.exists(residue), "the residue is removed once the cache looks at its folder")
            assertEquals(20L, again.size())
        }

    @Test
    fun filesRemovedByKeyAreGoneAndTheOthersStay() =
        runTest {
            val cache = cache()
            assertTrue(cache.put("a", bytes(10), owner!!))
            assertTrue(cache.put("b", bytes(10), owner!!))
            cache.remove(listOf("a", "unknown"))
            assertFalse(cache.has("a"))
            assertTrue(cache.has("b"))
            assertEquals(10L, cache.size())
        }

    @Test
    fun anIndexThatCannotBeReadRightNowDoesNotWipeTheFiles() =
        runTest {
            val cache = cache()
            assertTrue(cache.put("a", bytes(10), owner!!))
            val folder = Path(server.offlineDirectory, OfflineFileCache.FOLDER)
            val before = OfflineFiles.list(folder).map { it.name }.toSet()
            // a folder where the index file is expected cannot be read as a file
            val index = OfflineFiles.list(folder).first { it.name.endsWith(".json") }
            val saved = OfflineFiles.bytes(index)!!
            SystemFileSystem.delete(index)
            SystemFileSystem.createDirectories(index)
            assertNull(cache().get("a"))
            assertEquals(before, OfflineFiles.list(folder).map { it.name }.toSet(), "nothing was deleted")
            SystemFileSystem.delete(index)
            OfflineFiles.write(index, saved)
            assertNotNull(cache().get("a"))
        }

    @Test
    fun signingOutThroughTheAppRemovesTheKeptFiles() =
        runTest {
            val app = server.app
            val owner = assertNotNull(app.offlineOwner())
            assertTrue(app.files.put("content.a1", bytes(10), owner))
            app.signedOut()
            val folder = Path(server.offlineDirectory, OfflineFileCache.FOLDER)
            server.awaitUntil { OfflineFiles.list(folder).none { it.name.endsWith(".bin") } }
            assertEquals(0L, app.files.size())
        }
}
