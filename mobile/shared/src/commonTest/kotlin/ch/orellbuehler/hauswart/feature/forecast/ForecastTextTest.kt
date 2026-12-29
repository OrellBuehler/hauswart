package ch.orellbuehler.hauswart.feature.forecast

import ch.orellbuehler.hauswart.api.generated.CostForecastItem
import ch.orellbuehler.hauswart.api.generated.CostForecastItemDuplicateOf
import ch.orellbuehler.hauswart.api.generated.CostForecastLife
import ch.orellbuehler.hauswart.feature.applink.AppLink
import ch.orellbuehler.hauswart.feature.applink.LINK_ASSET
import ch.orellbuehler.hauswart.feature.applink.LINK_COST
import ch.orellbuehler.hauswart.feature.applink.LINK_POLICY
import ch.orellbuehler.hauswart.feature.applink.LINK_RECURRING
import ch.orellbuehler.hauswart.feature.applink.LINK_TASK
import ch.orellbuehler.hauswart.i18n.I18n
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private fun String.plain() = replace('\u00a0', ' ').replace('\u202f', ' ')

/** The same cases as `src/lib/costs/forecast.test.ts` of the web app. */
class ForecastTextTest {
    @BeforeTest
    fun german() {
        I18n.locale = "de"
    }

    @Test
    fun theAreaAndTheLineThatCostMostComeFirst() {
        val areas =
            areasOf(
                forecast(
                    areas = listOf(forecastArea("insurance", 30000), forecastArea("regular", 10000, 60000)),
                    items =
                        listOf(
                            forecastItem("small", total = 10000),
                            forecastItem("large", total = 60000),
                            forecastItem("policy", area = "insurance", total = 30000),
                            forecastItem("twice", state = "duplicate"),
                        ),
                ),
            )
        assertEquals(
            listOf("regular" to listOf("large", "small"), "insurance" to listOf("policy")),
            areas.map { it.area to it.lines.map { line -> line.ref } },
        )
        assertEquals("CHF 700.00", areas.first().total.plain())
        assertEquals("Regelmässige Zahlungen", areas.first().label)
        assertEquals("neu", forecastAreaLabel("neu"))
    }

    @Test
    fun aMonthListsWhatIsPaidInItByDateWithoutWhatDoesNotCount() {
        val f =
            forecast(
                items =
                    listOf(
                        forecastItem("b", payments = listOf(pay("2027-01-20", 100), pay("2027-02-01", 1))),
                        forecastItem("a", payments = listOf(pay("2027-01-05", 300, certain = false))),
                        forecastItem("x", state = "duplicate", payments = listOf(pay("2027-01-06", 1))),
                    ),
            )
        val month = assertNotNull(monthOf(f, "2027-01"))
        assertEquals(
            listOf("recurring:a:0" to CERTAINTY_ESTIMATED, "recurring:b:0" to CERTAINTY_CERTAIN),
            month.payments.map { it.key to it.certainty },
        )
        assertEquals("Januar 2027", month.title)
        assertTrue(month.canPrevious)
        assertFalse(month.canNext)
        // a month that is not in the forecast is not shown: the first one is
        assertEquals("2026-12", monthOf(f, "2028-01")?.month)
        assertNull(monthOf(forecast(months = emptyList()), null))
    }

    @Test
    fun itOpensWithTheFirstMonthThatHasAPayment() {
        assertEquals("2027-01", firstMonth(listOf(forecastMonth("2026-12"), forecastMonth("2027-01", 0, 5))))
        assertEquals("2026-12", firstMonth(listOf(forecastMonth("2026-12"), forecastMonth("2027-01"))))
    }

    @Test
    fun theTopLineIsARoundAmountThatNoMonthIsAbove() {
        assertEquals(50000, chartTop(listOf(forecastMonth("2027-01", 41000, 2000))))
        assertEquals(100000, chartTop(listOf(forecastMonth("2027-01", 100000))))
        assertEquals(150000, chartTop(listOf(forecastMonth("2027-01", 110000))))
        assertEquals(100000, chartTop(listOf(forecastMonth("2027-01", 90100))))
        assertEquals(0, chartTop(listOf(forecastMonth("2027-01"))))
    }

    @Test
    fun theColumnsAreAPartOfTheChart() {
        val columns =
            columnsOf(
                forecast(
                    months = listOf(forecastMonth("2026-12", 25000, 12500), forecastMonth("2027-01", 50000), forecastMonth("2027-02")),
                ),
            )
        assertEquals(listOf(0.5f, 1f, 0f), columns.map { it.certain })
        assertEquals(listOf(0.25f, 0f, 0f), columns.map { it.estimated })
        assertEquals(listOf("D", "J", "F"), columns.map { it.initial })
        assertEquals(listOf("’26", "’27", ""), columns.map { it.year })
        assertEquals(listOf(0f, 0f), columnsOf(forecast()).map { it.certain })
    }

    @Test
    fun itSaysWhichPartOfTheFirstAndTheLastMonthIsMeant() {
        assertEquals("ab 29.12.2026", monthPart(forecastMonth("2026-12", from = "2026-12-29", to = "2026-12-31")))
        assertEquals("bis 28.12.2027", monthPart(forecastMonth("2027-12", to = "2027-12-28")))
        assertEquals("", monthPart(forecastMonth("2027-02")))
    }

    @Test
    fun aMonthIsWordedWithWhatIsEstimatedInIt() {
        assertEquals(
            "Januar 2027: CHF 50.00, alles fest vereinbart",
            monthSummary(forecastMonth("2027-01", 5000), "CHF").plain(),
        )
        assertEquals(
            "Januar 2027: CHF 70.00, davon CHF 20.00 geschätzt",
            monthSummary(forecastMonth("2027-01", 5000, 2000), "CHF").plain(),
        )
        assertEquals("Januar 2027: nichts erwartet", monthSummary(forecastMonth("2027-01"), "CHF"))
    }

    @Test
    fun whatIsAgreedIsToldFromWhatIsEstimated() {
        val estimated = listOf(pay("2027-01-01", 5000, certain = false))
        val mixed = listOf(pay("2027-01-01", 5000), pay("2027-07-01", 5000, certain = false))
        assertEquals(CERTAINTY_CERTAIN, certaintyOf(forecastItem()))
        assertEquals(CERTAINTY_MIXED, certaintyOf(forecastItem(payments = mixed)))
        assertEquals(CERTAINTY_ESTIMATED, certaintyOf(forecastItem(payments = emptyList())))
        assertEquals("Fest vereinbart", basisText(forecastItem()))
        assertEquals("Offene Rechnung", basisText(forecastItem(source = "bill")))
        assertEquals("Teils geschätzt nach der heutigen Prämie", basisText(forecastItem(payments = mixed)))
        val guess = { basis: String, count: Long? -> basisText(forecastItem(payments = estimated, basis = basis, basedOn = count)) }
        assertEquals("Geschätzt nach den letzten 3 Zahlungen", guess("past_payments", 3))
        assertEquals("Geschätzt nach den Kosten vom letzten Mal", guess("past_costs", 1))
        assertEquals("Geschätzt nach dem damaligen Kaufpreis", guess("purchase_price", null))
        // what a newer server bases an amount on is still an estimate
        assertEquals("Geschätzt", guess("weather", null))
    }

    @Test
    fun aLineSaysWhenItIsPaid() {
        assertEquals("2 × CHF 50.00, nächste am 01.01.2027", rhythmText(forecastItem()).plain())
        assertEquals("am 01.01.2027", rhythmText(forecastItem(payments = listOf(pay("2027-01-01", 1)))))
        assertEquals(
            "2 Zahlungen, nächste am 01.01.2027",
            rhythmText(forecastItem(payments = listOf(pay("2027-01-01", 1), pay("2027-02-01", 2)))),
        )
        assertEquals(
            "etwa März 2027",
            rhythmText(forecastItem(source = "replacement", payments = listOf(pay("2027-03-14", 90000, certain = false)))),
        )
        assertEquals("", rhythmText(forecastItem(payments = emptyList())))
    }

    @Test
    fun aDeviceSaysHowLongItLastsAndWhoSaysSo() {
        val life = { entered: Boolean -> CostForecastLife(since = "2010-03-01", years = 15, entered = entered, until = "2025-03-01") }
        assertEquals("Seit 01.03.2010, hält üblicherweise 15 Jahre", lifeText(forecastItem(life = life(false))))
        assertEquals("Seit 01.03.2010, erwartete Lebensdauer 15 Jahre", lifeText(forecastItem(life = life(true))))
        assertEquals("", lifeText(forecastItem()))
    }

    @Test
    fun aLineThatIsLeftOutSaysWhy() {
        val twice = forecastItem(state = "duplicate", duplicateOf = CostForecastItemDuplicateOf("insurance", "p", "Hausrat"))
        assertEquals("Schon enthalten in «Hausrat» (Versicherung)", leftOutText(twice))
        assertTrue("EUR" in leftOutText(forecastItem(state = "other_currency", currency = "EUR")))
        assertTrue(leftOutText(forecastItem(state = "excluded")).isNotEmpty())
        assertTrue(leftOutText(forecastItem(state = "not_expense")).isNotEmpty())
        assertEquals("", leftOutText(forecastItem()))

        val line = lineOf(twice)
        assertEquals("Wiederkehrende Kosten · Schon enthalten in «Hausrat» (Versicherung)", line.reason)
        assertEquals("Trotzdem zählen", line.countLabel)
        assertFalse(line.canExclude || line.strong)
        assertEquals("", line.certainty)
        assertEquals("Wieder mitzählen", lineOf(forecastItem(state = "excluded")).countLabel)
        assertNull(lineOf(forecastItem(state = "other_currency")).countLabel)
        // a state of a newer server: out of the totals, without a reason the app knows
        assertEquals("Wiederkehrende Kosten", lineOf(forecastItem(state = "postponed")).reason)
    }

    @Test
    fun aDeviceWithoutAPriceAsksForIt() {
        val line =
            lineOf(
                forecastItem(source = "replacement", state = "no_amount", amount = null, payments = listOf(pay("2027-03-14", null, false))),
            )
        assertEquals("Preis unbekannt", line.amount)
        assertTrue(line.asksPrice)
        assertFalse(line.strong)
        assertEquals("", line.certainty)
        assertEquals("etwa März 2027", line.rhythm)
        assertEquals("Lebensdauer und Preis", line.editLabel)
        // one past its life has a price and no date
        val old = lineOf(forecastItem(source = "replacement", state = "possible", amount = 90000, payments = emptyList()))
        assertEquals("CHF 900.00", old.amount.plain())
        assertTrue(old.strong)
        assertFalse(old.asksPrice)
        assertEquals("Erwartete Kosten", lineOf(forecastItem(source = "task")).editLabel)
        assertNull(lineOf(forecastItem()).editLabel)
    }

    @Test
    fun aLineLeadsToWhereItComesFrom() {
        val link = { source: String -> linkOf(forecastItem("x1", source = source, entryId = "e1")) }
        assertEquals(AppLink(LINK_RECURRING, "x1"), link("recurring"))
        assertEquals(AppLink(LINK_POLICY, "x1"), link("insurance"))
        assertEquals(AppLink(LINK_COST, "e1"), link("history"))
        assertEquals(AppLink(LINK_ASSET, "x1"), link("replacement"))
        assertEquals(AppLink(LINK_TASK, "x1"), link("task"))
        assertEquals(AppLink(LINK_TASK, "x1"), link("bill"))
        assertNull(link("weather"))
    }

    @Test
    fun everySourceAndAreaHasAName() {
        for (locale in listOf("de", "en")) {
            I18n.locale = locale
            CostForecastItem.SOURCE_VALUES.forEach { assertFalse(sourceLabel(it).startsWith("forecast_"), it) }
            CostForecastItem.AREA_VALUES.forEach { assertFalse(forecastAreaLabel(it).startsWith("forecast_"), it) }
        }
    }
}
