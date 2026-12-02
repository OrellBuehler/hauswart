package ch.orellbuehler.hauswart.feature.garage

import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readByteArray

/** The most model files the cache keeps (one per car; a household has a few cars). Beyond that the ones of other cars go, in name order. */
const val MODEL_CACHE_MAX_FILES = 6

/**
 * The 3D models of the cars on the device: one file per car in [directory] (the app's private cache folder, which no
 * other app can read), named `<car>_<sha256>.glb`. A file is reused while the server's sha256 and size still match,
 * replaced when the car gets another model, and cut to [MODEL_CACHE_MAX_FILES] files. The system may empty
 * a cache folder at any time; a missing file is simply downloaded again. With no directory nothing is kept.
 */
class ModelCache(
    private val directory: String?,
) {
    /** The path of the cached file of [carId] when it is for [sha256] and has [size] bytes, else null. */
    fun find(
        carId: String,
        sha256: String,
        size: Long,
    ): String? {
        val path = pathOf(carId, sha256) ?: return null
        val length = SystemFileSystem.metadataOrNull(path)?.size ?: return null
        return if (length == size) path.toString() else null
    }

    /**
     * Writes [bytes] as the file of [carId] and returns its path; null when there is no directory, [sha256] is no
     * sha256 or the write failed. The car's earlier file goes, and the cache is cut to [MODEL_CACHE_MAX_FILES].
     */
    fun store(
        carId: String,
        sha256: String,
        bytes: ByteArray,
    ): String? {
        val target = pathOf(carId, sha256) ?: return null
        val folder = Path(directory ?: return null)
        val temporary = Path(folder, target.name + ".part")
        return try {
            SystemFileSystem.createDirectories(folder)
            SystemFileSystem.sink(temporary).buffered().use { it.write(bytes) }
            SystemFileSystem.atomicMove(temporary, target)
            trim(folder, carId, keep = target.name)
            target.toString()
        } catch (e: kotlinx.io.IOException) {
            SystemFileSystem.delete(temporary, mustExist = false)
            null
        }
    }

    /** Removes the files of [carId], for a car that has no model any more. */
    fun forget(carId: String) {
        val folder = Path(directory ?: return)
        if (!SystemFileSystem.exists(folder)) return
        val prefix = safeId(carId) + SEPARATOR
        SystemFileSystem.list(folder).filter { it.name.startsWith(prefix) }.forEach { SystemFileSystem.delete(it, mustExist = false) }
    }

    /** What the file of [path] holds; for tests and for a platform that needs the bytes. */
    fun read(path: String): ByteArray = SystemFileSystem.source(Path(path)).buffered().use { it.readByteArray() }

    private fun trim(
        folder: Path,
        carId: String,
        keep: String,
    ) {
        val own = safeId(carId) + SEPARATOR
        val all = SystemFileSystem.list(folder)
        all.filter { it.name.endsWith(PART) || (it.name.startsWith(own) && it.name != keep) }.forEach {
            SystemFileSystem.delete(it, mustExist = false)
        }
        val files = all.filter { it.name.endsWith(SUFFIX) && SystemFileSystem.exists(it) }.map { it.name }.sorted()
        var over = files.size - MODEL_CACHE_MAX_FILES
        for (name in files) {
            if (over <= 0) break
            if (name == keep) continue
            SystemFileSystem.delete(Path(folder, name), mustExist = false)
            over--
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
        val SHA = Regex("[0-9a-f]{64}")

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
