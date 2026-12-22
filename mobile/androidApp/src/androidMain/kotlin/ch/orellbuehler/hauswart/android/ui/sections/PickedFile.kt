package ch.orellbuehler.hauswart.android.ui.sections

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.provider.OpenableColumns
import ch.orellbuehler.hauswart.feature.files.MAX_UPLOAD_BYTES
import ch.orellbuehler.hauswart.feature.files.fileMime
import ch.orellbuehler.hauswart.feature.files.isHeicMime
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import kotlin.math.max

/** A file the person picked or a photo they took; [bytes] is null when it is too large to be read. */
class PickedFile(
    val name: String,
    val mime: String?,
    val bytes: ByteArray?,
)

/**
 * Reads what [uri] points at. A HEIC photo (the server does not take them) is turned into a JPEG
 * here; a file larger than the server takes is not read at all. Null when it cannot be read (the
 * provider is gone, the permission was withdrawn); the caller tells the person.
 */
suspend fun Context.readPickedFile(uri: Uri): PickedFile? =
    withContext(Dispatchers.IO) {
        try {
            readPicked(uri)
        } catch (_: IOException) {
            null
        } catch (_: SecurityException) {
            null
        } catch (_: IllegalStateException) {
            null
        }
    }

private fun Context.readPicked(uri: Uri): PickedFile? {
    var name = "file"
    var size = -1L
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            cursor.getString(0)?.let { name = it }
            if (!cursor.isNull(1)) size = cursor.getLong(1)
        }
    }
    if (size > MAX_UPLOAD_BYTES) return PickedFile(name, null, null)
    val mime = fileMime(contentResolver.getType(uri), name)
    val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return null
    if (bytes.size > MAX_UPLOAD_BYTES) return PickedFile(name, mime, null)
    if (!isHeicMime(mime, name)) return PickedFile(name, mime, bytes)
    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return PickedFile(name, mime, bytes)
    val out = ByteArrayOutputStream()
    bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out)
    return PickedFile(name.replace(Regex("\\.hei[cf]$", RegexOption.IGNORE_CASE), "") + ".jpg", "image/jpeg", out.toByteArray())
}

/** Decodes [bytes] at no more than [maxSide] pixels on the longer side, so that a large photo does not fill the memory. */
fun decodeSampled(
    bytes: ByteArray,
    maxSide: Int,
): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    var sample = 1
    while (max(bounds.outWidth, bounds.outHeight) / sample > maxSide) sample *= 2
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
}

/** The longest side a photo for the server keeps (the server shrinks to this too, see `DEFAULT_MAX_DIMENSION`). */
const val PHOTO_MAX_SIDE = 4000
private const val PHOTO_QUALITY = 85

/** The name the provider gives [uri], or null. */
fun Context.displayNameOf(uri: Uri): String? =
    try {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst() && !c.isNull(0)) c.getString(0) else null
        }
    } catch (_: SecurityException) {
        null
    }

/** Reads the picture at [uri], shrinks it to [PHOTO_MAX_SIDE], turns it upright and writes it as a JPEG to [target]. False when that fails. */
suspend fun Context.writePhoto(
    uri: Uri,
    target: File,
): Boolean =
    withContext(Dispatchers.IO) {
        try {
            writeJpeg({ contentResolver.openInputStream(uri) }, target)
        } catch (_: IOException) {
            false
        } catch (_: SecurityException) {
            false
        } catch (_: OutOfMemoryError) {
            false
        }
    }

/** The same for a picture that already is the file [target] (what the camera wrote): it is replaced by the shrunk copy. */
suspend fun shrinkPhoto(target: File): Boolean =
    withContext(Dispatchers.IO) {
        try {
            writeJpeg({ target.inputStream() }, target)
        } catch (_: IOException) {
            false
        } catch (_: OutOfMemoryError) {
            false
        }
    }

private fun writeJpeg(
    open: () -> InputStream?,
    target: File,
): Boolean {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    val header = open() ?: return false
    header.use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return false
    var sample = 1
    while (max(bounds.outWidth, bounds.outHeight) / sample > PHOTO_MAX_SIDE) sample *= 2
    val decoded =
        open()?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) } ?: return false
    val orientation = open()?.use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) }
    val matrix = Matrix()
    when (orientation) {
        ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
        ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
        ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
        ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
        ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
        else -> Unit
    }
    val upright = if (matrix.isIdentity) decoded else Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
    val part = File(target.parentFile, target.name + ".part")
    try {
        part.outputStream().use { upright.compress(Bitmap.CompressFormat.JPEG, PHOTO_QUALITY, it) }
        if (!part.renameTo(target)) return false
    } finally {
        if (part.exists()) part.delete()
        if (upright !== decoded) upright.recycle()
        decoded.recycle()
    }
    return true
}
