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
            val store = SettingsStore(server.app)
            val state = store.await { !it.loading }
            assertEquals("Anna", state.userName)
            assertEquals("https://home.example.org", state.serverUrl)
            assertEquals("1.2.3", state.serverVersion)
            assertEquals(listOf("de", "en"), state.languages.map { it.code })
            store.close()
        }

    @Test
    fun showsUntilWhenTheDeviceStaysSignedIn() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            val store = SettingsStore(server.app)
            assertEquals(null, store.state.value.signedInUntil)
            store.close()

            server.app.session.signIn("hw_test", server.app.session.user!!, "2027-02-21T09:00:00.000Z")
            val signedIn = SettingsStore(server.app)
            assertEquals("21.02.2027", signedIn.state.value.signedInUntil)
            signedIn.setLanguage("en")
            assertEquals("21 Feb 2027", signedIn.state.value.signedInUntil)
            signedIn.close()
        }

    @Test
    fun choosingALanguageSwitchesTheApp() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            val store = SettingsStore(server.app)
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
    fun signingOutRevokesTheTokenAndForgetsTheSession() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            server.on("DELETE", "/api/v1/auth/token", "", HttpStatusCode.NoContent)
            val store = SettingsStore(server.app)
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
            val store = SettingsStore(server.app)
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
            val store = SettingsStore(server.app)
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
