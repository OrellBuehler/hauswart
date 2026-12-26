package ch.orellbuehler.hauswart.feature.search

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.Contact
import ch.orellbuehler.hauswart.api.generated.CostBudgetsListResponse
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.DocPageSummary
import ch.orellbuehler.hauswart.api.generated.Room
import ch.orellbuehler.hauswart.feature.applink.AppLink
import ch.orellbuehler.hauswart.feature.applink.LINK_BUDGETS
import ch.orellbuehler.hauswart.feature.applink.LINK_COST
import ch.orellbuehler.hauswart.feature.applink.LINK_TASK
import ch.orellbuehler.hauswart.feature.contacts.ContactKeys
import ch.orellbuehler.hauswart.feature.costs.CostKeys
import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.feature.costs.listKey
import ch.orellbuehler.hauswart.feature.docs.DocKeys
import ch.orellbuehler.hauswart.feature.docs.docSummaryJson
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.contactJson
import ch.orellbuehler.hauswart.feature.inventory.decodeAsset
import ch.orellbuehler.hauswart.feature.inventory.decodeTask
import ch.orellbuehler.hauswart.feature.inventory.roomJson
import ch.orellbuehler.hauswart.feature.tasks.TaskKeys
import ch.orellbuehler.hauswart.feature.tasks.taskJson
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.offline.CacheKey
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.DeserializationStrategy
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The search without the server, over the copy on the device. */
class SearchCopyTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun <T> decode(
        serializer: DeserializationStrategy<T>,
        json: String,
    ): T = ApiHttp.JSON.decodeFromString(serializer, json)

    private suspend fun <T> keep(
        key: CacheKey<T>,
        value: T,
    ) = assertTrue(app.offline.save(key.name, key.serializer, value, requireNotNull(app.offlineOwner())))

    private suspend fun copy() {
        keep(
            TaskKeys.LIST,
            listOf(
                decodeTask(taskJson("t1", "Winterreifen aufziehen", description = "Im Kellerabteil")),
                decodeTask(taskJson("t2", "Reifendruck prüfen")),
            ),
        )
        keep(
            InventoryKeys.ASSETS_ALL,
            listOf(
                decodeAsset(assetJson("a1", "Geschirrspüler").replace("\"serialNumber\":null", "\"serialNumber\":\"SN 12-345\"")),
                decodeAsset(assetJson("a2", "Alter Geschirrspüler", archived = true)),
                decodeAsset(assetJson("a3", "Kombi", plate = "ZH 000 000")),
            ),
        )
        keep(InventoryKeys.ROOMS, listOf(decode(Room.serializer(), roomJson("r1", "Teeküche"))))
        keep(DocKeys.ALL, listOf(decode(DocPageSummary.serializer(), docSummaryJson("police", "Privathaftpflicht"))))
        keep(
            ContactKeys.ALL,
            listOf(
                decode(
                    Contact.serializer(),
                    contactJson("k1", "Muster AG")
                        .replace("\"notes\":null", "\"notes\":\"Tresor\\n:::secret\\nzauberwort\\n:::\"")
                        .replace("\"phone\":null", "\"phone\":\"000 111 22 33\""),
                ),
            ),
        )
        val year =
            app.household
                .today()
                .take(4)
                .toInt()
        keep(
            listKey("", year),
            listOf(
                decode(CostEntry.serializer(), costEntry("c2", "Einkauf", "$year-02-01", 4250, payee = "Dorfladen Muster")),
                decode(CostEntry.serializer(), costEntry("c1", "Einkauf", "$year-01-01", 1000, notes = "Vorrat")),
            ),
        )
        keep(
            CostKeys.BUDGETS,
            decode(
                CostBudgetsListResponse.serializer(),
                """{"items":[{"id":"b1","bookId":null,"bookName":null,"category":"groceries","period":"month","amountMinor":60000,
                    "currency":"CHF","active":true,"createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"}]}""",
            ),
        )
    }

    private suspend fun titles(query: String): List<String> = requireNotNull(SearchCopy.load(app)).find(query).map { it.title }

    @Test
    fun findsWhatTheServerFinds() =
        runTest {
            copy()
            assertEquals(listOf("Reifendruck prüfen", "Winterreifen aufziehen"), titles("reifen"), "the start of a word first")
            assertEquals(listOf("Winterreifen aufziehen"), titles("reifen keller"))
            assertEquals(listOf("Privathaftpflicht"), titles("haftpflicht"))
            assertEquals(listOf("Teeküche"), titles("kueche"))
            assertEquals(listOf("Winterreifen aufziehen", "Reifendruck prüfen"), titles("reiffen"), "a typo")
            assertEquals(listOf("Geschirrspüler"), titles("geschirspueler"), "and nothing that is archived")
            assertEquals(listOf("Geschirrspüler"), titles("sn12345"))
            assertEquals(listOf("Geschirrspüler"), titles("SN 12 345"))
            assertEquals(listOf("Kombi"), titles("zh000000"))
            assertEquals(emptyList(), titles("sn12346"), "never a typo in a number")
            assertEquals(emptyList(), titles("reifen sommer"))
            assertEquals(emptyList(), titles("*"))
        }

    @Test
    fun neverFindsASecretOrAPhoneNumber() =
        runTest {
            copy()
            assertEquals(listOf("Muster AG"), titles("tresor"))
            assertEquals(emptyList(), titles("zauberwort"))
            assertEquals(emptyList(), titles("111"))
            assertEquals("Tresor", requireNotNull(SearchCopy.load(app)).find("tresor").single().snippet)
        }

    @Test
    fun costsComeTheNewestFirstWithTheirAmount() =
        runTest {
            copy()
            val hits = requireNotNull(SearchCopy.load(app)).find("einkauf")
            assertEquals(listOf("c2", "c1"), hits.map { it.id })
            assertEquals(listOf(4250L, 1000L), hits.map { it.cost?.amountMinor })
            assertEquals(listOf("cost"), requireNotNull(SearchCopy.load(app)).find("vorrat").map { it.type })
            val budget = requireNotNull(SearchCopy.load(app)).find("mittel").single()
            assertEquals("budget" to "Lebensmittel", budget.type to budget.title)
        }

    @Test
    fun withoutACopyThereIsNothingToSearch() = runTest { assertNull(SearchCopy.load(app)) }

    @Test
    fun theStoreSearchesTheCopyWhileTheServerIsAwayAndTheServerWhenItIsBack() =
        runTest {
            copy()
            server.offline = true
            val store = SearchStore(app)
            store.setQuery("reifen")
            val state = store.await { it.groups.isNotEmpty() && !it.loading }
            assertEquals(listOf("task"), state.groups.map { it.type })
            assertEquals(
                AppLink(LINK_TASK, "t2"),
                state.groups
                    .single()
                    .hits
                    .first()
                    .link,
            )
            assertTrue(!state.needsConnection && state.error == null)
            assertNotNull(state.offlineText)

            store.setQuery("einkauf")
            val costs = store.await { it.query == "einkauf" && !it.loading && it.total == 2 }
            val row =
                costs.groups
                    .single()
                    .hits
                    .first()
            assertEquals(AppLink(LINK_COST, "c2"), row.link)
            assertTrue("42.50" in row.snippet && row.snippet.endsWith("Dorfladen Muster"), row.snippet)

            store.setQuery("nirgends")
            assertTrue(store.await { it.query == "nirgends" && !it.loading && it.total == 0 }.empty)

            server.offline = false
            server.on(
                "GET",
                "/api/v1/search",
                """{"items":[{"type":"budget","id":"b1","title":"Vom Server","snippet":"","url":"/costs/budgets"},
                    {"type":"something_new","id":"x","title":"Neu","snippet":"","url":"/x"}]}""",
            )
            app.connectionMayBeBack()
            store.setQuery("server")
            val answered = store.await { it.total == 1 && !it.loading && it.offlineText == null }
            assertEquals(
                AppLink(LINK_BUDGETS, null),
                answered.groups
                    .single()
                    .hits
                    .single()
                    .link,
            )
            assertEquals(tr("search_type_budget"), answered.groups.single().title)
            store.close()
        }

    @Test
    fun recentSearchesAreKeptOnTheDeviceAndGoWithTheSession() =
        runTest {
            server.on("GET", "/api/v1/search", """{"items":[]}""")
            val store = SearchStore(app)
            assertEquals(emptyList(), store.value.recent)
            listOf("Boiler", "reifen", " boiler ", "x").forEach {
                store.setQuery(it)
                store.remember()
            }
            assertEquals(listOf("boiler", "reifen"), store.value.recent)
            store.setQuery("")
            assertTrue(store.value.idle)
            assertEquals(listOf("boiler", "reifen"), store.value.recent)
            store.close()

            val again = SearchStore(app)
            assertEquals(listOf("boiler", "reifen"), again.value.recent)
            again.clearRecent()
            assertEquals(emptyList(), again.value.recent)
            repeat(12) { RecentSearches(app.settings).add("Suche $it") }
            assertEquals(8, RecentSearches(app.settings).list().size)
            again.close()
            app.signedOut()
            assertEquals(emptyList(), RecentSearches(app.settings).list())
        }
}
