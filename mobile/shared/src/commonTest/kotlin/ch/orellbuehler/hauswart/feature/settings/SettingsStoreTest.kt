package ch.orellbuehler.hauswart.feature.settings

import ch.orellbuehler.hauswart.api.generated.CostsCreateRequest
import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SettingsStoreTest {
    private val server = TestApp().also { it.signIn() }

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @AfterTest
    fun tearDown() {
        I18n.locale = "de"
        server.close()
    }

    @Test
    fun showsTheUserTheServerAndItsVersion() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            val store = SettingsStore(server.app, "1.6.0")
            val state = store.await { !it.loading }
            assertEquals("Anna", state.userName)
            assertEquals("https://home.example.org", state.serverUrl)
            assertEquals("1.2.3", state.serverVersion)
            assertEquals(listOf("de", "en"), state.languages.map { it.code })
            store.close()
        }

    private suspend fun hintFor(
        appVersion: String,
        health: String,
    ): String? {
        server.on("GET", "/api/v1/health", health)
        val store = SettingsStore(server.app, appVersion)
        val hint = store.await { !it.loading }.versionHint
        store.close()
        return hint
    }

    @Test
    fun saysThatTheServerIsTooOldForTheApp() =
        runTest {
            val text = "Der Server ist älter als die App. Einige Funktionen der App brauchen hauswart 1.6 oder neuer auf dem Server."
            assertEquals(text, hintFor("1.6.0", """{"status":"ok","version":"1.5.0"}"""))
            assertEquals(text, hintFor("1.6.2", """{"status":"ok","version":"0.9.4","latestApps":{"ios":"0.9.0","android":"0.9.0"}}"""))
            assertNull(hintFor("1.6.2", """{"status":"ok","version":"1.6.0"}"""))
            assertNull(hintFor("1.9.0", """{"status":"ok","version":"1.10.0"}"""))
        }

    @Test
    fun saysThatTheAppIsOutdatedOnlyWhenThereIsANewerOneForThePhone() =
        runTest {
            val apps = """{"status":"ok","version":"1.7.0","latestApps":{"ios":"1.6.0","android":"1.6.1"}}"""
            assertEquals("android", server.app.device.platform)
            assertEquals(
                "Diese App ist veraltet. Aktualisiere sie auf Version 1.6.1, um alle Funktionen zu nutzen.",
                hintFor("1.6.0", apps),
            )
            assertNull(hintFor("1.6.1", apps))
            assertNull(hintFor("1.6.0", """{"status":"ok","version":"1.7.0"}"""))

            val phone = TestApp(platform = "ios").also { it.signIn() }
            phone.on("GET", "/api/v1/health", apps)
            val upToDate = SettingsStore(phone.app, "1.6.0")
            assertNull(upToDate.await { !it.loading }.versionHint)
            upToDate.close()
            val old = SettingsStore(phone.app, "1.5.0")
            assertNotNull(old.await { !it.loading }.versionHint)
            old.close()
            phone.close()
        }

    @Test
    fun comparesNoDevelopmentBuilds() =
        runTest {
            assertNull(hintFor("dev", """{"status":"ok","version":"1.5.0","latestApps":{"ios":"1.5.0","android":"1.5.0"}}"""))
            assertNull(hintFor("1.6.0", """{"status":"ok","version":"dev"}"""))
        }

    @Test
    fun showsUntilWhenTheDeviceStaysSignedIn() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            val store = SettingsStore(server.app, "1.6.0")
            assertEquals(null, store.state.value.signedInUntil)
            store.close()

            server.app.session.signIn("hw_test", server.app.session.user!!, "2027-02-21T09:00:00.000Z")
            val signedIn = SettingsStore(server.app, "1.6.0")
            assertEquals("21.02.2027", signedIn.state.value.signedInUntil)
            signedIn.setLanguage("en")
            assertEquals("21 Feb 2027", signedIn.state.value.signedInUntil)
            signedIn.close()
        }

    @Test
    fun choosingALanguageSwitchesTheApp() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            val store = SettingsStore(server.app, "1.6.0")
            store.setLanguage("en")
            assertEquals("en", server.app.locale)
            assertEquals("en", store.state.value.language)
            assertEquals(
                "English",
                store.state.value.languages
                    .last()
                    .label,
            )
            store.close()
        }

    @Test
    fun linksThePagesAboutTheAppInTheChosenLanguage() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            val store = SettingsStore(server.app, "1.6.0")
            assertEquals(
                listOf(
                    "https://orellbuehler.github.io/hauswart/privacy.html#de",
                    "https://orellbuehler.github.io/hauswart/support.html#de",
                ),
                store.state.value.aboutLinks
                    .map { it.url },
            )
            store.setLanguage("en")
            assertEquals(
                listOf(
                    "https://orellbuehler.github.io/hauswart/privacy.html",
                    "https://orellbuehler.github.io/hauswart/support.html",
                ),
                store.state.value.aboutLinks
                    .map { it.url },
            )
            store.close()
        }

    @Test
    fun signingOutRevokesTheTokenAndForgetsTheSession() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            server.on("DELETE", "/api/v1/auth/token", "", HttpStatusCode.NoContent)
            val store = SettingsStore(server.app, "1.6.0")
            store.signOut()
            server.app.session.state
                .awaitValue { !it.signedIn }
            assertFalse(server.app.session.state.value.signedIn)
            assertEquals(1, server.requestsTo("DELETE", "/api/v1/auth/token").size)
            store.close()
        }

    private suspend fun waitingEntry(title: String = "Velo") =
        assertNotNull(
            server.app.outbox.addCost(
                CostsCreateRequest(
                    bookId = "b1",
                    date = "2026-11-12",
                    title = title,
                    amountMinor = 500,
                    currency = "CHF",
                    category = "gifts",
                ),
                "sign-out-key-0001",
            ),
        )

    @Test
    fun signingOutSendsWhatWaitsFirst() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            server.on("DELETE", "/api/v1/auth/token", "", HttpStatusCode.NoContent)
            server.on("POST", "/api/v1/costs", costEntry("c1"), HttpStatusCode.Created)
            waitingEntry()
            val store = SettingsStore(server.app, "1.6.0")
            store.signOut()
            server.app.session.state
                .awaitValue { !it.signedIn }
            assertNull(store.state.value.unsentWarning)
            val order = server.requests.map { it.method + " " + it.path }
            assertTrue(order.indexOf("POST /api/v1/costs") in 0 until order.indexOf("DELETE /api/v1/auth/token"))
            store.close()
        }

    @Test
    fun signingOutAsksBeforeItDiscardsEntriesThatCouldNotBeSent() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            server.on("DELETE", "/api/v1/auth/token", "", HttpStatusCode.NoContent)
            server.on("POST", "/api/v1/costs", "<html>Bad Gateway</html>", HttpStatusCode.BadGateway)
            waitingEntry()
            val store = SettingsStore(server.app, "1.6.0")
            store.signOut()
            val asked = store.await { it.unsentWarning != null }
            assertEquals(tr("m_settings_signout_unsent", "count" to 1), asked.unsentWarning)
            assertFalse(asked.signingOut)
            assertTrue(server.app.session.state.value.signedIn)
            assertTrue(server.requestsTo("DELETE", "/api/v1/auth/token").isEmpty())

            store.keepSignedIn()
            assertNull(store.state.value.unsentWarning)
            assertEquals(
                1,
                server.app.outbox.state.value.items
                    .size,
            )

            store.signOut()
            store.await { it.unsentWarning != null }
            store.signOutAnyway()
            server.app.session.state
                .awaitValue { !it.signedIn }
            server.awaitUntil { !SystemFileSystem.exists(Path(server.offlineDirectory, "outbox", "outbox.json")) }
            store.close()
        }
}
