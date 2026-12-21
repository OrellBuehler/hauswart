package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.feature.files.nowMillis
import kotlinx.io.IOException
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlin.concurrent.Volatile

/**
 * The photos of a form that is not saved yet (the new defect's), as files on the device instead of bytes in the store: `<directory>/drafts/`.
 * A form adds a photo as a file here at the moment it is chosen and keeps only its name, type, size and path; saving hands the files to the
 * outbox (they are moved into its folder, see [OutboxUpload.sourcePath]), cancelling or removing a photo deletes the file. A file is named
 * `<time>-<n>-<name>`; what an abandoned form left behind (the app was killed, nobody cancelled) is removed by [cleanup] when the app
 * starts, once it is older than [MAX_AGE_MS], and everything goes with a sign-out ([clear]). It lies next to the outbox folder, not in it:
 * the outbox deletes every file in its folder that no item names. With no directory nothing can be kept ([available]).
 */
internal class DraftFiles(
    directory: String?,
) {
    private val folder: Path? = directory?.let { Path(it, FOLDER) }
    private var counter = 0

    /** Milliseconds since the epoch; tests move it to age files. */
    internal var clock: () -> Long = { nowMillis() }

    /** How often [cleanup] has run; tests wait for the one the app starts with. */
    @Volatile
    internal var sweeps = 0
        private set

    /** Whether there is a folder to keep anything in. */
    val available: Boolean get() = folder != null

    /**
     * The path of a new draft called [name] (a file name; anything else is cleaned), the folder made: nothing is written yet, the caller
     * (a camera that writes the picture, a platform that writes a downscaled one) does. Null when there is no folder or it cannot be made.
     */
    fun newPath(name: String): String? {
        val folder = folder ?: return null
        return try {
            SystemFileSystem.createDirectories(folder)
            Path(folder, "${clock()}-${++counter}-${cleaned(name)}").toString()
        } catch (e: IOException) {
            null
        }
    }

    /** Writes [bytes] as a new draft called [name]; the path, or null when it could not be written. */
    fun write(
        name: String,
        bytes: ByteArray,
    ): String? {
        val path = newPath(name) ?: return null
        return if (OfflineFiles.write(Path(path), bytes)) path else null
    }

    /** Whether [path] is a file in the drafts folder (a path from anywhere else is never touched). */
    fun owns(path: String): Boolean {
        val folder = folder ?: return false
        return Path(path).parent == folder
    }

    /** The size of the draft at [path], or null when there is no such draft. */
    fun sizeOf(path: String): Long? = if (owns(path)) SystemFileSystem.metadataOrNull(Path(path))?.size else null

    /** The name a draft was given when it was made (what the screen shows). */
    fun nameOf(path: String): String = Path(path).name.split('-', limit = 3).getOrElse(2) { Path(path).name }

    fun delete(path: String) {
        if (owns(path)) OfflineFiles.delete(Path(path))
    }

    /** Every draft (a half written file is not one). */
    fun list(): List<String> =
        folder
            ?.let { f ->
                OfflineFiles.list(f).filter { !it.name.endsWith(OfflineFiles.PART) }.map { it.toString() }
            }.orEmpty()

    /**
     * Removes the drafts older than [MAX_AGE_MS], and what a crash left half written. A half written file younger than [PART_AGE_MS] is
     * left alone: it may be one that is being written right now.
     */
    fun cleanup() {
        val folder = folder ?: return Unit.also { sweeps++ }
        val now = clock()
        OfflineFiles.list(folder).forEach { file ->
            val made = file.name.substringBefore('-').toLongOrNull()
            val limit = if (file.name.endsWith(OfflineFiles.PART)) PART_AGE_MS else MAX_AGE_MS
            if (made == null || now - made > limit) OfflineFiles.delete(file)
        }
        sweeps++
    }

    /** Removes every draft: a sign-out. */
    fun clear() {
        folder?.let { OfflineFiles.empty(it) }
    }

    private fun cleaned(name: String): String {
        val kept =
            name.substringAfterLast('/').map {
                if (it.isLetterOrDigit() &&
                    it.code < 128 ||
                    it == '.' ||
                    it == '_' ||
                    it == '-'
                ) {
                    it
                } else {
                    '_'
                }
            }
        return kept.joinToString("").take(MAX_NAME).ifEmpty { "photo" }
    }

    internal companion object {
        const val FOLDER = "drafts"

        /** A draft that is a day old belongs to no form that will be saved. */
        const val MAX_AGE_MS = 24L * 60 * 60 * 1000
        const val PART_AGE_MS = 10L * 60 * 1000
        const val MAX_NAME = 80
    }
}
