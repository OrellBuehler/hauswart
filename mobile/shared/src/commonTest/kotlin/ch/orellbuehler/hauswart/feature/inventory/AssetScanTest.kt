package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.testing.TestApp
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val BARCODE = "2098765432109"

class AssetScanTest {
    private val server = TestApp(keepOffline = true)
    private val app = server.app

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun asset(
        id: String,
        name: String = id,
        serial: String? = null,
        barcode: String? = null,
        manufacturer: String? = null,
        model: String? = null,
        category: String? = null,
        plate: String? = null,
        species: String? = null,
        archived: Boolean = false,
    ) = decodeAsset(assetJson(id, name, plate = plate, manufacturer = manufacturer, species = species, archived = archived))
        .copy(serialNumber = serial, barcode = barcode, model = model, category = category)

    private val household =
        listOf(
            asset("oven", "Backofen", serial = "SN 12-345.67", manufacturer = "Musterwerk", model = "BO-7000X", category = "Küche"),
            asset("washer", "Waschmaschine", serial = "00B8150Z", manufacturer = "Musterwerk", model = "WM 5"),
            asset("smoke1", "Rauchmelder Flur", barcode = BARCODE, manufacturer = "Beispiel AG", model = "RM1"),
            asset("smoke2", "Rauchmelder Bad", barcode = BARCODE, manufacturer = "Beispiel AG", model = "RM1"),
            asset("lamp", "Lampe", serial = "42"),
            asset("car", "Familienauto", plate = "ZH 000000"),
            asset("old", "Alter Toaster", serial = "OLD12345", archived = true),
        )

    private fun found(
        codes: List<String> = emptyList(),
        texts: List<String> = emptyList(),
        labels: List<String> = emptyList(),
    ) = matchAssets(household, CameraReading(codes, texts, labels)).map { it.id }

    @Test
    fun aBarcodeFindsEveryDeviceThatCarriesIt() {
        assertEquals(listOf("smoke2", "smoke1"), found(codes = listOf(BARCODE)))
        assertEquals(listOf("smoke2", "smoke1"), found(codes = listOf("0$BARCODE")), "zeros in front do not count")
        assertEquals(listOf("smoke2", "smoke1"), found(codes = listOf("010$BARCODE\u001d1099")), "inside a GS1 code")
        assertEquals(listOf("smoke2", "smoke1"), found(texts = listOf("2 098765 432109")), "the digits printed below it")
        assertTrue(found(codes = listOf("2098765432116")).isEmpty())
    }

    @Test
    fun aSerialNumberIsFoundHoweverItIsWritten() {
        assertEquals(listOf("oven"), found(codes = listOf("SN1234567")))
        assertEquals(listOf("oven"), found(codes = listOf("https://example.org/p?serial=SN1234567")))
        assertEquals(listOf("oven"), found(texts = listOf("Musterwerk", "S/N: SN1234567", "230 V")))
        assertEquals(listOf("oven"), found(texts = listOf("S/N sn 12 345 67 Made in Switzerland")))
    }

    @Test
    fun aMisreadLetterStillFindsALongNumber() {
        assertEquals(listOf("washer"), found(texts = listOf("SER.NO. OOBBISOZ")))
        assertEquals(listOf("washer"), found(texts = listOf("0088I502")))
    }

    @Test
    fun aNumberIsNotFoundInTheMiddleOfAnother() {
        assertTrue(found(texts = listOf("99SN12345679")).isEmpty())
        assertTrue(found(texts = listOf("SN123456789")).isEmpty())
        assertTrue(found(texts = listOf("Typ 4200 / 42 W")).isEmpty(), "a short number counts only alone")
        assertEquals(listOf("lamp"), found(texts = listOf(" 42 ")))
        assertEquals(listOf("lamp"), found(codes = listOf("42")))
    }

    @Test
    fun aPrintedLabelOpensItsAssetWhateverTheServerIsCalled() {
        assertEquals(listOf("oven"), found(codes = listOf("https://home.example.org/d/qroven")))
        assertEquals(listOf("oven"), found(codes = listOf("http://192.0.2.7:3000/d/qroven?x=1")))
        assertTrue(found(codes = listOf("https://home.example.org/docs/qroven")).isEmpty())
        assertTrue(found(codes = listOf("https://home.example.org/d/unknown")).isEmpty())
        assertEquals("oven", labelledAsset(household, "https://home.example.org/d/qroven")?.id)
        assertEquals(null, labelledAsset(household, "qroven"))
    }

    @Test
    fun aNumberPlateFindsTheCarOnlyWhenItIsWhole() {
        assertEquals(listOf("car"), found(texts = listOf("ZH·000000")))
        assertTrue(found(texts = listOf("ZH 0000001")).isEmpty())
    }

    @Test
    fun withoutANumberTheModelComesBeforeTheBrand() {
        assertEquals(listOf("oven", "washer"), found(texts = listOf("MUSTERWERK", "Type BO7000X")))
        assertEquals(listOf("oven", "washer"), found(texts = listOf("Musterwerk")))
        assertEquals(listOf("smoke2", "smoke1"), found(texts = listOf("RM1")))
        assertTrue(found(texts = listOf("Musterwerkstatt")).isEmpty())
    }

    @Test
    fun aNumberLeavesOutWhatOnlyLooksAlike() {
        assertEquals(listOf("washer"), found(texts = listOf("Musterwerk", "BO-7000X", "00B8150Z")))
    }

    @Test
    fun whatTheSystemSeesFindsNamesCategoriesAndPlants() {
        val english =
            listOf(
                asset("dish", "Dishwasher Miele"),
                asset("tv", "Living room", category = "Television"),
                asset("plant", "Fensterbank", species = "Monstera deliciosa"),
            )

        fun seen(vararg labels: String) = matchAssets(english, CameraReading(labels = labels.toList())).map { it.id }
        assertEquals(listOf("dish"), seen("dishwasher", "kitchen appliance"))
        assertEquals(listOf("tv"), seen("television"))
        assertEquals(listOf("plant"), seen("monstera"))
        assertTrue(seen("room").isNotEmpty() && seen("tv").isEmpty(), "very short words do not count")
    }

    @Test
    fun archivedAssetsAndEmptyReadingsFindNothing() {
        assertTrue(found(texts = listOf("OLD12345")).isEmpty())
        assertTrue(found().isEmpty())
        assertTrue(found(codes = listOf("", "\u001d"), texts = listOf(" - "), labels = listOf("")).isEmpty())
    }

    @Test
    fun aRecognisedTextGivesTheSerialNumber() {
        assertEquals("AB-1234", scannedSerial("S/N: AB-1234"))
        assertEquals("AB1234", scannedSerial("s/nAB1234"))
        assertEquals("1234 5678", scannedSerial("Serial No. 1234 5678 Made in Italy"))
        assertEquals("1234", scannedSerial("Seriennummer 1234"))
        assertEquals("1234", scannedSerial("Serien-Nr.: 1234"))
        assertEquals("1234", scannedSerial("Fabr.-Nr. 1234"))
        assertEquals("AB 77", scannedSerial("Modell X100\nSerial Number\nAB 77\n230 V"))
        assertEquals("SN123456", scannedSerial("SN123456"), "the letters belong to the number")
        assertEquals("X100", scannedSerial("Musterwerk\nX100"))
        assertEquals("Musterwerk", scannedSerial(" Musterwerk "))
        assertEquals("", scannedSerial(" \n "))
        assertEquals("0104$BARCODE", scannedCode("0104\u001d$BARCODE\n"))
    }

    private suspend fun ask(ask: ((List<AssetMatch>) -> Unit) -> Unit): List<AssetMatch> {
        val answer = CompletableDeferred<List<AssetMatch>>()
        ask { answer.complete(it) }
        return answer.await()
    }

    @Test
    fun theFinderReadsTheCopyOnTheDeviceWithoutTheServer() =
        runTest {
            server.signIn()
            app.offline.save(
                InventoryKeys.ASSETS_ALL.name,
                InventoryKeys.ASSETS_ALL.serializer,
                household,
                requireNotNull(app.offlineOwner()),
            )
            val finder = AssetFinder(app)
            val match = ask { finder.matching(CameraReading(codes = listOf("SN1234567")), 5, it) }.single()
            assertEquals(AssetMatch("oven", "device", "Backofen", "Musterwerk · BO-7000X"), match)
            assertEquals(1, ask { finder.matching(CameraReading(texts = listOf("Musterwerk")), 1, it) }.size)
            assertEquals(listOf("car", "old"), ask { finder.withIds(listOf("old", "car", "gone"), it) }.map { it.id })
            assertEquals(listOf("smoke2", "smoke1"), ask { finder.named("rauch", 10, it) }.map { it.id })
            assertEquals(6, ask { finder.named("", 10, it) }.size)
            assertTrue(server.requests.isEmpty())
        }

    @Test
    fun withoutACopyTheServerIsAskedAndNoAnswerFindsNothing() =
        runTest {
            val finder = AssetFinder(app)
            val reading = CameraReading(codes = listOf(BARCODE))
            assertTrue(ask { finder.matching(reading, 5, it) }.isEmpty())
            assertTrue(server.requests.isEmpty(), "nobody is signed in")

            server.signIn()
            server.onError("GET", "/api/v1/assets", HttpStatusCode.InternalServerError, "internal_error")
            assertTrue(ask { finder.matching(reading, 5, it) }.isEmpty())
            server.on(
                "GET",
                "/api/v1/assets",
                page(assetJson("a1", "Melder").replace("\"serialNumber\":null", "\"serialNumber\":null,\"barcode\":\"$BARCODE\"")),
            )
            assertEquals(listOf("a1"), ask { finder.matching(reading, 5, it) }.map { it.id })
        }
}
