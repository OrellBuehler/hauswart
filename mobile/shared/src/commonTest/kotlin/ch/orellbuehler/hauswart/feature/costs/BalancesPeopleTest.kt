package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.feature.costsplit.settle
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The balances of a group book (people outside the household, payments between any two) and of everything else on a server that has none. */
class BalancesPeopleTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun serveGroup() {
        server.costsPeopleHousehold()
        server.on("GET", "/api/v1/costs/balances", groupBalances())
        server.on(
            "GET",
            "/api/v1/settlements",
            page(
                settlement("s1", bookId = "g1", from = "p1", fromName = "Carla", fromOutside = true, toOutside = false, amountMinor = 1000),
            ),
        )
    }

    @Test
    fun aGroupBookShowsEverybodyOutsidePeopleMarkedAndThePaymentsBetweenAnyTwo() =
        runTest {
            serveGroup()
            val store = BalancesStore(app, "g1")
            val state = store.await { !it.loading && it.settlements.isNotEmpty() }
            assertEquals("g1", state.bookId)
            assertEquals(BALANCE_OPEN, state.status)
            assertEquals(listOf("Anna", "Ben", "Carla (extern)"), state.people.map { it.name })
            assertEquals(listOf("u1", "u2", "p1"), state.people.map { it.userId })
            assertEquals(listOf(true, false, false), state.people.map { it.isYou })
            assertEquals("Du bekommst CHF 60.00", state.you?.text)
            assertEquals(
                "schuldet CHF 30.00",
                state.people
                    .last()
                    .balance.text,
            )
            assertEquals(listOf("Ben schuldet Anna", "Carla (extern) schuldet Anna"), state.payments.map { it.sentence })
            assertEquals(listOf("u2", "p1"), state.payments.map { it.fromUserId })
            assertEquals(listOf("u1", "u1"), state.payments.map { it.toUserId })
            assertEquals(listOf("30.00", "30.00"), state.payments.map { it.amountInput })
            assertTrue(state.payments.all { it.inGroup })
            store.close()
        }

    @Test
    fun theRecordedPaymentsOfAGroupBookIncludeThoseWithOutsidePeople() =
        runTest {
            serveGroup()
            val store = BalancesStore(app, "g1")
            val state = store.await { !it.loading && it.settlements.isNotEmpty() }
            assertTrue("includeOutside=true" in server.requestsTo("GET", "/api/v1/settlements").last().query)
            val row = state.settlements.single()
            assertEquals("Carla (extern) hat Anna bezahlt", row.title)
            assertEquals("p1", row.fromUserId)
            assertEquals("Carla (extern)", row.fromName)
            store.close()
        }

    @Test
    fun theDeleteDialogNamesAPersonOutsideTheHousehold() =
        runTest {
            serveGroup()
            val store = BalancesStore(app, "g1")
            store.await { !it.loading && it.settlements.isNotEmpty() }
            assertTrue(store.deleteText("s1").contains("Carla (extern)"))
            store.close()
        }

    @Test
    fun thePersonFilterOfAGroupBookListsItsPeopleArchivedOnesToo() =
        runTest {
            serveGroup()
            val store = BalancesStore(app, "g1")
            val state = store.await { !it.loading && it.persons.size > 1 }
            assertEquals(listOf("", "u1", "u2", "p1", "p2"), state.persons.map { it.value })
            assertEquals("Dario (extern, archiviert)", state.persons.last().label)
            store.close()
        }

    @Test
    fun theLastBalancesOfAGroupBookAreKeptForWhenTheServerCannotBeReached() =
        runTest {
            serveGroup()
            val online = BalancesStore(app, "g1")
            online.await { !it.loading && it.settlements.isNotEmpty() }
            online.close()
            settle()

            server.offline = true
            val offline = BalancesStore(app, "g1")
            val state = offline.await { !it.loading && it.people.isNotEmpty() }
            assertNull(state.error)
            assertEquals(listOf("Anna", "Ben", "Carla (extern)"), state.people.map { it.name })
            assertEquals(listOf("Ben schuldet Anna", "Carla (extern) schuldet Anna"), state.payments.map { it.sentence })
            assertTrue(state.payments.all { it.inGroup })
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            offline.close()
        }

    @Test
    fun aBookThatIsNoGroupAsksForNoOutsidePayments() =
        runTest {
            server.costsPeopleHousehold()
            server.on("GET", "/api/v1/costs/balances", balances())
            server.on("GET", "/api/v1/settlements", page(settlement("s1")))
            val store = BalancesStore(app, "b1")
            val state = store.await { !it.loading && it.settlements.isNotEmpty() }
            assertFalse("includeOutside" in server.requestsTo("GET", "/api/v1/settlements").last().query)
            assertTrue(state.payments.none { it.inGroup })
            assertEquals(listOf("", "u1", "u2"), state.persons.map { it.value })
            store.close()
        }

    @Test
    fun theHouseholdWideBalanceSaysThatGroupBooksAreSeparate() =
        runTest {
            server.costsPeopleHousehold()
            server.on("GET", "/api/v1/costs/balances", balances())
            server.on("GET", "/api/v1/settlements", page())
            val store = BalancesStore(app, "all")
            val state = store.await { !it.loading }
            assertEquals(ALL_BOOKS, state.bookId)
            assertTrue(tr("m_balances_groups_separate") in state.notes)
            store.close()
        }

    @Test
    fun withoutGroupBooksThereIsNothingToSay() =
        runTest {
            server.costsHousehold()
            server.on("GET", "/api/v1/costs/balances", balances())
            server.on("GET", "/api/v1/settlements", page())
            val store = BalancesStore(app, "all")
            val state = store.await { !it.loading }
            assertFalse(tr("m_balances_groups_separate") in state.notes)
            store.close()
        }

    @Test
    fun anOldServersBalancesAreItsMembersAndSuggestedPayments() =
        runTest {
            server.costsHousehold()
            server.on("GET", "/api/v1/costs/balances", balances())
            server.on("GET", "/api/v1/settlements", page(settlement("s1")))
            val store = BalancesStore(app, null)
            val state = store.await { !it.loading && it.settlements.isNotEmpty() }
            assertEquals(listOf("Anna", "Ben"), state.people.map { it.name })
            val payment = state.payments.single()
            assertEquals("Ben schuldet Anna", payment.sentence)
            assertFalse(payment.inGroup)
            assertEquals("u2", payment.fromUserId)
            assertNotNull(state.you)
            assertNull(state.scopeNote)
            store.close()
        }
}
