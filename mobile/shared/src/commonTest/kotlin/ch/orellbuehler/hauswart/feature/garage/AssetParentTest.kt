package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.feature.inventory.AssetEditStore
import ch.orellbuehler.hauswart.feature.inventory.AssetView
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.inventory.assetRow
import ch.orellbuehler.hauswart.feature.inventory.assetView
import ch.orellbuehler.hauswart.feature.inventory.decodeAsset
import ch.orellbuehler.hauswart.feature.inventory.roomJson
import ch.orellbuehler.hauswart.feature.vehicles.page
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The asset form's "belongs to vehicle" choice and what the asset screens and rows say of the link. */
class AssetParentTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @BeforeTest
    fun german() {
        I18n.locale = "de"
        server.household()
        server.on("GET", "/api/v1/rooms", page(roomJson("r1", "Bad")))
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun cars(vararg cars: String) = server.on("GET", "/api/v1/assets", page(*cars))

    @Test
    fun aNewAssetWithoutACarLeavesTheFieldOut() =
        runTest {
            cars(carJson("c1", "Testwagen"))
            server.on("POST", "/api/v1/assets", assetJson("n1", "Backofen"), HttpStatusCode.Created)
            val store = AssetEditStore(app, null)
            val state = store.await { it.initial != null }
            assertTrue(state.canChooseParent)
            assertEquals(listOf("", "c1"), state.parentOptions.map { it.value })
            assertEquals(tr("asset_parent_none"), state.parentOptions.first().label)
            val form = assertNotNull(state.initial)
            assertEquals("", form.parentAssetId)
            store.save(form.copy(name = "Backofen"))
            store.await { it.savedId != null }
            assertTrue("parentAssetId" !in server.requestsTo("POST", "/api/v1/assets").single().json)
            assertTrue(!store.value.returnToVehicle)
            store.close()
        }

    @Test
    fun aNewAccessoryStartsWithItsCarAndGoesBackToIt() =
        runTest {
            cars(carJson("c1", "Testwagen"), carJson("c2", "Zweitwagen"))
            server.on(
                "POST",
                "/api/v1/assets",
                assetJson("n1", "Dachbox", parentId = "c1", parentName = "Testwagen"),
                HttpStatusCode.Created,
            )
            val store = AssetEditStore(app, null, kind = "device", roomId = null, parentId = "c1")
            val state = store.await { it.initial != null }
            val form = assertNotNull(state.initial)
            assertEquals("c1", form.parentAssetId)
            assertEquals("Testwagen", state.parentName)
            store.save(form.copy(name = "Dachbox"))
            val saved = store.await { it.savedId != null }
            assertEquals(
                "c1",
                server
                    .requestsTo("POST", "/api/v1/assets")
                    .single()
                    .json["parentAssetId"]
                    ?.jsonPrimitive
                    ?.content,
            )
            assertTrue(saved.returnToVehicle)
            store.close()
        }

    @Test
    fun anAccessoryThatIsMovedToAnotherCarOrToNoneOpensItsOwnPage() =
        runTest {
            cars(carJson("c1", "Testwagen"), carJson("c2", "Zweitwagen"))
            server.on(
                "POST",
                "/api/v1/assets",
                assetJson("n1", "Dachbox", parentId = "c2", parentName = "Zweitwagen"),
                HttpStatusCode.Created,
            )
            val store = AssetEditStore(app, null, parentId = "c1")
            val form = assertNotNull(store.await { it.initial != null }.initial)
            store.save(form.copy(name = "Dachbox", parentAssetId = "c2"))
            assertTrue(!store.await { it.savedId != null }.returnToVehicle)
            store.close()

            server.on("POST", "/api/v1/assets", assetJson("n2", "Kindersitz"), HttpStatusCode.Created)
            val none = AssetEditStore(app, null, parentId = "c1")
            none.save(assertNotNull(none.await { it.initial != null }.initial).copy(name = "Kindersitz", parentAssetId = ""))
            none.await { it.savedId == "n2" }
            assertTrue("parentAssetId" !in server.requestsTo("POST", "/api/v1/assets").last().json)
            assertTrue(!none.value.returnToVehicle)
            none.close()
        }

    @Test
    fun aVehicleHasNoCarEvenWhenTheFormStillHoldsOne() =
        runTest {
            cars(carJson("c1", "Testwagen"))
            server.on("POST", "/api/v1/assets", carJson("c9", "Anhänger"), HttpStatusCode.Created)
            val store = AssetEditStore(app, null, kind = "vehicle", parentId = "c1")
            val form = assertNotNull(store.await { it.initial != null }.initial)
            store.save(form.copy(name = "Anhänger", parentAssetId = "c1"))
            store.await { it.savedId != null }
            assertTrue("parentAssetId" !in server.requestsTo("POST", "/api/v1/assets").single().json)
            store.close()
        }

    private val kindRefusal = "Remove the vehicle's saved details, 3D model and accessories before changing its kind"

    private fun linkedAsset(kind: String = "device") = assetJson("a1", "Dachbox", kind = kind, parentId = "c1", parentName = "Testwagen")

    @Test
    fun editingWithoutChangingTheCarSendsNothingAboutIt() =
        runTest {
            cars(carJson("c1", "Testwagen"))
            server.on("GET", "/api/v1/assets/a1", linkedAsset())
            server.on("PATCH", "/api/v1/assets/a1", linkedAsset())
            val store = AssetEditStore(app, "a1")
            val state = store.await { it.initial != null }
            assertEquals("c1", state.initial?.parentAssetId)
            assertEquals("Testwagen", state.parentName)
            store.save(assertNotNull(state.initial).copy(name = "Dachbox gross"))
            store.await { it.savedId != null }
            assertTrue("parentAssetId" !in server.requestsTo("PATCH", "/api/v1/assets/a1").single().json)
            store.close()
        }

    @Test
    fun editingTheCarSendsTheNewOneOrNullForNone() =
        runTest {
            cars(carJson("c1", "Testwagen"), carJson("c2", "Zweitwagen"))
            server.on("GET", "/api/v1/assets/a1", linkedAsset())
            server.on("PATCH", "/api/v1/assets/a1", assetJson("a1", "Dachbox", parentId = "c2", parentName = "Zweitwagen"))
            val store = AssetEditStore(app, "a1")
            val form = assertNotNull(store.await { it.initial != null }.initial)
            store.save(form.copy(parentAssetId = "c2"))
            store.await { it.savedId != null }
            assertEquals(
                "c2",
                server
                    .requestsTo("PATCH", "/api/v1/assets/a1")
                    .single()
                    .json["parentAssetId"]
                    ?.jsonPrimitive
                    ?.content,
            )
            store.close()

            val unlink = AssetEditStore(app, "a1")
            unlink.save(assertNotNull(unlink.await { it.initial != null }.initial).copy(parentAssetId = ""))
            unlink.await { it.savedId != null }
            assertEquals(JsonNull, server.requestsTo("PATCH", "/api/v1/assets/a1").last().json["parentAssetId"])
            unlink.close()
        }

    @Test
    fun turningALinkedAssetIntoAVehicleClearsTheLinkInTheSameRequest() =
        runTest {
            cars(carJson("c1", "Testwagen"))
            server.on("GET", "/api/v1/assets/a1", linkedAsset())
            server.on("PATCH", "/api/v1/assets/a1", carJson("a1", "Dachbox"))
            val store = AssetEditStore(app, "a1")
            val form = assertNotNull(store.await { it.initial != null }.initial)
            store.save(form.copy(kind = "vehicle"))
            store.await { it.savedId != null }
            val body = server.requestsTo("PATCH", "/api/v1/assets/a1").single().json
            assertEquals("vehicle", body["kind"]?.jsonPrimitive?.content)
            assertEquals(JsonNull, body["parentAssetId"])
            store.close()
        }

    @Test
    fun turningAnUnlinkedAssetIntoAVehicleSendsNoLinkAtAll() =
        runTest {
            cars()
            server.on("GET", "/api/v1/assets/a1", assetJson("a1", "Anhänger"))
            server.on("PATCH", "/api/v1/assets/a1", carJson("a1", "Anhänger"))
            val store = AssetEditStore(app, "a1")
            val state = store.await { it.initial != null }
            assertTrue(!state.canChooseParent)
            store.save(assertNotNull(state.initial).copy(kind = "vehicle"))
            store.await { it.savedId != null }
            assertTrue("parentAssetId" !in server.requestsTo("PATCH", "/api/v1/assets/a1").single().json)
            store.close()
        }

    @Test
    fun anArchivedCarOfTheAssetStaysAChoiceAndIsMarked() =
        runTest {
            cars(carJson("c1", "Testwagen", archived = true), carJson("c2", "Zweitwagen", archived = true))
            server.on("GET", "/api/v1/assets/a1", linkedAsset())
            val store = AssetEditStore(app, "a1")
            val state = store.await { it.initial != null }
            assertEquals(listOf("", "c1"), state.parentOptions.map { it.value })
            assertEquals(tr("asset_parent_archived_option", "name" to "Testwagen"), state.parentOptions.last().label)
            store.close()
        }

    @Test
    fun aNewAccessoryOfAnArchivedCarStillStartsWithItAndIsLinkedOnSave() =
        runTest {
            cars(carJson("c1", "Testwagen", archived = true), carJson("c2", "Zweitwagen"))
            server.on(
                "POST",
                "/api/v1/assets",
                assetJson("n1", "Dachbox", parentId = "c1", parentName = "Testwagen"),
                HttpStatusCode.Created,
            )
            val store = AssetEditStore(app, null, parentId = "c1")
            val state = store.await { it.initial != null }
            val form = assertNotNull(state.initial)
            assertEquals("c1", form.parentAssetId)
            assertEquals(listOf("", "c1", "c2"), state.parentOptions.map { it.value })
            assertEquals(
                tr("asset_parent_archived_option", "name" to "Testwagen"),
                state.parentOptions.single { it.value == "c1" }.label,
            )
            store.save(form.copy(name = "Dachbox"))
            val saved = store.await { it.savedId != null }
            assertEquals(
                "c1",
                server
                    .requestsTo("POST", "/api/v1/assets")
                    .single()
                    .json["parentAssetId"]
                    ?.jsonPrimitive
                    ?.content,
            )
            assertTrue(saved.returnToVehicle)
            store.close()
        }

    @Test
    fun aNewAccessoryStartsWithItsCarWhenTheListOfCarsFailed() =
        runTest {
            server.onError("GET", "/api/v1/assets", HttpStatusCode.InternalServerError, "internal_error")
            server.on("GET", "/api/v1/assets/c1", carJson("c1", "Testwagen"))
            server.on(
                "POST",
                "/api/v1/assets",
                assetJson("n1", "Dachbox", parentId = "c1", parentName = "Testwagen"),
                HttpStatusCode.Created,
            )
            val store = AssetEditStore(app, null, parentId = "c1")
            val state = store.await { it.initial != null }
            assertEquals("c1", state.initial?.parentAssetId)
            assertEquals(listOf("", "c1"), state.parentOptions.map { it.value })
            assertEquals("Testwagen", state.parentOptions.last().label)
            assertTrue(state.canChooseParent)
            store.save(assertNotNull(state.initial).copy(name = "Dachbox"))
            assertTrue(store.await { it.savedId != null }.returnToVehicle)
            assertEquals(
                "c1",
                server
                    .requestsTo("POST", "/api/v1/assets")
                    .single()
                    .json["parentAssetId"]
                    ?.jsonPrimitive
                    ?.content,
            )
            store.close()
        }

    @Test
    fun anArchivedCarFetchedByItselfIsMarkedAndAnUnknownOneGetsANeutralName() =
        runTest {
            server.onError("GET", "/api/v1/assets", HttpStatusCode.InternalServerError, "internal_error")
            server.on("GET", "/api/v1/assets/c1", carJson("c1", "Testwagen", archived = true))
            val archived = AssetEditStore(app, null, parentId = "c1")
            assertEquals(
                tr("asset_parent_archived_option", "name" to "Testwagen"),
                archived
                    .await { it.initial != null }
                    .parentOptions
                    .last()
                    .label,
            )
            archived.close()

            server.onError("GET", "/api/v1/assets/c1", HttpStatusCode.InternalServerError, "internal_error")
            val unknown = AssetEditStore(app, null, parentId = "c1")
            val state = unknown.await { it.initial != null }
            assertEquals("c1", state.initial?.parentAssetId)
            assertEquals(tr("asset_kind_vehicle"), state.parentOptions.last().label)
            unknown.close()
        }

    @Test
    fun aNewAccessorySavedOnAnOlderServerIsReportedAsNotLinked() =
        runTest {
            cars(carJson("c1", "Testwagen"))
            server.on("POST", "/api/v1/assets", assetJson("n1", "Dachbox"), HttpStatusCode.Created)
            val store = AssetEditStore(app, null, parentId = "c1")
            store.save(assertNotNull(store.await { it.initial != null }.initial).copy(name = "Dachbox"))
            val state = store.await { !it.saving && it.error != null }
            assertEquals(tr("m_garage_accessories_unsupported"), state.error?.message)
            assertNull(state.savedId)
            assertTrue(!state.returnToVehicle)
            store.close()
        }

    @Test
    fun anUntouchedFormDoesNotRevertTheLinkChangedElsewhereMeanwhile() =
        runTest {
            cars(carJson("c1", "Testwagen"), carJson("c2", "Zweitwagen"))
            server.on("GET", "/api/v1/assets/a1", linkedAsset())
            server.on("PATCH", "/api/v1/assets/a1", assetJson("a1", "Dachbox gross", parentId = "c2", parentName = "Zweitwagen"))
            val store = AssetEditStore(app, "a1")
            val form = assertNotNull(store.await { it.initial != null }.initial)
            // somebody moves the accessory to the other car while the form is open
            server.on("GET", "/api/v1/assets/a1", assetJson("a1", "Dachbox", parentId = "c2", parentName = "Zweitwagen"))
            store.save(form.copy(name = "Dachbox gross"))
            store.await { it.savedId != null }
            assertTrue("parentAssetId" !in server.requestsTo("PATCH", "/api/v1/assets/a1").single().json)
            store.close()
        }

    @Test
    fun aRefusedLinkAndARefusedKindAreWordedByTheApp() =
        runTest {
            cars(carJson("c1", "Testwagen"))
            server.on("GET", "/api/v1/assets/a1", linkedAsset())
            server.onError(
                "PATCH",
                "/api/v1/assets/a1",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"body":{"formErrors":[],"fieldErrors":{"parentAssetId":["Parent asset does not exist"]}}}""",
            )
            val store = AssetEditStore(app, "a1")
            val form = assertNotNull(store.await { it.initial != null }.initial)
            store.save(form.copy(parentAssetId = ""))
            assertEquals(tr("asset_error_parent"), store.await { it.fieldErrors.isNotEmpty() }.fieldErrors["parentAssetId"])
            store.close()

            server.on("GET", "/api/v1/assets/a2", carJson("a2", "Anhänger"))
            server.onError(
                "PATCH",
                "/api/v1/assets/a2",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"body":{"formErrors":[],"fieldErrors":{"kind":["$kindRefusal"]}}}""",
            )
            val kind = AssetEditStore(app, "a2")
            kind.save(assertNotNull(kind.await { it.initial != null }.initial).copy(kind = "device"))
            val message = kind.await { it.fieldErrors.isNotEmpty() }.fieldErrors["kind"]
            assertEquals(
                tr(
                    "asset_error_kind_held",
                    "what" to
                        "${tr(
                            "asset_kind_held_details",
                        )}, ${tr("m_asset_kind_held_model")} ${tr("m_list_and")} ${tr("asset_kind_held_accessories")}",
                ),
                message,
            )
            kind.close()
        }

    @Test
    fun aFailedListOfCarsDoesNotStopTheFormButHidesThePicker() =
        runTest {
            server.onError("GET", "/api/v1/assets", HttpStatusCode.InternalServerError, "internal_error")
            val store = AssetEditStore(app, null)
            val state = store.await { it.initial != null }
            assertTrue(state.parentUnavailable)
            assertTrue(!state.canChooseParent)
            assertNull(state.loadError)
            store.close()
        }

    @Test
    fun theLinkReadsAsNoCarOnAServerFromBeforeIt() {
        val older = assetJson("a1", "Dachbox").replace(Regex("\"parentAsset(Id|Name)\":null,"), "")
        val view: AssetView = assetView(decodeAsset(older), "2026-12-02")
        assertNull(view.parentId)
        assertNull(view.parentName)
        assertEquals("", assetRow(decodeAsset(older), "2026-12-02", showRoom = true).subtitle)
    }

    @Test
    fun anAccessoryNamesItsCarInTheRowAfterTheRoom() {
        val asset =
            decodeAsset(
                assetJson("a1", "Dachbox", roomName = "Garage", parentId = "c1", parentName = "Testwagen", manufacturer = "Musterwerk"),
            )
        assertEquals("Garage · Testwagen · Musterwerk", assetRow(asset, "2026-12-02", showRoom = true).subtitle)
        assertEquals("c1", assetView(asset, "2026-12-02").parentId)
        assertEquals("Testwagen", assetView(asset, "2026-12-02").parentName)
    }
}
