package ch.orellbuehler.hauswart.offline

import ch.orellbuehler.hauswart.feature.costs.costBook
import ch.orellbuehler.hauswart.feature.costs.costEntry
import ch.orellbuehler.hauswart.feature.garage.GarageCarStore
import ch.orellbuehler.hauswart.feature.garage.GarageListStore
import ch.orellbuehler.hauswart.feature.inbox.dismissTarget
import ch.orellbuehler.hauswart.feature.inventory.AssetContactsStore
import ch.orellbuehler.hauswart.feature.inventory.AssetDetailStore
import ch.orellbuehler.hauswart.feature.inventory.AssetHintsStore
import ch.orellbuehler.hauswart.feature.inventory.AssetNotesStore
import ch.orellbuehler.hauswart.feature.inventory.AssetPartsStore
import ch.orellbuehler.hauswart.feature.inventory.AssetServiceLogStore
import ch.orellbuehler.hauswart.feature.inventory.InventoryStore
import ch.orellbuehler.hauswart.feature.inventory.RoomDetailStore
import ch.orellbuehler.hauswart.feature.inventory.RoomsStore
import ch.orellbuehler.hauswart.feature.inventory.WarrantiesStore
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.noteJson
import ch.orellbuehler.hauswart.feature.inventory.page
import ch.orellbuehler.hauswart.feature.inventory.partJson
import ch.orellbuehler.hauswart.feature.parts.PartDetailStore
import ch.orellbuehler.hauswart.feature.parts.PartsListStore
import ch.orellbuehler.hauswart.feature.vehicles.FuelLogStore
import ch.orellbuehler.hauswart.feature.vehicles.OdometerStore
import ch.orellbuehler.hauswart.feature.vehicles.TireSetDetailStore
import ch.orellbuehler.hauswart.feature.vehicles.TireSetsStore
import ch.orellbuehler.hauswart.feature.vehicles.VehicleStatsStore
import ch.orellbuehler.hauswart.feature.vehicles.bookJson
import ch.orellbuehler.hauswart.feature.vehicles.fuelLogJson
import ch.orellbuehler.hauswart.feature.vehicles.readingJson
import ch.orellbuehler.hauswart.feature.vehicles.statsJson
import ch.orellbuehler.hauswart.feature.vehicles.vehicleJson
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.TestTimeSource

/**
 * The inventory, garage, vehicle and parts screens open without a connection from what a pass of the replica kept, although nobody ever
 * opened them (the second app has the folder of the first and no connection at all), and the copy of a household of a size that
 * matters stays cheap to keep current.
 */
class ReplicaAreasTest {
    private val first = TestApp().also { it.signIn() }
    private val second = TestApp(offlineDirectory = first.offlineDirectory, settings = first.settings, secure = first.secure)

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @AfterTest
    fun tearDown() {
        second.close()
        first.close()
    }

    private suspend fun copyThenGoOffline(
        prepare: ReplicaWorld.() -> Unit = {},
        afterPublish: () -> Unit = {},
    ) {
        ReplicaWorld(first).apply(prepare).publish()
        afterPublish()
        first.app.replica.syncAndAwait()
        assertTrue(first.app.replica.state.value.firstCopyDone)
        second.offline = true
    }

    @Test
    fun theInventoryScreensOpenFromTheCopy() =
        runTest {
            copyThenGoOffline()
            val list = InventoryStore(second.app)
            val state = list.await { !it.loading }
            assertNull(state.error)
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            assertEquals(1, state.assetCount)
            val rooms = RoomsStore(second.app)
            val kitchen = rooms.await { !it.loading }
            assertTrue(kitchen.offlineText.orEmpty().isNotBlank())
            assertEquals(1, kitchen.rooms.size)
            val room = RoomDetailStore(second.app, "r1")
            assertTrue(
                room
                    .await { !it.loading }
                    .offlineText
                    .orEmpty()
                    .isNotBlank(),
            )
            val warranties = WarrantiesStore(second.app)
            assertTrue(
                warranties
                    .await { !it.loading }
                    .offlineText
                    .orEmpty()
                    .isNotBlank(),
            )
            list.close()
            rooms.close()
            room.close()
            warranties.close()
        }

    @Test
    fun anAssetOpensFromTheCopyWithAllItsSections() =
        runTest {
            copyThenGoOffline()
            val detail = AssetDetailStore(second.app, "a2")
            val state = detail.await { !it.loading }
            assertNull(state.error)
            assertNotNull(state.asset)
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            val notes = AssetNotesStore(second.app, "a2")
            val shown = notes.await { !it.loading }
            assertNull(shown.error)
            assertTrue(shown.offlineText.orEmpty().isNotBlank())
            assertEquals(1, shown.open.size)
            val hints = AssetHintsStore(second.app, "a2")
            assertEquals(1, hints.await { !it.loading }.items.size)
            val log = AssetServiceLogStore(second.app, "a2")
            assertTrue(
                log
                    .await { !it.loading }
                    .offlineText
                    .orEmpty()
                    .isNotBlank(),
            )
            val contacts = AssetContactsStore(second.app, "a2")
            assertTrue(
                contacts
                    .await { !it.loading }
                    .offlineText
                    .orEmpty()
                    .isNotBlank(),
            )
            val parts = AssetPartsStore(second.app, "a2")
            assertTrue(
                parts
                    .await { !it.loading }
                    .offlineText
                    .orEmpty()
                    .isNotBlank(),
            )
            listOf(detail, notes, hints, log, contacts, parts).forEach { it.close() }
        }

    @Test
    fun aSectionTheCopyDoesNotHoldShowsItsOwnErrorAndDoesNotTakeTheScreenDown() =
        runTest {
            // the hints of an archived asset are not copied (`GET /hints` leaves them out); the rest of its screen is
            copyThenGoOffline(afterPublish = {
                first.on("GET", "/api/v1/assets", page(assetJson("a1", "Car", kind = "vehicle"), assetJson("a3", "Old", archived = true)))
                first.on("GET", "/api/v1/assets/a3/notes", page())
                first.on("GET", "/api/v1/assets/a3/service-log", page())
                first.on("GET", "/api/v1/assets/a3/contacts", page())
                first.on("GET", "/api/v1/assets/a3/parts", page())
            })
            val detail = AssetDetailStore(second.app, "a3")
            val shown = detail.await { !it.loading }
            assertNull(shown.error)
            assertNotNull(shown.asset)
            val hints = AssetHintsStore(second.app, "a3")
            val state = hints.await { !it.loading }
            assertNotNull(state.error)
            assertTrue(state.items.isEmpty())
            val log = AssetServiceLogStore(second.app, "a3")
            assertNull(log.await { !it.loading }.error)
            listOf(detail, hints, log).forEach { it.close() }
        }

    @Test
    fun theGarageAndTheVehicleScreensOpenFromTheCopy() =
        runTest {
            copyThenGoOffline()
            val garage = GarageListStore(second.app)
            val cars = garage.await { !it.loading }
            assertNull(cars.error)
            assertTrue(cars.offlineText.orEmpty().isNotBlank())
            val car = GarageCarStore(second.app, "a1")
            val shown = car.await { !it.loading }
            assertNotNull(shown.car)
            assertTrue(shown.offlineText.orEmpty().isNotBlank())
            // the bills are the costs' copy, which is not made yet: that section is left out and does not make the car an error
            assertTrue(shown.bills.isEmpty())
            assertEquals(tr("m_offline_unavailable"), shown.billsUnavailable, "not an empty bill list: the bills are not on the device")
            val odometer = OdometerStore(second.app, "a1")
            val readings = odometer.await { !it.loading }
            assertNull(readings.error)
            assertTrue(readings.offlineText.orEmpty().isNotBlank())
            assertTrue(!readings.hasMore)
            val fuel = FuelLogStore(second.app, "a1")
            val logs = fuel.await { !it.loading }
            assertNull(logs.error)
            assertTrue(logs.offlineText.orEmpty().isNotBlank())
            val stats = VehicleStatsStore(second.app, "a1")
            assertTrue(
                stats
                    .await { !it.loading }
                    .offlineText
                    .orEmpty()
                    .isNotBlank(),
            )
            val tires = TireSetsStore(second.app, "a1")
            val sets = tires.await { !it.loading }
            assertTrue(sets.offlineText.orEmpty().isNotBlank())
            assertEquals(1, sets.rows.size)
            val set = TireSetDetailStore(second.app, "s1")
            assertTrue(
                set
                    .await { !it.loading }
                    .offlineText
                    .orEmpty()
                    .isNotBlank(),
            )
            listOf(garage, car, odometer, fuel, stats, tires, set).forEach { it.close() }
        }

    @Test
    fun theServiceLogOffersNoMoreOfflineAndAnOtherYearOfTheStatisticsFallsBackToAllTime() =
        runTest {
            copyThenGoOffline(afterPublish = {
                first.on(
                    "GET",
                    "/api/v1/assets/a2/service-log",
                    """{"items":[${ch.orellbuehler.hauswart.feature.inventory.serviceJson("s1", "Descaled")}],"nextCursor":"c2"}""",
                )
            })
            val log = AssetServiceLogStore(second.app, "a2")
            val shown = log.await { !it.loading }
            assertEquals(1, shown.items.size)
            assertTrue(!shown.hasMore, "the copy holds the first page only")
            val stats = VehicleStatsStore(second.app, "a1")
            stats.await { !it.loading }
            stats.selectYear(2019)
            val fell = stats.await { !it.yearLoading && it.year == 2019 }
            assertNull(fell.yearError)
            assertNotNull(fell.allTimeNote)
            listOf(log, stats).forEach { it.close() }
        }

    @Test
    fun theOpenNotesOfADeviceAreFetchedAgainWhenTheCountOnItsTasksMovedAndNothingElseDid() =
        runTest {
            val world = ReplicaWorld(first)
            world.publish()
            first.app.replica.syncAndAwait()
            first.app.replica.detailQuota = 0
            val before = first.requests.size
            world.openNotes["t2"] = 2
            world.move("tasks")
            first.app.replica.syncAndAwait()
            val asked = world.since(before)
            assertTrue("GET /api/v1/assets/a2/notes" in asked, asked.toString())
            assertTrue("GET /api/v1/assets/a1/notes" !in asked, asked.toString())
        }

    @Test
    fun thePartsOfADeviceOfflineAreTheCurrentOnesOfTheCopyOfAllParts() =
        runTest {
            copyThenGoOffline(afterPublish = {
                first.on(
                    "GET",
                    "/api/v1/assets/a2/parts",
                    """{"items":[{"assetId":"a2","partId":"p1","part":${partJson("p1", "Old name")}}],"nextCursor":null}""",
                )
            })
            val parts = AssetPartsStore(second.app, "a2")
            val shown = parts.await { !it.loading }
            assertNull(shown.error)
            assertEquals(1, shown.items.size)
            assertEquals("Filter", shown.items.single().name)
            parts.close()
        }

    @Test
    fun thePartsScreensOpenFromTheCopy() =
        runTest {
            copyThenGoOffline()
            val list = PartsListStore(second.app)
            val state = list.await { !it.loading && it.total > 0 }
            assertNull(state.error)
            assertTrue(state.offlineText.orEmpty().isNotBlank())
            assertEquals(1, state.rows.size)
            val detail = PartDetailStore(second.app, "p1")
            val part = detail.await { it.view != null }
            assertTrue(part.offlineText.orEmpty().isNotBlank())
            list.close()
            detail.close()
        }

    @Test
    fun aFuelEntryMadeOnAVehicleOpenedFromTheCopyWaitsAndIsSentOnceWhenTheConnectionIsBack() =
        runTest {
            copyThenGoOffline(afterPublish = { first.on("GET", "/api/v1/cost-books", page()) })
            val store = FuelLogStore(second.app, "a1")
            store.await { !it.loading }
            val form = store.blankForm().copy(odometer = "45600", quantity = "38", amount = "69.30", paidByUserId = "")
            store.save(null, form)
            val saved = store.await { it.done || it.formError != null || it.actionError != null || it.fieldErrors.isNotEmpty() }
            assertEquals(emptyMap(), saved.fieldErrors)
            assertNull(saved.formError)
            assertNull(saved.actionError)
            assertTrue(saved.done)
            assertEquals(1, second.app.outbox.pendingCount)
            assertEquals(tr("m_outbox_waiting"), store.await { it.waitingText != null }.waitingText)

            ReplicaWorld(second).publish()
            second.on("GET", "/api/v1/cost-books", page())
            second.on("POST", "/api/v1/assets/a1/fuel-logs", fuelLogJson("f9"), HttpStatusCode.Created)
            second.offline = false
            second.app.outbox.sendUntil { it.items.isEmpty() }
            val sent = second.requestsTo("POST", "/api/v1/assets/a1/fuel-logs").single()
            assertNotNull(sent.headers["idempotency-key"])
            assertEquals(form.date, sent.json["date"]?.jsonPrimitive?.content)
            assertNull(sent.json["splitMode"], "no book known on the device: the server picks the split")
            val live = store.await { !it.loading && it.offlineText == null && it.waitingText == null }
            assertNull(live.error)
            store.close()
        }

    @Test
    fun aFuelEntryOfflineUsesTheDefaultBookOfTheCopyAndItsSplit() =
        runTest {
            copyThenGoOffline(afterPublish = {
                first.on("GET", "/api/v1/cost-books", page(bookJson("b1", "Car", isDefault = true)))
            })
            val store = FuelLogStore(second.app, "a1")
            store.await { !it.loading }
            val form = store.blankForm().copy(odometer = "45600", quantity = "38", amount = "69.30", paidByUserId = "")
            assertEquals("b1", form.bookId)
            store.save(null, form)
            store.await { it.done }
            val queued =
                second.app.outbox.state.value.items
                    .single()
            assertEquals(
                "ownership",
                queued.body
                    ?.get("splitMode")
                    ?.jsonPrimitive
                    ?.content,
            )
            store.close()
        }

    /** A household of 100 tasks, 60 assets (3 of them vehicles) and 40 parts, behind the stubs of the world (they stay when a token moves). */
    private fun bigWorld(): ReplicaWorld {
        val world = ReplicaWorld(first)
        world.ids += (4..100).map { "t$it" }
        val vehicles = listOf("a1", "v2", "v3")
        val devices = (1..57).map { "d$it" }
        val parts = (1..40).map { "p$it" }
        world.extend = { server ->
            val assets =
                vehicles.map { assetJson(it, "Car $it", kind = "vehicle") } +
                    devices.map { assetJson(it, "Device $it") }
            server.on("GET", "/api/v1/assets", page(*assets.toTypedArray()))
            (vehicles + devices).forEach { id ->
                server.on("GET", "/api/v1/assets/$id/notes", page())
                server.on("GET", "/api/v1/assets/$id/service-log", page())
                server.on("GET", "/api/v1/assets/$id/contacts", page())
                server.on("GET", "/api/v1/assets/$id/parts", page())
            }
            vehicles.drop(1).forEach { id ->
                server.on("GET", "/api/v1/assets/$id/vehicle", vehicleJson())
                server.on("GET", "/api/v1/assets/$id/odometer", page(readingJson("o-$id", 100.0, "2026-11-01")))
                server.on("GET", "/api/v1/assets/$id/fuel-logs", page())
                server.on("GET", "/api/v1/assets/$id/tire-sets", page())
                server.on("GET", "/api/v1/assets/$id/vehicle/stats", statsJson())
                server.on("GET", "/api/v1/assets/$id/insurance-policies", page())
            }
            // three books of 600 entries in each of the two years the copy holds, 200 to a page
            val books = listOf("b1", "b2", "b3")
            val bookRows = books.map { costBook(it, "Book $it", isDefault = it == "b1", entryCount = 1200) }
            server.on("GET", "/api/v1/cost-books", page(*bookRows.toTypedArray()))
            books.forEach { book ->
                listOf(2026, 2025).forEach { year ->
                    (1..3).forEach { number ->
                        val items = (1..200).map { costEntry("$book-$year-$number-$it", bookId = book, date = "$year-06-15") }
                        val next = if (number < 3) "\"c${number + 1}\"" else "null"
                        val body = """{"items":[${items.joinToString(",")}],"nextCursor":$next}"""
                        val cursor = if (number == 1) "" else "cursor=c$number&"
                        server.onQuery("GET", "/api/v1/costs", "${cursor}limit=200&bookId=$book&year=$year", body)
                    }
                }
            }
            server.on("GET", "/api/v1/parts", page(*parts.map { partJson(it, "Part $it") }.toTypedArray()))
            parts.forEach { id ->
                server.on(
                    "GET",
                    "/api/v1/parts/$id",
                    partJson(id, "Part $id").dropLast(1) + ""","assets":[],"tasks":[],"recentMovements":[]}""",
                )
            }
        }
        world.publish()
        return world
    }

    @Test
    fun theCopyOfAHouseholdOfSixtyAssetsThreeVehiclesFortyPartsAndAHundredTasksStaysCheap() =
        runTest {
            val world = bigWorld()
            val replica = first.app.replica
            var clockMs = 1_000_000L
            val time = TestTimeSource()
            replica.clock = { clockMs }
            replica.useTimeSource(time)
            replica.sleep = {
                clockMs += it
                time += it.milliseconds
            }
            val start = first.requests.size
            replica.syncAndAwait()
            val firstPass = world.since(start)
            // 3 cost books of 600 entries in each of 2 years: the books (1), 18 list pages, 8 summaries, 8 balances and payment lists, 7 extras, the forecast, 2 for the inbox; the documents' connection is the 576th and counts with them below
            assertEquals(576, firstPass.size, "first pass")
            assertEquals(
                46,
                firstPass.count {
                    it.contains("cost") ||
                        it.contains("settlements") ||
                        it.contains("finance") ||
                        it.contains("integrations")
                },
            )

            var before = first.requests.size
            replica.syncAndAwait()
            assertEquals(listOf("GET /api/v1/sync/state"), world.since(before))

            // a new day: every date-dependent topic moves with the day
            world.today = "2026-11-22"
            world.move("tasks", "assets", "vehicles", "parts", "costs")
            before = first.requests.size
            replica.syncAndAwait()
            val newDay = world.since(before)
            assertEquals(88, newDay.size, "new day")
            assertEquals(
                19,
                newDay.count {
                    it.contains("cost") ||
                        it.contains("settlements") ||
                        it.contains("finance") ||
                        it.contains("integrations")
                },
                "the new day moves the costs token: the books, the extras, the forecast, the review list and the two ledgers of the rolling quota (their list pages and summaries), no more",
            )

            // one part's change moves the token of the parts: the lists again, the details of the rows that changed and the day's quota
            before = first.requests.size
            world.move("parts")
            replica.syncAndAwait()
            val partChange = world.since(before)
            assertEquals(8, partChange.size, "part change")

            before = first.requests.size
            world.move("assets")
            replica.sync(setOf("assets"))
            replica.idle()
            assertTrue(
                world.since(before).none { it.contains("/notes") },
                "a moved token alone refetches no details: " + world.since(before),
            )

            before = first.requests.size
            first.app.replica.invalidate("assets/d5")
            world.move("assets")
            replica.sync(setOf("assets"))
            replica.idle()
            val ownWrite = world.since(before)
            assertEquals(11, ownWrite.size, ownWrite.toString())

            before = first.requests.size
            first.app.changedAt("costs/b1", "costs")
            world.move("costs")
            replica.sync(setOf("costs"))
            replica.idle()
            val ownEntry = world.since(before)
            // the books' own ledger (two years of 3 pages and a summary, balances, payments), the union's two summaries, balances and payments,
            // and what every move of the costs token runs: the books, 7 extras, the forecast, 2 for the inbox, the dashboard
            assertEquals(27, ownEntry.size, ownEntry.toString())

            // a payment of one book whose token has not moved yet: that book's ledger and the union, nothing of the other books
            before = first.requests.size
            first.app.changedAt("costs/b1", "costs")
            replica.sync(setOf("costs"))
            replica.idle()
            val ownPayment = world.since(before)
            assertEquals(15, ownPayment.size, ownPayment.toString())
            assertTrue(ownPayment.none { it.contains("b2") || it.contains("b3") }, ownPayment.toString())

            // a dismissed suggestion changes nothing in the ledger: the sync state and the two requests of the inbox
            before = first.requests.size
            first.app.changedAt(dismissTarget("s1"), "costs")
            replica.sync(setOf("costs"))
            replica.idle()
            val dismissal = world.since(before)
            assertEquals(3, dismissal.size, dismissal.toString())
            assertTrue(dismissal.none { it.contains("/costs") || it.contains("settlements") }, dismissal.toString())
            assertTrue(ownWrite.contains("GET /api/v1/assets/d5/service-log"))
        }

    @Test
    fun aRowThatChangedFetchesItsSectionsAgainAndOnlyThose() =
        runTest {
            val world = ReplicaWorld(first)
            world.publish()
            first.app.replica.syncAndAwait()
            first.app.replica.detailQuota = 0
            val changed = assetJson("a2", "Oven").replace("\"commentCount\":0", "\"commentCount\":1")
            first.on("GET", "/api/v1/assets", page(assetJson("a1", "Car", kind = "vehicle"), changed))
            first.on("GET", "/api/v1/assets/a2/notes", page(noteJson("n1", "Crumbs"), noteJson("n2", "New")))
            world.move("assets")
            first.on("GET", "/api/v1/assets", page(assetJson("a1", "Car", kind = "vehicle"), changed))
            val before = first.requests.size
            first.app.replica.syncAndAwait()
            val made = world.since(before)
            assertTrue("GET /api/v1/assets/a2/notes" in made, made.toString())
            assertTrue("GET /api/v1/assets/a1/notes" !in made, made.toString())
        }
}
