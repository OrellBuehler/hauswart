package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlin.random.Random

internal const val KIND_REQUEST = "request"

/** A message of the language files with its parameters, kept as it is and put into words when it is shown, so that it follows the language. */
@Serializable
internal data class OutboxLabel(
    val key: String,
    val params: Map<String, String> = emptyMap(),
) {
    fun text(): String = tr(key, *params.map { it.key to it.value }.toTypedArray())
}

/** A file that goes to the entity a request made, as an attachment of [ownerType], after the request got through. */
internal class OutboxUpload(
    val ownerType: String,
    val fileName: String,
    val mime: String,
    val bytes: ByteArray,
)

/**
 * A `POST` that waits for the server (kind [KIND_REQUEST]): [path] and the JSON [body] as the generated client would send it,
 * without the key. [key] is sent as the header `Idempotency-Key`, so that the same request sent twice does its work once; with
 * [keyInBody] it is also put into the body field `idempotencyKey`, for the endpoints that have one of their own (complete and skip
 * a task, payments). [topics] are told to the screens when it got through, [target] (`tasks/<id>`) names what it acts on so that
 * its screen can say that something waits, [label] is the line the list of waiting items shows.
 * [uploads] are sent to the entity the request made (the `id` of its answer) once it exists, each under a key of its own
 * (`<key>:f<n>`).
 */
internal class OutboxRequest(
    val path: String,
    val body: JsonObject,
    val topics: List<String>,
    val label: OutboxLabel,
    val key: String = newRequestKey(),
    val keyInBody: Boolean = false,
    val target: String? = null,
    val uploads: List<OutboxUpload> = emptyList(),
    /**
     * A body field that is set to the time the item was made when the item is sent more than five minutes later and the body has
     * none (`completedAt` of a task action: done on Monday offline, recorded for Monday, not for the Wednesday it was sent).
     * Needs [keyInBody].
     */
    val stampField: String? = null,
)

/** A file of a [KIND_REQUEST] item: [file] is its name in the outbox folder. */
@Serializable
internal data class RequestFile(
    val ownerType: String,
    val fileName: String,
    val mime: String,
    val file: String,
    val size: Long,
)

/** A key for one action: 32 hex characters. */
internal fun newRequestKey(): String = Random.nextBytes(16).joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }
