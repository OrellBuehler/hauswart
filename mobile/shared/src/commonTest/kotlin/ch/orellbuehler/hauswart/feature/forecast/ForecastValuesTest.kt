package ch.orellbuehler.hauswart.feature.forecast

import ch.orellbuehler.hauswart.feature.costsplit.settle
import ch.orellbuehler.hauswart.feature.inventory.assetJson
import ch.orellbuehler.hauswart.feature.tasks.detailJson
import ch.orellbuehler.hauswart.feature.tasks.taskJson
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.testing.TestApp
import ch.orellbuehler.hauswart.testing.await
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The rules of the fields are the cases of `src/lib/costs/forecast-values.test.ts` of the web app. */
class ForecastValuesTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @AfterTest
    fun tearDown() = server.close()

    private fun asset(
        years: Long? = null,
        price: Long? = null,
        currency: String? = null,
        usual: Long? = 15,
    ) = assetJson("a1", "Boiler").dropLast(1) +
        ""","expectedLifeYears":$years,"replacementCostMinor":$price,"replacementCostCurrency":${currency?.let {
            "\"$it\""
        }},"usualLifeYears":$usual}"""

    private fun task(price: Long?) =
        detailJson(
            taskJson(
                "t1",
                "Boiler entkalken",
                extra = ""","expectedCostMinor":$price,"expectedCostCurrency":${price?.let { "\"CHF\"" }}""",
            ),
        )

    @Test
    fun aPriceIsAnAmountOrNothing() {
        assertEquals(125050, parsePrice("1250.5", "CHF").minor)
        assertEquals(0, parsePrice("0", "CHF").minor)
        assertNull(parsePrice("  ", "CHF").minor)
        assertNull(parsePrice("  ", "CHF").error)
        for (text in listOf("viel", "-5", "1.234", "99999999999999")) {
            assertTrue("Betrag" in assertNotNull(parsePrice(text, "CHF").error, text), text)
        }
        assertEquals("1250.50", priceText(125050, "CHF"))
        assertEquals("", priceText(null, "CHF"))
    }

    @Test
    fun theYearsAreWholeAndFromOneToAHundred() {
        for (years in listOf("", " ", "1", "100")) assertNull(lifeYearsError(years), years)
        for (years in listOf("0", "12.5", "101", "viel")) assertNotNull(lifeYearsError(years), years)
        assertTrue("15 Jahre" in lifeYearsHint(15))
        assertFalse("üblich" in lifeYearsHint(null))
    }

    @Test
    fun aDeviceIsAskedForItsYearsAndThePrice() =
        runTest {
            server.household()
            server.on("GET", "/api/v1/assets/a1", asset(years = 20, price = 90000, currency = "EUR"))
            server.on("PATCH", "/api/v1/assets/a1", asset())
            val store = ForecastValuesStore(app, SOURCE_REPLACEMENT, "a1")
            assertEquals("Lebensdauer und Preis", store.state.value.title)
            val state = store.await { it.initial != null }
            assertTrue(state.device)
            assertEquals(ForecastValuesForm("20", "900.00"), state.initial)
            assertEquals("EUR", state.currency)
            assertTrue("15 Jahre" in state.yearsHint)

            store.save(ForecastValuesForm("viel", "-1"))
            assertEquals(setOf("years", "price"), store.await { it.fieldErrors.isNotEmpty() }.fieldErrors.keys)
            assertTrue(server.requestsTo("PATCH", "/api/v1/assets/a1").isEmpty())

            store.save(ForecastValuesForm(" 12 ", "1200"))
            store.await { it.saved }
            val body = server.requestsTo("PATCH", "/api/v1/assets/a1").single().json
            assertEquals(
                mapOf(
                    "expectedLifeYears" to JsonPrimitive(12),
                    "replacementCostMinor" to JsonPrimitive(120000),
                    "replacementCostCurrency" to JsonPrimitive("EUR"),
                ),
                body.toMap(),
            )
            settle()
            store.close()
        }

    @Test
    fun emptyFieldsClearWhatWasEntered() =
        runTest {
            server.household()
            server.on("GET", "/api/v1/assets/a1", asset(years = 20, price = 90000, currency = "CHF"))
            server.on("PATCH", "/api/v1/assets/a1", asset())
            val store = ForecastValuesStore(app, SOURCE_REPLACEMENT, "a1")
            store.await { it.initial != null }
            store.save(ForecastValuesForm())
            store.await { it.saved }
            val body = server.requestsTo("PATCH", "/api/v1/assets/a1").single().json
            assertEquals(setOf(JsonNull), body.values.toSet())
            assertEquals(3, body.size)
            settle()
            store.close()
        }

    @Test
    fun aTaskIsAskedOnlyForWhatItCosts() =
        runTest {
            server.household()
            server.on("GET", "/api/v1/tasks/t1", task(null))
            server.onError(
                "PATCH",
                "/api/v1/tasks/t1",
                HttpStatusCode.BadRequest,
                "invalid_request",
                details = """{"body":{"fieldErrors":{"expectedCostMinor":["Too much"]},"formErrors":[]}}""",
            )
            val store = ForecastValuesStore(app, SOURCE_TASK, "t1")
            val state = store.await { it.initial != null }
            assertFalse(state.device)
            assertEquals("Erwartete Kosten", state.title)
            assertEquals(ForecastValuesForm(), state.initial)
            assertEquals("CHF", state.currency)

            store.save(ForecastValuesForm(price = "80"))
            val refused = store.await { it.fieldErrors.isNotEmpty() }
            assertEquals("Too much", refused.fieldErrors["price"])
            assertFalse(refused.saving)
            assertNull(refused.error)

            server.on("PATCH", "/api/v1/tasks/t1", taskJson("t1", "Boiler entkalken"))
            store.save(ForecastValuesForm(price = "80"))
            store.await { it.saved }
            assertEquals(
                mapOf("expectedCostMinor" to JsonPrimitive(8000), "expectedCostCurrency" to JsonPrimitive("CHF")),
                server
                    .requestsTo("PATCH", "/api/v1/tasks/t1")
                    .last()
                    .json
                    .toMap(),
            )
            settle()
            store.close()
        }

    @Test
    fun aDeviceThatCannotBeReadOffersToTryAgain() =
        runTest {
            server.household()
            val store = ForecastValuesStore(app, SOURCE_REPLACEMENT, "a1")
            assertNull(store.await { it.loadError != null }.initial)
            server.on("GET", "/api/v1/assets/a1", asset())
            store.retry()
            val state = store.await { it.initial != null }
            assertNull(state.loadError)
            assertEquals(ForecastValuesForm(), state.initial)
            settle()
            store.close()
        }
}
