package ch.orellbuehler.hauswart.feature.forecast

import ch.orellbuehler.hauswart.api.generated.CostForecastAssetsWithoutDateItem
import ch.orellbuehler.hauswart.api.generated.CostForecastItemDuplicateOf
import ch.orellbuehler.hauswart.feature.costsplit.settle
import ch.orellbuehler.hauswart.i18n.I18n
import ch.orellbuehler.hauswart.i18n.tr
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

private fun String.plain() = replace('\u00a0', ' ').replace('\u202f', ' ')

class ForecastStoreTest {
    private val server = TestApp().also { it.signIn() }
    private val app = server.app

    private val choices = "/api/v1/costs/forecast/choices"

    private val full =
        forecast(
            months =
                listOf(
                    forecastMonth("2026-12", from = "2026-12-29", to = "2026-12-31"),
                    forecastMonth("2027-01", certain = 5000),
                    forecastMonth("2027-02", certain = 5000, estimated = 90000),
                ),
            areas = listOf(forecastArea("regular", 10000), forecastArea("replacement", 0, 90000)),
            items =
                listOf(
                    forecastItem("r1"),
                    forecastItem(
                        "a1",
                        source = "replacement",
                        area = "replacement",
                        title = "Boiler",
                        basis = "expected",
                        payments = listOf(pay("2027-02-10", 90000, certain = false)),
                    ),
                    forecastItem(
                        "a2",
                        source = "replacement",
                        area = "replacement",
                        state = "possible",
                        amount = 30000,
                        payments = emptyList(),
                    ),
                    forecastItem("a3", source = "replacement", area = "replacement", state = "no_amount", amount = null),
                    forecastItem(
                        "h1",
                        source = "history",
                        title = "Internet",
                        state = "duplicate",
                        duplicateOf = CostForecastItemDuplicateOf("recurring", "r1", "Internet"),
                    ),
                    forecastItem("t1", source = "task", title = "Fenster putzen", state = "excluded", choice = "exclude"),
                ),
            withoutDate = listOf(CostForecastAssetsWithoutDateItem("a9", "Backofen")),
            certain = 10000,
            estimated = 90000,
            possible = 30000,
        )

    @BeforeTest
    fun german() {
        I18n.locale = "de"
        server.household(features = listOf("costForecast"))
        server.on("GET", "/api/v1/costs/forecast", forecastJson(full))
    }

    @AfterTest
    fun tearDown() = server.close()

    @Test
    fun itShowsTheTotalsTheMonthsAndWhatIsLeftOut() =
        runTest {
            val store = ForecastStore(app)
            val state = store.await { it.loaded }
            assertNull(state.error)
            assertFalse(state.empty)
            assertEquals("29.12.2026 bis 28.12.2027", state.period)
            assertEquals("CHF 1'000.00", state.total.plain())
            assertEquals("Im Schnitt CHF 83.33 pro Monat", state.perMonth.plain())
            assertEquals("CHF 100.00", state.certain.plain())
            assertEquals("CHF 900.00", state.estimated.plain())
            assertTrue("CHF 300.00" in assertNotNull(state.possibleNote).plain())
            assertEquals("CHF 1'000.00", state.chartTop.plain())
            assertEquals(listOf("2026-12", "2027-01", "2027-02"), state.columns.map { it.month })
            assertEquals("2027-01", state.month?.month)
            assertEquals(listOf("replacement", "regular"), state.areas.map { it.area })
            assertEquals(listOf("a2"), state.possible.map { it.ref })
            assertEquals(listOf("a3"), state.noAmount.map { it.ref })
            assertEquals(listOf(ForecastDevice("a9", "Backofen")), state.undated)
            assertEquals(listOf("h1", "t1"), state.leftOut.map { it.ref })
            assertEquals("2 Einträge", state.leftOutCount)
            settle()
            store.close()
        }

    @Test
    fun theChosenMonthStaysWhenTheForecastIsReadAgain() =
        runTest {
            val store = ForecastStore(app)
            store.await { it.loaded }
            store.nextMonth()
            assertEquals("2027-02", store.await { it.month?.month == "2027-02" }.month?.month)
            store.nextMonth()
            store.selectMonth("2030-01")
            assertEquals(
                "2027-02",
                store.state.value.month
                    ?.month,
            )
            assertFalse(assertNotNull(store.state.value.month).canNext)
            app.changed("tasks")
            settle()
            assertEquals(2, server.requestsTo("GET", "/api/v1/costs/forecast").size)
            assertEquals(
                "2027-02",
                store.state.value.month
                    ?.month,
            )
            store.previousMonth()
            store.previousMonth()
            assertEquals(
                "ab 29.12.2026",
                store.state.value.month
                    ?.part,
            )
            settle()
            store.close()
        }

    @Test
    fun aLineIsTakenOutAndCountedAgain() =
        runTest {
            server.on("PUT", choices, """{"source":"recurring","ref":"r1","choice":"exclude"}""")
            val store = ForecastStore(app)
            store.await { it.loaded }
            store.exclude("recurring:r1")
            assertEquals(tr("forecast_excluded_toast", "name" to "Internet"), store.await { it.notice != null }.notice)
            store.dismissNotice()
            settle()
            assertEquals(2, server.requestsTo("GET", "/api/v1/costs/forecast").size)

            // one the server took for a duplicate is counted against its judgement, one somebody took out gets its own judgement back
            store.count("history:h1")
            store.await { it.notice == tr("forecast_included_toast", "name" to "Internet") }
            settle()
            store.count("task:t1")
            store.await { it.notice == tr("forecast_restored_toast", "name" to "Fenster putzen") }
            settle()
            assertEquals(
                listOf(JsonPrimitive("exclude"), JsonPrimitive("include"), JsonNull),
                server.requestsTo("PUT", choices).map { it.json["choice"] },
            )
            assertEquals(
                listOf("r1", "h1", "t1").map { JsonPrimitive(it) },
                server.requestsTo("PUT", choices).map { it.json["ref"] },
            )
            store.close()
        }

    @Test
    fun aDecisionThatIsNotSavedKeepsTheForecast() =
        runTest {
            server.onError("PUT", choices, HttpStatusCode.Forbidden, "forbidden")
            val store = ForecastStore(app)
            store.await { it.loaded }
            store.exclude("recurring:r1")
            val state = store.await { it.actionError != null }
            assertNull(state.busyKey)
            assertNull(state.notice)
            assertTrue(state.loaded && state.error == null)
            store.dismissActionError()
            assertNull(store.state.value.actionError)
            settle()
            store.close()
        }

    @Test
    fun aHouseholdWithNothingToGoByGetsTheEmptyState() =
        runTest {
            server.on("GET", "/api/v1/costs/forecast", forecastJson())
            val store = ForecastStore(app)
            assertTrue(store.await { it.loaded }.empty)
            settle()
            store.close()
        }

    @Test
    fun theLastForecastIsShownWithoutAConnection() =
        runTest {
            val first = ForecastStore(app)
            first.await { it.loaded }
            settle()
            first.close()
            server.offline = true
            val store = ForecastStore(app)
            val state = store.await { !it.loading }
            assertTrue(state.loaded)
            assertNotNull(state.offlineText)
            assertEquals("CHF 1'000.00", state.total.plain())
            settle()
            store.close()
        }
}
