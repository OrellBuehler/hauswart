package ch.orellbuehler.hauswart.offline

import kotlinx.io.IOException
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readByteArray

/** What reading a file came to: there is none, here is what it holds, or it could not be read (and may well be there). */
internal sealed interface FileRead {
    data object Absent : FileRead

    class Bytes(
        val bytes: ByteArray,
    ) : FileRead

    data object Failed : FileRead
}

/** What the outbox and the read cache need of the file system: whole files, written next to themselves and moved into place. */
internal object OfflineFiles {
    const val PART = ".part"

    /** What [path] holds. A file that cannot be read now is [FileRead.Failed], not [FileRead.Absent]: nothing may be deleted on its account. */
    fun read(path: Path): FileRead =
        try {
            if (SystemFileSystem.exists(path)) {
                FileRead.Bytes(SystemFileSystem.source(path).buffered().use { it.readByteArray() })
            } else {
                FileRead.Absent
            }
        } catch (e: IOException) {
            FileRead.Failed
        }

    /** The bytes of [path], or null when there is no such file or it cannot be read. */
    fun bytes(path: Path): ByteArray? = (read(path) as? FileRead.Bytes)?.bytes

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
            delete(temporary)
            false
        }
    }

    fun exists(path: Path): Boolean = SystemFileSystem.exists(path)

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
