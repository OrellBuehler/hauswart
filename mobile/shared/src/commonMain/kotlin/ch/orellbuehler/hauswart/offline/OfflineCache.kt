package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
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
import kotlinx.serialization.json.Json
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
 * The last answers of the server on this device, so that the costs stay readable without a connection: one JSON file per
 * key in `<directory>/cache`, written next to itself and moved into place. A file holds the version of the format, whose
 * answer it is (server and user: never shown to anybody else) and when it was read; whatever does not match, or cannot
 * be read, is no answer. Every call is a suspend function on [Dispatchers.IO], one at a time. With no directory nothing is kept.
 */
internal class OfflineCache(
    directory: String?,
    private val owner: () -> String?,
) {
    private val folder: Path? = directory?.let { Path(it, FOLDER) }
    private val lock = Mutex()
    private val json = Json { ignoreUnknownKeys = true }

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
                    else -> Cached(parsed.data, parsed.savedAt)
                }
            }
        }
    }

    /** Keeps [value] as the answer for [key] for [forOwner]; false when nothing was kept (no directory, nobody signed in as that owner, a write error). */
    suspend fun <T> save(
        key: String,
        serializer: KSerializer<T>,
        value: T,
        forOwner: String,
    ): Boolean {
        val file = fileOf(key) ?: return false
        return lock.withLock {
            if (owner() != forOwner) return@withLock false
            withContext(Dispatchers.IO) {
                val text = json.encodeToString(CacheFile.serializer(serializer), CacheFile(CACHE_VERSION, forOwner, nowMillis(), value))
                OfflineFiles.write(file, text.encodeToByteArray())
            }
        }
    }

    /** Forgets everything, for a person who signs out. */
    suspend fun clear() {
        val folder = folder ?: return
        lock.withLock { withContext(Dispatchers.IO) { OfflineFiles.empty(folder) } }
    }

    private fun fileOf(key: String): Path? = folder?.let { Path(it, safeName(key) + SUFFIX) }

    private companion object {
        const val FOLDER = "cache"
        const val SUFFIX = ".json"

        fun safeName(key: String): String =
            key
                .map {
                    if (it.isLetterOrDigit() &&
                        it.code < 128 ||
                        it == '-' ||
                        it == '.'
                    ) {
                        it
                    } else {
                        '_'
                    }
                }.joinToString("")
                .take(120)
    }
}

/**
 * What a screen reads while it loads: each answer from the server, which is kept on the device, or, when the server cannot
 * be reached ([ApiException.isUnreachable]), the last one kept. Once one read found no server the others of the same
 * load go straight to the device instead of each waiting for its own timeout. A screen makes one per load.
 * Every other failure is the screen's to show.
 */
internal class OfflineReads(
    private val app: HauswartApp,
) {
    private var unreachable: ApiException? = null

    /** When the oldest answer used from the device was read; null while everything came from the server. */
    var staleSince: Long? = null
        private set

    suspend fun <T> read(
        key: String,
        serializer: KSerializer<T>,
        fetch: suspend () -> T,
    ): T {
        val known = unreachable
        if (known != null) return fromDevice(key, serializer) ?: throw known
        val owner = app.offlineOwner()
        try {
            val value = fetch()
            if (owner != null) app.offline.save(key, serializer, value, owner)
            return value
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            if (!e.isUnreachable) throw e
            unreachable = e
            return fromDevice(key, serializer) ?: throw e
        }
    }

    private suspend fun <T> fromDevice(
        key: String,
        serializer: KSerializer<T>,
    ): T? {
        val kept = app.offline.load(key, serializer) ?: return null
        staleSince = minOf(staleSince ?: kept.savedAt, kept.savedAt)
        return kept.value
    }

    /** "Offline. Stand: vor 2 Stunden", or null while everything came from the server. */
    fun hint(): String? = staleSince?.let { offlineHint(app, it) }
}

@OptIn(ExperimentalTime::class)
internal fun offlineHint(
    app: HauswartApp,
    savedAt: Long,
): String = tr("m_offline_hint", "when" to relativeInstant(Instant.fromEpochMilliseconds(savedAt).toString(), app.household.timezone))
