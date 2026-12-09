package ch.orellbuehler.hauswart.api

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Every failed call. [code] is one of the server's error codes (`unauthenticated`, `forbidden`,
 * `invalid_request`, `not_found`, `conflict`, `rate_limited`, `gone`, `upstream_error`,
 * `invalid_credentials`, `internal`, ...) or, for failures without a response, [NETWORK] or
 * [INVALID_RESPONSE]. [status] is 0 without a response.
 */
class ApiException(
    val status: Int,
    val code: String,
    override val message: String,
    val details: JsonElement? = null,
    val retryAfterSeconds: Long? = null,
    /** The answer carried the server's own error envelope (`{"error":{"code":...}}`); a proxy's page, a gateway's error or a captive portal does not. */
    val fromServer: Boolean = false,
    cause: Throwable? = null,
) : Exception(message, cause) {
    val isNetwork: Boolean get() = code == NETWORK

    /**
     * Hauswart gave no answer: the request got no response (no connection, a timeout, DNS, TLS), or something else did: an
     * answer without the server's error envelope (which always names a code of its own) that is a redirect, a 401, 407 or
     * 408, any 5xx (a proxy's 502 to 504, Cloudflare's 520 to 530, 511 of a captive portal) or a page that is no JSON at all
     * (a hotel network's login page behind a 200). Nothing was decided either way, so a request that carries an idempotency
     * key may be sent again. Every other answer, any with the server's envelope and any other 4xx (a firewall's 403, a 413 of
     * the proxy), is a decision and not covered by this.
     */
    val isUnreachable: Boolean
        get() =
            code == NETWORK ||
                (
                    !fromServer &&
                        (
                            status in REDIRECTS ||
                                status in NO_ANSWER_CLIENT_ERRORS ||
                                status in SERVER_ERRORS ||
                                (code == INVALID_RESPONSE && status in SUCCESS)
                        )
                )

    /** Per-field messages of a 400 (`details.body.fieldErrors`, first message each); empty otherwise. */
    val fieldErrors: Map<String, String>
        get() {
            val body = (details as? JsonObject)?.get("body") as? JsonObject
            val fields = body?.get("fieldErrors") as? JsonObject ?: return emptyMap()
            return fields
                .mapNotNull { (key, value) ->
                    val first = (value as? JsonArray)?.firstOrNull() as? JsonPrimitive
                    first?.let { key to it.content }
                }.toMap()
        }

    /** Messages of a 400 that belong to no field (`details.body.formErrors`). */
    val formErrors: List<String>
        get() {
            val body = (details as? JsonObject)?.get("body") as? JsonObject
            return (body?.get("formErrors") as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content } ?: emptyList()
        }

    /** `details.code` of a 400 that names its reason (e.g. `lower_than_previous`), else null. */
    val detailCode: String?
        get() = ((details as? JsonObject)?.get("code") as? JsonPrimitive)?.content

    companion object {
        const val NETWORK = "network"
        const val INVALID_RESPONSE = "invalid_response"

        /** A download with a limit ([ApiHttp.binary]) was larger than the limit. */
        const val TOO_LARGE = "too_large"

        private val SUCCESS = 200..299
        private val REDIRECTS = 300..399
        private val SERVER_ERRORS = 500..599
        private val NO_ANSWER_CLIENT_ERRORS = setOf(401, 407, 408)
    }
}
