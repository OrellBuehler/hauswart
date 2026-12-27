package ch.orellbuehler.hauswart.feature.sharing

import ch.orellbuehler.hauswart.FEATURE_IDEMPOTENCY
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.User
import ch.orellbuehler.hauswart.feature.defects.attachmentJson
import ch.orellbuehler.hauswart.feature.defects.defectJson
import ch.orellbuehler.hauswart.feature.defects.defects
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.fetchAllAssetsWithArchived
import ch.orellbuehler.hauswart.feature.inventory.page
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.offline.OfflineFiles
import ch.orellbuehler.hauswart.offline.STATUS_PENDING
import ch.orellbuehler.hauswart.platform.DeviceInfo
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.runTest
import kotlinx.io.files.Path
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ShareTest {
    private lateinit var server: TestApp
    private lateinit var shared: Path
    private val sheets = mutableListOf<HauswartApp>()

    @BeforeTest
    fun setUp() {
        server = TestApp()
        server.household(features = listOf(FEATURE_IDEMPOTENCY))
        server.signIn()
        shared = Path(server.modelDirectory, "share")
        server.app.outbox.handover = shared.toString()
        server.on("POST", RECEIPTS, """{"id":"t1"}""", HttpStatusCode.Created)
        server.on("POST", FILES, attachmentJson("f1", "asset", "a1"), HttpStatusCode.Created)
        server.on(
            "GET",
            "/api/v1/assets",
            page(
                assetJson("a2", "Washer", roomName = "Cellar", manufacturer = "Example"),
                assetJson("a1", "Oven", roomName = "Kitchen"),
                assetJson("a3", "Old lamp", archived = true),
            ),
        )
        server.on("GET", "/api/v1/defects", page(defectJson("d1", asset = true), defectJson("d2", status = "fixed")))
    }

    @AfterTest
    fun tearDown() {
        sheets.forEach { it.background.cancel() }
        server.close()
        I18n.locale = "de"
    }

    /** What the app left for the sheet, as the platform hands it over. */
    private suspend fun access(): String {
        server.app.household.get()
        return assertNotNull(ShareFeed(server.app).access())
    }

    private suspend fun loadedPlaces(): String {
        val reads = server.app.reads()
        reads.read(InventoryKeys.ASSETS_ALL) { fetchAllAssetsWithArchived(server.app) }
        reads.defects(server.app)
        return assertNotNull(ShareFeed(server.app).places())
    }

    private fun sheet(
        access: String?,
        places: String? = null,
        directory: String? = shared.toString(),
    ): ShareSheetStore {
        val app = shareApp(readShared(access), directory, DeviceInfo("Test phone", "ios", "de"), server.client)
        app?.let { sheets += it }
        return ShareSheetStore(app, readShared(places))
    }

    private fun file(
        name: String,
        bytes: ByteArray = byteArrayOf(1, 2, 3),
    ): String {
        val path = Path(server.modelDirectory, "incoming", name)
        assertTrue(OfflineFiles.write(path, bytes))
        return path.toString()
    }

    private fun ShareSheetStore.share(vararg names: String) {
        names.forEach { add(file(it), it, null) }
        allAdded()
    }

    private fun waitingInApp() = server.app.outbox.state.value.items

    @Test
    fun aFileGoesToTheReceiptsAsThePersonWhoIsSignedIn() =
        runTest {
            val store = sheet(access())
            assertTrue(store.value.signedIn)
            store.add(file("bill.pdf"), "bill.pdf", null)
            assertFalse(store.value.canSend, "the other app is still handing files over")
            store.allAdded()
            assertEquals(listOf("bill.pdf"), store.value.files.map { it.name })
            assertTrue(
                store.value.files
                    .single()
                    .pdf,
            )
            store.write(" Tyres ")
            store.send()
            val done = store.await { it.doneText != null }
            assertFalse(done.kept)
            assertFalse(done.canSend)
            val sent = server.requestsTo("POST", RECEIPTS).single()
            assertEquals("Bearer hw_test", sent.headers["authorization"])
            assertContains(sent.body, "bill.pdf")
            assertContains(sent.body, "Tyres")
            assertTrue(
                sheets
                    .single()
                    .outbox.state.value.items
                    .isEmpty(),
            )
        }

    @Test
    fun severalPhotosGoToADevice() =
        runTest {
            val store = sheet(access(), loadedPlaces())
            store.share("one.jpg", "two.jpg")
            store.choose(SHARE_TO_DEVICE)
            assertEquals(listOf("Oven", "Washer"), store.value.places.map { it.title })
            assertEquals(
                "Example · Cellar",
                store.value.places
                    .last()
                    .detail,
            )
            assertFalse(store.value.canSend, "no device is chosen yet")
            store.search("cell exam")
            assertEquals(listOf("a2"), store.value.places.map { it.id })
            store.pick("a2")
            store.search("")
            store.send()
            assertContains(assertNotNull(store.await { it.doneText != null }.doneText), "2")
            val sent = server.requestsTo("POST", FILES)
            assertEquals(2, sent.size)
            sent.forEach { assertContains(it.body, "a2") }
            assertEquals(2, sent.map { it.headers["idempotency-key"] }.toSet().size)
        }

    @Test
    fun onlyOpenDefectsAreOffered() =
        runTest {
            val store = sheet(access(), loadedPlaces())
            store.share("one.jpg")
            store.choose(SHARE_TO_DEFECT)
            assertEquals(listOf("d1"), store.value.places.map { it.id })
            assertEquals(
                "Oven",
                store.value.places
                    .single()
                    .detail,
            )
        }

    @Test
    fun theServerIsAskedForWhatTheAppDidNotLeave() =
        runTest {
            val store = sheet(access())
            store.share("one.jpg")
            store.choose(SHARE_TO_DEVICE)
            assertTrue(store.value.loadingPlaces)
            store.await { it.places.size == 2 && !it.loadingPlaces }
        }

    @Test
    fun withoutAnAnswerAndWithoutAListThePersonLearnsWhyThereIsNothingToChoose() =
        runTest {
            val access = access()
            server.offline = true
            val store = sheet(access)
            store.share("one.jpg")
            store.choose(SHARE_TO_DEVICE)
            store.await { it.error != null && !it.loadingPlaces }
        }

    @Test
    fun whatCannotBeSentIsKeptAndTheAppSendsItOnce() =
        runTest {
            val store = sheet(access())
            server.offline = true
            store.share("one.jpg", "two.jpg")
            store.write("Lunch")
            store.send()
            assertTrue(store.await { it.doneText != null }.kept)
            assertTrue(server.requestsTo("POST", RECEIPTS).isEmpty())

            server.offline = false
            assertEquals(0, server.app.outbox.sendAndCount())
            val sent = server.requestsTo("POST", RECEIPTS)
            assertEquals(2, sent.size)
            assertContains(sent.first().body, "one.jpg")
            sent.forEach { assertContains(it.body, "Lunch") }
            assertTrue(waitingInApp().isEmpty())
            assertTrue(OfflineFiles.list(shared).isEmpty())

            server.app.outbox.sendAndCount()
            assertEquals(2, server.requestsTo("POST", RECEIPTS).size)
        }

    @Test
    fun theAppRepeatsTheRequestOfTheSheetUnderItsKey() =
        runTest {
            val store = sheet(access(), loadedPlaces())
            store.share("one.jpg")
            store.choose(SHARE_TO_DEFECT)
            store.pick("d1")
            server.dropAnswers = true
            store.send()
            assertTrue(store.await { it.doneText != null }.kept)
            server.dropAnswers = false
            assertEquals(0, server.app.outbox.sendAndCount())
            val sent = server.requestsTo("POST", FILES)
            assertEquals(2, sent.size)
            assertNotNull(sent.first().headers["idempotency-key"])
            assertEquals(1, sent.map { it.headers["idempotency-key"] }.toSet().size)
        }

    @Test
    fun whatTheSheetWritesAgainAfterTheAppTookItIsNotSentAgain() =
        runTest {
            val store = sheet(access())
            server.offline = true
            store.share("one.jpg")
            store.send()
            store.await { it.doneText != null }
            val index = Path(OfflineFiles.list(shared).single(), "outbox", "outbox.json")
            val before = assertNotNull(OfflineFiles.bytes(index))
            server.offline = false
            server.app.outbox.sendAndCount()
            assertEquals(1, server.requestsTo("POST", RECEIPTS).size)

            OfflineFiles.write(index, before)
            assertEquals(0, server.app.outbox.sendAndCount())
            assertEquals(1, server.requestsTo("POST", RECEIPTS).size)
            assertTrue(waitingInApp().isEmpty())
            assertFalse(OfflineFiles.exists(index))
        }

    @Test
    fun twoSheetsDoNotGetInEachOthersWay() =
        runTest {
            val access = access()
            val first = sheet(access)
            val second = sheet(access)
            server.offline = true
            for ((store, name) in listOf(first to "one.jpg", second to "two.jpg")) {
                store.share(name)
                store.send()
                store.await { it.doneText != null }
            }
            assertEquals(2, OfflineFiles.list(shared).size)
            server.offline = false
            server.app.outbox.sendAndCount()
            assertEquals(2, server.requestsTo("POST", RECEIPTS).size)
            assertTrue(OfflineFiles.list(shared).isEmpty())
        }

    @Test
    fun aSheetThatSentEverythingLeavesNothingBehind() =
        runTest {
            val store = sheet(access())
            store.share("one.jpg")
            store.send()
            store.await { it.doneText != null }
            server.app.outbox.sendAndCount()
            assertEquals(1, server.requestsTo("POST", RECEIPTS).size)
            assertTrue(OfflineFiles.list(shared).isEmpty())
        }

    @Test
    fun whatBelongsToSomebodyElseIsDeletedUnread() =
        runTest {
            val store = sheet(access())
            server.offline = true
            store.share("one.jpg")
            store.send()
            store.await { it.doneText != null }
            server.offline = false
            server.app.session.signOut()
            server.signIn(user = User(id = "u2", username = "ben", displayName = "Ben", role = "member", locale = "de"))
            server.app.outbox.sendAndCount()
            assertTrue(server.requestsTo("POST", RECEIPTS).isEmpty())
            assertTrue(OfflineFiles.list(shared).isEmpty())
        }

    @Test
    fun aSignOutThatDiscardsAlsoClearsWhatTheSheetKept() =
        runTest {
            val store = sheet(access())
            server.offline = true
            store.share("one.jpg")
            store.send()
            store.await { it.doneText != null }
            server.app.outbox.clear()
            assertTrue(OfflineFiles.list(shared).isEmpty())
        }

    @Test
    fun whatDoesNotFitInTheAppStaysForALaterRun() =
        runTest {
            val store = sheet(access())
            server.offline = true
            store.share("one.jpg")
            store.send()
            store.await { it.doneText != null }
            server.offline = false
            server.app.outbox.blobCap = 1
            server.app.outbox.sendAndCount()
            assertTrue(server.requestsTo("POST", RECEIPTS).isEmpty())
            server.app.outbox.blobCap = 1000
            server.app.outbox.sendAndCount()
            assertEquals(1, server.requestsTo("POST", RECEIPTS).size)
        }

    @Test
    fun aRefusalIsShownAndTheFileCanGoSomewhereElse() =
        runTest {
            val store = sheet(access(), loadedPlaces())
            store.share("one.jpg")
            store.choose(SHARE_TO_DEVICE)
            store.pick("a1")
            server.onError("POST", FILES, HttpStatusCode.NotFound, "not_found")
            store.send()
            val refused = store.await { it.error != null }
            assertFalse(refused.sending)
            assertTrue(refused.canSend)
            assertTrue(
                sheets
                    .single()
                    .outbox.state.value.items
                    .isEmpty(),
                "a refused file is not sent again on its own",
            )
            server.on("POST", FILES, attachmentJson("f1"), HttpStatusCode.Created)
            store.pick("a2")
            assertNull(store.value.error)
            store.send()
            store.await { it.doneText != null }
            val keys = server.requestsTo("POST", FILES).map { it.headers["idempotency-key"] }
            assertNotEquals(keys.first(), keys.last())
        }

    @Test
    fun aFileTheServerWouldNotTakeIsNamedAndTheOthersAreSent() =
        runTest {
            val store = sheet(access())
            store.add(file("one.jpg"), "one.jpg", "image/jpeg")
            store.add(file("empty.pdf", ByteArray(0)), "empty.pdf", "application/pdf")
            store.add(file("table.xlsx"), "table.xlsx", "application/vnd.ms-excel")
            store.addUnreadable("gone.jpg")
            store.allAdded()
            assertEquals(listOf(false, true, true, true), store.value.files.map { it.problem != null })
            store.send()
            store.await { it.doneText != null }
            assertEquals(1, server.requestsTo("POST", RECEIPTS).size)
        }

    @Test
    fun aServerWithoutKeysTakesAFileOnceOrNotAtAll() =
        runTest {
            server.household(features = emptyList())
            server.app.household.refresh()
            val store = sheet(access(), loadedPlaces())
            store.share("one.jpg")
            store.choose(SHARE_TO_DEVICE)
            store.pick("a1")
            server.offline = true
            store.send()
            assertNull(store.await { it.error != null }.doneText)
            assertTrue(
                sheets
                    .single()
                    .outbox.state.value.items
                    .isEmpty(),
            )
            server.offline = false
            store.send()
            store.await { it.doneText != null }
            assertEquals(1, server.requestsTo("POST", FILES).size)
        }

    @Test
    fun aTokenTheServerRefusesKeepsTheFileUntilThePersonSignedInAgain() =
        runTest {
            val store = sheet(access())
            store.share("one.jpg")
            server.onError("POST", RECEIPTS, HttpStatusCode.Unauthorized, "unauthenticated")
            store.send()
            assertTrue(store.await { it.doneText != null }.kept)
            server.on("POST", RECEIPTS, """{"id":"t1"}""", HttpStatusCode.Created)
            assertEquals(0, server.app.outbox.sendAndCount())
            assertEquals(2, server.requestsTo("POST", RECEIPTS).size)
        }

    @Test
    fun withoutAFolderNothingIsKeptAndThePersonLearnsIt() =
        runTest {
            val store = sheet(access(), directory = null)
            store.share("one.jpg")
            server.offline = true
            store.send()
            assertNotNull(store.await { it.error != null })
            server.offline = false
            store.send()
            store.await { it.doneText != null }
            assertEquals(1, server.requestsTo("POST", RECEIPTS).size)
        }

    @Test
    fun nobodyIsSignedIn() =
        runTest {
            val feed = ShareFeed(server.app)
            val before = access()
            server.app.session.signOut()
            assertNull(feed.access())
            assertNull(feed.places())
            assertFalse(sheet(null).value.signedIn)
            assertFalse(sheet("{").value.signedIn)
            assertTrue(sheet(before).value.signedIn)
        }

    @Test
    fun theAccessFollowsTheSession() =
        runTest {
            val seen = mutableListOf<String?>()
            val subscription = ShareFeed(server.app).watchAccess { seen += it }
            server.awaitUntil { seen.isNotEmpty() }
            server.app.household.get()
            server.awaitUntil { FEATURE_IDEMPOTENCY in seen.last().orEmpty() }
            server.app.locale = "en"
            server.awaitUntil { readShared<ShareAccess>(seen.last())?.locale == "en" }
            server.app.session.signOut()
            server.awaitUntil { seen.last() == null }
            subscription.cancel()
        }

    @Test
    fun thePlacesOfSomebodyElseAreNotShown() =
        runTest {
            val access = access()
            val places = assertNotNull(readShared<SharePlaces>(loadedPlaces())).copy(owner = "https://home.example.org|u9")
            server.offline = true
            val store = sheet(access, ApiHttp.JSON.encodeToString(SharePlaces.serializer(), places))
            store.share("one.jpg")
            store.choose(SHARE_TO_DEVICE)
            assertTrue(store.value.places.isEmpty())
        }

    @Test
    fun theAppShowsWhatItTookOverWhileTheServerIsStillAway() =
        runTest {
            val store = sheet(access())
            server.offline = true
            store.share("one.jpg")
            store.send()
            store.await { it.doneText != null }
            assertEquals(1, server.app.outbox.sendAndCount())
            assertEquals(STATUS_PENDING, waitingInApp().single().status)
        }

    private companion object {
        const val RECEIPTS = "/api/v1/ai-tasks"
        const val FILES = "/api/v1/attachments"
    }
}
