package ch.orellbuehler.hauswart.core

import ch.orellbuehler.hauswart.TOPIC_RECONNECTED
import ch.orellbuehler.hauswart.feature.contacts.ContactDetailStore
import ch.orellbuehler.hauswart.feature.contacts.ContactEditStore
import ch.orellbuehler.hauswart.feature.contacts.ContactsListStore
import ch.orellbuehler.hauswart.feature.costs.CostsListStore
import ch.orellbuehler.hauswart.feature.costs.balances
import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.feature.costs.costsHousehold
import ch.orellbuehler.hauswart.feature.costs.page
import ch.orellbuehler.hauswart.feature.costs.summary
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
class ReconnectTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val topics = mutableListOf<String>()

    init {
        app.background.launch { app.changes.collect { topics += it } }
    }

    @AfterTest
    fun tearDown() = server.close()

    private val contact =
        """{"id":"c1","kind":"installer","name":"Muster Heizungen AG","company":null,"phone":"+41 44 000 00 00","email":null,
            "url":null,"address":null,"notes":null,"emergency":false,"guestVisible":false,"sortOrder":0,
            "externalSource":null,"externalRef":null,"createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}"""

    private fun contacts() = server.on("GET", "/api/v1/contacts", """{"items":[$contact],"nextCursor":null}""")

    private fun contactDetail() = server.on("GET", "/api/v1/contacts/c1", contact.dropLast(1) + ""","assets":[]}""")

    private val reconnects get() = topics.count { it == TOPIC_RECONNECTED }

    @Test
    fun aListThatFailedWhileUnreachableLoadsAgainWhenAnotherRequestGetsAnswered() =
        runTest {
            server.offline = true
            val store = ContactsListStore(app)
            assertNotNull(store.await { !it.loading && it.error != null }.error)
            assertTrue(app.connection.unreachable)

            server.offline = false
            contacts()
            server.household()
            app.api.household.householdGet()

            val state = store.await { !it.loading && it.error == null && it.total == 1 }
            assertEquals(1, state.total)
            assertFalse(app.connection.unreachable)
            assertEquals(1, reconnects)
            store.close()
        }

    @Test
    fun theProbeAsksOnceAndReportsOnlyWhenTheServerAnswers() =
        runTest {
            server.on("GET", "/api/v1/household", "<html>bad gateway</html>", HttpStatusCode.BadGateway)
            runCatching { app.api.household.householdGet() }
            assertTrue(app.connection.unreachable)

            app.connectionMayBeBack()
            server.awaitUntil { server.requestsTo("GET", "/api/v1/household").size == 2 }
            assertTrue(app.connection.unreachable)
            assertEquals(0, reconnects)

            server.household()
            server.awaitUntil {
                app.connectionMayBeBack()
                reconnects == 1
            }
            assertFalse(app.connection.unreachable)

            val after = server.requests.size
            app.connectionMayBeBack()
            assertEquals(after, server.requests.size)
            assertEquals(1, reconnects)
        }

    @Test
    fun nothingIsReportedWhenNothingWasUnreachable() =
        runTest {
            server.household()
            app.api.household.householdGet()
            server.onError("GET", "/api/v1/contacts/c1", HttpStatusCode.NotFound, "not_found")
            runCatching { app.api.contacts.contactsGet("c1") }
            app.connectionMayBeBack()

            assertFalse(app.connection.unreachable)
            assertEquals(0, reconnects)
            assertEquals(2, server.requests.size)
        }

    @Test
    fun onlyTheServersOwnAnswerCountsNotAProxysPage() =
        runTest {
            server.on("GET", "/api/v1/household", "<html>bad gateway</html>", HttpStatusCode.BadGateway)
            runCatching { app.api.household.householdGet() }
            assertTrue(app.connection.unreachable)

            server.on("GET", "/api/v1/contacts/c1", "<html>blocked</html>", HttpStatusCode.Forbidden)
            runCatching { app.api.contacts.contactsGet("c1") }
            assertTrue(app.connection.unreachable)
            assertEquals(0, reconnects)

            server.onError("GET", "/api/v1/contacts/c2", HttpStatusCode.NotFound, "not_found")
            runCatching { app.api.contacts.contactsGet("c2") }
            assertFalse(app.connection.unreachable)
            runCurrent()
            assertEquals(1, reconnects)
        }

    @Test
    fun aFormKeepsWhatIsInItWhenTheServerIsBack() =
        runTest {
            contactDetail()
            val store = ContactEditStore(app, "c1")
            val loaded = store.await { !it.loading && it.initial != null }.initial

            server.offline = true
            runCatching { app.api.contacts.contactsGet("c1") }
            server.offline = false
            app.api.contacts.contactsGet("c1")
            server.awaitUntil { reconnects == 1 }

            assertEquals(loaded, store.value.initial)
            assertEquals(2, server.requestsTo("GET", "/api/v1/contacts/c1").size)
            assertNull(store.value.error)
            store.close()
        }

    @Test
    fun aStoreWithSeveralBlocksReloadsOnceAndSkipsTheOnesThatAreNoReload() =
        runTest {
            contactDetail()
            val store = ContactDetailStore(app, "c1")
            store.await { !it.loading && it.contact != null }
            assertEquals(1, server.requestsTo("GET", "/api/v1/contacts/c1").size)

            app.changed(TOPIC_RECONNECTED)
            server.awaitUntil { server.requestsTo("GET", "/api/v1/contacts/c1").size == 2 }
            store.await { !it.loading }
            assertEquals(2, server.requestsTo("GET", "/api/v1/contacts/c1").size)
            store.close()
        }

    @Test
    fun theCostsListShowsFreshDataAndNoOfflineHintAfterTheReconnect() =
        runTest {
            server.costsHousehold()
            server.on("GET", "/api/v1/costs", page(costEntry("c1", title = "Wocheneinkauf", date = "2026-11-12")))
            server.on("GET", "/api/v1/costs/summary", summary())
            server.on("GET", "/api/v1/costs/balances", balances(false))
            CostsListStore(app).also { it.await { s -> !s.loading && s.groups.isNotEmpty() } }.close()

            server.offline = true
            val store = CostsListStore(app)
            assertNotNull(store.await { !it.loading && it.offlineText != null }.offlineText)

            val fresh = costEntry("c2", title = "Velo-Service", date = "2026-11-03")
            server.on("GET", "/api/v1/costs", page(costEntry("c1", title = "Wocheneinkauf", date = "2026-11-12"), fresh))
            server.offline = false
            app.connectionMayBeBack()

            val state = store.await { !it.loading && it.offlineText == null && it.total == 2 }
            assertNull(state.error)
            store.close()
        }
}
