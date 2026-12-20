package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.api.ApiHttp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.io.files.Path
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException

/** The most bytes the files kept for offline use may take together; the file used longest ago goes first. */
const val FILE_CACHE_MAX_BYTES = 200L * 1024 * 1024

/** The version of the index of the file cache; another version is read as an empty cache. */
internal const val FILE_CACHE_VERSION = 1

@Serializable
internal class FileEntry(
    val size: Long,
    /** A counter that only grows: the entry with the lowest one was used longest ago (kotlinx-io has no modification time). */
    val use: Long,
    val type: String? = null,
)

@Serializable
internal class FileIndex(
    val version: Int = FILE_CACHE_VERSION,
    /** Whose files these are: server and user, see [ch.orellbuehler.hauswart.HauswartApp.offlineOwner]. */
    val owner: String,
    val entries: Map<String, FileEntry> = emptyMap(),
)

/** A kept file with the content type it came with (null when none was known). */
internal class KeptFile(
    val bytes: ByteArray,
    val type: String?,
)

/**
 * The files of attachments (a picture's thumbnail, a file the person opened) kept on the device, so that what was shown once can be
 * shown without a connection: `<directory>/files/<name>.bin` and `index.json` (the owner, and per file its size and a use counter).
 * An attachment never changes under its id, so a kept file is served instead of fetching it again, and one that was never shown is
 * not copied ahead of time. **Cap:** after a file was kept the files used longest ago are removed until the total is within
 * [maxBytes] ([FILE_CACHE_MAX_BYTES]); a file that is larger than the cap is not kept at all. **Owner:** the index names whose files they
 * are, the files of another person (or server) are deleted unread by the next call and never served. [clear] empties the folder (signing
 * out, with the read cache). Every call is a suspend function on [Dispatchers.IO]; the index is changed under one lock, but the bytes of a
 * file are read outside it (a big file does not hold the others up). With no directory nothing is kept.
 * A file the index does not know (a `.part` a crash left behind too), and an entry whose file is gone, are dropped when the index is read;
 * an absent or damaged index is an empty one. **An index that cannot be read right now** (the disk, not the content) is no reason to
 * forget anything: nothing is deleted or served, the call fails like a miss, and the next call reads it again.
 * **Use order** is kept in memory and written with every [put] and after every [USE_FLUSH_EVERY] hits, so a restart keeps most of it.
 */
internal class OfflineFileCache(
    directory: String?,
    private val owner: () -> String?,
    internal var maxBytes: Long = FILE_CACHE_MAX_BYTES,
) {
    private val folder: Path? = directory?.let { Path(it, FOLDER) }
    private val lock = Mutex()
    private var held: Held? = null
    private var hits = 0

    /** The index as it is in memory: the owner and the entries, which change in place under [lock]. */
    private class Held(
        val owner: String,
        val entries: LinkedHashMap<String, FileEntry>,
    )

    /** Whether there is a folder to keep anything in. */
    val available: Boolean get() = folder != null

    /** The file kept under [key] for the person who is signed in, or null. A hit counts as a use. */
    suspend fun get(key: String): KeptFile? {
        val wanted = owner() ?: return null
        val folder = folder ?: return null
        val entry =
            lock.withLock {
                withContext(Dispatchers.IO) {
                    val current = indexFor(folder, wanted) ?: return@withContext null
                    val found = current.entries[key] ?: return@withContext null
                    current.entries[key] = FileEntry(found.size, nextUse(current), found.type)
                    if (++hits >= USE_FLUSH_EVERY) writeIndex(folder, current)
                    found
                }
            } ?: return null
        // Outside the lock: a file of a few megabytes does not hold the thumbnails up. A file removed meanwhile reads as a miss.
        val bytes = withContext(Dispatchers.IO) { OfflineFiles.bytes(Path(folder, nameOf(key))) } ?: return null
        return KeptFile(bytes, entry.type)
    }

    /** Whether a file is kept under [key] for the person who is signed in. */
    suspend fun has(key: String): Boolean {
        val wanted = owner() ?: return false
        val folder = folder ?: return false
        return lock.withLock {
            withContext(Dispatchers.IO) {
                indexFor(folder, wanted)?.entries?.containsKey(key) == true
            }
        }
    }

    /**
     * Keeps [bytes] under [key] for [forOwner] (refused when somebody else is signed in by now) and removes the files used longest ago
     * while the total is over [maxBytes]. False when nothing was kept: no folder, a file over the cap, another person, a write error.
     */
    suspend fun put(
        key: String,
        bytes: ByteArray,
        forOwner: String,
        type: String? = null,
    ): Boolean {
        val folder = folder ?: return false
        if (bytes.size.toLong() > maxBytes) return false
        return lock.withLock {
            withContext(Dispatchers.IO) {
                if (owner() != forOwner) return@withContext false
                val current = indexFor(folder, forOwner) ?: return@withContext false
                if (!OfflineFiles.write(Path(folder, nameOf(key)), bytes)) return@withContext false
                current.entries[key] = FileEntry(bytes.size.toLong(), nextUse(current), type)
                var total = current.entries.values.sumOf { it.size }
                val oldestFirst =
                    current.entries
                        .toList()
                        .filter { it.first != key }
                        .sortedBy { it.second.use }
                        .map { it.first }
                for (name in oldestFirst) {
                    if (total <= maxBytes) break
                    total -= current.entries.remove(name)?.size ?: 0L
                    OfflineFiles.delete(Path(folder, nameOf(name)))
                }
                writeIndex(folder, current)
                true
            }
        }
    }

    /** Removes what is kept under [keys] (an attachment that was deleted, or that left a list the replica keeps). */
    suspend fun remove(keys: Collection<String>) {
        if (keys.isEmpty()) return
        val wanted = owner() ?: return
        val folder = folder ?: return
        lock.withLock {
            withContext(Dispatchers.IO) {
                val current = indexFor(folder, wanted) ?: return@withContext
                var changed = false
                keys.forEach { key ->
                    if (current.entries.remove(key) != null) changed = true
                    OfflineFiles.delete(Path(folder, nameOf(key)))
                }
                if (changed) writeIndex(folder, current)
            }
        }
    }

    /** How many bytes the kept files take (tests, and Settings if it wants to say). */
    suspend fun size(): Long {
        val wanted = owner() ?: return 0
        val folder = folder ?: return 0
        return lock.withLock { withContext(Dispatchers.IO) { indexFor(folder, wanted)?.entries?.values?.sumOf { it.size } ?: 0L } }
    }

    /** Forgets everything, for a person who signs out. */
    suspend fun clear() {
        val folder = folder ?: return
        lock.withLock {
            withContext(Dispatchers.IO) {
                held = null
                hits = 0
                OfflineFiles.empty(folder)
            }
        }
    }

    /**
     * The index of [wanted]'s files: read once, then held; the files of anybody else are removed first. Null when the index could not
     * be read (not: is not there): nothing is touched then.
     */
    private fun indexFor(
        folder: Path,
        wanted: String,
    ): Held? {
        val current = held
        if (current != null && current.owner == wanted) return current
        val read =
            when (val file = OfflineFiles.read(Path(folder, INDEX))) {
                FileRead.Failed -> return null
                FileRead.Absent -> null
                is FileRead.Bytes -> parse(file.bytes)
            }
        val fresh =
            if (read != null && read.owner == wanted) {
                val named =
                    read.entries.keys
                        .map { nameOf(it) }
                        .toSet() + INDEX
                OfflineFiles.list(folder).filter { it.name !in named }.forEach { OfflineFiles.delete(it) }
                Held(wanted, LinkedHashMap(read.entries.filter { OfflineFiles.exists(Path(folder, nameOf(it.key))) }))
            } else {
                OfflineFiles.empty(folder)
                Held(wanted, LinkedHashMap())
            }
        held = fresh
        hits = 0
        return fresh
    }

    private fun parse(bytes: ByteArray): FileIndex? =
        try {
            ApiHttp.JSON.decodeFromString(FileIndex.serializer(), bytes.decodeToString()).takeIf { it.version == FILE_CACHE_VERSION }
        } catch (e: SerializationException) {
            null
        } catch (e: IllegalArgumentException) {
            null
        }

    /** Written next to itself and moved into place; a failure costs only the order of removal (the files are named by the next read). */
    private fun writeIndex(
        folder: Path,
        written: Held,
    ) {
        hits = 0
        val index = FileIndex(FILE_CACHE_VERSION, written.owner, written.entries.toMap())
        OfflineFiles.write(Path(folder, INDEX), ApiHttp.JSON.encodeToString(FileIndex.serializer(), index).encodeToByteArray())
    }

    private fun nextUse(current: Held): Long = (current.entries.values.maxOfOrNull { it.use } ?: 0L) + 1

    private fun nameOf(key: String): String = OfflineCache.fileName(key) + BLOB

    internal companion object {
        const val FOLDER = "files"
        const val INDEX = "index.json"
        const val BLOB = ".bin"

        /** After this many hits the use order is written (a hit changes nothing else). */
        const val USE_FLUSH_EVERY = 20
    }
}
