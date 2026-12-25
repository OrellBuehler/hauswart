package ch.orellbuehler.hauswart.feature.lock

import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AppLockStoreTest {
    private val server = TestApp()
    private val app = server.app
    private var now = 1_000_000L

    private fun store() = AppLockStore(app) { now }

    @AfterTest
    fun tearDown() = server.close()

    @Test
    fun theLockIsOffUntilItIsSwitchedOn() {
        server.signIn()
        val store = store()
        assertEquals(AppLockState(enabled = false, locked = false), store.value)
        store.appWentToBackground()
        now += 3_600_000
        store.appCameBack()
        assertFalse(store.value.locked)
        store.close()
    }

    @Test
    fun switchingItOnLeavesTheAppOpenAndLocksTheNextStart() {
        server.signIn()
        val store = store()
        store.setEnabled(true)
        assertEquals(AppLockState(enabled = true, locked = false), store.value)
        store.close()

        val restarted = store()
        assertEquals(AppLockState(enabled = true, locked = true), restarted.value)
        restarted.unlocked()
        assertFalse(restarted.value.locked)
        restarted.setEnabled(false)
        restarted.close()

        val off = store()
        assertEquals(AppLockState(enabled = false, locked = false), off.value)
        off.close()
    }

    @Test
    fun itLocksAfterMoreThanAMinuteInTheBackground() {
        server.signIn()
        val store = store()
        store.setEnabled(true)
        val cases = mapOf(0L to false, 60_000L to false, 60_001L to true, 86_400_000L to true, -5_000L to true)
        cases.forEach { (away, locked) ->
            store.unlocked()
            store.appWentToBackground()
            now += away
            store.appCameBack()
            assertEquals(locked, store.value.locked, "$away ms")
        }
        store.close()
    }

    @Test
    fun aLockedAppStaysLockedAfterAShortTrip() {
        server.signIn()
        store().apply { setEnabled(true) }.close()
        val store = store()
        store.appWentToBackground()
        now += 1_000
        store.appCameBack()
        assertTrue(store.value.locked)
        store.close()
    }

    @Test
    fun theSignInIsNeverLocked() =
        runTest {
            server.signIn()
            store().apply { setEnabled(true) }.close()
            val store = store()
            assertTrue(store.value.locked)
            app.session.signOut()
            store.await { !it.locked }
            assertTrue(store.value.enabled)

            store.appWentToBackground()
            now += 3_600_000
            store.appCameBack()
            assertFalse(store.value.locked)
            store.close()

            val restarted = store()
            assertFalse(restarted.value.locked)
            restarted.close()
        }
}
