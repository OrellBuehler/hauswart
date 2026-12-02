package ch.orellbuehler.hauswart.feature.garage

import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.files.SystemTemporaryDirectory
import kotlin.random.Random
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class ModelCacheTest {
    private val folder = Path(SystemTemporaryDirectory, "hauswart-cache-${Random.nextLong().toULong()}")
    private val cache = ModelCache(folder.toString())

    private fun sha(c: Char) = c.toString().repeat(64)

    private fun names(): List<String> =
        if (SystemFileSystem.exists(folder)) SystemFileSystem.list(folder).map { it.name }.sorted() else emptyList()

    @AfterTest
    fun clean() {
        if (SystemFileSystem.exists(folder)) {
            SystemFileSystem.list(folder).forEach { SystemFileSystem.delete(it, mustExist = false) }
            SystemFileSystem.delete(folder, mustExist = false)
        }
    }

    @Test
    fun aStoredFileIsFoundByShaAndSize() {
        val path = assertNotNull(cache.store("c1", sha('a'), byteArrayOf(1, 2, 3)))
        assertContentEquals(byteArrayOf(1, 2, 3), cache.read(path))
        assertEquals(path, cache.find("c1", sha('a'), 3))
        assertNull(cache.find("c1", sha('a'), 4), "another size is a damaged file")
        assertNull(cache.find("c1", sha('b'), 3))
        assertNull(cache.find("c2", sha('a'), 3))
    }

    @Test
    fun aNewModelReplacesTheCarsOldFile() {
        cache.store("c1", sha('a'), byteArrayOf(1))
        cache.store("c2", sha('a'), byteArrayOf(1))
        cache.store("c1", sha('b'), byteArrayOf(2))
        assertEquals(listOf("c1_${sha('b')}.glb", "c2_${sha('a')}.glb"), names())
    }

    @Test
    fun theCacheKeepsAtMostSixFilesAndTheNewestStays() {
        "01234567".forEachIndexed { index, c -> cache.store("car$index", sha(c), byteArrayOf(1)) }
        val kept = names()
        assertEquals(MODEL_CACHE_MAX_FILES, kept.size)
        assertEquals(true, "car7_${sha('7')}.glb" in kept)
    }

    @Test
    fun forgetRemovesACarsFilesAndLeavesTheOthers() {
        cache.store("c1", sha('a'), byteArrayOf(1))
        cache.store("c2", sha('b'), byteArrayOf(1))
        cache.forget("c1")
        assertEquals(listOf("c2_${sha('b')}.glb"), names())
    }

    @Test
    fun noPartFileIsLeftBehindAndTheNameCannotLeaveTheFolder() {
        val path = assertNotNull(cache.store("../evil/x", sha('a'), byteArrayOf(1)))
        assertEquals(folder.toString(), Path(path).parent.toString())
        assertEquals(false, names().any { it.endsWith(".part") })
    }

    @Test
    fun aBadShaOrNoDirectoryStoresNothing() {
        assertNull(cache.store("c1", "../../x", byteArrayOf(1)))
        assertNull(ModelCache(null).store("c1", sha('a'), byteArrayOf(1)))
        assertNull(ModelCache(null).find("c1", sha('a'), 1))
        assertEquals(emptyList(), names())
    }
}
