package ch.orellbuehler.hauswart.feature.settings

import ch.orellbuehler.hauswart.i18n.tr

/**
 * Says that the server or the app needs an update, or null. The apps carry the number of the server release they belong to, and new
 * functions come with its first two parts, so a server behind in the third one is fine. A newer server alone does not make the app
 * outdated: [latestApp] is the newest one that exists for this platform. A version that is no number (a development build) is not compared.
 */
internal fun versionHint(
    appVersion: String,
    serverVersion: String?,
    latestApp: String?,
): String? {
    val app = versionParts(appVersion) ?: return null
    val server = versionParts(serverVersion)
    val latest = versionParts(latestApp)
    return when {
        server != null && compareVersions(server.take(2), app.take(2)) < 0 ->
            tr("m_settings_server_outdated", "version" to app.take(2).joinToString("."))
        latest != null && compareVersions(app, latest) < 0 ->
            tr("m_settings_app_outdated", "version" to latest.joinToString("."))
        else -> null
    }
}

private val VERSION = Regex("""\d{1,9}(\.\d{1,9}){1,2}""")

private fun versionParts(version: String?): List<Int>? = version?.takeIf { VERSION.matches(it) }?.split(".")?.map { it.toInt() }

private fun compareVersions(
    a: List<Int>,
    b: List<Int>,
): Int =
    (0 until maxOf(a.size, b.size))
        .map { a.getOrElse(it) { 0 }.compareTo(b.getOrElse(it) { 0 }) }
        .firstOrNull { it != 0 } ?: 0
