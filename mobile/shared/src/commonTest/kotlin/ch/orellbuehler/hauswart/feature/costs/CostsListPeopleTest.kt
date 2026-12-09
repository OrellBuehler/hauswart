package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.feature.costsplit.settle
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The costs list of a group book: who can be filtered, and what counts as the household's expense. */
class CostsListPeopleTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun serve() {
        server.costsPeopleHousehold()
        server.on(
            "GET",
            "/api/v1/costs",
            page(
                costEntry(
                    "c1",
                    title = "Hotel",
                    date = "2026-11-12",
                    amountMinor = 9000,
                    bookId = "g1",
                    bookName = "Reise",
                    paidBy = null,
                    paidByName = null,
                    payers = "[${entryParty("u1", "Anna", 6000)},${entryParty("p1", "Carla", 3000, outside = true)}]",
                    bearers =
                        "[${entryParty("u1", "Anna", 3000, shareBps = 3334)},${entryParty("u2", "Ben", 3000, shareBps = 3333)}," +
                            "${entryParty("p1", "Carla", 3000, outside = true, shareBps = 3333)}]",
                ),
                costEntry(
                    "c2",
                    title = "Zug",
                    date = "2026-11-10",
                    amountMinor = 4000,
                    bookId = "g1",
                    bookName = "Reise",
                    payers = "[${entryParty("u2", "Ben", 4000)}]",
                    paidBy = "u2",
                    paidByName = "Ben",
                    bearers =
                        "[${entryParty("u1", "Anna", 2000, shareBps = 5000)},${entryParty("u2", "Ben", 2000, shareBps = 5000)}]",
                ),
                costEntry(
                    "c3",
                    title = "Essen in Paris",
                    date = "2026-11-08",
                    currency = "EUR",
                    amountMinor = 10000,
                    exchangeRate = "0.9",
                    convertedAmountMinor = 9000,
                    convertedCurrency = "CHF",
                    bookId = "g1",
                    bookName = "Reise",
                    payers = "[${entryParty("u1", "Anna", 10000, convertedAmountMinor = 9000)}]",
                    bearers =
                        "[${entryParty("u1", "Anna", 5000, shareBps = 5000, convertedAmountMinor = 4500)}," +
                            "${entryParty("p1", "Carla", 5000, outside = true, shareBps = 5000, convertedAmountMinor = 4500)}]",
                ),
                costEntry(
                    "c4",
                    title = "Kaffee",
                    date = "2026-11-07",
                    currency = "EUR",
                    amountMinor = 500,
                    bookId = "g1",
                    bookName = "Reise",
                    payers = "[${entryParty("u1", "Anna", 500)}]",
                ),
            ),
        )
        server.on("GET", "/api/v1/costs/summary", summary())
        server.on("GET", "/api/v1/costs/balances", groupBalances())
    }

    @Test
    fun theMonthCountsWhatTheMembersBearAndNothingOfWhatIsNotConverted() =
        runTest {
            serve()
            val store = CostsListStore(app)
            store.await { !it.loading && it.groups.isNotEmpty() }
            store.selectBook("g1")
            store.await { it.bookId == "g1" && !it.refreshing && it.groups.isNotEmpty() }
            settle()
            val state = store.value
            // 60.00 of the hotel, 40.00 of the train and 45.00 of the dinner; the coffee has no rate.
            assertEquals("CHF 145.00", state.groups.single().total)
            store.close()
        }

    @Test
    fun theRowsNameThePayersAndSayWhatDoesNotCount() =
        runTest {
            serve()
            val store = CostsListStore(app)
            store.await { !it.loading && it.groups.isNotEmpty() }
            store.selectBook("g1")
            store.await { it.bookId == "g1" && !it.refreshing && it.groups.isNotEmpty() }
            settle()
            val rows =
                store.value.groups
                    .single()
                    .rows
            assertEquals(listOf("Anna, Carla (extern)", "Ben", "Anna", "Anna"), rows.map { it.payer })
            assertTrue(rows[2].meta.contains(tr("m_cost_converted_short", "amount" to "CHF 90.00")), rows[2].meta)
            assertTrue(rows[3].badges.any { it.text == tr("m_cost_badge_no_rate") })
            assertTrue(rows.take(3).all { r -> r.badges.none { it.text == tr("m_cost_badge_no_rate") } })
            store.close()
        }

    @Test
    fun anyPayerOfAnEntryFindsIt() =
        runTest {
            serve()
            val store = CostsListStore(app)
            store.await { !it.loading && it.groups.isNotEmpty() }
            store.selectBook("g1")
            val state = store.await { it.bookId == "g1" && !it.refreshing && it.payers.size > 2 }
            assertEquals(listOf("u1", "u2", "p1", "p2"), state.payers.map { it.value })
            assertEquals("Carla (extern)", state.payers[2].label)
            settle()
            store.setPaidBy("p1")
            assertEquals(
                listOf("c1"),
                store
                    .await { it.paidBy == "p1" }
                    .groups
                    .single()
                    .rows
                    .map { it.id },
            )
            store.setPaidBy("u1")
            assertEquals(
                listOf("c1", "c3", "c4"),
                store
                    .await { it.paidBy == "u1" }
                    .groups
                    .single()
                    .rows
                    .map { it.id },
            )
            store.close()
        }

    @Test
    fun theHouseholdsBooksFilterByItsMembersAsBefore() =
        runTest {
            serve()
            val store = CostsListStore(app)
            val state = store.await { !it.loading && it.groups.isNotEmpty() && it.payers.isNotEmpty() }
            assertEquals(listOf("u1", "u2"), state.payers.map { it.value })
            store.close()
        }
}
