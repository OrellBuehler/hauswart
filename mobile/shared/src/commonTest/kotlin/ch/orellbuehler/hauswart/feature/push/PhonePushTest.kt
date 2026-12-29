package ch.orellbuehler.hauswart.feature.push

import ch.orellbuehler.hauswart.feature.reminders.ReminderSettingsStore
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import ch.orellbuehler.hauswart.testing.awaitValue
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val PATH = "/api/v1/me/app-push"
private const val TOKEN = "0a1b"

class PhonePushTest {
    private val server = TestApp(platform = "ios").also { it.signIn() }
    private val push = server.app.push

    @BeforeTest
    fun setUp() {
        I18n.locale = "de"
        server.household(features = listOf("appPush"))
        server.on("GET", PATH, answer(enabled = false))
        server.on("POST", PATH, answer(), HttpStatusCode.Created)
        server.on("PUT", PATH, answer())
        server.on("DELETE", PATH, "", HttpStatusCode.NoContent)
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun answer(
        available: Boolean = true,
        enabled: Boolean = true,
    ) = """{"available":$available,"enabled":$enabled,"remindsItself":false,"lastSentAt":null}"""

    private suspend fun switchedOn() {
        push.switchOn()
        push.allowed(true)
        push.address(TOKEN, "production")
        push.state.awaitValue { it.enabled && !it.busy }
    }

    @Test
    fun theSettingsSayWhatTheServerCanDo() =
        runTest {
            val store = PhonePushStore(server.app)
            val state = store.await { it.supported && it.available }
            assertFalse(state.enabled)
            store.close()
        }

    @Test
    fun thereIsNothingToSwitchOnForAndroidOrAnOlderServer() =
        runTest {
            val android = TestApp().also { it.signIn() }
            android.household(features = listOf("appPush"))
            try {
                PhonePushStore(android.app).close()
                server.household(features = listOf("sync"))
                val store = PhonePushStore(server.app)
                server.awaitRequest("GET", "/api/v1/household")
                testScheduler.advanceUntilIdle()
                assertFalse(store.value.supported)
                store.close()
                assertTrue(server.requestsTo("GET", PATH).isEmpty())
                assertTrue(android.requestsTo("GET", PATH).isEmpty())
            } finally {
                android.close()
            }
        }

    @Test
    fun switchingOnSendsTheAddressAppleGave() =
        runTest {
            push.switchOn()
            assertTrue(push.state.value.busy)
            assertTrue(push.state.value.on)
            assertFalse(push.state.value.enabled)
            assertTrue(push.wanted)
            assertTrue(server.requestsTo("POST", PATH).isEmpty())
            push.allowed(true)
            push.address(TOKEN, "sandbox")
            push.state.awaitValue { it.enabled && !it.busy }
            assertEquals(
                """{"deviceToken":"0a1b","environment":"sandbox","remindsItself":false}""",
                server.awaitRequest("POST", PATH).body,
            )
            assertTrue(push.active)
            // the next start knows it without asking
            assertTrue(
                TestApp(settings = server.settings, platform = "ios")
                    .also { it.close() }
                    .app.push.active,
            )
        }

    @Test
    fun aRefusedPermissionLeavesItOff() =
        runTest {
            push.switchOn()
            push.allowed(false)
            val state = push.state.value
            assertTrue(state.blocked)
            assertFalse(state.busy)
            assertFalse(state.on)
            // the app comes forward again after the system's question, and asks once more
            push.allowed(false)
            assertTrue(push.state.value.blocked)
            push.address(TOKEN, "production")
            testScheduler.advanceUntilIdle()
            assertTrue(server.requestsTo("POST", PATH).isEmpty())
            push.allowed(true)
            assertFalse(push.state.value.blocked)
        }

    @Test
    fun aPhoneWithoutPushIsNotToldThatItIsBlocked() {
        push.allowed(false)
        assertFalse(push.state.value.blocked)
    }

    @Test
    fun appleMayGiveNoAddressOrNoAnswer() =
        runTest {
            push.switchOn()
            push.allowed(true)
            push.failed()
            assertEquals(tr("m_push_no_address"), push.state.value.error)
            push.switchOn()
            assertNull(push.state.value.error)
            push.allowed(true)
            val state = push.state.awaitValue { !it.busy }
            assertEquals(tr("m_push_no_address"), state.error)
            assertFalse(push.wanted)
        }

    @Test
    fun aFailedRequestLeavesItOffAndSaysWhy() =
        runTest {
            server.onError("POST", PATH, HttpStatusCode.InternalServerError, "internal")
            push.switchOn()
            push.allowed(true)
            push.address(TOKEN, "production")
            val state = push.state.awaitValue { !it.busy }
            assertFalse(state.enabled)
            assertTrue(state.error != null)
        }

    @Test
    fun everyStartRenewsTheAddress() =
        runTest {
            switchedOn()
            push.address("ffff", "production")
            assertEquals(
                """{"deviceToken":"ffff","environment":"production","remindsItself":false}""",
                server.awaitRequest("PUT", PATH).body,
            )
            assertEquals(1, server.requestsTo("POST", PATH).size)
        }

    @Test
    fun aPhoneRemovedInTheWebAppStaysOff() =
        runTest {
            switchedOn()
            server.onError("PUT", PATH, HttpStatusCode.NotFound, "not_found")
            push.address(TOKEN, "production")
            push.state.awaitValue { !it.enabled }
            assertFalse(push.wanted)
            assertEquals(1, server.requestsTo("POST", PATH).size)
        }

    @Test
    fun anUnreachableServerChangesNothing() =
        runTest {
            switchedOn()
            server.offline = true
            push.address(TOKEN, "production")
            push.load()
            testScheduler.advanceUntilIdle()
            assertTrue(push.state.value.enabled)
            assertNull(push.state.value.error)
        }

    @Test
    fun aServerThatLostItsKeySendsNothing() =
        runTest {
            switchedOn()
            server.on("PUT", PATH, answer(available = false))
            push.address(TOKEN, "production")
            push.state.awaitValue { !it.available }
            assertTrue(push.state.value.enabled)
            assertFalse(push.active)
        }

    @Test
    fun anAppInstalledAgainStartsWithPushOff() =
        runTest {
            server.on("GET", PATH, answer(enabled = true))
            push.load()
            assertFalse(push.state.awaitValue { it.available }.enabled)
            // the server must not go on sending to a phone whose switch is off
            assertEquals(1, server.requestsTo("DELETE", PATH).size)
        }

    @Test
    fun theSettingsSayNothingBeforeTheServerAnswered() =
        runTest {
            server.onError("GET", PATH, HttpStatusCode.InternalServerError, "internal")
            push.load()
            server.awaitRequest("GET", PATH)
            testScheduler.advanceUntilIdle()
            assertFalse(push.state.value.supported)
            server.on("GET", PATH, answer(available = false, enabled = false))
            push.load()
            assertFalse(push.state.awaitValue { it.supported }.available)
        }

    @Test
    fun theServerLearnsThatThePhoneRemindsItself() =
        runTest {
            switchedOn()
            val reminders = ReminderSettingsStore(server.app)
            reminders.setEnabled(true)
            server.awaitRequest("PUT", PATH) { it.body.contains("\"remindsItself\":true") }
            reminders.setTimeOfDay("07:30")
            testScheduler.advanceUntilIdle()
            assertEquals(1, server.requestsTo("PUT", PATH).size)
            reminders.close()
        }

    @Test
    fun switchingOffAndSigningOutEndIt() =
        runTest {
            switchedOn()
            push.switchOff()
            assertFalse(push.state.value.on)
            push.state.awaitValue { !it.enabled && !it.busy }
            server.awaitRequest("DELETE", PATH)
            switchedOn()
            server.app.signedOut()
            assertFalse(push.active)
            assertFalse(push.wanted)
            assertFalse(
                TestApp(settings = server.settings, platform = "ios")
                    .also { it.close() }
                    .app.push.active,
            )
        }

    @Test
    fun theTestSaysHowItWent() =
        runTest {
            switchedOn()
            val store = PhonePushStore(server.app)
            for ((body, text) in listOf(
                """{"status":"sent","error":null}""" to tr("push_test_sent"),
                """{"status":"gone","error":null}""" to tr("push_test_gone"),
                """{"status":"failed","error":"BadDeviceToken"}""" to tr("push_test_failed", "code" to "BadDeviceToken"),
            )) {
                server.on("POST", "$PATH/test", body)
                push.test()
                assertEquals(text, store.await { it.notice != null && !it.busy }.notice)
                store.consumeNotice()
                store.await { it.notice == null }
            }
            assertTrue(push.state.value.enabled)
            store.close()
        }
}
