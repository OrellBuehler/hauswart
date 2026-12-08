package ch.orellbuehler.hauswart.offline

import kotlinx.io.IOException
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readByteArray

/** What the outbox and the read cache need of the file system: whole files, written next to themselves and moved into place. */
internal object OfflineFiles {
    const val PART = ".part"

    /** The bytes of [path], or null when there is no such file or it cannot be read. */
    fun read(path: Path): ByteArray? =
        try {
            if (SystemFileSystem.exists(path)) SystemFileSystem.source(path).buffered().use { it.readByteArray() } else null
        } catch (e: IOException) {
            null
        }

    /** Writes [bytes] as [path] in one move, so a crash leaves the old file or the new one; false when it did not work. */
    fun write(
        path: Path,
        bytes: ByteArray,
    ): Boolean {
        val temporary = Path(path.parent ?: return false, path.name + PART)
        return try {
            SystemFileSystem.createDirectories(path.parent ?: return false)
            SystemFileSystem.sink(temporary).buffered().use { it.write(bytes) }
            SystemFileSystem.atomicMove(temporary, path)
            true
        } catch (e: IOException) {
            SystemFileSystem.delete(temporary, mustExist = false)
            false
        }
    }

    fun delete(path: Path) {
        try {
            SystemFileSystem.delete(path, mustExist = false)
        } catch (e: IOException) {
            // A file that cannot be removed now is removed with the next wipe; nothing waits for it.
        }
    }

    fun list(folder: Path): List<Path> =
        try {
            if (SystemFileSystem.exists(folder)) SystemFileSystem.list(folder).toList() else emptyList()
        } catch (e: IOException) {
            emptyList()
        }

    /** Removes every file in [folder] (not the folder itself). */
    fun empty(folder: Path) {
        list(folder).forEach { delete(it) }
    }
}
