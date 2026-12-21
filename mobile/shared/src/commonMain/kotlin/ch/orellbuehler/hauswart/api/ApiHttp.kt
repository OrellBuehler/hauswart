package ch.orellbuehler.hauswart.api

import ch.orellbuehler.hauswart.api.generated.generatedSerializersModule
import io.ktor.client.HttpClient
import io.ktor.client.plugins.timeout
import io.ktor.client.request.forms.MultiPartFormDataContent
import io.ktor.client.request.forms.formData
import io.ktor.client.request.header
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsChannel
import io.ktor.client.statement.bodyAsText
import io.ktor.client.statement.readRawBytes
import io.ktor.http.ContentType
import io.ktor.http.Headers
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.content.TextContent
import io.ktor.http.contentLength
import io.ktor.http.contentType
import io.ktor.http.encodeURLPathPart
import io.ktor.http.takeFrom
import io.ktor.utils.io.readRemaining
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.io.readByteArray
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

/**
 * A coroutine context element that makes each request of the coroutines running in it wait for [enter] first: how the copy
 * of the household's data on the device (`offline/Replica`) keeps within its request budget, in this one place, without the
 * code that fetches knowing it. Requests made outside the context are not touched.
 */
internal class RequestPacing(
    val enter: suspend () -> Unit,
) : AbstractCoroutineContextElement(Key) {
    companion object Key : CoroutineContext.Key<RequestPacing>
}

class BinaryBody(
    val bytes: ByteArray,
    val contentType: String?,
)

class Answer<R>(
    val status: Int,
    val value: R,
)

class UploadFile(
    val fieldName: String,
    val fileName: String,
    val contentType: String,
    val bytes: ByteArray,
)

/**
 * The one place that talks HTTP. The generated API classes call [json], [empty] and [binary];
 * multipart uploads use [multipart]. Every failure is an [ApiException].
 */
class ApiHttp(
    private val client: HttpClient,
    private val baseUrl: () -> String?,
    private val token: () -> String?,
    private val onUnauthenticated: () -> Unit,
    private val connection: ConnectionWatch = ConnectionWatch {},
) {
    suspend fun <R> json(
        method: String,
        path: String,
        query: List<Pair<String, Any?>>,
        response: KSerializer<R>,
    ): R = decode(send(method, path, query, null), response)

    suspend fun <B, R> json(
        method: String,
        path: String,
        query: List<Pair<String, Any?>>,
        bodySerializer: KSerializer<B>,
        body: B,
        response: KSerializer<R>,
        headers: List<Pair<String, String>> = emptyList(),
    ): R = decode(send(method, path, query, JSON.encodeToString(bodySerializer, body), headers = headers), response)

    /**
     * Like [json] with a body, and tells the HTTP status of the answer too (the server answers 200 to the repeat of an idempotent
     * create, 201 to the first). [headers] are sent as they are (`Idempotency-Key`, [IDEMPOTENCY_KEY]).
     */
    suspend fun <B, R> jsonWithStatus(
        method: String,
        path: String,
        query: List<Pair<String, Any?>>,
        bodySerializer: KSerializer<B>,
        body: B,
        response: KSerializer<R>,
        headers: List<Pair<String, String>> = emptyList(),
    ): Answer<R> {
        val answer = send(method, path, query, JSON.encodeToString(bodySerializer, body), headers = headers)
        return Answer(answer.status.value, decode(answer, response))
    }

    suspend fun empty(
        method: String,
        path: String,
        query: List<Pair<String, Any?>>,
    ) {
        send(method, path, query, null)
        connection.reached()
    }

    suspend fun <B> empty(
        method: String,
        path: String,
        query: List<Pair<String, Any?>>,
        bodySerializer: KSerializer<B>,
        body: B,
    ) {
        send(method, path, query, JSON.encodeToString(bodySerializer, body))
        connection.reached()
    }

    /**
     * A download. With [maxBytes] a response that declares more (`Content-Length`) is refused before its body is read, and a
     * body is read no further than [maxBytes] + 1 bytes: a larger one fails with [ApiException.TOO_LARGE].
     */
    suspend fun binary(
        method: String,
        path: String,
        query: List<Pair<String, Any?>>,
        maxBytes: Long? = null,
    ): BinaryBody {
        val response = send(method, path, query, null, LONG_TRANSFER_MS)
        connection.reached()
        return guarded {
            val type = response.contentType()?.toString()
            if (maxBytes == null) return@guarded BinaryBody(response.readRawBytes(), type)
            val tooLarge = ApiException(response.status.value, ApiException.TOO_LARGE, "The download is larger than $maxBytes bytes")
            val declared = response.contentLength()
            if (declared != null && declared > maxBytes) throw tooLarge
            val bytes = response.bodyAsChannel().readRemaining(maxBytes + 1).readByteArray()
            if (bytes.size > maxBytes) throw tooLarge
            BinaryBody(bytes, type)
        }
    }

    suspend fun <R> multipart(
        path: String,
        fields: List<Pair<String, String?>>,
        file: UploadFile,
        response: KSerializer<R>,
        headers: List<Pair<String, String>> = emptyList(),
    ): R {
        val content =
            MultiPartFormDataContent(
                formData {
                    fields.forEach { (name, value) -> if (value != null) append(name, value) }
                    append(
                        file.fieldName,
                        file.bytes,
                        Headers.build {
                            append(HttpHeaders.ContentType, file.contentType)
                            append(HttpHeaders.ContentDisposition, "filename=\"${file.fileName.replace("\"", "")}\"")
                        },
                    )
                },
            )
        return decode(execute("POST", path, emptyList(), content, LONG_TRANSFER_MS, headers), response)
    }

    internal fun clientForProbe(): HttpClient = client

    /** The absolute address of a path on the configured server, or null when none is configured. */
    fun absoluteUrl(path: String): String? = baseUrl()?.let { it.trimEnd('/') + path }

    private suspend fun send(
        method: String,
        path: String,
        query: List<Pair<String, Any?>>,
        jsonBody: String?,
        timeoutMillis: Long? = null,
        headers: List<Pair<String, String>> = emptyList(),
    ): HttpResponse = execute(method, path, query, jsonBody?.let { TextContent(it, ContentType.Application.Json) }, timeoutMillis, headers)

    /** [timeoutMillis] replaces the client's timeouts for this request (uploads and downloads take longer than a JSON call). */
    private suspend fun execute(
        method: String,
        path: String,
        query: List<Pair<String, Any?>>,
        body: Any?,
        timeoutMillis: Long? = null,
        headers: List<Pair<String, String>> = emptyList(),
    ): HttpResponse {
        val base = baseUrl() ?: throw ApiException(0, ApiException.NETWORK, "No server configured")
        currentCoroutineContext()[RequestPacing]?.enter?.invoke()
        val bearer = token()
        val response =
            guarded {
                client.request {
                    this.method = HttpMethod.parse(method)
                    url {
                        takeFrom(base.trimEnd('/') + path)
                        query.forEach { (name, value) -> if (value != null) parameters.append(name, value.toString()) }
                    }
                    header(HttpHeaders.Accept, "application/json")
                    if (bearer != null) header(HttpHeaders.Authorization, "Bearer $bearer")
                    headers.forEach { (name, value) -> header(name, value) }
                    if (body != null) setBody(body)
                    if (timeoutMillis != null) {
                        timeout {
                            requestTimeoutMillis = timeoutMillis
                            socketTimeoutMillis = timeoutMillis
                        }
                    }
                }
            }
        if (response.status.value in 200..299) return response
        val failure = failureOf(response)
        connection.seen(failure)
        // A late refusal of a token that was replaced meanwhile (the person signed in again) must not end the new session.
        // Only the server's own refusal ends the session: a proxy's bare 401 says nothing about the token.
        if (failure.fromServer && failure.code == "unauthenticated" && bearer != null && token() == bearer) onUnauthenticated()
        throw failure
    }

    private suspend fun failureOf(response: HttpResponse): ApiException {
        val status = response.status.value
        val text = runCatching { response.bodyAsText() }.getOrDefault("")
        val error =
            runCatching { (JSON.parseToJsonElement(text) as? JsonObject)?.get("error") as? JsonObject }.getOrNull()
        val serverCode = (error?.get("code") as? JsonPrimitive)?.content
        val code = serverCode ?: fallbackCode(status)
        val message = (error?.get("message") as? JsonPrimitive)?.content ?: "HTTP $status"
        val details: JsonElement? = error?.get("details")
        val retryAfter = response.headers[HttpHeaders.RetryAfter]?.toLongOrNull()
        return ApiException(status, code, message, details, retryAfter, fromServer = serverCode != null)
    }

    private fun fallbackCode(status: Int): String =
        when (status) {
            401 -> "unauthenticated"
            403 -> "forbidden"
            404 -> "not_found"
            409 -> "conflict"
            429 -> "rate_limited"
            in 500..599 -> "internal"
            else -> "invalid_request"
        }

    private suspend fun <R> decode(
        response: HttpResponse,
        serializer: KSerializer<R>,
    ): R {
        val text = guarded { response.bodyAsText() }
        return try {
            JSON.decodeFromString(serializer, text).also { connection.reached() }
        } catch (e: SerializationException) {
            throw invalid(response, text, e)
        } catch (e: IllegalArgumentException) {
            throw invalid(response, text, e)
        }
    }

    /** A body that is no JSON at all (a login page of a hotel network) did not come from the server; JSON of another shape did. */
    private fun invalid(
        response: HttpResponse,
        text: String,
        cause: Exception,
    ): ApiException =
        ApiException(
            response.status.value,
            ApiException.INVALID_RESPONSE,
            "Unexpected response",
            fromServer = runCatching { JSON.parseToJsonElement(text) }.isSuccess,
            cause = cause,
        ).also { connection.seen(it) }

    private suspend fun <T> guarded(block: suspend () -> T): T =
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            throw e
        } catch (e: Exception) {
            connection.lost()
            throw ApiException(0, ApiException.NETWORK, e.message ?: "Network error", cause = e)
        }

    companion object {
        /** Uploads and downloads may take far longer than the 30 seconds that suit a JSON call. */
        const val LONG_TRANSFER_MS = 300_000L

        /** The header that makes a repeated POST take effect once (`.claude/rules/sync.md`). */
        const val IDEMPOTENCY_KEY = "Idempotency-Key"

        val JSON: Json =
            Json {
                ignoreUnknownKeys = true
                encodeDefaults = false
                serializersModule = generatedSerializersModule
            }

        fun segment(value: String): String = value.encodeURLPathPart()
    }
}
