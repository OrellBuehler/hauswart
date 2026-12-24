package ch.orellbuehler.hauswart.feature.garage

import ch.orellbuehler.hauswart.feature.vehicles.vehicleJson
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

private const val SHA_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
private const val SHA_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

private fun modelJson(
    sha: String = SHA_A,
    size: Int = 10,
    wheels: String = """"Wheel_FL","Wheel_FR"""",
): String =
    """{"filename":"car.glb","size":$size,"sha256":"$sha","nodes":["Body","Wheel_FL","Wheel_FR","Motor"],
        "parts":{"wheels":[$wheels],"engine":["Motor"],"energy":[],"body":["Body"],"accessories":[]},
        "fileUrl":"/api/v1/assets/c1/vehicle/model/file","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-02T00:00:00.000Z"}"""

@OptIn(ExperimentalCoroutinesApi::class)
class CarModelStoreTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app
    private val summary = CarModelSummary("car.glb", 10, "2026-01-02T00:00:00.000Z")

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun answer(
        sha: String = SHA_A,
        size: Int = 10,
        body: String = "GLB0123456",
    ) {
        server.on("GET", "/api/v1/assets/c1/vehicle/model", modelJson(sha, size))
        server.on("GET", "/api/v1/assets/c1/vehicle/model/file", body)
    }

    @Test
    fun aCarWithoutAModelAsksForNothing() =
        runTest {
            val store = CarModelStore(app, "c1")
            store.setModel(null)
            assertEquals(MODEL_NONE, store.value.phase)
            assertFalse(store.value.showsViewer)
            assertTrue(server.requests.isEmpty())
            store.close()
        }

    @Test
    fun theModelIsDownloadedOnceAndHandedOverAsAFile() =
        runTest {
            answer()
            server.latencyMillis = 200
            val store = CarModelStore(app, "c1")
            store.setModel(summary)
            assertEquals(MODEL_LOADING, store.value.phase)
            assertEquals("10 B", store.value.sizeText)
            server.latencyMillis = 0
            val state = store.await { it.phase == MODEL_READY }
            val path = assertNotNull(state.path)
            assertEquals("GLB0123456", app.modelCache.read(path).decodeToString())
            assertEquals(SHA_A, state.sha256)
            assertEquals(listOf("Wheel_FL", "Wheel_FR"), state.parts["wheels"])
            assertTrue(state.attempt >= 1)
            store.close()
        }

    @Test
    fun aVehicleModelIsReadFromTheVehicleDetails() =
        runTest {
            val car =
                ch.orellbuehler.hauswart.feature.garage
                    .carJson()
            server.carServer(car = car)
            server.on(
                "GET",
                "/api/v1/assets/c1/vehicle",
                vehicleJson(model = """{"filename":"car.glb","size":10,"updatedAt":"2026-01-02T00:00:00.000Z"}"""),
            )
            val store = GarageCarStore(app, "c1")
            val header = store.await { it.car != null }.car!!
            assertEquals(summary, header.model)
            assertEquals("car.glb|10|2026-01-02T00:00:00.000Z", header.model?.key)
            store.close()
        }

    @Test
    fun anOlderServerWithoutAModelFieldHasNone() =
        runTest {
            server.carServer()
            val store = GarageCarStore(app, "c1")
            assertNull(store.await { it.car != null }.car!!.model)
            store.close()
        }

    @Test
    fun aNotFoundOnTheDetailsMeansNoModel() =
        runTest {
            server.onError("GET", "/api/v1/assets/c1/vehicle/model", HttpStatusCode.NotFound, "not_found")
            val store = CarModelStore(app, "c1")
            store.setModel(summary)
            val state = store.await { it.phase == MODEL_NONE }
            assertNull(state.problem)
            store.close()
        }

    @Test
    fun aNotFoundOnTheFileMeansNoModelEither() =
        runTest {
            server.on("GET", "/api/v1/assets/c1/vehicle/model", modelJson())
            server.onError("GET", "/api/v1/assets/c1/vehicle/model/file", HttpStatusCode.NotFound, "not_found")
            val store = CarModelStore(app, "c1")
            store.setModel(summary)
            server.awaitRequest("GET", "/api/v1/assets/c1/vehicle/model/file")
            store.await { it.phase == MODEL_NONE }
            store.close()
        }

    @Test
    fun aFailingDownloadIsAnErrorTheCanBeRetried() =
        runTest {
            server.on("GET", "/api/v1/assets/c1/vehicle/model", modelJson())
            server.onError("GET", "/api/v1/assets/c1/vehicle/model/file", HttpStatusCode.InternalServerError, "internal")
            val store = CarModelStore(app, "c1")
            store.setModel(summary)
            val failed = store.await { it.phase == MODEL_FAILED }
            assertNotNull(failed.error)
            assertNotNull(failed.problem)
            assertTrue(failed.canRetry)
            assertFalse(failed.showsViewer)

            server.on("GET", "/api/v1/assets/c1/vehicle/model/file", "GLB0123456")
            store.retry()
            store.await { it.phase == MODEL_READY }
            store.close()
        }

    @Test
    fun theSameModelIsNotDownloadedAgain() =
        runTest {
            answer()
            val first = CarModelStore(app, "c1")
            first.setModel(summary)
            val path = first.await { it.phase == MODEL_READY }.path
            // the same store told again, and a new store (the person opened the car again)
            first.setModel(summary)
            val second = CarModelStore(app, "c1")
            second.setModel(summary)
            assertEquals(path, second.await { it.phase == MODEL_READY }.path)
            assertEquals(1, server.requestsTo("GET", "/api/v1/assets/c1/vehicle/model/file").size)
            first.close()
            second.close()
        }

    @Test
    fun aNewShaReplacesTheFileAndTheOldOneGoes() =
        runTest {
            answer()
            val store = CarModelStore(app, "c1")
            store.setModel(summary)
            val old = store.await { it.phase == MODEL_READY }.path!!
            answer(sha = SHA_B, size = 6, body = "NEWGLB")
            store.setModel(CarModelSummary("car.glb", 6, "2026-02-01T00:00:00.000Z"))
            val state = store.await { it.phase == MODEL_READY && it.sha256 == SHA_B }
            assertEquals("NEWGLB", app.modelCache.read(state.path!!).decodeToString())
            assertEquals(2, server.requestsTo("GET", "/api/v1/assets/c1/vehicle/model/file").size)
            assertNull(app.modelCache.find("c1", SHA_A, 10), old)
            store.close()
        }

    @Test
    fun aFileOfTheWrongSizeIsDownloadedAgain() =
        runTest {
            answer()
            app.modelCache.store("c1", SHA_A, byteArrayOf(1, 2))
            val store = CarModelStore(app, "c1")
            store.setModel(summary)
            val path = store.await { it.phase == MODEL_READY }.path!!
            assertContentEquals("GLB0123456".encodeToByteArray(), app.modelCache.read(path))
            assertEquals(1, server.requestsTo("GET", "/api/v1/assets/c1/vehicle/model/file").size)
            store.close()
        }

    @Test
    fun aCarThatLostItsModelForgetsTheFile() =
        runTest {
            answer()
            val store = CarModelStore(app, "c1")
            store.setModel(summary)
            val path = store.await { it.phase == MODEL_READY }.path!!
            store.setModel(null)
            assertEquals(MODEL_NONE, store.value.phase)
            runCurrent()
            assertNull(app.modelCache.find("c1", SHA_A, 10), path)
            store.close()
        }

    private suspend fun ready(): CarModelStore {
        answer()
        val store = CarModelStore(app, "c1")
        store.setModel(summary)
        store.await { it.phase == MODEL_READY }
        return store
    }

    @Test
    fun tappingAPartSelectsItAndTheSameAgainClearsIt() =
        runTest {
            val store = ready()
            assertTrue(store.onPageMessage("""{"type":"ready"}"""))
            store.onPageMessage("""{"type":"loaded","nodes":4,"triangles":100}""")
            assertTrue(store.value.shown)
            store.onPageMessage("""{"type":"pick","node":"Wheel_FL"}""")
            assertEquals("wheels", store.value.selected)
            assertEquals("tires", store.value.selectedMenuPart)
            store.onPageMessage("""{"type":"pick","node":"Motor"}""")
            assertEquals("engine", store.value.selected)
            assertEquals("service", store.value.selectedMenuPart)
            store.onPageMessage("""{"type":"pick","node":"Motor"}""")
            assertNull(store.value.selected)
            assertNull(store.value.selectedMenuPart)
            store.close()
        }

    @Test
    fun theBackgroundClearsAndAnUnassignedNodeChangesNothing() =
        runTest {
            val store = ready()
            store.onPageMessage("""{"type":"pick","node":"Body"}""")
            assertEquals("body", store.value.selected)
            store.onPageMessage("""{"type":"pick","node":"Unassigned"}""")
            assertEquals("body", store.value.selected)
            store.onPageMessage("""{"type":"pick","node":null}""")
            assertNull(store.value.selected)
            store.onPageMessage("""{"type":"pick","node":"Body"}""")
            store.clearSelection()
            assertNull(store.value.selectedMenuPart)
            store.close()
        }

    @Test
    fun noWebglFallsBackToTheHeaderWithoutAModel() =
        runTest {
            val store = ready()
            store.onPageMessage("""{"type":"error","code":"no_webgl"}""")
            assertTrue(store.value.fallback)
            assertFalse(store.value.showsViewer)
            assertNull(store.value.problem)
            store.viewerResumed()
            assertTrue(store.value.fallback, "no WebGL does not change by resuming")
            store.close()
        }

    @Test
    fun aLostContextIsAProblemThatARetryOrAResumeRebuildsTheViewer() =
        runTest {
            val store = ready()
            val attempt = store.value.attempt
            store.onPageMessage("""{"type":"loaded","nodes":4,"triangles":100}""")
            store.onPageMessage("""{"type":"contextLost"}""")
            assertFalse(store.value.fallback)
            assertFalse(store.value.showsViewer)
            assertNotNull(store.value.problem)
            assertTrue(store.value.canRetry)

            store.retry()
            assertEquals(MODEL_READY, store.value.phase)
            assertNull(store.value.viewerError)
            assertNull(store.value.problem)
            assertTrue(store.value.showsViewer)
            assertFalse(store.value.shown)
            assertEquals(attempt + 1, store.value.attempt)
            assertEquals(1, server.requestsTo("GET", "/api/v1/assets/c1/vehicle/model/file").size, "no second download")

            store.onPageMessage("""{"type":"contextLost"}""")
            store.viewerResumed()
            assertNull(store.value.viewerError)
            assertTrue(store.value.showsViewer)
            assertEquals(attempt + 2, store.value.attempt)

            store.viewerResumed()
            assertEquals(attempt + 2, store.value.attempt, "a resume with nothing lost changes nothing")
            store.close()
        }

    @Test
    fun aModelOverTheUploadCapIsRefusedBeforeTheDownload() =
        runTest {
            server.on("GET", "/api/v1/assets/c1/vehicle/model", modelJson(size = (MODEL_MAX_BYTES + 1).toInt()))
            server.on("GET", "/api/v1/assets/c1/vehicle/model/file", "GLB0123456")
            val store = CarModelStore(app, "c1")
            store.setModel(summary)
            val failed = store.await { it.phase == MODEL_FAILED }
            assertNotNull(failed.problem)
            assertTrue(failed.canRetry)
            assertTrue(server.requestsTo("GET", "/api/v1/assets/c1/vehicle/model/file").isEmpty())
            assertNull(failed.path)
            store.close()
        }

    @Test
    fun aDownloadOfAnotherSizeThanTheDetailsSayIsAFailureAndNothingIsCached() =
        runTest {
            answer(size = 10, body = "SHORT")
            val store = CarModelStore(app, "c1")
            store.setModel(summary)
            val failed = store.await { it.phase == MODEL_FAILED }
            assertNotNull(failed.problem)
            assertTrue(failed.canRetry)
            assertFalse(failed.showsViewer)
            assertNull(app.modelCache.find("c1", SHA_A, 5))
            assertNull(app.modelCache.find("c1", SHA_A, 10))
            assertTrue(modelFiles().isEmpty())

            answer(size = 10, body = "GLB0123456")
            store.retry()
            store.await { it.phase == MODEL_READY }
            store.close()
        }

    @Test
    fun aFileThatGrewBetweenTheTwoReadsIsAFailureAndNothingIsCached() =
        runTest {
            answer(size = 10, body = "GLB0123456789")
            val store = CarModelStore(app, "c1")
            store.setModel(summary)
            val failed = store.await { it.phase == MODEL_FAILED }
            assertNotNull(failed.problem)
            assertTrue(modelFiles().isEmpty())
            store.close()
        }

    @Test
    fun aCachedFileThatIsGoneIsDownloadedAgainWhenTheSameSummaryComesAgain() =
        runTest {
            val store = ready()
            val path = store.value.path!!
            SystemFileSystem.delete(Path(path), mustExist = true)
            store.setModel(summary)
            store.await { it.phase == MODEL_READY && it.attempt > 1 }
            assertEquals(2, server.requestsTo("GET", "/api/v1/assets/c1/vehicle/model/file").size)
            assertTrue(SystemFileSystem.exists(Path(store.value.path!!)))
            val attempt = store.value.attempt
            store.setModel(summary)
            assertEquals(attempt, store.value.attempt, "a file that is there is left alone")
            SystemFileSystem.delete(Path(store.value.path!!), mustExist = true)
            store.viewerResumed()
            store.await { it.phase == MODEL_READY && it.attempt > attempt }
            assertEquals(3, server.requestsTo("GET", "/api/v1/assets/c1/vehicle/model/file").size)
            store.close()
        }

    @Test
    fun signingOutEmptiesTheModelCache() =
        runTest {
            app.modelCache.store("c1", SHA_A, byteArrayOf(1, 2))
            assertEquals(1, modelFiles().size)
            app.signedOut()
            withContext(Dispatchers.Default) {
                withTimeout(60.seconds) { while (modelFiles().isNotEmpty()) delay(10) }
            }
        }

    private fun modelFiles(): List<String> =
        if (SystemFileSystem.exists(server.modelDirectory)) {
            SystemFileSystem.list(server.modelDirectory).map { it.name }.filter { it.endsWith(".glb") || it.endsWith(".part") }
        } else {
            emptyList()
        }

    @Test
    fun otherViewerErrorsAreWordedFromTheirCode() =
        runTest {
            val store = ready()
            store.onPageMessage("""{"type":"error","code":"too_heavy"}""")
            assertEquals(
                ch.orellbuehler.hauswart.i18n
                    .tr("garage_model_too_heavy"),
                store.value.problem,
            )
            assertFalse(store.value.canRetry)
            store.onPageMessage("""{"type":"error","code":"parse_failed"}""")
            assertEquals(
                ch.orellbuehler.hauswart.i18n
                    .tr("garage_model_parse_failed"),
                store.value.problem,
            )
            assertTrue(store.value.canRetry)
            assertFalse(store.value.showsViewer)
            store.close()
        }

    @Test
    fun garbageFromThePageChangesNothing() =
        runTest {
            val store = ready()
            val before = store.value
            assertFalse(store.onPageMessage("{"))
            store.onPageMessage("""{"type":"hack"}""")
            store.onPageMessage("""{"type":"pick","node":5}""")
            assertEquals(before, store.value)
            store.close()
        }

    @Test
    fun theStartMessagesGoInOrderAndThePartsAreTheServers() =
        runTest {
            val store = ready()
            store.setFree(true)
            val messages = store.startMessages()
            assertEquals(4, messages.size)
            assertTrue(messages[0].contains("setParts") && messages[0].contains("Wheel_FL"))
            assertTrue(messages[1].contains("free"))
            assertTrue(messages[3].contains("load") && messages[3].contains(SHA_A))
            assertTrue(messages.all { it.startsWith("window.hauswartReceive(") })
            store.close()
        }
}
