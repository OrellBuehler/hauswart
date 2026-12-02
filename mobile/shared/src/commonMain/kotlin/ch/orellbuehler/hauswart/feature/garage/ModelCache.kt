package ch.orellbuehler.hauswart.feature.garage

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readByteArray
import kotlinx.io.readString
import kotlinx.io.writeString

/** The most model files the cache keeps (one per car; a household has a few cars). Beyond that the least recently used go. */
const val MODEL_CACHE_MAX_FILES = 6

/**
 * The 3D models of the cars on the device: one file per car in [directory] (the app's private cache folder, which no
 * other app can read), named `<car>_<sha256>.glb`. A file is reused while the server's sha256 and size still match,
 * replaced when the car gets another model, and cut to [MODEL_CACHE_MAX_FILES] files: the car whose file was used longest
 * ago goes first, never the one just stored. The use is kept in a tiny index file (`usage.idx`: car, a counter that only
 * grows) because kotlinx-io has no modification time; a missing or damaged index only makes the choice arbitrary.
 * The system may empty a cache folder at any time; a missing file is simply downloaded again. With no directory nothing is kept.
 *
 * Every call is a suspend function that does its file work on [Dispatchers.IO], one call at a time, so the main thread
 * (where the stores run) never waits for a 25 MiB write.
 */
class ModelCache(
    private val directory: String?,
) {
    private val lock = Mutex()

    private suspend fun <T> io(block: () -> T): T = lock.withLock { withContext(Dispatchers.IO) { block() } }

    /** The path of the cached file of [carId] when it is for [sha256] and has [size] bytes, else null. A hit counts as a use. */
    suspend fun find(
        carId: String,
        sha256: String,
        size: Long,
    ): String? =
        io {
            val path = pathOf(carId, sha256) ?: return@io null
            val length = SystemFileSystem.metadataOrNull(path)?.size ?: return@io null
            if (length != size) return@io null
            touch(Path(directory ?: return@io null), safeId(carId))
            path.toString()
        }

    /** Whether the file at [path] (one [find] or [store] returned) is still there: the system may have emptied the folder. */
    suspend fun exists(path: String): Boolean = io { directory != null && SystemFileSystem.exists(Path(path)) }

    /**
     * Writes [bytes] as the file of [carId] and returns its path; null when there is no directory, [sha256] is no
     * sha256 or the write failed. The car's earlier file goes, and the cache is cut to [MODEL_CACHE_MAX_FILES].
     */
    suspend fun store(
        carId: String,
        sha256: String,
        bytes: ByteArray,
    ): String? =
        io {
            val target = pathOf(carId, sha256) ?: return@io null
            val folder = Path(directory ?: return@io null)
            val temporary = Path(folder, target.name + PART)
            try {
                SystemFileSystem.createDirectories(folder)
                SystemFileSystem.sink(temporary).buffered().use { it.write(bytes) }
                SystemFileSystem.atomicMove(temporary, target)
                commit(folder, safeId(carId), keep = target.name)
                target.toString()
            } catch (e: kotlinx.io.IOException) {
                SystemFileSystem.delete(temporary, mustExist = false)
                null
            }
        }

    /** Removes the files of [carId], for a car that has no model any more. */
    suspend fun forget(carId: String) {
        io {
            val folder = Path(directory ?: return@io)
            if (!SystemFileSystem.exists(folder)) return@io
            val id = safeId(carId)
            SystemFileSystem
                .list(
                    folder,
                ).filter { it.name.startsWith(id + SEPARATOR) }
                .forEach { SystemFileSystem.delete(it, mustExist = false) }
            val index = readIndex(folder)
            if (index.remove(id) != null) writeIndex(folder, index)
        }
    }

    /** Removes everything in the folder, for a person who signs out. */
    suspend fun clear() {
        io {
            val folder = Path(directory ?: return@io)
            if (!SystemFileSystem.exists(folder)) return@io
            SystemFileSystem.list(folder).forEach { SystemFileSystem.delete(it, mustExist = false) }
        }
    }

    /** What the file of [path] holds; for tests and for a platform that needs the bytes. */
    fun read(path: String): ByteArray = SystemFileSystem.source(Path(path)).buffered().use { it.readByteArray() }

    /** Marks [keep] (a file of the car [id]) as used now, drops what it replaces and what is over the limit. */
    private fun commit(
        folder: Path,
        id: String,
        keep: String,
    ) {
        val all = SystemFileSystem.list(folder)
        all.filter { it.name.endsWith(PART) || (it.name.startsWith(id + SEPARATOR) && it.name != keep) }.forEach {
            SystemFileSystem.delete(it, mustExist = false)
        }
        val index = readIndex(folder)
        index[id] = nextUse(index)
        val files = all.filter { it.name.endsWith(SUFFIX) && SystemFileSystem.exists(it) }.map { it.name }
        var over = files.size - MODEL_CACHE_MAX_FILES
        for (name in files.filter { it != keep }.sortedWith(compareBy({ index[ownerOf(it)] ?: 0L }, { it }))) {
            if (over <= 0) break
            SystemFileSystem.delete(Path(folder, name), mustExist = false)
            over--
        }
        val present = SystemFileSystem.list(folder).map { ownerOf(it.name) }.toSet()
        index.keys.retainAll(present)
        writeIndex(folder, index)
    }

    private fun touch(
        folder: Path,
        id: String,
    ) {
        val index = readIndex(folder)
        val newest = index.values.maxOrNull() ?: 0L
        if (index[id] == newest && newest > 0L) return
        index[id] = nextUse(index)
        writeIndex(folder, index)
    }

    private fun nextUse(index: Map<String, Long>): Long = (index.values.maxOrNull() ?: 0L) + 1

    /** car -> use counter; whatever cannot be read is left out (a missing or damaged index is an empty one). */
    private fun readIndex(folder: Path): MutableMap<String, Long> {
        val file = Path(folder, INDEX)
        val index = mutableMapOf<String, Long>()
        val text =
            try {
                if (!SystemFileSystem.exists(file)) return index
                SystemFileSystem.source(file).buffered().use { it.readString() }
            } catch (e: kotlinx.io.IOException) {
                return index
            } catch (e: IllegalArgumentException) {
                return index
            }
        for (line in text.lineSequence()) {
            val id = line.substringBefore(TAB, "")
            val use = line.substringAfter(TAB, "").toLongOrNull()
            if (id.isNotEmpty() && use != null && use > 0) index[id] = use
        }
        return index
    }

    /** Written next to the index and moved into place, so a crash leaves the old one. A failure costs only the order of eviction. */
    private fun writeIndex(
        folder: Path,
        index: Map<String, Long>,
    ) {
        val file = Path(folder, INDEX)
        val temporary = Path(folder, INDEX + PART)
        try {
            SystemFileSystem.sink(temporary).buffered().use { sink ->
                sink.writeString(index.entries.joinToString("") { "${it.key}$TAB${it.value}\n" })
            }
            SystemFileSystem.atomicMove(temporary, file)
        } catch (e: kotlinx.io.IOException) {
            SystemFileSystem.delete(temporary, mustExist = false)
        }
    }

    private fun pathOf(
        carId: String,
        sha256: String,
    ): Path? {
        if (directory == null || !SHA.matches(sha256)) return null
        return Path(Path(directory), safeId(carId) + SEPARATOR + sha256 + SUFFIX)
    }

    private companion object {
        const val SEPARATOR = "_"
        const val SUFFIX = ".glb"
        const val PART = ".part"
        const val INDEX = "usage.idx"
        const val TAB = '\t'
        val SHA = Regex("[0-9a-f]{64}")

        /** The car a file name belongs to (the safe id never holds the separator); the index and parts belong to none. */
        fun ownerOf(name: String): String = if (name.endsWith(SUFFIX)) name.substringBefore(SEPARATOR) else ""

        fun safeId(id: String): String =
            id
                .map {
                    if (it.isLetterOrDigit() &&
                        it.code < 128 ||
                        it == '-'
                    ) {
                        it
                    } else {
                        '-'
                    }
                }.joinToString("")
                .take(64)
    }
}
