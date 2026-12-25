package ch.orellbuehler.hauswart.feature.search

import ch.orellbuehler.hauswart.feature.applink.AppLink
import ch.orellbuehler.hauswart.feature.applink.LINK_ASSET
import ch.orellbuehler.hauswart.feature.applink.LINK_DOC
import ch.orellbuehler.hauswart.feature.applink.LINK_TASK
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.decodeAsset
import ch.orellbuehler.hauswart.feature.inventory.page
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlin.coroutines.CoroutineContext
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SearchStoreTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @AfterTest
    fun tearDown() = server.close()

    private fun hit(
        type: String,
        id: String,
        title: String,
        url: String,
        snippet: String = "",
    ) = """{"type":"$type","id":"$id","title":"$title","snippet":"$snippet","url":"$url"}"""

    private fun result(vararg hits: String) = """{"items":[${hits.joinToString(",")}]}"""

    private val boiler = hit("asset", "a1", "Boiler", "/assets/a1", "Heating in the cellar")
    private val filter = hit("task", "t1", "Change filter", "/tasks/t1")
    private val manual = hit("page", "p1", "Boiler manual", "/docs/boiler-manual")
    private val hintHit = hit("asset_hint", "h1", "Boiler tip", "/assets/a1")

    @Test
    fun startsIdle() =
        runTest {
            val store = SearchStore(app)
            val state = store.value
            assertTrue(state.idle)
            assertTrue(!state.empty)
            assertTrue(server.requests.isEmpty())
            store.close()
        }

    @Test
    fun groupsHitsByKindInTheOrderOfTheWeb() =
        runTest {
            server.on("GET", "/api/v1/search", result(filter, boiler, hintHit, manual))
            val store = SearchStore(app)
            store.setQuery("boiler")
            val state = store.await { it.groups.isNotEmpty() }
            assertEquals(listOf("page", "asset", "task", "asset_hint"), state.groups.map { it.type })
            assertEquals(
                listOf(
                    tr("search_type_page"),
                    tr("search_type_asset"),
                    tr("search_type_task"),
                    tr("search_type_hint"),
                ),
                state.groups.map {
                    it.title
                },
            )
            assertEquals(
                AppLink(LINK_ASSET, "a1"),
                state.groups[1]
                    .hits
                    .single()
                    .link,
            )
            assertEquals(
                AppLink(LINK_DOC, "boiler-manual"),
                state.groups[0]
                    .hits
                    .single()
                    .link,
            )
            assertEquals(
                "Heating in the cellar",
                state.groups[1]
                    .hits
                    .single()
                    .snippet,
            )
            assertEquals(4, state.total)
            assertEquals(4, state.shown)
            assertEquals(listOf("", "page", "asset", "task", "asset_hint"), state.filters.map { it.type })
            assertEquals(listOf(4, 1, 1, 1, 1), state.filters.map { it.count })
            val query = server.requests.single { it.path == "/api/v1/search" }.query
            assertTrue("q=boiler" in query && "limit=50" in query && "costs=true" in query)
            store.close()
        }

    @Test
    fun theKindFilterNarrowsTheGroupsAndFallsBackWhenItHasNoHits() =
        runTest {
            server.on("GET", "/api/v1/search", result(filter, boiler))
            val store = SearchStore(app)
            store.setQuery("x")
            store.await { it.groups.isNotEmpty() }
            store.setType("task")
            val state = store.await { it.type == "task" }
            assertEquals(listOf("task"), state.groups.map { it.type })
            assertEquals(1, state.shown)
            assertEquals(2, state.total)

            server.on("GET", "/api/v1/search", result(boiler))
            store.setQuery("xy")
            val after = store.await { it.query == "xy" && !it.loading && it.total == 1 }
            assertEquals("", after.type)
            assertTrue(after.filters.isEmpty())
            store.close()
        }

    @Test
    fun noHitsIsEmptyNotIdle() =
        runTest {
            server.on("GET", "/api/v1/search", result())
            val store = SearchStore(app)
            store.setQuery("nothing")
            val state = store.await { it.empty }
            assertTrue(!state.idle)
            store.close()
        }

    @Test
    fun clearingTheFieldGoesBackToIdleWithoutAsking() =
        runTest {
            server.on("GET", "/api/v1/search", result(boiler))
            val store = SearchStore(app)
            store.setQuery("boiler")
            store.await { it.groups.isNotEmpty() }
            store.setQuery("   ")
            val state = store.await { it.idle }
            assertTrue(state.groups.isEmpty())
            assertEquals(1, server.requestsTo("GET", "/api/v1/search").size)
            store.close()
        }

    @Test
    fun typingFastAsksOnlyForTheLastWord() =
        runTest {
            server.on("GET", "/api/v1/search", result(boiler))
            val store = SearchStore(app)
            store.setQuery("b")
            store.setQuery("bo")
            store.setQuery("boi")
            store.await { it.groups.isNotEmpty() }
            val asked = server.requestsTo("GET", "/api/v1/search")
            assertEquals(1, asked.size)
            assertTrue("q=boi" in asked.single().query)
            store.close()
        }

    @Test
    fun theQueryIsCutAtOneHundredCharacters() =
        runTest {
            server.on("GET", "/api/v1/search", result())
            val store = SearchStore(app)
            store.setQuery("a".repeat(150))
            store.await { it.empty }
            assertTrue("q=${"a".repeat(100)}&" in server.requests.single { it.path == "/api/v1/search" }.query + "&")
            store.close()
        }

    @Test
    fun hitsWithForeignAddressesAreDropped() =
        runTest {
            server.on(
                "GET",
                "/api/v1/search",
                result(boiler, hit("asset", "a2", "Evil", "//evil.example.org/x"), hit("asset", "a3", "Evil2", "https://evil.example.org")),
            )
            val store = SearchStore(app)
            store.setQuery("e")
            val state = store.await { it.groups.isNotEmpty() }
            assertEquals(1, state.total)
            store.close()
        }

    @Test
    fun hitsOfAnUnknownPlaceHaveNoLink() =
        runTest {
            server.on("GET", "/api/v1/search", result(hit("document", "paperless:5", "Invoice", "/somewhere/else")))
            val store = SearchStore(app)
            store.setQuery("inv")
            val state = store.await { it.groups.isNotEmpty() }
            assertNull(
                state.groups
                    .single()
                    .hits
                    .single()
                    .link,
            )
            assertEquals(
                "document:paperless:5",
                state.groups
                    .single()
                    .hits
                    .single()
                    .key,
            )
            store.close()
        }

    @Test
    fun aFailedSearchSetsTheErrorAndRetryRecovers() =
        runTest {
            server.onError("GET", "/api/v1/search", HttpStatusCode.InternalServerError, "internal_error")
            val store = SearchStore(app)
            store.setQuery("boiler")
            val failed = store.await { it.error != null }
            assertEquals(tr("m_error_server"), failed.error?.message)
            assertTrue(!failed.loading && !failed.empty)

            server.on("GET", "/api/v1/search", result(filter))
            store.retry()
            val state = store.await { it.groups.isNotEmpty() }
            assertNull(state.error)
            assertEquals(
                AppLink(LINK_TASK, "t1"),
                state.groups
                    .single()
                    .hits
                    .single()
                    .link,
            )
            store.close()
        }

    private val oven =
        assetJson(
            "oven",
            "Backofen",
            manufacturer = "Musterwerk",
        ).replace("\"serialNumber\":null", "\"serialNumber\":\"SN 12-345\"")

    @Test
    fun aScanPutsTheMatchingDeviceAboveTheHitsAndDoesNotRepeatIt() =
        runTest {
            server.on("GET", "/api/v1/assets", page(oven, assetJson("lamp", "Lampe")))
            server.on("GET", "/api/v1/search", result(hit("asset", "oven", "Backofen", "/assets/oven"), filter))
            val store = SearchStore(app)
            store.scanned("S/N: SN12345\n230 V", isCode = false)
            val state = store.await { it.groups.size == 2 && !it.loading }
            assertEquals("SN12345", state.query)
            assertEquals(1, state.scans)
            assertEquals(listOf(SEARCH_GROUP_SCAN, "task"), state.groups.map { it.type })
            assertEquals(tr("m_scan_group"), state.groups[0].title)
            val match = state.groups[0].hits.single()
            assertEquals(AppLink(LINK_ASSET, "oven"), match.link)
            assertEquals("Musterwerk", match.snippet)
            assertEquals(2, state.total)
            assertEquals(listOf(2, 1, 1), state.filters.map { it.count })
            store.setType("task")
            assertEquals(listOf("task"), store.await { it.type == "task" }.groups.map { it.type })

            store.setQuery("SN12345")
            assertEquals(1, server.requestsTo("GET", "/api/v1/search").size, "the field that follows the scan asks nothing again")
            store.setType("")
            store.setQuery("SN1234")
            val typed = store.await { it.query == "SN1234" && !it.loading }
            assertEquals(listOf("asset", "task"), typed.groups.map { it.type })
            store.close()
        }

    /** Runs at once in the thread that changed the state, so a collector sees every state and none is skipped. */
    private object Inline : CoroutineDispatcher() {
        override fun dispatch(
            context: CoroutineContext,
            block: Runnable,
        ) = block.run()
    }

    @Test
    fun noStateSaysDoneBeforeItsHitsAreThere() =
        runTest {
            server.on("GET", "/api/v1/assets", page(oven))
            server.on("GET", "/api/v1/search", result(filter))
            val store = SearchStore(app)
            val seen = MutableStateFlow(emptyList<SearchState>())
            val watcher = CoroutineScope(Inline)
            watcher.launch { store.state.collect { state -> seen.update { it + state } } }

            store.scanned("https://home.example.org/d/qroven", isCode = true)
            store.await { it.total == 2 && !it.loading }
            server.on("GET", "/api/v1/search", result(manual))
            store.setQuery("manual")
            store.await { it.query == "manual" && it.total == 1 && !it.loading }

            val states = seen.value.filter { !it.idle || it.query.isNotEmpty() }
            assertTrue(states.any { it.loading })
            states.filter { it.query == "Backofen" }.forEach {
                assertEquals(SEARCH_GROUP_SCAN, it.groups.firstOrNull()?.type, "$it")
                if (!it.loading) assertEquals(2, it.total, "$it")
            }
            states.filter { it.query == "manual" && !it.loading }.forEach { state ->
                assertEquals(listOf("page"), state.groups.map { it.type }, "$state")
            }
            watcher.cancel()
            store.close()
        }

    @Test
    fun aPrintedLabelSearchesForTheNameOfItsDevice() =
        runTest {
            server.on("GET", "/api/v1/assets", page(oven))
            server.on("GET", "/api/v1/search", result())
            val store = SearchStore(app)
            store.scanned("https://home.example.org/d/qroven", isCode = true)
            val state = store.await { it.scans == 1 && !it.loading }
            assertEquals("Backofen", state.query)
            assertEquals(
                "Backofen",
                state.groups
                    .single()
                    .hits
                    .single()
                    .title,
            )
            assertTrue(!state.empty)
            store.close()
        }

    @Test
    fun withoutTheServerAScanStillFindsTheDeviceOfTheCopy() =
        runTest {
            val owner = requireNotNull(app.offlineOwner())
            app.offline.save(InventoryKeys.ASSETS_ALL.name, InventoryKeys.ASSETS_ALL.serializer, listOf(decodeAsset(oven)), owner)
            server.offline = true
            val store = SearchStore(app)
            store.scanned("SN12345", isCode = true)
            val state = store.await { it.groups.isNotEmpty() && !it.loading }
            assertTrue(!state.needsConnection && state.error == null)
            assertEquals(1, state.total)

            store.setQuery("SN1")
            assertEquals(listOf("asset"), store.await { it.query == "SN1" && !it.loading }.groups.map { it.type })
            store.close()
        }

    @Test
    fun withoutTheServerAndWithoutACopyItNeedsAConnection() =
        runTest {
            server.offline = true
            val store = SearchStore(app)
            store.setQuery("boiler")
            val state = store.await { it.needsConnection }
            assertTrue(state.groups.isEmpty() && !state.empty && state.offlineText == null)
            store.close()
        }

    @Test
    fun aScanThatFitsNothingIsAnOrdinarySearch() =
        runTest {
            server.on("GET", "/api/v1/assets", page(oven))
            server.on("GET", "/api/v1/search", result())
            val store = SearchStore(app)
            store.scanned("2098765432109", isCode = true)
            val state = store.await { it.empty }
            assertEquals("2098765432109", state.query)
            assertTrue(state.groups.isEmpty())
            store.close()
        }
}
