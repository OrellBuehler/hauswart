// Generated from docs/openapi.json by `bun run mobile:api`. Do not edit.
@file:OptIn(ExperimentalSerializationApi::class)

package ch.orellbuehler.hauswart.api.generated

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.BinaryBody
import ch.orellbuehler.hauswart.api.Patch
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

class AuthApi internal constructor(
    private val http: ApiHttp,
) {
    /**
     * Sign in with a username and password
     *
     * Starts a browser session (sets the session cookie). Failed attempts are rate limited per user and client address. When the account has two-step sign-in and the password is right, a missing `code` is a 400 `invalid_request` with `details.code` `second_factor_required`, and a wrong, expired or used one `second_factor_invalid` (10 wrong codes an hour per account, then 429). A client without a field for the code sends its six digits right behind the password.
     */
    suspend fun authLogin(
        body: AuthLoginRequest,
    ): AuthLoginResponse =
        http.json("POST", "/api/v1/auth/login", emptyList(), AuthLoginRequest.serializer(), body, AuthLoginResponse.serializer())

    /**
     * Start a sign-in with a passkey
     *
     * What the browser needs to ask for a passkey of this server's address. Good for one sign-in within 5 minutes.
     */
    suspend fun authPasskeyOptions(): AuthPasskeyOptionsResponse =
        http.json("POST", "/api/v1/auth/passkey/options", emptyList(), AuthPasskeyOptionsResponse.serializer())

    /**
     * Sign in with a passkey
     *
     * Starts a browser session (sets the session cookie) with the browser's answer to `POST /auth/passkey/options`. No username, password or code is needed, also for an account with two-step sign-in: unlocking the device is the second factor. An unknown passkey, a wrong signature or an expired start is a 401 `invalid_credentials`.
     */
    suspend fun authPasskey(
        body: AuthPasskeyRequest,
    ): AuthPasskeyResponse =
        http.json("POST", "/api/v1/auth/passkey", emptyList(), AuthPasskeyRequest.serializer(), body, AuthPasskeyResponse.serializer())

    /**
     * The calling user, how they authenticated and their effective scopes
     */
    suspend fun authMe(): AuthMeResponse =
        http.json("GET", "/api/v1/auth/me", emptyList(), AuthMeResponse.serializer())

    /**
     * Exchange a username and password for a device token
     *
     * Issues a `mobile` bearer token (scopes read, write, docs:write, costs:write; valid for 90 days, and for 90 days again whenever it is used; `GET /auth/me` says when it ends). The token is shown once. Failed attempts share the login rate limit. When the account has two-step sign-in and the password is right, a missing `code` is a 400 `invalid_request` with `details.code` `second_factor_required`, and a wrong, expired or used one `second_factor_invalid` (10 wrong codes an hour per account, then 429). A client without a field for the code sends its six digits right behind the password.
     */
    suspend fun authToken(
        body: AuthTokenRequest,
    ): AuthTokenResponse =
        http.json("POST", "/api/v1/auth/token", emptyList(), AuthTokenRequest.serializer(), body, AuthTokenResponse.serializer())

    /**
     * Revoke the token used for this request
     */
    suspend fun authRevokeToken() =
        http.empty("DELETE", "/api/v1/auth/token", emptyList())

    /**
     * Exchange a one-time sign-in code for a device token
     *
     * Issues the same `mobile` token as `POST /auth/token`, for the user who created the code (`POST /auth/sign-in-code`). An unknown, used or expired code is a 401 `invalid_credentials`.
     */
    suspend fun authTokenFromCode(
        body: AuthTokenFromCodeRequest,
    ): AuthTokenResponse =
        http.json("POST", "/api/v1/auth/token/code", emptyList(), AuthTokenFromCodeRequest.serializer(), body, AuthTokenResponse.serializer())
}

@Serializable
data class AuthLoginRequest(
    val username: String,
    val password: String,
    val code: String? = null,
)

@Serializable
data class AuthLoginResponse(
    val user: User,
)

@Serializable
data class AuthPasskeyOptionsResponse(
    val options: JsonObject,
)

@Serializable
data class AuthPasskeyRequestCredentialResponse(
    val clientDataJSON: String,
    val authenticatorData: String,
    val signature: String,
)

@Serializable
data class AuthPasskeyRequestCredential(
    val id: String,
    val rawId: String,
    @EncodeDefault val type: String = "public-key",
    val response: AuthPasskeyRequestCredentialResponse,
)

@Serializable
data class AuthPasskeyRequest(
    val credential: AuthPasskeyRequestCredential,
)

@Serializable
data class AuthPasskeyResponse(
    val user: User,
)

@Serializable
data class AuthMeResponse(
    val user: User,
    /** session | token */
    val auth: String,
    /** read | write | docs:write | costs:write | ha:action | admin */
    val scopes: List<String>,
    /** date-time */
    val tokenExpiresAt: String? = null,
) {
    companion object {
        val AUTH_VALUES: List<String> = listOf("session", "token")
        val SCOPES_VALUES: List<String> = listOf("read", "write", "docs:write", "costs:write", "ha:action", "admin")
    }
}

@Serializable
data class AuthTokenRequest(
    val username: String,
    val password: String,
    val deviceName: String,
    val platform: String? = null,
    val code: String? = null,
)

@Serializable
data class AuthTokenResponse(
    val token: String,
    /** date-time */
    val expiresAt: String,
    val user: User,
)

@Serializable
data class AuthTokenFromCodeRequest(
    val code: String,
    val deviceName: String,
    val platform: String? = null,
)
