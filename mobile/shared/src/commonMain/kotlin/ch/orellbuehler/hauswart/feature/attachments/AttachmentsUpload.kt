package ch.orellbuehler.hauswart.feature.attachments

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.UploadFile
import ch.orellbuehler.hauswart.api.generated.Attachment
import kotlinx.serialization.KSerializer

/**
 * `POST /attachments`: the generated client leaves multipart out, so the upload is written by hand
 * on top of [ch.orellbuehler.hauswart.api.ApiHttp.multipart]. [caption] and [guestVisible] are optional; [idempotencyKey] goes out as the `Idempotency-Key` header.
 */
suspend fun uploadAttachment(
    app: HauswartApp,
    ownerType: String,
    ownerId: String,
    fileName: String,
    mime: String,
    bytes: ByteArray,
    caption: String? = null,
    guestVisible: Boolean? = null,
    idempotencyKey: String? = null,
): Attachment =
    postAttachment(app, ownerType, ownerId, fileName, mime, bytes, caption, guestVisible, idempotencyKey, Attachment.serializer())

/** [uploadAttachment] with the answer read as [response]: the outbox only needs to know that the server took the file. */
internal suspend fun <R> postAttachment(
    app: HauswartApp,
    ownerType: String,
    ownerId: String,
    fileName: String,
    mime: String,
    bytes: ByteArray,
    caption: String?,
    guestVisible: Boolean?,
    idempotencyKey: String?,
    response: KSerializer<R>,
): R =
    app.http.multipart(
        path = "/api/v1/attachments",
        fields =
            listOf(
                "ownerType" to ownerType,
                "ownerId" to ownerId,
                "caption" to caption?.takeIf { it.isNotBlank() },
                "guestVisible" to guestVisible?.toString(),
            ),
        file = UploadFile("file", fileName, mime, bytes),
        response = response,
        headers = listOfNotNull(idempotencyKey?.let { ApiHttp.IDEMPOTENCY_KEY to it }),
    )
