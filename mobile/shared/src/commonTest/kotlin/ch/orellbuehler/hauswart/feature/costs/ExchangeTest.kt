package ch.orellbuehler.hauswart.feature.costs

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The cases of the web's `src/lib/costs/exchange.test.ts`: the app freezes a conversion exactly as the server does. */
class ExchangeTest {
    private val limit = 100_000_000_000L

    @Test
    fun isExchangeRateKnowsWhatTheServerAccepts() {
        val accepted = listOf("0.9432", "1", "12", "0.000000000001", "999999.999999999999", "1.10")
        val refused =
            listOf(
                "0",
                "0.0",
                "0.0000000000000",
                "-1",
                "+1",
                ".5",
                "1.",
                "1,5",
                "1e3",
                " 1",
                "1 ",
                "1'000",
                "1000000",
                "0.9999999999999",
                "",
                "abc",
            )
        accepted.forEach { assertTrue(isExchangeRate(it), it) }
        refused.forEach { assertFalse(isExchangeRate(it), it) }
    }

    private data class Case(
        val amount: Long,
        val rate: String,
        val from: Int,
        val to: Int,
        val expected: Long?,
    )

    @Test
    fun convertMinorRoundsHalfUpOnTheMagnitude() {
        val cases =
            listOf(
                Case(10000, "0.9432", 2, 2, 9432),
                Case(10000, "1", 2, 2, 10000),
                Case(10001, "0.9432", 2, 2, 9433),
                Case(1, "0.5", 2, 2, 1),
                Case(1, "0.4999", 2, 2, null),
                Case(3, "0.5", 2, 2, 2),
                Case(5, "0.5", 2, 2, 3),
                Case(-5, "0.5", 2, 2, -3),
                Case(-10000, "0.9432", 2, 2, -9432),
                Case(10000, "0.0059", 0, 2, 5900),
                Case(1, "0.0059", 0, 2, 1),
                Case(10000, "168.5", 2, 0, 16850),
                Case(1000, "2.9", 3, 2, 290),
                Case(123456789, "0.123456789012", 2, 2, 15241579),
                Case(limit, "1", 2, 2, limit),
                Case(limit, "1.01", 2, 2, null),
                Case(100, "0", 2, 2, null),
                Case(100, "abc", 2, 2, null),
                Case(100, "1,5", 2, 2, null),
            )
        cases.forEach { assertEquals(it.expected, convertMinor(it.amount, it.rate, it.from, it.to, limit), it.toString()) }
    }

    @Test
    fun convertMinorIsExactWhereAFloatWouldNot() {
        assertEquals(10000L, convertMinor(33333, "0.3", 2, 2, limit))
        assertEquals(101L, convertMinor(100, "1.005", 2, 2, limit))
    }

    @Test
    fun anExpenseAndItsRefundConvertToTheSameMagnitude() {
        for (amount in listOf(1L, 7L, 99L, 12345L, 99999L)) {
            for (rate in listOf("0.5", "0.9432", "1.0049", "168.5", "0.0059")) {
                val up = convertMinor(amount, rate, 2, 2, limit)
                val down = convertMinor(-amount, rate, 2, 2, limit)
                assertEquals(up, down?.let { -it }, "$amount at $rate")
            }
        }
    }

    private data class Implied(
        val amount: Long,
        val converted: Long,
        val from: Int,
        val to: Int,
        val expected: String,
    )

    @Test
    fun impliedRateIsWrittenWithoutTrailingZeros() {
        val cases =
            listOf(
                Implied(10000, 9432, 2, 2, "0.9432"),
                Implied(10000, 10000, 2, 2, "1"),
                Implied(10000, 11000, 2, 2, "1.1"),
                Implied(10000, 5900, 0, 2, "0.0059"),
                Implied(10000, 16850, 2, 0, "168.5"),
                Implied(1000, 290, 3, 2, "2.9"),
                Implied(3, 2, 2, 2, "0.666666666667"),
                Implied(-10000, -9432, 2, 2, "0.9432"),
                Implied(10000, -9432, 2, 2, "0.9432"),
                Implied(100_000_000_000_000, 1, 2, 2, MIN_RATE),
                Implied(1, 100_000_000_000, 2, 2, MAX_RATE),
            )
        cases.forEach { assertEquals(it.expected, impliedRate(it.amount, it.converted, it.from, it.to), it.toString()) }
    }

    @Test
    fun impliedRateIsAlwaysARateTheServerAccepts() {
        val pairs = listOf(1L to 1L, 7L to 5L, 99999L to 3L, 3L to 99999L, 100_000_000_000L to 100_000_000_000L, 12345L to 6789L)
        for ((a, c) in pairs) assertTrue(isExchangeRate(assertNotNull(impliedRate(a, c, 2, 2))), "$a $c")
    }

    @Test
    fun theImpliedRateConvertsBackToTheAmountEntered() {
        val pairs = listOf(10000L to 9432L, 12345L to 11699L, 5000L to 5413L, 250L to 236L, 987654L to 931234L)
        for ((a, c) in pairs) {
            val rate = assertNotNull(impliedRate(a, c, 2, 2))
            assertEquals(c, convertMinor(a, rate, 2, 2, limit), "$a $c")
        }
    }

    @Test
    fun anAmountThatDoesNotFitALongDivisorHasNoImpliedRate() {
        assertNull(impliedRate(Long.MAX_VALUE, 5, 2, 2))
        assertNull(convertMinor(Long.MIN_VALUE, "1", 2, 2, limit))
    }

    @Test
    fun theCurrencyCodesGiveTheMinorUnitDigits() {
        assertEquals(5900L, convertBetween(10000, "0.0059", "JPY", "CHF", limit))
        assertEquals(16850L, convertBetween(10000, "168.5", "CHF", "JPY", limit))
        assertEquals(290L, convertBetween(1000, "2.9", "KWD", "CHF", limit))
        assertEquals("0.0059", impliedRateBetween(10000, 5900, "JPY", "CHF"))
    }
}
