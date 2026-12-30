package ch.orellbuehler.hauswart.feature.connect

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.AuthTokenFromCodeRequest
import ch.orellbuehler.hauswart.api.generated.AuthTokenRequest
import ch.orellbuehler.hauswart.api.generated.AuthTokenResponse
import ch.orellbuehler.hauswart.api.generated.HauswartApi
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.feature.settings.SettingsBrowserLink
import ch.orellbuehler.hauswart.feature.settings.aboutLinks
import ch.orellbuehler.hauswart.i18n.tr

data class ConnectState(
    /** "server" while no server is chosen, then "login", then "code" when the account has two-step sign-in. */
    val step: String,
    val serverUrl: String,
    val serverVersion: String? = null,
    /** The server has no users yet: it must be set up in the browser first. */
    val needsSetup: Boolean = false,
    /** The user name of the last sign-in on this server; the sign-in screen starts with it. */
    val username: String = "",
    val busy: Boolean = false,
    val error: String? = null,
    /** Privacy policy and support, on the project's website. */
    val aboutLinks: List<SettingsBrowserLink> = emptyList(),
)

/**
 * First start and signed-out state: choose the server (the app is a client of a self-hosted
 * server, so its address is something the person types in), then sign in. Signing in exchanges
 * the password for a device token; the password is never stored.
 */
class ConnectStore(
    private val app: HauswartApp,
) : Store<ConnectState>(
        ConnectState(
            step = if (app.session.serverUrl == null) "server" else "login",
            serverUrl = app.session.serverUrl ?: "",
            username = app.session.lastUsername ?: "",
            aboutLinks = aboutLinks(),
        ),
    ) {
    fun checkServer(input: String) {
        val url = normalizeServerUrl(input)
        if (url == null) {
            update { it.copy(error = tr("m_connect_invalid_url")) }
            return
        }
        update { it.copy(busy = true, error = null, serverUrl = url) }
        val hint = if (hasPathPrefix(input)) " " + tr("m_connect_path_hint") else ""
        launch(
            { e ->
                update {
                    it.copy(
                        busy = false,
                        error = (if (e.isNetwork) tr("m_connect_unreachable") else tr("m_connect_not_hauswart")) + hint,
                    )
                }
            },
        ) {
            val probe = apiAt(url)
            val health = probe.system.health()
            val setup = probe.setup.setupStatus()
            app.session.setServer(url)
            update {
                it.copy(
                    busy = false,
                    step = "login",
                    serverVersion = health.version,
                    needsSetup = setup.needsSetup,
                )
            }
        }
    }

    fun changeServer() {
        update { it.copy(step = "server", error = null, needsSetup = false) }
    }

    fun signIn(
        username: String,
        password: String,
    ) {
        if (username.isBlank() || password.isEmpty()) {
            update { it.copy(error = tr("m_connect_credentials_required")) }
            return
        }
        requestToken(username, password, null)
    }

    /** The second step of the "code" screen: the code of the authenticator app or a recovery code. */
    fun submitSecondFactor(
        username: String,
        password: String,
        code: String,
    ) {
        if (code.isBlank()) {
            update { it.copy(error = tr("field_required")) }
            return
        }
        requestToken(username, password, code.trim())
    }

    fun backToPassword() {
        update { it.copy(step = "login", error = null) }
    }

    /** [code] is only sent once the server asked for it: a server without two-step sign-in refuses a field it does not know. */
    private fun requestToken(
        username: String,
        password: String,
        code: String?,
    ) {
        update { it.copy(busy = true, error = null) }
        launch(
            { e ->
                update {
                    when (e.detailCode) {
                        "second_factor_required" -> it.copy(busy = false, step = "code")
                        "second_factor_invalid" -> it.copy(busy = false, error = tr("auth_code_wrong"))
                        else -> it.copy(busy = false, error = e.message)
                    }
                }
            },
        ) {
            val response =
                try {
                    app.api.auth.authToken(
                        AuthTokenRequest(
                            username = username.trim(),
                            password = password,
                            deviceName = deviceName(),
                            platform = app.device.platform,
                            code = code,
                        ),
                    )
                } catch (e: ApiException) {
                    if (e.code == "setup_required") update { it.copy(needsSetup = true) }
                    throw e
                }
            signedIn(response)
        }
    }

    /** Signs in with what the scanner read: the QR code of the web app's settings, which holds the server's address and a one-time code. */
    fun signInWithCode(scanned: String) {
        if (current.busy) return
        val link = signInLinkOf(scanned)
        if (link == null) {
            update { it.copy(error = tr("m_connect_code_unknown")) }
            return
        }
        update { it.copy(busy = true, error = null) }
        launch(
            { e ->
                val text =
                    when {
                        e.code == "invalid_credentials" -> tr("m_connect_code_invalid")
                        e.isNetwork -> tr("m_connect_code_unreachable", "server" to link.serverUrl)
                        else -> e.message
                    }
                update { it.copy(busy = false, error = text) }
            },
        ) {
            val response =
                apiAt(link.serverUrl).auth.authTokenFromCode(
                    AuthTokenFromCodeRequest(code = link.code, deviceName = deviceName(), platform = app.device.platform),
                )
            app.session.setServer(link.serverUrl)
            signedIn(response)
        }
    }

    private fun signedIn(response: AuthTokenResponse) {
        if (app.settingsLocaleUnset()) app.locale = response.user.locale
        app.session.signIn(response.token, response.user, response.expiresAt)
        update { it.copy(busy = false) }
    }

    private fun deviceName(): String =
        app.device.name
            .take(64)
            .ifBlank { app.device.platform }

    /** The API of a server that is not the chosen one (yet). */
    private fun apiAt(url: String) = HauswartApi(ApiHttp(app.http.clientForProbe(), { url }, { null }, {}))
}

data class SignInLink(
    val serverUrl: String,
    val code: String,
)

private const val SIGN_IN_MARKER = "#app="
private val signInCode = Regex("[A-Za-z0-9_-]{16,64}")

/** Reads the QR code of the web app's settings (`https://home.example.org/login#app=<code>`, `src/lib/auth/app-sign-in.ts`); null for any other. */
fun signInLinkOf(scanned: String): SignInLink? {
    val text = scanned.trim()
    if (!text.startsWith("http://", ignoreCase = true) && !text.startsWith("https://", ignoreCase = true)) return null
    val code = text.substringAfter(SIGN_IN_MARKER, "")
    if (!signInCode.matches(code)) return null
    val server = normalizeServerUrl(text.substringBefore(SIGN_IN_MARKER)) ?: return null
    return SignInLink(server, code)
}

/** Whether [input] names a path after the host (`example.org/hauswart`); [normalizeServerUrl] cuts it. */
fun hasPathPrefix(input: String): Boolean {
    val text = input.trim()
    val rest = (if (text.contains("://")) text.substringAfter("://") else text).substringBefore('?').substringBefore('#')
    return rest.substringAfter('/', "").trim('/').isNotEmpty()
}

/**
 * What a person types becomes a base address: scheme added when missing (https, or http for a
 * bare IP address or a host without a dot, which is how a server on the home network is reached),
 * path, query and trailing slash removed. Null when it cannot be an address.
 */
fun normalizeServerUrl(input: String): String? {
    var text = input.trim()
    if (text.isEmpty() || text.any { it.isWhitespace() }) return null
    val hasScheme = text.startsWith("http://", ignoreCase = true) || text.startsWith("https://", ignoreCase = true)
    if (!hasScheme) {
        if (text.contains("://")) return null
        val host = text.substringBefore('/').substringBefore(':')
        val local = !host.contains('.') || host.all { it.isDigit() || it == '.' } || host.endsWith(".local", ignoreCase = true)
        text = (if (local) "http://" else "https://") + text
    }
    val scheme = text.substringBefore("://").lowercase()
    val rest = text.substringAfter("://")
    val authority = rest.substringBefore('/').substringBefore('?').substringBefore('#')
    if (authority.isEmpty() || authority.startsWith(":") || authority.contains('@')) return null
    val host = authority.substringBeforeLast(':', authority)
    val port = if (authority.contains(':')) authority.substringAfterLast(':') else null
    if (host.isEmpty() || (port != null && (port.isEmpty() || !port.all { it.isDigit() }))) return null
    if (!host.all { it.isLetterOrDigit() || it == '.' || it == '-' || it == '[' || it == ']' }) return null
    return "$scheme://${authority.lowercase()}"
}
