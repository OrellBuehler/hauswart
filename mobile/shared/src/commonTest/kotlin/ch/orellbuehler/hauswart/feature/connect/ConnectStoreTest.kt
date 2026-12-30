package ch.orellbuehler.hauswart.feature.connect

import ch.orellbuehler.hauswart.api.generated.User
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ConnectStoreTest {
    private val server = TestApp()
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    @Test
    fun startsWithTheServerStepUntilOneIsChosen() {
        val store = ConnectStore(app)
        assertEquals("server", store.state.value.step)
        store.close()
    }

    @Test
    fun aMalformedAddressIsRejectedWithoutARequest() =
        runTest {
            val store = ConnectStore(app)
            store.checkServer("not a url")
            assertEquals(tr("m_connect_invalid_url"), store.state.value.error)
            assertTrue(server.requests.isEmpty())
            store.close()
        }

    @Test
    fun thePrivacyPolicyAndSupportCanBeOpenedWithoutAServer() =
        runTest {
            val store = ConnectStore(app)
            assertEquals(
                listOf("privacy", "support"),
                store.state.value.aboutLinks
                    .map { it.id },
            )
            store.close()
        }

    @Test
    fun anAnsweringServerMovesToTheSignIn() =
        runTest {
            server.on("GET", "/api/v1/health", """{"status":"ok","version":"1.2.3"}""")
            server.on("GET", "/api/v1/setup", """{"needsSetup":true,"tokenRequired":false}""")
            val store = ConnectStore(app)
            store.checkServer("home.example.org")
            val state = store.await { it.step == "login" }
            assertEquals("https://home.example.org", state.serverUrl)
            assertEquals("1.2.3", state.serverVersion)
            assertTrue(state.needsSetup)
            assertFalse(state.busy)
            assertEquals("https://home.example.org", app.session.serverUrl)
            store.close()
        }

    @Test
    fun aServerThatIsNotHauswartIsReported() =
        runTest {
            val store = ConnectStore(app)
            store.checkServer("https://home.example.org")
            val state = store.await { !it.busy && it.error != null }
            assertEquals(tr("m_connect_not_hauswart"), state.error)
            assertEquals("server", state.step)
            assertNull(app.session.serverUrl)
            store.close()
        }

    @Test
    fun aFailingCheckSaysThatTheAddressHadAPath() =
        runTest {
            val store = ConnectStore(app)
            store.checkServer("https://home.example.org/hauswart")
            val state = store.await { !it.busy && it.error != null }
            assertEquals(tr("m_connect_not_hauswart") + " " + tr("m_connect_path_hint"), state.error)
            store.close()
        }

    @Test
    fun onlyARealPathCountsAsAPrefix() {
        val cases =
            mapOf(
                "home.example.org" to false,
                "https://home.example.org/" to false,
                "https://home.example.org" to false,
                "https://home.example.org?x=1/y" to false,
                "https://home.example.org/hauswart" to true,
                "home.example.org/hauswart/" to true,
                "http://192.168.1.5:3000/app?x=1" to true,
            )
        cases.forEach { (input, expected) -> assertEquals(expected, hasPathPrefix(input), input) }
    }

    @Test
    fun theSignInScreenStartsWithTheLastUserName() {
        app.session.setServer("https://home.example.org")
        app.session.signIn("hw_old", User(id = "u1", username = "anna", displayName = "Anna", role = "member", locale = "de"), null)
        app.session.signOut()
        val store = ConnectStore(app)
        assertEquals("anna", store.state.value.username)
        assertEquals("login", store.state.value.step)
        store.close()
    }

    @Test
    fun anUnreachableServerReportsIt() =
        runTest {
            server.offline = true
            val store = ConnectStore(app)
            store.checkServer("https://home.example.org")
            val state = store.await { !it.busy && it.error != null }
            assertEquals(tr("m_connect_unreachable"), state.error)
            assertEquals("server", state.step)
            store.close()
        }

    @Test
    fun signingInStoresTheSession() =
        runTest {
            app.session.setServer("https://home.example.org")
            server.on(
                "POST",
                "/api/v1/auth/token",
                """{"token":"hw_secret","expiresAt":"2027-01-01T00:00:00.000Z",
                    "user":{"id":"u1","username":"anna","displayName":"Anna","role":"member","locale":"en"}}""",
            )
            val store = ConnectStore(app)
            assertEquals("login", store.state.value.step)

            store.signIn(" anna ", "pw")
            store.await { !it.busy && app.session.user != null }

            val request = server.requestsTo("POST", "/api/v1/auth/token").single().json
            assertEquals("anna", request.getValue("username").jsonPrimitive.content)
            assertEquals("pw", request.getValue("password").jsonPrimitive.content)
            assertEquals("android", request.getValue("platform").jsonPrimitive.content)
            assertTrue(app.session.state.value.signedIn)
            assertEquals("hw_secret", app.session.token)
            assertEquals("2027-01-01T00:00:00.000Z", app.session.state.value.tokenExpiresAt)
            assertEquals("en", app.locale)
            store.close()
        }

    private val link = "https://home.example.org/login#app=Ab3_-Ab3_-Ab3_-Ab3_-Ab"

    @Test
    fun aScannedCodeSignsInWithoutTyping() =
        runTest {
            server.on(
                "POST",
                "/api/v1/auth/token/code",
                """{"token":"hw_secret","expiresAt":"2027-01-01T00:00:00.000Z",
                    "user":{"id":"u1","username":"anna","displayName":"Anna","role":"member","locale":"en"}}""",
                HttpStatusCode.Created,
            )
            val store = ConnectStore(app)
            store.signInWithCode(link)
            assertTrue(store.state.value.busy)
            store.await { !it.busy }

            val request = server.requestsTo("POST", "/api/v1/auth/token/code").single().json
            assertEquals("Ab3_-Ab3_-Ab3_-Ab3_-Ab", request.getValue("code").jsonPrimitive.content)
            assertEquals("Test phone", request.getValue("deviceName").jsonPrimitive.content)
            assertEquals("android", request.getValue("platform").jsonPrimitive.content)
            assertEquals("https://home.example.org", app.session.serverUrl)
            assertTrue(app.session.state.value.signedIn)
            assertEquals("hw_secret", app.session.token)
            assertEquals("en", app.locale)
            store.close()
        }

    @Test
    fun aRefusedCodeSaysSoAndKeepsTheServer() =
        runTest {
            app.session.setServer("https://other.example.org")
            server.onError("POST", "/api/v1/auth/token/code", HttpStatusCode.Unauthorized, "invalid_credentials")
            val store = ConnectStore(app)
            store.signInWithCode(link)
            val state = store.await { !it.busy && it.error != null }
            assertEquals(tr("m_connect_code_invalid"), state.error)
            assertEquals("https://other.example.org", app.session.serverUrl)
            assertFalse(app.session.state.value.signedIn)
            store.close()
        }

    @Test
    fun aScannedServerThatCannotBeReachedIsNamed() =
        runTest {
            server.offline = true
            val store = ConnectStore(app)
            store.signInWithCode(link)
            val state = store.await { !it.busy && it.error != null }
            assertEquals(tr("m_connect_code_unreachable", "server" to "https://home.example.org"), state.error)
            assertNull(app.session.serverUrl)
            store.close()
        }

    @Test
    fun anotherQrCodeIsRefusedWithoutARequest() {
        val store = ConnectStore(app)
        store.signInWithCode("https://home.example.org/d/k3v9x2")
        assertEquals(tr("m_connect_code_unknown"), store.state.value.error)
        assertTrue(server.requests.isEmpty())
        store.close()
    }

    @Test
    fun onlyTheSignInLinkOfTheWebAppIsRead() {
        val code = "Ab3_-Ab3_-Ab3_-Ab3_-Ab"
        val cases =
            mapOf(
                link to SignInLink("https://home.example.org", code),
                " http://192.0.2.5:3000/login#app=$code\n" to SignInLink("http://192.0.2.5:3000", code),
                "home.example.org/login#app=$code" to null,
                "ftp://home.example.org/login#app=$code" to null,
                "https://anna@home.example.org/login#app=$code" to null,
                "https://home.example.org/login#app=" to null,
                "https://home.example.org/login#app=short" to null,
                "https://home.example.org/login#app=$code&x=1" to null,
                "https://home.example.org/login" to null,
                "4006381333931" to null,
                "" to null,
            )
        cases.forEach { (text, expected) -> assertEquals(expected, signInLinkOf(text), text) }
    }

    @Test
    fun missingCredentialsAreRejectedWithoutARequest() {
        server.app.session.setServer("https://home.example.org")
        val store = ConnectStore(app)
        store.signIn("anna", "")
        assertEquals(tr("m_connect_credentials_required"), store.state.value.error)
        assertTrue(server.requests.isEmpty())
        store.close()
    }

    @Test
    fun wrongCredentialsAreReported() =
        runTest {
            server.app.session.setServer("https://home.example.org")
            server.onError("POST", "/api/v1/auth/token", HttpStatusCode.Unauthorized, "invalid_credentials")
            val store = ConnectStore(app)
            store.signIn("anna", "nope")
            val state = store.await { !it.busy && it.error != null }
            assertEquals(tr("m_error_invalid_credentials"), state.error)
            assertFalse(app.session.state.value.signedIn)
            store.close()
        }

    private fun refuse(problem: String) =
        server.onError(
            "POST",
            "/api/v1/auth/token",
            HttpStatusCode.BadRequest,
            "invalid_request",
            details = """{"code":"$problem","body":{"formErrors":["for released apps"],"fieldErrors":{}}}""",
        )

    @Test
    fun anAccountWithTwoStepSignInIsAskedForItsCode() =
        runTest {
            app.session.setServer("https://home.example.org")
            refuse("second_factor_required")
            val store = ConnectStore(app)
            store.signIn("anna", "pw")
            val asked = store.await { it.step == "code" }
            assertFalse(asked.busy)
            assertNull(asked.error)
            assertFalse(app.session.state.value.signedIn)
            // An older server refuses the whole request for a field it does not know.
            assertFalse("code" in server.requestsTo("POST", "/api/v1/auth/token").single().json)

            store.submitSecondFactor("anna", "pw", " ")
            assertEquals(tr("field_required"), store.state.value.error)

            refuse("second_factor_invalid")
            store.submitSecondFactor("anna", "pw", "000000")
            val wrong = store.await { !it.busy && it.error != null && it.error != tr("field_required") }
            assertEquals(tr("auth_code_wrong"), wrong.error)
            assertEquals("code", wrong.step)

            server.on(
                "POST",
                "/api/v1/auth/token",
                """{"token":"hw_secret","expiresAt":"2027-01-01T00:00:00.000Z",
                    "user":{"id":"u1","username":"anna","displayName":"Anna","role":"member","locale":"en"}}""",
            )
            store.submitSecondFactor("anna", "pw", " 123456 ")
            store.await { !it.busy && app.session.user != null }
            val request = server.requestsTo("POST", "/api/v1/auth/token").last().json
            assertEquals("123456", request.getValue("code").jsonPrimitive.content)
            assertEquals("pw", request.getValue("password").jsonPrimitive.content)
            assertEquals("hw_secret", app.session.token)
            store.close()
        }

    @Test
    fun theCodeStepLeadsBackToThePassword() =
        runTest {
            app.session.setServer("https://home.example.org")
            refuse("second_factor_required")
            val store = ConnectStore(app)
            store.signIn("anna", "pw")
            store.await { it.step == "code" }
            store.backToPassword()
            assertEquals("login", store.state.value.step)
            store.close()
        }
}
