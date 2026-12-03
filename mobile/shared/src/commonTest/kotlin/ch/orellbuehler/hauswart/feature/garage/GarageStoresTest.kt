package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.shortDate
import ch.orellbuehler.hauswart.feature.dashboard.TONE_DUE
import ch.orellbuehler.hauswart.feature.dashboard.TONE_MUTED
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.vehicles.page
import ch.orellbuehler.hauswart.feature.vehicles.statsJson
import ch.orellbuehler.hauswart.feature.vehicles.tireSetJson
import ch.orellbuehler.hauswart.feature.vehicles.vehicleJson
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class GarageStoresTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun short(date: String) = shortDate(date, Dates.today("Europe/Zurich"))

    // ---- the list ---------------------------------------------------------------------------

    @Test
    fun theListShowsEveryCarWithItsFiguresAndHidesArchivedOnes() =
        runTest {
            server.household()
            server.on(
                "GET",
                "/api/v1/assets",
                page(carJson("c1", "Testwagen"), carJson("c2", "Alter Kombi", archived = true, plate = null, odometer = null)),
            )
            server.on(
                "GET",
                "/api/v1/assets/c1/vehicle/stats",
                statsJson().replace("\"tireSet\":null", "\"tireSet\":${tireSetJson("s1", mounted = true)}"),
            )
            val store = GarageListStore(app)
            val state = store.await { !it.loading && it.cars.isNotEmpty() }
            assertEquals(listOf("Testwagen"), state.cars.map { it.name })
            val car = state.cars.single()
            assertEquals("ZH 123456", car.plate)
            assertEquals("45'200 km", car.odometer)
            assertEquals(tr("tire_season_winter"), car.tire)
            assertTrue(car.nextTask!!.startsWith("Service · "), car.nextTask)
            assertEquals(TONE_DUE, car.nextTaskTone)
            assertEquals(2, state.carCount)
            assertTrue(state.hasArchived)
            assertEquals(tr("garage_count", "count" to 1), state.countText)
            // no statistics are read for an archived car
            assertTrue(server.requestsTo("GET", "/api/v1/assets/c2/vehicle/stats").isEmpty())

            store.setShowArchived(true)
            val all = store.await { it.showArchived }
            assertEquals(listOf("Alter Kombi", "Testwagen"), all.cars.map { it.name })
            assertEquals(tr("garage_card_odometer_none"), all.cars.first().odometer)
            assertNull(all.cars.first().nextTask)
            store.close()
        }

    @Test
    fun theStatisticsOfOneCarFailingDoesNotFailTheList() =
        runTest {
            server.household()
            server.on("GET", "/api/v1/assets", page(carJson("c1", "Testwagen"), carJson("c3", "Zweitwagen")))
            server.on("GET", "/api/v1/assets/c1/vehicle/stats", statsJson())
            server.onError("GET", "/api/v1/assets/c3/vehicle/stats", HttpStatusCode.InternalServerError, "internal_error")
            val store = GarageListStore(app)
            val state = store.await { !it.loading && it.cars.size == 2 }
            assertNull(state.error)
            val broken = state.cars.single { it.id == "c3" }
            assertTrue(broken.statsFailed)
            assertNull(broken.nextTask)
            assertEquals("45'200 km", broken.odometer)
            assertTrue(!state.cars.single { it.id == "c1" }.statsFailed)
            store.close()
        }

    @Test
    fun aCarWithNothingDueSaysSo() =
        runTest {
            server.household()
            server.on("GET", "/api/v1/assets", page(carJson("c1", "Testwagen")))
            server.on(
                "GET",
                "/api/v1/assets/c1/vehicle/stats",
                statsJson().replace(Regex("(?s)\"nextTasks\":\\[.*\\]\\}"), "\"nextTasks\":[]}"),
            )
            val store = GarageListStore(app)
            val state = store.await { !it.loading && it.cars.isNotEmpty() }
            assertEquals(tr("garage_card_no_tasks"), state.cars.single().nextTask)
            assertEquals(TONE_MUTED, state.cars.single().nextTaskTone ?: TONE_MUTED)
            store.close()
        }

    @Test
    fun noCarIsAnEmptyGarageAndOnlyArchivedOnesAreSaid() =
        runTest {
            server.household()
            server.on("GET", "/api/v1/assets", page())
            val empty = GarageListStore(app)
            val none = empty.await { !it.loading }
            assertEquals(0, none.carCount)
            assertTrue(none.cars.isEmpty() && !none.onlyArchived)
            empty.close()

            server.on("GET", "/api/v1/assets", page(carJson("c2", "Alter Kombi", archived = true)))
            val archived = GarageListStore(app)
            val state = archived.await { !it.loading }
            assertTrue(state.onlyArchived)
            assertTrue(state.hasArchived)
            archived.close()
        }

    @Test
    fun aFailedListIsReportedAndCanBeRetried() =
        runTest {
            server.household()
            server.onError("GET", "/api/v1/assets", HttpStatusCode.InternalServerError, "internal_error")
            val store = GarageListStore(app)
            assertEquals(tr("m_error_server"), store.await { !it.loading }.error?.message)
            server.on("GET", "/api/v1/assets", page(carJson("c1", "Testwagen")))
            server.on("GET", "/api/v1/assets/c1/vehicle/stats", statsJson())
            store.refresh()
            assertEquals(1, store.await { it.cars.isNotEmpty() }.cars.size)
            store.close()
        }

    // ---- the car ----------------------------------------------------------------------------

    @Test
    fun theCarScreenWordsTheStatusOfEveryPartFromRealPayloads() =
        runTest {
            server.carServer(
                tasks = listOf(serviceTaskJson("due")),
                sets = listOf(mountedWinterSet()),
                fills = listOf(aFill()),
                policies = listOf(policyJson("p1", deadline = "2099-09-30"), policyJson("p2", deadline = null)),
                notes = listOf(anOpenNote()),
                accessories = listOf(assetJson("x1", "Dachbox", parentId = "c1", parentName = "Testwagen")),
                bills = listOf(aBill()),
            )
            val store = GarageCarStore(app, "c1")
            val state = store.await { !it.loading }
            assertNull(state.error)
            val car = assertNotNull(state.car)
            assertEquals("Testwagen", car.name)
            assertEquals("ZH 123456", car.plate)
            assertEquals("45'200 km", car.odometer)
            assertEquals(tr("vehicle_odometer_as_of", "date" to "01.10.2026"), car.odometerDate)

            assertEquals(listOf("overview", "tires", "service", "energy", "papers", "accessories"), state.parts.map { it.part })
            assertEquals(
                listOf(
                    "garage_part_overview",
                    "garage_part_tires",
                    "garage_part_service",
                    "garage_part_energy_tank",
                    "garage_part_papers",
                    "garage_part_accessories",
                ).map { tr(it) },
                state.parts.map { it.label },
            )
            val line = state.parts.associate { it.part to it.status }
            val title =
                ch.orellbuehler.hauswart.feature.vehicles
                    .templateTitle("service")
            assertEquals(tr("garage_status_task_due", "title" to title), line["overview"])
            assertEquals(TONE_DUE, state.parts.first { it.part == "overview" }.tone)
            assertEquals(tr("garage_status_tires_tread", "season" to tr("tire_season_winter"), "depth" to "6.5"), line["tires"])
            assertEquals("${tr("due_due")} · ${tr("garage_status_notes", "count" to 1)}", line["service"])
            assertEquals("Ø 7.5 l/100 km · ${tr("garage_status_energy_last_fuel", "date" to short("2026-10-01"))}", line["energy"])
            assertEquals(
                "${tr("garage_status_policies", "count" to 2)} · ${tr("garage_status_cancel_by", "date" to short("2099-09-30"))}",
                line["papers"],
            )
            assertEquals(tr("garage_accessories_count", "count" to 1), line["accessories"])

            assertEquals(listOf(title), state.tasks.map { it.title })
            val bill = state.bills.single()
            assertEquals("Service Beispiel-Garage", bill.title)
            assertEquals("12.11.2026 · ${tr("cost_category_maintenance")}", bill.meta)
            assertEquals("CHF 480.00", bill.amount)
            assertEquals(
                5L,
                server
                    .awaitRequest("GET", "/api/v1/costs")
                    .query
                    .substringAfter("limit=")
                    .substringBefore("&")
                    .toLong(),
            )
            assertTrue(server.requestsTo("GET", "/api/v1/costs").all { "assetId=c1" in it.query })
            store.close()
        }

    @Test
    fun anElectricCarHasABatteryAndNothingYetSaysSo() =
        runTest {
            server.carServer()
            server.on("GET", "/api/v1/assets/c1/vehicle", vehicleJson(fuelType = "electric"))
            val store = GarageCarStore(app, "c1")
            val state = store.await { !it.loading }
            val energy = state.parts.first { it.part == "energy" }
            assertEquals(tr("garage_part_energy_battery"), energy.label)
            assertEquals(tr("garage_status_energy_none_charge"), energy.status)
            assertEquals(tr("garage_status_tires_none"), state.parts.first { it.part == "tires" }.status)
            assertEquals(tr("garage_status_policies_none"), state.parts.first { it.part == "papers" }.status)
            assertEquals(tr("garage_status_accessories"), state.parts.first { it.part == "accessories" }.status)
            assertEquals(tr("garage_status_service_none"), state.parts.first { it.part == "service" }.status)
            assertEquals(tr("garage_status_nothing_due"), state.parts.first { it.part == "overview" }.status)
            assertTrue(state.bills.isEmpty())
            store.close()
        }

    @Test
    fun anAssetThatIsNoVehicleIsNotACar() =
        runTest {
            server.carServer(car = assetJson("c1", "Backofen"))
            val store = GarageCarStore(app, "c1")
            val state = store.await { !it.loading }
            assertEquals("not_found", state.error?.code)
            assertNull(state.car)
            assertTrue(state.notVehicle && state.parts.isEmpty())
            store.close()
        }

    @Test
    fun aMissingCarIsNotFound() =
        runTest {
            server.household()
            server.onError("GET", "/api/v1/assets/gone", HttpStatusCode.NotFound, "not_found")
            val store = GarageCarStore(app, "gone")
            val state = store.await { !it.loading }
            assertEquals("not_found", state.error?.code)
            assertEquals(tr("m_error_not_found"), state.error?.message)
            store.close()
        }

    @Test
    fun aFailingRequiredReadFailsTheScreenAndRetryLoadsIt() =
        runTest {
            server.carServer()
            server.onError("GET", "/api/v1/assets/c1/vehicle", HttpStatusCode.InternalServerError, "internal_error")
            val store = GarageCarStore(app, "c1")
            assertEquals(tr("m_error_server"), store.await { !it.loading }.error?.message)
            server.on("GET", "/api/v1/assets/c1/vehicle", vehicleJson())
            store.refresh()
            assertNotNull(store.await { it.car != null }.car)
            store.close()
        }

    @Test
    fun anOptionalReadFailingOnlyDegradesItsOwnPart() =
        runTest {
            server.carServer(sets = listOf(mountedWinterSet()), accessories = listOf(assetJson("x1", "Dachbox", parentId = "c1")))
            server.onError("GET", "/api/v1/assets/c1/insurance-policies", HttpStatusCode.InternalServerError, "internal_error")
            server.onError("GET", "/api/v1/assets/c1/vehicle/stats", HttpStatusCode.InternalServerError, "internal_error")
            server.onError("GET", "/api/v1/costs", HttpStatusCode.InternalServerError, "internal_error")
            server.onError("GET", "/api/v1/appointments", HttpStatusCode.InternalServerError, "internal_error")
            val store = GarageCarStore(app, "c1")
            val state = store.await { !it.loading }
            val car = assertNotNull(state.car)
            assertEquals("Testwagen", car.name)
            assertEquals("partial", state.error?.code)
            assertEquals(tr("m_garage_incomplete"), state.error?.message)
            val line = state.parts.associate { it.part to it.status }
            val unavailable = tr("m_garage_part_unavailable")
            assertEquals(unavailable, line["overview"])
            assertEquals(unavailable, line["energy"])
            assertEquals(unavailable, line["papers"])
            assertEquals(tr("garage_status_tires_tread", "season" to tr("tire_season_winter"), "depth" to "6.5"), line["tires"])
            assertEquals(tr("garage_accessories_count", "count" to 1), line["accessories"])
            assertTrue(state.bills.isEmpty())
            assertEquals(6, state.parts.size)

            server.on("GET", "/api/v1/assets/c1/insurance-policies", page())
            server.on("GET", "/api/v1/assets/c1/vehicle/stats", statsJson())
            server.on("GET", "/api/v1/costs", page())
            server.on("GET", "/api/v1/appointments", page())
            store.refresh()
            assertNull(store.await { it.error == null && !it.loading }.error)
            store.close()
        }

    @Test
    fun theTasksFailingLeavesTheCarWithNeutralLines() =
        runTest {
            server.carServer()
            server.onError("GET", "/api/v1/tasks", HttpStatusCode.InternalServerError, "internal_error")
            server.onError("GET", "/api/v1/assets/c1/notes", HttpStatusCode.InternalServerError, "internal_error")
            val store = GarageCarStore(app, "c1")
            val state = store.await { !it.loading }
            assertNotNull(state.car)
            val line = state.parts.associate { it.part to it.status }
            assertEquals(tr("m_garage_part_unavailable"), line["overview"])
            assertEquals(tr("m_garage_part_unavailable"), line["service"])
            assertTrue(state.tasks.isEmpty())
            store.close()
        }

    @Test
    fun aFailedReloadKeepsWhatIsShownAndSaysSo() =
        runTest {
            server.carServer(accessories = listOf(assetJson("x1", "Dachbox", parentId = "c1", parentName = "Testwagen")))
            val car = GarageCarStore(app, "c1")
            assertNotNull(car.await { it.car != null }.car)
            val accessories = AccessoriesStore(app, "c1")
            accessories.await { it.rows.isNotEmpty() }
            val policies = AssetPoliciesStore(app, "c1")
            policies.await { !it.loading }
            server.on("GET", "/api/v1/assets", page(carJson("c1", "Testwagen")))
            val list = GarageListStore(app)
            list.await { it.cars.isNotEmpty() }

            server.onError("GET", "/api/v1/assets/c1", HttpStatusCode.InternalServerError, "internal_error")
            server.onError("GET", "/api/v1/assets", HttpStatusCode.InternalServerError, "internal_error")
            server.onError("GET", "/api/v1/assets/c1/insurance-policies", HttpStatusCode.InternalServerError, "internal_error")
            car.refresh()
            accessories.refresh()
            policies.refresh()
            list.refresh()
            assertEquals("Testwagen", car.await { it.error != null && !it.loading }.car?.name)
            assertEquals(1, accessories.await { it.error != null && !it.loading }.rows.size)
            assertEquals(tr("m_error_server"), policies.await { it.error != null && !it.loading }.error?.message)
            assertEquals(1, list.await { it.error != null && !it.loading }.cars.size)
            car.close()
            accessories.close()
            policies.close()
            list.close()
        }

    @Test
    fun aSlowerEarlierLoadOfTheCarCannotOverwriteALaterOne() =
        runTest {
            server.carServer(car = carJson(name = "Alt"))
            server.latencyMillis = 500
            val store = GarageCarStore(app, "c1")
            server.awaitRequest("GET", "/api/v1/costs")
            server.carServer(car = carJson(name = "Neu"))
            server.latencyMillis = 0
            store.refresh()
            store.await { it.car?.name == "Neu" }
            withContext(Dispatchers.Default) { delay(1200) }
            assertEquals("Neu", store.value.car?.name)
            store.close()
        }

    @Test
    fun aSlowerEarlierLoadOfTheAccessoriesCannotOverwriteALaterOne() =
        runTest {
            accessoriesServer(assetJson("x1", "Dachbox", parentId = "c1", parentName = "Testwagen"))
            server.latencyMillis = 500
            val store = AccessoriesStore(app, "c1")
            server.awaitRequest("GET", "/api/v1/assets")
            accessoriesServer(
                assetJson("x1", "Dachbox", parentId = "c1", parentName = "Testwagen"),
                assetJson("x2", "Kindersitz", parentId = "c1", parentName = "Testwagen"),
            )
            server.latencyMillis = 0
            store.refresh()
            store.await { it.rows.size == 2 }
            withContext(Dispatchers.Default) { delay(1200) }
            assertEquals(2, store.value.rows.size)
            store.close()
        }

    @Test
    fun aSlowerEarlierLoadOfTheListAndOfThePoliciesCannotOverwriteALaterOne() =
        runTest {
            server.household()
            server.on("GET", "/api/v1/assets", page(carJson("c1", "Alt")))
            server.on("GET", "/api/v1/assets/c1/vehicle/stats", statsJson())
            server.on("GET", "/api/v1/assets/c1/insurance-policies", page(policyJson("p1")))
            server.latencyMillis = 500
            val list = GarageListStore(app)
            val policies = AssetPoliciesStore(app, "c1")
            server.awaitRequest("GET", "/api/v1/assets")
            server.awaitRequest("GET", "/api/v1/assets/c1/insurance-policies")
            server.on("GET", "/api/v1/assets", page(carJson("c1", "Neu")))
            server.on("GET", "/api/v1/assets/c1/insurance-policies", page(policyJson("p1"), policyJson("p2")))
            server.latencyMillis = 0
            list.refresh()
            policies.refresh()
            list.await { it.cars.singleOrNull()?.name == "Neu" }
            policies.await { it.rows.size == 2 }
            withContext(Dispatchers.Default) { delay(1500) }
            assertEquals(
                "Neu",
                list.value.cars
                    .single()
                    .name,
            )
            assertEquals(2, policies.value.rows.size)
            list.close()
            policies.close()
        }

    @Test
    fun anAssetThatStopsBeingAVehicleLeavesNoCarBehind() =
        runTest {
            server.carServer(
                tasks = listOf(serviceTaskJson("due")),
                bills = listOf(aBill()),
                accessories = listOf(assetJson("x1", "Dachbox", parentId = "c1")),
            )
            val store = GarageCarStore(app, "c1")
            assertTrue(store.await { it.car != null }.parts.isNotEmpty())
            server.on("GET", "/api/v1/assets/c1", assetJson("c1", "Backofen"))
            store.refresh()
            val state = store.await { it.car == null && !it.loading }
            assertTrue(state.notVehicle)
            assertTrue(state.parts.isEmpty() && state.tasks.isEmpty() && state.bills.isEmpty())
            store.close()
        }

    @Test
    fun aVehicleReadRefusedBecauseTheAssetIsNoVehicleCountsAsNoVehicle() =
        runTest {
            server.carServer(car = assetJson("c1", "Backofen"))
            server.onError("GET", "/api/v1/assets/c1/vehicle", HttpStatusCode.NotFound, "not_found")
            val store = GarageCarStore(app, "c1")
            val state = store.await { !it.loading }
            assertTrue(state.notVehicle)
            assertNull(state.car)
            store.close()
        }

    @Test
    fun archivingTheCarSendsArchivedAndClosesTheScreen() =
        runTest {
            server.carServer()
            val store = GarageCarStore(app, "c1")
            store.await { it.car != null }
            server.on("PATCH", "/api/v1/assets/c1", carJson(archived = true))
            store.toggleArchive()
            val state = store.await { it.left }
            assertEquals(
                true,
                server
                    .requestsTo("PATCH", "/api/v1/assets/c1")
                    .single()
                    .json["archived"]
                    ?.jsonPrimitive
                    ?.content
                    ?.toBoolean(),
            )
            assertEquals(tr("asset_archived_toast", "name" to "Testwagen"), state.notice?.message)
            store.close()
        }

    @Test
    fun deletingTheCarClosesTheScreenAndAFailureKeepsIt() =
        runTest {
            server.carServer()
            val store = GarageCarStore(app, "c1")
            store.await { it.car != null }
            server.onError("DELETE", "/api/v1/assets/c1", HttpStatusCode.InternalServerError, "internal_error")
            store.delete()
            val failed = store.await { it.actionError != null }
            assertTrue(!failed.left && !failed.busy)
            server.on("DELETE", "/api/v1/assets/c1", "", HttpStatusCode.NoContent)
            store.dismissActionError()
            store.delete()
            assertTrue(store.await { it.left }.left)
            store.close()
        }

    // ---- accessories ------------------------------------------------------------------------

    private fun accessoriesServer(vararg accessories: String) {
        server.household()
        server.on("GET", "/api/v1/assets/c1", carJson())
        server.on("GET", "/api/v1/assets", page(*accessories))
    }

    @Test
    fun theAccessoriesAreListedByNameWithTheArchivedOnesBehindASwitch() =
        runTest {
            accessoriesServer(
                assetJson(
                    "x2",
                    "Kindersitz",
                    parentId = "c1",
                    parentName = "Testwagen",
                    manufacturer = "Musterwerk",
                    purchaseDate = "2025-05-03",
                    warrantyUntil = "2099-01-01",
                ),
                assetJson("x1", "Dachbox", parentId = "c1", parentName = "Testwagen"),
                assetJson("x3", "Alter Träger", parentId = "c1", parentName = "Testwagen", archived = true),
                assetJson("x4", "Efeu", kind = "plant", parentId = "c1", parentName = "Testwagen"),
            )
            val store = AccessoriesStore(app, "c1")
            val state = store.await { !it.loading && it.rows.isNotEmpty() }
            assertEquals(listOf("Dachbox", "Efeu", "Kindersitz"), state.rows.map { it.name })
            assertEquals(4, state.total)
            assertTrue(state.hasArchived)
            assertEquals("Testwagen", state.carName)
            val seat = state.rows.single { it.id == "x2" }
            assertEquals("Musterwerk", seat.subtitle)
            assertEquals(tr("garage_accessory_purchased", "date" to "03.05.2025"), seat.purchased)
            assertEquals("valid", seat.warranty?.status)
            assertNull(state.rows.single { it.id == "x4" }.warranty)
            assertTrue(
                server.requestsTo("GET", "/api/v1/assets").all { "parentAssetId=c1" in it.query && "includeArchived=true" in it.query },
            )

            store.setShowArchived(true)
            assertEquals(listOf("Alter Träger", "Dachbox", "Efeu", "Kindersitz"), store.await { it.showArchived }.rows.map { it.name })
            assertTrue(
                store.value.rows
                    .first()
                    .archived,
            )
            store.close()
        }

    @Test
    fun noAccessoryAndOnlyArchivedOnesAreToldApart() =
        runTest {
            accessoriesServer()
            val empty = AccessoriesStore(app, "c1")
            val none = empty.await { !it.loading }
            assertEquals(0, none.total)
            assertTrue(!none.onlyArchived)
            empty.close()

            accessoriesServer(assetJson("x3", "Alter Träger", parentId = "c1", parentName = "Testwagen", archived = true))
            val archived = AccessoriesStore(app, "c1")
            val state = archived.await { !it.loading }
            assertTrue(state.onlyArchived)
            archived.close()
        }

    @Test
    fun aServerFromBeforeTheLinkSendsNoParentFieldsAndNobodyBelongsToACar() =
        runTest {
            val older = assetJson("x1", "Dachbox").replace(Regex("\"parentAsset(Id|Name)\":null,"), "")
            assertTrue("parentAsset" !in older)
            accessoriesServer(older)
            val store = AccessoriesStore(app, "c1")
            val state = store.await { !it.loading }
            assertTrue(state.rows.isEmpty())
            assertEquals(0, state.total)
            store.close()
        }

    @Test
    fun aServerThatIgnoresTheFilterStillShowsOnlyTheAccessoriesOfTheCar() =
        runTest {
            val older = assetJson("x1", "Dachbox").replace(Regex("\"parentAsset(Id|Name)\":null,"), "")
            server.carServer(
                accessories = listOf(assetJson("x2", "Kindersitz", parentId = "c1", parentName = "Testwagen")),
                unrelated = listOf(older, assetJson("y1", "Fahrradtraeger", parentId = "c9", parentName = "Zweitwagen")),
                olderServer = true,
            )
            val accessories = AccessoriesStore(app, "c1")
            assertEquals(listOf("Kindersitz"), accessories.await { !it.loading }.rows.map { it.name })
            assertEquals(1, accessories.value.total)
            val car = GarageCarStore(app, "c1")
            val state = car.await { !it.loading }
            assertEquals(tr("garage_accessories_count", "count" to 1), state.parts.first { it.part == "accessories" }.status)
            accessories.close()
            car.close()

            val noneAtAll = TestApp().also { it.signIn() }
            noneAtAll.carServer(unrelated = listOf(older), olderServer = true)
            val bare = GarageCarStore(noneAtAll.app, "c1")
            assertEquals(
                tr("garage_status_accessories"),
                bare
                    .await { !it.loading }
                    .parts
                    .first { it.part == "accessories" }
                    .status,
            )
            bare.close()
            noneAtAll.close()
        }

    @Test
    fun theAccessoriesOfAnAssetThatIsNoCarAreNotFound() =
        runTest {
            server.household()
            server.on("GET", "/api/v1/assets/c1", assetJson("c1", "Backofen"))
            server.on("GET", "/api/v1/assets", page())
            val store = AccessoriesStore(app, "c1")
            assertEquals("not_found", store.await { !it.loading }.error?.code)
            store.close()
        }

    @Test
    fun unlinkingSendsANullParentAndCanBeUndone() =
        runTest {
            accessoriesServer(assetJson("x1", "Dachbox", parentId = "c1", parentName = "Testwagen"))
            val store = AccessoriesStore(app, "c1")
            store.await { it.rows.isNotEmpty() }
            server.on("PATCH", "/api/v1/assets/x1", assetJson("x1", "Dachbox"))
            // the reload that follows the write finds the car without it
            server.on("GET", "/api/v1/assets", page())
            store.unlink("x1")
            val done = store.await { it.notice != null && it.busyId == null }
            assertEquals(tr("garage_accessory_unlinked_toast", "name" to "Dachbox", "vehicle" to "Testwagen"), done.notice?.message)
            assertTrue(done.notice!!.undo)
            assertEquals(JsonNull, server.requestsTo("PATCH", "/api/v1/assets/x1").single().json["parentAssetId"])

            server.on("GET", "/api/v1/assets", page(assetJson("x1", "Dachbox", parentId = "c1", parentName = "Testwagen")))
            server.on("PATCH", "/api/v1/assets/x1", assetJson("x1", "Dachbox", parentId = "c1", parentName = "Testwagen"))
            store.undo()
            store.await { it.notice?.message == tr("toast_undone") }
            val relink = server.requestsTo("PATCH", "/api/v1/assets/x1").last().json
            assertEquals("c1", relink["parentAssetId"]?.jsonPrimitive?.content)
            store.close()
        }

    @Test
    fun aFailedUnlinkIsReportedAndKeepsTheRow() =
        runTest {
            accessoriesServer(assetJson("x1", "Dachbox", parentId = "c1", parentName = "Testwagen"))
            val store = AccessoriesStore(app, "c1")
            store.await { it.rows.isNotEmpty() }
            server.onError("PATCH", "/api/v1/assets/x1", HttpStatusCode.InternalServerError, "internal_error")
            store.unlink("x1")
            val state = store.await { it.actionError != null }
            assertEquals(tr("m_error_server"), state.actionError?.message)
            assertNull(state.busyId)
            assertEquals(1, state.rows.size)
            store.close()
        }

    @Test
    fun theLinkerOffersWhatCanBeLinkedAndMovesAnAssetOfAnotherCar() =
        runTest {
            accessoriesServer()
            val store = AccessoriesStore(app, "c1")
            store.await { !it.loading }
            server.on(
                "GET",
                "/api/v1/assets",
                page(
                    assetJson("x1", "Dachbox", parentId = "c1", parentName = "Testwagen"),
                    assetJson("x2", "Kindersitz", parentId = "c9", parentName = "Zweitwagen", manufacturer = "Musterwerk"),
                    assetJson("x3", "Alter Träger", archived = true),
                    assetJson("x4", "Anhänger", kind = "vehicle"),
                    assetJson("x5", "Backofen"),
                    assetJson("x6", "Efeu", kind = "plant"),
                ),
            )
            store.openLinker()
            val open = store.await { !it.candidatesLoading && it.candidates.isNotEmpty() }
            assertEquals(listOf("Backofen", "Efeu", "Kindersitz"), open.candidates.map { it.name })
            val seat = open.candidates.single { it.id == "x2" }
            assertEquals("Musterwerk · ${tr("garage_accessory_belongs_to", "name" to "Zweitwagen")}", seat.detail)
            assertEquals(
                tr("garage_accessory_move_hint", "name" to "Kindersitz", "from" to "Zweitwagen", "to" to "Testwagen"),
                seat.moveHint,
            )
            assertNull(open.candidates.single { it.id == "x5" }.moveHint)
            assertEquals(tr("asset_kind_plant"), open.candidates.single { it.id == "x6" }.detail)

            server.on("PATCH", "/api/v1/assets/x2", assetJson("x2", "Kindersitz", parentId = "c1", parentName = "Testwagen"))
            store.link("x2")
            val linked = store.await { it.linkedId != null }
            assertEquals("x2", linked.linkedId)
            assertEquals(
                "c1",
                server
                    .requestsTo("PATCH", "/api/v1/assets/x2")
                    .single()
                    .json["parentAssetId"]
                    ?.jsonPrimitive
                    ?.content,
            )
            assertEquals(tr("garage_accessory_linked_toast", "name" to "Kindersitz", "vehicle" to "Testwagen"), linked.notice?.message)
            store.close()
        }

    @Test
    fun aLinkThatAnOlderServerIgnoredIsNotReportedAsDone() =
        runTest {
            accessoriesServer()
            val store = AccessoriesStore(app, "c1")
            store.await { !it.loading }
            server.on("GET", "/api/v1/assets", page(assetJson("x5", "Backofen")))
            store.openLinker()
            store.await { it.candidates.isNotEmpty() }
            // the server saved nothing of the link: the answer carries no parent
            server.on("PATCH", "/api/v1/assets/x5", assetJson("x5", "Backofen"))
            store.link("x5")
            val state = store.await { it.linkError != null }
            assertEquals(tr("m_garage_accessories_unsupported"), state.linkError?.message)
            assertNull(state.linkedId)
            assertNull(state.notice)
            assertTrue(!state.linking)
            store.close()
        }

    @Test
    fun aRefusedLinkShowsOneFixedSentence() =
        runTest {
            accessoriesServer()
            val store = AccessoriesStore(app, "c1")
            store.await { !it.loading }
            server.on("GET", "/api/v1/assets", page(assetJson("x5", "Backofen")))
            store.openLinker()
            store.await { it.candidates.isNotEmpty() }
            server.onError(
                "PATCH",
                "/api/v1/assets/x5",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"body":{"formErrors":[],"fieldErrors":{"parentAssetId":["The parent must be a vehicle"]}}}""",
            )
            store.link("x5")
            val state = store.await { it.linkError != null }
            assertEquals(tr("asset_error_parent"), state.linkError?.message)
            assertTrue(!state.linking)
            assertNull(state.linkedId)
            store.close()
        }

    @Test
    fun theLinkerReportsAFailedRead() =
        runTest {
            accessoriesServer()
            val store = AccessoriesStore(app, "c1")
            store.await { !it.loading }
            server.onError("GET", "/api/v1/assets", HttpStatusCode.InternalServerError, "internal_error")
            store.openLinker()
            val state = store.await { it.candidatesError != null }
            assertTrue(!state.candidatesLoading)
            store.close()
        }

    // ---- insurance of the car ---------------------------------------------------------------

    @Test
    fun thePoliciesOfACarAreListedWithTheirDeadline() =
        runTest {
            server.on(
                "GET",
                "/api/v1/assets/c1/insurance-policies",
                page(policyJson("p1", deadline = "2099-09-30"), policyJson("p2", deadline = null)),
            )
            val store = AssetPoliciesStore(app, "c1")
            val state = store.await { !it.loading }
            assertEquals(listOf("p1", "p2"), state.rows.map { it.id })
            val first = state.rows.first()
            assertEquals("Example Insurance · ${tr("insurance_type_motor_full_casco")}", first.subtitle)
            assertEquals(tr("garage_status_cancel_by", "date" to "30.09.2099"), first.deadline)
            assertEquals("CHF 70.00 ${tr("insurance_per_monthly")}", first.premium)
            assertNull(state.rows.last().deadline)
            store.close()
        }

    @Test
    fun noPolicyAndAFailureAreToldApart() =
        runTest {
            server.on("GET", "/api/v1/assets/c1/insurance-policies", page())
            val none = AssetPoliciesStore(app, "c1")
            val state = none.await { !it.loading }
            assertTrue(state.rows.isEmpty() && state.error == null)
            none.close()

            server.onError("GET", "/api/v1/assets/c1/insurance-policies", HttpStatusCode.NotFound, "not_found")
            val missing = AssetPoliciesStore(app, "c1")
            assertEquals("not_found", missing.await { !it.loading }.error?.code)
            missing.close()
        }

    // ---- the words --------------------------------------------------------------------------

    @Test
    fun partLabelsFollowTheFuelType() {
        assertEquals(tr("garage_part_energy_battery"), garagePartLabel("energy", "electric"))
        assertEquals(tr("garage_part_energy_tank"), garagePartLabel("energy", "plugin_hybrid"))
        assertEquals(tr("garage_part_energy_tank"), garagePartLabel("energy", null))
        assertEquals(tr("garage_part_overview"), garagePartLabel("something-new", null))
    }

    @Test
    fun theKindRefusalIsWordedInTheLanguageOfTheApp() {
        val message = "Remove the vehicle's saved details, tire sets and accessories before changing its kind"
        assertEquals(
            tr(
                "asset_error_kind_held",
                "what" to
                    "${tr(
                        "asset_kind_held_details",
                    )}, ${tr("asset_kind_held_tire_sets")} ${tr("m_list_and")} ${tr("asset_kind_held_accessories")}",
            ),
            vehicleKindError(message),
        )
        assertEquals(
            tr("asset_error_kind_held", "what" to tr("m_asset_kind_held_model")),
            vehicleKindError("Remove the vehicle's 3D model before changing its kind"),
        )
        assertEquals(tr("asset_error_kind_generic"), vehicleKindError("Something else"))
        assertEquals(tr("asset_error_kind_generic"), vehicleKindError("Remove the vehicle's flux capacitor before changing its kind"))
        I18n.locale = "en"
        assertEquals(
            "Remove the vehicle's linked accessories before changing its kind.",
            vehicleKindError("Remove the vehicle's accessories before changing its kind"),
        )
    }
}
