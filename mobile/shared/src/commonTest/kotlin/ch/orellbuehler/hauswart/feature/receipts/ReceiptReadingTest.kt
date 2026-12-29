package ch.orellbuehler.hauswart.feature.receipts

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** What is made of the recognised text of a receipt. Every shop and every number here is invented. */
class ReceiptReadingTest {
    /** Printed lines below each other; `|` parts the columns and a `#` at the start makes the line twice as large. */
    private fun receipt(
        vararg lines: String,
        tilt: Double = 0.0,
    ): List<ReceiptText> =
        lines.flatMapIndexed { index, line ->
            val large = line.startsWith("#")
            val columns = line.removePrefix("#").split("|").map { it.trim() }
            val y = 0.05 + index * 0.03
            columns.mapIndexed { column, text ->
                val left = 0.1 + column * 0.8 / columns.size
                val right = left + minOf(text.length * 0.012, 0.78 / columns.size)
                ReceiptText(text, left, y + left * tilt, right, y + right * tilt, if (large) 0.03 else 0.015)
            }
        }

    private fun read(
        vararg lines: String,
        tilt: Double = 0.0,
        currency: String = "CHF",
    ) = readReceipt(receipt(*lines, tilt = tilt), currency, "2026-12-28")

    private fun amountOf(vararg lines: String): String? =
        read(*lines).amount?.let { "${it.currency} ${it.minor / 100}.${(it.minor % 100).toString().padStart(2, '0')}" }

    private fun dateOf(vararg lines: String): String? = read(*lines).date

    private fun shopOf(vararg lines: String): String? = read(*lines).payee

    @Test
    fun aReceiptOfAShop() {
        val reading =
            read(
                "#SONNMARKT",
                "Sonnmarkt Genossenschaft",
                "Lindenweg 12",
                "8099 Musterwil",
                "CHE-000.000.000 MWST",
                "Vollmilch 1L | 1.75 1",
                "Rabatt 20% | -0.80 0",
                "TOTAL CHF | 25.30",
                "TWINT | 25.30",
                "MWST | Total MWST",
                "1 2.60% | 22.15 0.56",
                "24.12.2026 14:33 | 0412 003 00123",
            )
        assertEquals("Sonnmarkt", reading.payee)
        assertEquals("2026-12-24", reading.date)
        assertEquals(ReceiptAmount(2530, "CHF"), reading.amount)
        assertTrue(reading.amountNamed)
        assertFalse(reading.isEmpty)
    }

    @Test
    fun recordedReceiptsAreRead() {
        val expected =
            listOf(
                Recorded("grocer", RecordedReceipts.GROCER, "Sonnmarkt", "2026-12-24", 2530, "CHF"),
                Recorded("long", RecordedReceipts.LONG, "Dorfladen", "2026-11-12", 10315, "CHF"),
                Recorded("restaurant", RecordedReceipts.RESTAURANT, "Restaurant zum Goldenen Kessel", "2026-12-19", 9360, "CHF"),
                Recorded("german", RecordedReceipts.GERMAN, "Bauhof", "2026-12-03", 2343, "EUR"),
                Recorded("french", RecordedReceipts.FRENCH, "La Boulangerie du Lac", "2026-12-05", 3020, "CHF"),
                Recorded("italian", RecordedReceipts.ITALIAN, "Ferramenta Esempio", "2026-11-28", 4390, "CHF"),
                Recorded("faded", RecordedReceipts.FADED, "Gartencenter Rosenau", "2026-10-02", 12340, "CHF"),
                Recorded("bill", RecordedReceipts.BILL, "Heizwerk Muster", "2026-12-14", 224850, "CHF"),
            )
        val read =
            expected.map {
                val reading = readReceipt(it.texts, "CHF", "2026-12-28")
                it.copy(payee = reading.payee, date = reading.date, minor = reading.amount?.minor, currency = reading.amount?.currency)
            }
        assertEquals(expected.joinToString("\n") { it.said }, read.joinToString("\n") { it.said })
    }

    private data class Recorded(
        val name: String,
        val texts: List<ReceiptText>,
        val payee: String?,
        val date: String?,
        val minor: Long?,
        val currency: String?,
    ) {
        val said get() = "$name: $payee, $date, $currency $minor"
    }

    @Test
    fun aTiltedPhotoKeepsNameAndPriceTogether() {
        val lines = arrayOf("Laden", "Brot | 3.20", "Milch | 1.75", "Total | 4.95", "Bar | 10.00", "Retour | 5.05")
        for (tilt in listOf(-0.06, -0.03, 0.04, 0.08)) {
            assertEquals(ReceiptAmount(495, "CHF"), read(*lines, tilt = tilt).amount, "tilt $tilt")
        }
    }

    @Test
    fun nothingLegibleGivesNothing() {
        assertTrue(readReceipt(emptyList(), "CHF", "2026-12-28").isEmpty)
        assertTrue(read("- - -", "12").isEmpty)
    }

    @Test
    fun amountsAreReadInTheWaysTheyArePrinted() {
        assertEquals("CHF 1234.50", amountOf("Total | 1'234.50"))
        assertEquals("CHF 1234.50", amountOf("Total | 1’234.50"))
        assertEquals("CHF 1234.50", amountOf("Total CHF 1 234.50"))
        assertEquals("CHF 1234.50", amountOf("Total | 1.234,50"))
        assertEquals("CHF 1234.50", amountOf("Total | 1,234.50"))
        assertEquals("CHF 23.43", amountOf("Total | 23,43"))
        assertEquals("CHF 25.00", amountOf("Total CHF 25.-"))
        assertEquals("CHF 25.00", amountOf("Total Fr. 25.—"))
        assertEquals("CHF 25.00", amountOf("Total CHF 25"))
        assertEquals("CHF 25.30", amountOf("Total | CHF 25. 30"))
        assertEquals("CHF 25.30", amountOf("TOTAL|25.30*"))
        assertEquals("CHF 6.99", amountOf("Summe | 6,99 A"))
    }

    @Test
    fun otherNumbersAreNoAmounts() {
        assertNull(amountOf("Tel. 044 000 00 00", "CHE-000.123.456", "12.11.2026", "14:33", "2.60%", "0.645kg", "Kasse 3"))
        assertNull(amountOf("Rabatt | -0.80", "Gutschrift | 5.00-"))
    }

    @Test
    fun theRowThatNamesTheSumWins() {
        assertEquals(
            "CHF 103.15",
            amountOf("Zwischentotal | 114.60", "Bon 10% | -11.45", "Total | CHF 103.15", "Bar | 120.00", "Rückgeld | -16.85"),
        )
        assertEquals("CHF 103.15", amountOf("Total | 114.60", "Rabatt | -11.45", "Zu bezahlen | 103.15"))
        assertEquals("CHF 103.15", amountOf("Total | 114.60", "Bon | -11.45", "Total | 103.15"))
        assertEquals("CHF 30.20", amountOf("Sous-total | 30.20", "TVA 2.6% | 0.77", "TOTAL TTC CHF | 30.20", "Carte bancaire | 30.20"))
        assertEquals("CHF 43.90", amountOf("Viti | 8.90", "TOTALE CHF | 43.90", "Contanti | 50.00", "Resto | 6.10"))
        assertEquals("CHF 2248.50", amountOf("Total exkl. MWST | 2'080.00", "MWST 8.1% | 168.50", "Rechnungsbetrag inkl. MWST | 2'248.50"))
        assertEquals("CHF 80.00", amountOf("Summe | 100.00", "Total nach Abzug Rabatt | 80.00"))
    }

    @Test
    fun theTableOfTaxesIsNotTheTotal() {
        assertEquals("CHF 25.30", amountOf("TOTAL | 25.30", "MWST 2.6% | 22.15 | 0.56", "Total | 24.50 | 0.80"))
        assertEquals("CHF 25.30", amountOf("TOTAL | 25.30", "Total MWST | 0.80"))
        assertEquals("CHF 93.60", amountOf("Total (inkl. MWST 7.01) | 93.60"))
    }

    @Test
    fun theSumBelowItsNameIsFound() {
        assertEquals("CHF 48.00", amountOf("Suppe | 12.00", "TOTAL", "CHF 48.00"))
        assertNull(read("Menge | Preis | Total", "2 | 1.45").takeIf { it.amountNamed })
    }

    @Test
    fun theHouseholdsCurrencyIsTakenOfTwo() {
        assertEquals("CHF 93.60", amountOf("Total CHF | 93.60", "Total EUR | 99.80"))
        assertEquals("CHF 93.60", amountOf("Total EUR | 99.80", "Total CHF | 93.60"))
        assertEquals("CHF 93.60", amountOf("TOTAL CHF 93.60 EUR 99.80"))
        assertEquals("CHF 93.60", amountOf("TOTAL | CHF | 93.60 | EUR | 99.80"))
    }

    @Test
    fun aReceiptFromAbroadKeepsItsCurrency() {
        assertEquals("EUR 23.43", amountOf("Dübel | EUR 6,99 A", "SUMME | EUR 23,43", "Geg. EC-Karte | EUR 23,43"))
        assertEquals("EUR 23.43", amountOf("Preise in EUR", "Summe | 23,43"))
        assertEquals("GBP 12.00", amountOf("Total | £12.00"))
    }

    @Test
    fun withoutANamedRowTheAmountIsAGuess() {
        val card = read("Kaffee | 4.50", "Kuchen | 6.00", "VISA | 10.50")
        assertEquals(1050, card.amount?.minor)
        assertFalse(card.amountNamed)
        val largest = read("Brot | 3.20", "Käse | 14.60", "Gegeben | 50.00")
        assertEquals(1460, largest.amount?.minor)
        assertFalse(largest.amountNamed)
    }

    @Test
    fun datesAreReadInTheWaysTheyArePrinted() {
        assertEquals("2026-12-24", dateOf("24.12.2026"))
        assertEquals("2026-12-03", dateOf("03.12.26 09:15"))
        assertEquals("2026-12-05", dateOf("Le 05/12/2026 à 08:12"))
        assertEquals("2026-12-05", dateOf("5-12-2026"))
        assertEquals("2026-12-05", dateOf("2026-12-05T08:12"))
        assertEquals("2026-12-24", dateOf("24.12.202614:33"))
        assertEquals("2026-03-05", dateOf("5. März 2026"))
        assertEquals("2026-08-01", dateOf("1er août 2026"))
        assertEquals("2026-07-14", dateOf("14 juillet 2026"))
        assertEquals("2026-05-02", dateOf("2 maggio 2026"))
        assertEquals("2026-10-09", dateOf("Oct 9, 2026"))
        assertEquals("2026-10-25", dateOf("10/25/2026"))
    }

    @Test
    fun theDateOfThePurchaseIsToldFromOthers() {
        assertEquals(
            "2026-12-14",
            dateOf("Leistungszeitraum 01.11.2026 - 30.11.2026", "Rechnungsdatum | 14.12.2026", "Zahlbar bis | 13.01.2027"),
        )
        assertEquals("2026-12-14", dateOf("Aktion gültig bis 27.12.2026", "14.12.2026 10:30"))
        assertEquals("2026-12-14", dateOf("Version 01.02.2025", "Datum: 14.12.2026"))
        assertNull(dateOf("Datum 31.12.2026"))
        assertNull(dateOf("Garantie bis 01.12.2026"))
        assertNull(dateOf("Datum 45.13.2026"))
        assertNull(dateOf("Datum 01.01.2009"))
    }

    @Test
    fun theShopIsTheLargestLineOfTheHead() {
        assertEquals(
            "Dorfladen Birkenau AG",
            shopOf("Willkommen bei", "#Dorfladen Birkenau AG", "Bahnhofstrasse 4, 3999 Birkenau", "Brot | 3.20"),
        )
        assertEquals(
            "Restaurant zum Goldenen Kessel",
            shopOf("Restaurant zum Goldenen Kessel", "Fam. Beispiel", "Dorfplatz 1", "Suppe | 9.00"),
        )
        assertEquals("Beispiel Garage AG", shopOf("Rechnung Nr. 4711", "Beispiel Garage AG", "Tel. 031 000 00 00", "Service | 90.00"))
        assertEquals("La Boulangerie du Lac", shopOf("La Boulangerie du Lac", "Rue du Port 7", "1099 Exempleville", "Pain | 5.80"))
    }

    @Test
    fun aShopInCapitalsIsWrittenAsAName() {
        assertEquals("Bauhof", shopOf("#BAUHOF", "Industriestr. 99", "Farbe | 9.00"))
        assertEquals("MUBA AG", shopOf("MUBA AG", "Farbe | 9.00"))
        assertEquals("McMuster", shopOf("#MCMUSTER", "McMuster Restaurants", "Menu | 9.00"))
        assertEquals("Dorfladen", shopOf("#dorfladen", "Dorfladen Birkenau", "Brot | 3.20"))
        assertEquals("dorfladen", shopOf("#dorfladen", "Brot | 3.20"))
    }

    @Test
    fun aHeadWithoutANameGivesNoShop() {
        assertNull(shopOf("Quittung", "Lindenweg 12", "8099 Musterwil", "www.example.org", "Brot | 3.20"))
    }

    @Test
    fun theModelsShopHasToStandOnTheReceipt() {
        val reading = read("#Herbstaktion", "Beispiel Drogerie, Marktgasse 3", "Seife | 3.20", "Total | 3.20")
        assertEquals("Herbstaktion", reading.payee)
        assertEquals("Beispiel Drogerie", reading.refined(ReceiptGuess("Beispiel Drogerie", null, null)).payee)
        assertEquals("Herbstaktion", reading.refined(ReceiptGuess("Muster Apotheke", null, null)).payee)
        assertEquals("Herbstaktion", reading.refined(ReceiptGuess("", null, null)).payee)
    }

    @Test
    fun aShopOnlyTheModelSeesInThePictureIsTaken() {
        val reading = read("Lindenweg 12", "8099 Musterwil", "Total | 3.20")
        assertNull(reading.payee)
        assertEquals("Muster Apotheke", reading.refined(ReceiptGuess("Muster Apotheke", null, null)).payee)
    }

    @Test
    fun theModelOnlyDecidesBetweenAmountsThatWereRead() {
        val named = read("Käse | 14.60", "Total | 25.30")
        assertEquals(2530, named.refined(ReceiptGuess(null, null, "14.60")).amount?.minor)
        val guessed = read("Käse | 14.60", "Brot | 10.70", "Verrechnet | 12.30")
        assertEquals(1460, guessed.amount?.minor)
        assertEquals(1230, guessed.refined(ReceiptGuess(null, null, "CHF 12.30")).amount?.minor)
        assertEquals(1460, guessed.refined(ReceiptGuess(null, null, "99.00")).amount?.minor)
        assertEquals(1460, guessed.refined(ReceiptGuess(null, null, "unknown")).amount?.minor)
    }

    @Test
    fun theModelOnlyDecidesBetweenDatesThatWereRead() {
        val open = read("01.12.2026", "14.12.2026")
        assertEquals("2026-12-01", open.date)
        assertEquals("2026-12-14", open.refined(ReceiptGuess(null, "2026-12-14", null)).date)
        assertEquals("2026-12-01", open.refined(ReceiptGuess(null, "2026-12-20", null)).date)
        val named = read("Datum 01.12.2026", "14.12.2026")
        assertEquals("2026-12-01", named.refined(ReceiptGuess(null, "2026-12-14", null)).date)
    }

    @Test
    fun aLongReceiptIsShortenedForTheModel() {
        val lines = listOf("Laden am Markt") + List(300) { "Artikel Nummer $it | 1.00" } + "Total | 300.00"
        val prompt = read(*lines.toTypedArray()).promptText
        assertTrue(prompt.length < 3_100)
        assertTrue(prompt.startsWith("Laden am Markt\n"))
        assertTrue(prompt.endsWith("Total  300.00"))
        assertEquals("Laden\nTotal  3.00", read("Laden", "Total | 3.00").promptText)
    }
}
