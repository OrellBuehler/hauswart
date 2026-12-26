package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.feature.files.nowMillis
import ch.orellbuehler.hauswart.feature.files.relativeInstant
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.io.files.Path
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlin.concurrent.Volatile
import kotlin.time.ExperimentalTime
import kotlin.time.Instant

/** The version of the file format of the cache; a file of another version is read as no answer. */
internal const val CACHE_VERSION = 1

@Serializable
internal class CacheFile<T>(
    val version: Int,
    /** Who the answer was read for: server and user, see [HauswartApp.offlineOwner]. */
    val owner: String,
    /** When it was read, in milliseconds. */
    val savedAt: Long,
    val data: T,
)

/** An answer of the server as it was kept, and when it was read. */
internal class Cached<T>(
    val value: T,
    val savedAt: Long,
)

/**
 * The last answers of the server on this device, so that screens stay readable without a connection: one JSON file per
 * key in `<directory>/cache`, written next to itself and moved into place. A file holds the version of the format, whose
 * answer it is (server and user: never shown to anybody else) and when it was read; whatever does not match, or cannot
 * be read, is no answer. Every call is a suspend function on [Dispatchers.IO], one at a time. With no directory nothing is kept.
 *
 * **File names.** A key whose characters are all kept (`a-z`, digits, `-`, `.`) and that is short enough is its own file name; a
 * key with anything else (an upper-case letter, a space, a slash, more than [MAX_NAME] characters) gets a name made of what is
 * kept of it plus a hash of the whole key, so that two keys never share a file (before this a name was cut and cleaned without
 * a hash, and `a b` and `a/b` were one file). Files of keys that had to be changed are read as no answer once and fetched
 * again; the old file is left behind and removed by [sweep] when nothing has touched it for [SWEEP_AFTER_MS].
 *
 * **Use.** [load] and [save] note when a file was last read or written (in memory; [sweep] writes them to `usage.json`), so
 * that [sweep] can remove what nothing has used for 90 days, whether the key is still wanted or not.
 */
internal class OfflineCache(
    directory: String?,
    private val owner: () -> String?,
) {
    private val folder: Path? = directory?.let { Path(it, FOLDER) }
    private val lock = Mutex()
    private val json = ApiHttp.JSON
    private val touched = HashMap<String, Long>()

    /** Milliseconds since the epoch; tests move it to age files. */
    internal var clock: () -> Long = { nowMillis() }

    /** Tests note every key that was kept. */
    internal var onSave: ((String) -> Unit)? = null

    /** Tests make the write of some keys fail (a full disk): the key is refused, as a write error would. */
    internal var refuse: ((String) -> Boolean)? = null

    /** Whether there is a folder to keep anything in. */
    val available: Boolean get() = folder != null

    suspend fun <T> load(
        key: String,
        serializer: KSerializer<T>,
    ): Cached<T>? {
        val wanted = owner() ?: return null
        val file = fileOf(key) ?: return null
        return lock.withLock {
            withContext(Dispatchers.IO) {
                val bytes = OfflineFiles.bytes(file) ?: return@withContext null
                val parsed =
                    try {
                        json.decodeFromString(CacheFile.serializer(serializer), bytes.decodeToString())
                    } catch (e: SerializationException) {
                        null
                    } catch (e: IllegalArgumentException) {
                        null
                    }
                when {
                    parsed == null || parsed.version != CACHE_VERSION -> null
                    parsed.owner != wanted -> {
                        OfflineFiles.delete(file)
                        null
                    }
                    else -> {
                        touched[file.name] = clock()
                        Cached(parsed.data, parsed.savedAt)
                    }
                }
            }
        }
    }

    /** Whether a file for [key] exists (whoever it belongs to; [load] decides that). */
    suspend fun has(key: String): Boolean {
        val file = fileOf(key) ?: return false
        return lock.withLock { withContext(Dispatchers.IO) { OfflineFiles.exists(file) } }
    }

    /** Removes the file of [key], when there is one and [valid] still says yes (asked under the lock that [clear] takes too). */
    suspend fun remove(
        key: String,
        valid: () -> Boolean = { true },
    ) {
        val file = fileOf(key) ?: return
        lock.withLock {
            if (!valid()) return@withLock
            withContext(Dispatchers.IO) {
                OfflineFiles.delete(file)
                touched.remove(file.name)
            }
        }
    }

    /**
     * Keeps [value] as the answer for [key] for [forOwner]; false when nothing was kept (no directory, nobody signed in as that owner,
     * [valid] says no, a write error). [valid] is asked under the lock that [clear] takes too, so a writer whose session ended meanwhile
     * (and may have been followed by the same person signing in again) cannot write after the files were wiped.
     */
    suspend fun <T> save(
        key: String,
        serializer: KSerializer<T>,
        value: T,
        forOwner: String,
        valid: () -> Boolean = { true },
    ): Boolean {
        val file = fileOf(key) ?: return false
        return lock.withLock {
            if (owner() != forOwner || !valid()) return@withLock false
            if (refuse?.invoke(key) == true) return@withLock false
            withContext(Dispatchers.IO) {
                val now = clock()
                val text = json.encodeToString(CacheFile.serializer(serializer), CacheFile(CACHE_VERSION, forOwner, now, value))
                OfflineFiles.write(file, text.encodeToByteArray()).also {
                    if (it) {
                        touched[file.name] = now
                        onSave?.invoke(key)
                    }
                }
            }
        }
    }

    /** Forgets everything, for a person who signs out. */
    suspend fun clear() {
        val folder = folder ?: return
        lock.withLock {
            withContext(Dispatchers.IO) {
                touched.clear()
                OfflineFiles.empty(folder)
            }
        }
    }

    /**
     * Removes the files that nothing has read or written for [maxAgeMs] (90 days), and keeps the note of when each was last used in
     * `usage.json`. A file the note does not know yet counts from now, so nothing is removed on its first sight. [replica]'s index
     * and the note itself stay, and so do the files of [protectedKeys] (what the replica's index calls current: a list that is read
     * only now and then, such as the contacts of the completion dialog, is not unused). Returns how many files went. Cheap: one
     * listing and one small file.
     */
    suspend fun sweep(
        now: Long = clock(),
        maxAgeMs: Long = SWEEP_AFTER_MS,
        protectedKeys: Collection<String> = emptyList(),
    ): Int {
        val folder = folder ?: return 0
        val protectedNames = protectedKeys.mapNotNull { fileOf(it)?.name }.toSet()
        return lock.withLock {
            withContext(Dispatchers.IO) {
                val usage = readUsage(folder).toMutableMap()
                usage.putAll(touched)
                val files = OfflineFiles.list(folder).map { it.name }.filter { it.endsWith(SUFFIX) && it != USAGE_FILE && it != INDEX_FILE }
                var removed = 0
                files.forEach { name ->
                    val last = usage.getOrPut(name) { now }
                    if (name in protectedNames) {
                        usage[name] = now
                        touched[name] = now
                    } else if (now - last > maxAgeMs) {
                        OfflineFiles.delete(Path(folder, name))
                        usage.remove(name)
                        touched.remove(name)
                        removed++
                    }
                }
                usage.keys.retainAll(files.toSet())
                OfflineFiles.write(Path(folder, USAGE_FILE), json.encodeToString(USAGE_SERIALIZER, usage).encodeToByteArray())
                removed
            }
        }
    }

    private fun readUsage(folder: Path): Map<String, Long> {
        val bytes = OfflineFiles.bytes(Path(folder, USAGE_FILE)) ?: return emptyMap()
        return try {
            json.decodeFromString(USAGE_SERIALIZER, bytes.decodeToString())
        } catch (e: SerializationException) {
            emptyMap()
        } catch (e: IllegalArgumentException) {
            emptyMap()
        }
    }

    private fun fileOf(key: String): Path? = folder?.let { Path(it, fileName(key) + SUFFIX) }

    internal companion object {
        const val FOLDER = "cache"
        const val SUFFIX = ".json"

        /** The longest part of a file name that comes from the key itself; a longer key is cut and gets its hash. */
        const val MAX_NAME = 100

        /** What has not been read or written for this long is removed by [sweep]. */
        const val SWEEP_AFTER_MS = 90L * 24 * 60 * 60 * 1000

        /** The note of when each file was last used. */
        const val USAGE_FILE = "usage.json"

        /** The replica's index is the key `replica`: no other key lacks a dot. */
        const val INDEX_FILE = "replica.json"

        private val USAGE_SERIALIZER = MapSerializer(String.serializer(), Long.serializer())

        private fun kept(c: Char): Boolean = (c.isLetterOrDigit() && c.code < 128 && !c.isUpperCase()) || c == '-' || c == '.'

        /** The file name (without extension) of [key]: the key itself when nothing needs changing, else what is kept of it and a hash of all of it. */
        fun fileName(key: String): String {
            val cleaned = key.map { if (kept(it)) it else '_' }.joinToString("")
            if (cleaned == key && key.length <= MAX_NAME) return key
            return cleaned.take(MAX_NAME) + "-" + hashOf(key)
        }

        /** FNV-1a (64 bit) of the UTF-8 bytes of [text], twelve hex digits of it. */
        internal fun hashOf(text: String): String {
            var hash = 0xcbf29ce484222325uL
            text.encodeToByteArray().forEach { b ->
                hash = (hash xor (b.toULong() and 0xffuL)) * 0x100000001b3uL
            }
            return hash.toString(16).padStart(16, '0').take(12)
        }
    }
}

/**
 * What a screen reads while it loads: each answer from the server, which is kept on the device, or, when the server cannot
 * be reached ([ApiException.isUnreachable]), the last one kept. Once one read found no server the others of the same
 * load go straight to the device instead of each waiting for its own timeout. A screen makes one per load.
 * Every other failure is the screen's to show.
 *
 * **How old an answer is.** The copy on the device ([Replica]) rewrites a file only when its data moved, so a file can be old
 * and still have been checked a minute ago: the age shown is the later of the file's `savedAt` and the time the replica last found
 * the source that owns the key up to date ([Replica.verifiedAt]).
 */
internal class OfflineReads(
    private val app: HauswartApp,
) {
    @Volatile
    private var unreachable: ApiException? = null
    private val staleLock = Mutex()

    /**
     * When the oldest answer used from the device was read or last checked; null while everything came from the server. Reads of one
     * load may run side by side (a store asks for several things at once), on any thread: the flag above is volatile and the
     * minimum is taken under a lock.
     */
    @Volatile
    var staleSince: Long? = null
        private set

    suspend fun <T> read(
        key: CacheKey<T>,
        fetch: suspend () -> T,
    ): T {
        val known = unreachable
        if (known != null) return fromDevice(key) ?: throw known
        val owner = app.offlineOwner()
        try {
            val value = fetch()
            if (owner != null) app.offline.save(key.name, key.serializer, value, owner)
            return value
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            if (!e.isUnreachable) throw e
            unreachable = e
            return fromDevice(key) ?: throw e
        }
    }

    /**
     * [read] for an answer that is a part of a whole the replica keeps under [key]: online [fetch] asks the server for just the part
     * (nothing is kept: the whole is not what was answered), without the server the part is taken out of the kept whole by
     * [part] (null: it is not in it). With no answer and nothing kept the failure is the screen's to show.
     */
    suspend fun <W, T> readPart(
        key: CacheKey<W>,
        fetch: suspend () -> T,
        part: suspend (W) -> T?,
    ): T {
        val known = unreachable
        if (known == null) {
            try {
                return fetch()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                if (!e.isUnreachable) throw e
                unreachable = e
            }
        }
        val failure = unreachable ?: error("no failure")
        val kept = app.offline.load(key.name, key.serializer) ?: throw failure
        val found = part(kept.value) ?: throw failure
        noteStale(key, kept.savedAt)
        return found
    }

    /** What is kept under [key], without asking the server; null when nothing is. */
    suspend fun <T> fromDevice(key: CacheKey<T>): T? {
        val kept = app.offline.load(key.name, key.serializer) ?: return null
        noteStale(key, kept.savedAt)
        return kept.value
    }

    private suspend fun noteStale(
        key: CacheKey<*>,
        savedAt: Long,
    ) {
        val checked = app.replica.verifiedAt(key.name) ?: 0L
        val at = maxOf(savedAt, checked)
        staleLock.withLock { staleSince = minOf(staleSince ?: at, at) }
    }

    /** "Offline. Stand: vor 2 Stunden", or null while everything came from the server. */
    fun hint(): String? = staleSince?.let { offlineHint(app, it) }
}

@OptIn(ExperimentalTime::class)
internal fun offlineHint(
    app: HauswartApp,
    savedAt: Long,
): String = tr("m_offline_hint", "when" to relativeInstant(Instant.fromEpochMilliseconds(savedAt).toString(), app.household.timezone))
