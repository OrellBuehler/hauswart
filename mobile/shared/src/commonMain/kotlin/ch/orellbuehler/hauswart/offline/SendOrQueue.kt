package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.FEATURE_IDEMPOTENCY
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException

/** What came of [sendOrQueue]; a refusal is thrown as the [ApiException], like the call the store made before. */
internal sealed interface Delivery<out T> {
    /** The server took it; [value] is its answer. */
    class Sent<T>(
        val value: T,
    ) : Delivery<T>

    /** The server could not be reached: it is kept on the device under its key and goes when the server answers again. */
    data object Queued : Delivery<Nothing>
}

/**
 * Does what [request] says and, when the server cannot be reached, keeps it for later. **One key, one code path**: against a
 * server that takes the `Idempotency-Key` header ([FEATURE_IDEMPOTENCY]) the request always goes through [Outbox.submit], written
 * to the device first and sent under its key, so that an attempt that got no answer and the later send from the outbox are one
 * request to the server. The answer is read with [serializer]. A refusal of the server is thrown (the item is discarded: the
 * person corrects it and tries again, under the same key). [Outbox.submit] tells the screens of [OutboxRequest.topics] when the
 * server took it.
 *
 * Against a server without the feature, or when the device cannot keep it ([Submitted.NotKept], or [Submitted.Full] and [Submitted.FullBytes] with
 * a server that answers), [online] is called as before (the store's own call, which throws what it threw), and nothing is
 * queued. [OutboxRequest.topics] are told after it. A full outbox and a server that gives no answer is `outbox_full`.
 */
internal suspend fun <T> sendOrQueue(
    app: HauswartApp,
    request: OutboxRequest,
    serializer: KSerializer<T>,
    online: suspend () -> T,
): Delivery<T> {
    if (!app.household.supports(FEATURE_IDEMPOTENCY)) return direct(app, request, online)
    return when (val result = app.outbox.submit(request)) {
        is Submitted.Sent -> Delivery.Sent(answerOf(result, serializer))
        Submitted.Queued -> Delivery.Queued
        is Submitted.Refused -> {
            app.outbox.discard(result.itemId)
            throw result.error
        }
        // Nothing can be kept, but the server may still answer: the store's own call, and only when that gets no answer either is it full.
        Submitted.Full, Submitted.FullBytes ->
            try {
                direct(app, request, online)
            } catch (e: ApiException) {
                if (!e.isUnreachable) throw e
                throw if (result == Submitted.FullBytes) {
                    ApiException(0, "outbox_full", tr("m_outbox_full_bytes"))
                } else {
                    ApiException(0, "outbox_full", tr("m_outbox_full"))
                }
            }
        Submitted.NotKept -> direct(app, request, online)
    }
}

private suspend fun <T> direct(
    app: HauswartApp,
    request: OutboxRequest,
    online: suspend () -> T,
): Delivery<T> {
    val value = online()
    request.target?.let { app.replica.invalidate(it) }
    request.invalidates?.let { app.replica.invalidate(it) }
    app.changed(*request.topics.toTypedArray())
    return Delivery.Sent(value)
}

private fun <T> answerOf(
    sent: Submitted.Sent,
    serializer: KSerializer<T>,
): T {
    val answer = sent.answer ?: throw ApiException(0, ApiException.INVALID_RESPONSE, "No answer")
    return try {
        ApiHttp.JSON.decodeFromJsonElement(serializer, answer)
    } catch (e: SerializationException) {
        throw ApiException(0, ApiException.INVALID_RESPONSE, "Unexpected response", cause = e)
    } catch (e: IllegalArgumentException) {
        throw ApiException(0, ApiException.INVALID_RESPONSE, "Unexpected response", cause = e)
    }
}
