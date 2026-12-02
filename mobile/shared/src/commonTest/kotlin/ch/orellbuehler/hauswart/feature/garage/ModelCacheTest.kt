package ch.orellbuehler.hauswart.feature.garage

import kotlinx.coroutines.test.runTest
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.files.SystemTemporaryDirectory
import kotlinx.io.writeString
import kotlin.random.Random
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ModelCacheTest {
    private val folder = Path(SystemTemporaryDirectory, "hauswart-cache-${Random.nextLong().toULong()}")
    private val cache = ModelCache(folder.toString())

    private fun sha(c: Char) = c.toString().repeat(64)

    private fun names(): List<String> =
        if (SystemFileSystem.exists(folder)) SystemFileSystem.list(folder).map { it.name }.sorted() else emptyList()

    private fun models(): List<String> = names().filter { it.endsWith(".glb") }

    @AfterTest
    fun clean() {
        if (SystemFileSystem.exists(folder)) {
            SystemFileSystem.list(folder).forEach { SystemFileSystem.delete(it, mustExist = false) }
            SystemFileSystem.delete(folder, mustExist = false)
        }
    }

    @Test
    fun aStoredFileIsFoundByShaAndSize() =
        runTest {
            val path = assertNotNull(cache.store("c1", sha('a'), byteArrayOf(1, 2, 3)))
            assertContentEquals(byteArrayOf(1, 2, 3), cache.read(path))
            assertEquals(path, cache.find("c1", sha('a'), 3))
            assertNull(cache.find("c1", sha('a'), 4), "another size is a damaged file")
            assertNull(cache.find("c1", sha('b'), 3))
            assertNull(cache.find("c2", sha('a'), 3))
        }

    @Test
    fun aNewModelReplacesTheCarsOldFile() =
        runTest {
            cache.store("c1", sha('a'), byteArrayOf(1))
            cache.store("c2", sha('a'), byteArrayOf(1))
            cache.store("c1", sha('b'), byteArrayOf(2))
            assertEquals(listOf("c1_${sha('b')}.glb", "c2_${sha('a')}.glb"), models())
        }

    @Test
    fun theCacheKeepsAtMostSixFilesAndTheOneJustStoredStays() =
        runTest {
            "01234567".forEachIndexed { index, c -> cache.store("car$index", sha(c), byteArrayOf(1)) }
            val kept = models()
            assertEquals(MODEL_CACHE_MAX_FILES, kept.size)
            assertTrue("car7_${sha('7')}.glb" in kept)
        }

    @Test
    fun theLeastRecentlyUsedCarGoesAndTheOneBeingShownNever() =
        runTest {
            for (i in 0..5) cache.store("car$i", sha("0123456789abcdef"[i]), byteArrayOf(1))
            // car0 is the oldest, but it is opened again: it is the newest now
            assertNotNull(cache.find("car0", sha('0'), 1))
            cache.store("car6", sha('7'), byteArrayOf(1))
            assertEquals(listOf(0, 2, 3, 4, 5, 6), (0..6).filter { i -> models().any { it.startsWith("car${i}_") } })
            assertFalse(models().any { it.startsWith("car1_") }, "car1 was the least recently used")
            assertEquals(MODEL_CACHE_MAX_FILES, models().size)
            // seven cars in turn: whichever one is shown (found or stored last) survives
            for (i in 0..6) {
                cache.store("turn$i", sha("0123456789abcdef"[i]), byteArrayOf(1))
                assertTrue(models().any { it.startsWith("turn${i}_") })
            }
            assertEquals(MODEL_CACHE_MAX_FILES, models().size)
            assertTrue(models().none { it.startsWith("turn0_") })
        }

    @Test
    fun aCorruptOrMissingIndexStillKeepsTheCarJustStored() =
        runTest {
            for (i in 0..5) cache.store("car$i", sha("0123456789abcdef"[i]), byteArrayOf(1))
            SystemFileSystem.sink(Path(folder, "usage.idx")).buffered().use { it.writeString("\u0000garbage\n=\nx\t-\n") }
            cache.store("car6", sha('7'), byteArrayOf(1))
            assertEquals(MODEL_CACHE_MAX_FILES, models().size)
            assertTrue(models().any { it.startsWith("car6_") })
            SystemFileSystem.delete(Path(folder, "usage.idx"), mustExist = false)
            cache.store("car7", sha('8'), byteArrayOf(1))
            assertEquals(MODEL_CACHE_MAX_FILES, models().size)
            assertTrue(models().any { it.startsWith("car7_") })
        }

    @Test
    fun forgetRemovesACarsFilesAndLeavesTheOthers() =
        runTest {
            cache.store("c1", sha('a'), byteArrayOf(1))
            cache.store("c2", sha('b'), byteArrayOf(1))
            cache.forget("c1")
            assertEquals(listOf("c2_${sha('b')}.glb"), models())
        }

    @Test
    fun clearEmptiesTheFolder() =
        runTest {
            cache.store("c1", sha('a'), byteArrayOf(1))
            cache.store("c2", sha('b'), byteArrayOf(1))
            cache.clear()
            assertEquals(emptyList(), names())
            cache.clear()
            assertNull(cache.find("c1", sha('a'), 1))
        }

    @Test
    fun existsTellsWhetherTheFileIsStillThere() =
        runTest {
            val path = assertNotNull(cache.store("c1", sha('a'), byteArrayOf(1)))
            assertTrue(cache.exists(path))
            cache.forget("c1")
            assertFalse(cache.exists(path))
        }

    @Test
    fun noPartFileIsLeftBehindAndTheNameCannotLeaveTheFolder() =
        runTest {
            val path = assertNotNull(cache.store("../evil/x", sha('a'), byteArrayOf(1)))
            assertEquals(folder.toString(), Path(path).parent.toString())
            assertEquals(false, names().any { it.endsWith(".part") })
        }

    @Test
    fun aBadShaOrNoDirectoryStoresNothing() =
        runTest {
            assertNull(cache.store("c1", "../../x", byteArrayOf(1)))
            assertNull(ModelCache(null).store("c1", sha('a'), byteArrayOf(1)))
            assertNull(ModelCache(null).find("c1", sha('a'), 1))
            assertFalse(ModelCache(null).exists("/nowhere"))
            assertEquals(emptyList(), names())
        }
}
