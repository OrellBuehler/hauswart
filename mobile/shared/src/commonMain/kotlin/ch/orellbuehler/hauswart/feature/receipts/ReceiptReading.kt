package ch.orellbuehler.hauswart.feature.receipts

import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.feature.costs.COST_PAYEE_MAX
import ch.orellbuehler.hauswart.feature.costs.MAX_COST_MINOR
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * A piece of text the phone recognised on a receipt and where it stands: the middles of its left and its right edge and its height,
 * as parts of the page, counted from the top left.
 */
data class ReceiptText(
    val text: String,
    val leftX: Double,
    val leftY: Double,
    val rightX: Double,
    val rightY: Double,
    val height: Double,
    val page: Int = 0,
)

/** An amount printed on a receipt. [currency] is null when none stands next to it. */
internal data class ReceiptAmount(
    val minor: Long,
    val currency: String?,
)

/** What a language model on the device made of the same receipt, as it wrote it. It only counts where the text says the same. */
data class ReceiptGuess(
    val payee: String?,
    /** `YYYY-MM-DD` */
    val date: String?,
    val amount: String?,
)

/** What a receipt says about the entry. A part that was not found is null. */
class ReceiptReading internal constructor(
    val payee: String?,
    val date: String?,
    internal val amount: ReceiptAmount?,
    /** The amount stands in a row that names it (total, to pay), so it is not a guess. */
    internal val amountNamed: Boolean,
    /** The date stands next to its name or to a time. */
    internal val dateNamed: Boolean,
    internal val amounts: List<ReceiptAmount>,
    internal val dates: List<String>,
    /** The rows of the receipt from top to bottom. */
    internal val rows: List<String>,
) {
    /** Whether anything was found that a form can take. */
    val isEmpty: Boolean get() = payee == null && date == null && amount == null

    /**
     * The text for a language model with a small window: the head, where the shop stands, and the end, where the total stands. The
     * middle of a long receipt is left out.
     */
    val promptText: String
        get() {
            val all = rows.joinToString("\n")
            if (all.length <= PROMPT_HEAD + PROMPT_TAIL) return all
            return all.take(PROMPT_HEAD).substringBeforeLast('\n') + "\n...\n" + all.takeLast(PROMPT_TAIL).substringAfter('\n')
        }

    /**
     * The reading with what the language model made of the receipt. A small model reads names well and numbers badly, so its shop wins
     * when the receipt says it, its date and its amount only decide between those that were found, and only where no row named one.
     */
    fun refined(guess: ReceiptGuess): ReceiptReading {
        val shop = guess.payee?.let(::cleanShop)?.takeIf { payee == null || saidIn(it) }
        val day = guess.date?.trim()?.takeIf { it in dates }
        val sum = if (amountNamed) null else guess.amount?.let(::amountSaid)
        return ReceiptReading(
            payee = shop ?: payee,
            date = if (dateNamed) date else day ?: date,
            amount = sum ?: amount,
            amountNamed = amountNamed,
            dateNamed = dateNamed,
            amounts = amounts,
            dates = dates,
            rows = rows,
        )
    }

    private fun saidIn(shop: String): Boolean {
        val said = plainLetters(rows.joinToString(" ")).split(NO_WORD).toSet()
        val words = plainLetters(shop).split(NO_WORD).filter { it.length > 2 }
        return words.isNotEmpty() && words.all { it in said }
    }

    private fun amountSaid(text: String): ReceiptAmount? {
        val found = amountsIn(maskDates(text), loose = true).firstOrNull() ?: return null
        return amounts.firstOrNull { it.minor == found.minor }
    }

    private companion object {
        const val PROMPT_HEAD = 1_200
        const val PROMPT_TAIL = 1_800
    }
}

/**
 * Reads shop, date and amount from the recognised [texts] of a receipt. [currency] is the household's: a receipt that prints two
 * currencies is read in this one. Nothing after [today] is taken as the date of a purchase.
 */
fun readReceipt(
    texts: List<ReceiptText>,
    currency: String,
    today: String,
): ReceiptReading {
    val rows = rowsOf(texts)
    val lines = rows.map { row -> Line(row.joinToString(COLUMN) { withThousands(it.text.trim()) }) }
    val total = totalOf(lines, currency)
    val dates = datesOf(lines, today)
    val best = dates.maxByOrNull { it.score }?.takeIf { it.score >= 0 }
    return ReceiptReading(
        payee = shopOf(rows, lines),
        date = best?.date,
        amount = total?.amount,
        amountNamed = total?.named ?: false,
        dateNamed = best != null && best.score > 0,
        amounts = lines.flatMap { it.amounts }.distinct(),
        dates = dates.map { it.date }.distinct(),
        rows = lines.map { it.text },
    )
}

/** Between two pieces of a row, so an amount is never put together from two columns. */
private const val COLUMN = "  "

private class PlacedText(
    val text: String,
    val x: Double,
    val y: Double,
    val height: Double,
)

/** One printed line in the forms the rules need. */
private class Line(
    val text: String,
) {
    val plain: String = plainLetters(text)
    val withoutDates: String = maskDates(text)
    val amounts: List<ReceiptAmount> = amountsIn(withoutDates)
}

/**
 * The pieces of text as printed lines. A photo is rarely straight and the name and the price of an article are recognised as two
 * pieces, so the tilt is measured on the long pieces first and taken out of the heights.
 */
private fun rowsOf(texts: List<ReceiptText>): List<List<PlacedText>> =
    texts.filter { it.text.isNotBlank() }.groupBy { it.page }.entries.sortedBy { it.key }.flatMap { (_, page) ->
        val tilt = tiltOf(page)
        val rows = mutableListOf<MutableList<PlacedText>>()
        val placed =
            page.map {
                val x = (it.leftX + it.rightX) / 2
                PlacedText(it.text, it.leftX, (it.leftY + it.rightY) / 2 - tilt * x, it.height)
            }
        for (piece in placed.sortedBy { it.y }) {
            val row = rows.filter { overlap(it, piece) >= HALF }.maxByOrNull { overlap(it, piece) }
            if (row == null) rows += mutableListOf(piece) else row += piece
        }
        rows.map { row -> row.sortedBy { it.x } }
    }

private const val HALF = 0.5

/** How much of the smaller height two pieces share. */
private fun overlap(
    row: List<PlacedText>,
    piece: PlacedText,
): Double {
    val y = row.sumOf { it.y } / row.size
    val height = row.sumOf { it.height } / row.size
    val shared = (height + piece.height) / 2 - abs(y - piece.y)
    return min(shared, min(height, piece.height)) / max(min(height, piece.height), 1e-6)
}

private fun tiltOf(page: List<ReceiptText>): Double {
    val slopes =
        page
            .filter { it.rightX - it.leftX > 4 * it.height }
            .map { (it.rightY - it.leftY) / (it.rightX - it.leftX) }
            .sorted()
    return if (slopes.isEmpty()) 0.0 else slopes[slopes.size / 2]
}

// ---- amounts

private const val CURRENCY = "CHF|SFR|EUR|EURO|USD|GBP|€|\\$|£"
private val CURRENCY_BEFORE = Regex("($CURRENCY|S?Fr\\.?)\\s?:?\\s{0,3}$", RegexOption.IGNORE_CASE)
private val CURRENCY_AFTER = Regex("^\\s?($CURRENCY|S?Fr\\b)", RegexOption.IGNORE_CASE)
private val CURRENCY_ALONE = Regex("(?:^|[^A-Z])($CURRENCY)(?![A-Z])", RegexOption.IGNORE_CASE)

/** "1'234.50", "1.234,50", "23,43", "25.-"; what stands before and after it decides whether it is an amount. */
private val AMOUNT = Regex("(\\d{1,3}(?:['’`´]\\d{3})+|\\d{1,3}(?:[.,]\\d{3})+(?=[.,]\\d{2})|\\d{1,6})[.,](\\d{2}|--?|[–—])")

/** The same with what the recognition does to a hard to read total: a space after the separator, a space between thousands. */
private val LOOSE_AMOUNT = Regex("(\\d{1,3}(?:[ '’`´]\\d{3})+|\\d{1,6})\\s?[.,]\\s?(\\d{2}|--?|[–—])")
private val WHOLE_AMOUNT = Regex("(?:$CURRENCY|S?Fr\\.?)\\s?(\\d{1,6})(?![\\d.,'’])", RegexOption.IGNORE_CASE)
private val UNIT = Regex("^\\s?(?:%|kg|g|l|lt|ml|cl|dl|m|cm|mm|km|m2|stk|st|kwh|uhr|h)(?![\\p{L}\\d])", RegexOption.IGNORE_CASE)
private val DIGIT_AFTER = Regex("^[.,:]?\\d")
private val DIGIT_BEFORE = Regex("\\d[.,:'’]?$")
private val MINUS_BEFORE = Regex("(?:^|\\s|[A-Z])[-–−]\\s?$")
private val MINUS_AFTER = Regex("^\\s?[-–−](?:\\s|$)")

private val SPACED_THOUSANDS = Regex("(^|(?:$CURRENCY|S?Fr\\.?) ?)(\\d{1,3}) (\\d{3})(?=[.,]\\d{2}(?:\\D|$))", RegexOption.IGNORE_CASE)

/** "CHF 1 234.50" with a sign between the thousands, only where the number stands alone: "2 500.00" in a row may be two of something. */
private fun withThousands(piece: String): String =
    SPACED_THOUSANDS.replace(piece) { m -> m.groupValues.let { "${it[1]}${it[2]}'${it[3]}" } }

/** The positive amounts of a row; what is taken off (a discount, the change) carries a minus and is left out. */
private fun amountsIn(
    text: String,
    loose: Boolean = false,
): List<ReceiptAmount> {
    val found = (if (loose) LOOSE_AMOUNT else AMOUNT).findAll(text).mapNotNull { amountOf(text, it) }.toList()
    if (found.isNotEmpty() || !loose) return found
    return WHOLE_AMOUNT
        .findAll(text)
        .mapNotNull { match ->
            val whole = match.groupValues[1].toLong()
            if (whole == 0L) null else ReceiptAmount(whole * 100, currencyIn(match.value))
        }.toList()
}

private fun amountOf(
    text: String,
    match: MatchResult,
): ReceiptAmount? {
    val before = text.substring(0, match.range.first)
    val after = text.substring(match.range.last + 1)
    val (whole, fraction) = match.destructured
    val dashes = !fraction.first().isDigit()
    if (DIGIT_BEFORE.containsMatchIn(before) || DIGIT_AFTER.containsMatchIn(after) || UNIT.containsMatchIn(after)) return null
    if (MINUS_BEFORE.containsMatchIn(before) || (!dashes && MINUS_AFTER.containsMatchIn(after))) return null
    val minor = whole.filter { it.isDigit() }.toLong() * 100 + if (dashes) 0 else fraction.toLong()
    if (minor == 0L || minor > MAX_COST_MINOR) return null
    val currency =
        CURRENCY_BEFORE.find(before)?.let { currencyIn(it.value) }
            ?: CURRENCY_AFTER.find(after)?.let { currencyIn(it.value) }
    return ReceiptAmount(minor, currency)
}

private fun currencyIn(text: String): String? {
    val upper = text.uppercase()
    return when {
        "CHF" in upper || "FR" in upper -> "CHF"
        "EUR" in upper || "€" in upper -> "EUR"
        "USD" in upper || "$" in upper -> "USD"
        "GBP" in upper || "£" in upper -> "GBP"
        else -> null
    }
}

// ---- the total

private val TOTAL_WORD = "t[o0]ta[l1i|]e?"

/** The row that says what is to be paid. */
private val TO_PAY =
    Regex(
        "zu (?:be)?zahlen|zahl(?:ungs)?betrag|rechnungs(?:betrag|total|summe)|gesamt(?:betrag|total|summe)|end(?:betrag|summe|total)|" +
            "a payer|montant (?:du|total)|da pagare|importo (?:totale|dovuto)|amount (?:due|payable)|grand total|" +
            "$TOTAL_WORD (?:due|ttc|inkl|incl|complessivo|fattura|general)",
    )
private val TOTAL = Regex("(?:^|[^a-z])(?:$TOTAL_WORD|summe|gesamt|somme|brutto(?:betrag|total|summe))(?![a-z])")
private val AMOUNT_NAMED = Regex("(?:^|[^a-z])(?:betrag|montant|importo|amount|saldo)(?![a-z])")
private val PART_OF_TOTAL =
    Regex(
        "zwischen ?(?:total|summe)|sub ?-?total|sous ?-?total|teil(?:betrag|summe)|exkl|excl|ohne mwst|hors (?:tva|taxe)|" +
            "(?:^|[^a-z])(?:netto|ht|imponibile)(?![a-z])|rabatt|gespart|ersparnis|vorteil|punkte|rabais|sconto|risparmi|remise|" +
            "economis|you saved|savings|discount|points|trinkgeld|artikel(?:anzahl)?(?![a-z])",
    )
private val TAX = Regex("(?:^|[^a-z])(?:mwst|mehrwertsteuer|ust|steuer|tva|iva|vat|tax)(?![a-z])")
private val WITH_TAX = Regex("inkl|incl|ttc|brutto|compris|compresa|inbegriffen")
private val CASH =
    Regex("(?:^|[^a-z])(?:bar|gegeben|geg|erhalten|cash|especes|recu|contanti|contante|tendered)(?![a-z])")
private val CHANGE = Regex("ruckgeld|retour|zuruck|wechselgeld|(?:^|[^a-z])(?:resto|rendu|change|monnaie)(?![a-z])")
private val CARD =
    Regex(
        "(?:^|[^a-z])(?:visa|mastercard|maestro|twint|karte|kreditkarte|debit|debitkarte|kredit|credit|carte|carta|postcard|" +
            "postfinance|v ?pay|amex|american express|apple pay|google pay|ec|girocard|kartenzahlung)(?![a-z])",
    )

private val AFTER_DISCOUNT = Regex("(?:nach|abzug|abzgl|abzuglich|apres|after) (?:\\S+ )?(?:rabatt|rabais|remise|discount)")

/** The headings of the columns of articles hold the word for the total as well. */
private val HEADING = Regex("preis|menge|anzahl|(?:^|[^a-z])(?:anz|qty|prix|prezzo|price|einzel)(?![a-z])")

private const val RANK_TO_PAY = 4
private const val RANK_TOTAL = 3
private const val RANK_TOTAL_IN_TABLE = 2
private const val RANK_AMOUNT = 1

private class Total(
    val amount: ReceiptAmount,
    val named: Boolean,
)

private class TotalCandidate(
    val amount: ReceiptAmount,
    val rank: Int,
    val index: Int,
)

/**
 * The amount that was paid: the row that names it best, and among equals the amount the rest of the receipt confirms (the card
 * payment, the cash less the change). Without such a row it is the card payment, else the largest amount, which is a guess.
 */
private fun totalOf(
    lines: List<Line>,
    currency: String,
): Total? {
    val named = lines.flatMapIndexed { index, line -> namedAmounts(lines, index, line, currency) }
    val best =
        named.maxWithOrNull(
            compareBy<TotalCandidate> { it.rank }
                .thenBy { confirmations(lines, it) > 0 }
                .thenBy { it.amount.currency == null || it.amount.currency == currency }
                .thenBy { confirmations(lines, it) }
                .thenBy { it.index },
        )
    if (best != null) return Total(best.amount.withCurrencyOf(lines, currency), named = best.rank > RANK_AMOUNT)
    val card = lines.lastOrNull { CARD.containsMatchIn(it.plain) && it.amounts.isNotEmpty() }
    val guess =
        card?.amounts?.let { pick(it, currency) }
            ?: lines
                .filterNot { PART_OF_TOTAL.containsMatchIn(it.plain) || CASH.containsMatchIn(it.plain) || CHANGE.containsMatchIn(it.plain) }
                .flatMap { it.amounts }
                .maxByOrNull { it.minor }
    return guess?.let { Total(it.withCurrencyOf(lines, currency), named = false) }
}

private fun namedAmounts(
    lines: List<Line>,
    index: Int,
    line: Line,
    currency: String,
): List<TotalCandidate> {
    val rank = rankOf(line.plain)
    if (rank == 0) return emptyList()
    val here = line.amounts.ifEmpty { amountsIn(line.withoutDates, loose = true) }
    val headsAnAmount = line.withoutDates == line.text && !HEADING.containsMatchIn(line.plain)
    val amounts =
        here.ifEmpty {
            if (headsAnAmount) {
                amountAlone(lines.getOrNull(index + 1))
            } else {
                emptyList()
            }
        }
    if (amounts.isEmpty()) return emptyList()
    val picked = pick(amounts, currency)
    val sameCurrency = amounts.filter { it.currency == picked.currency || it.currency == null }.distinct()
    val inTable = rank == RANK_TOTAL && sameCurrency.size > 1
    val shown = picked.copy(currency = picked.currency ?: CURRENCY_ALONE.find(line.withoutDates)?.let { currencyIn(it.value) })
    return listOf(TotalCandidate(shown, if (inTable) RANK_TOTAL_IN_TABLE else rank, index))
}

private fun rankOf(plain: String): Int {
    val ofTax = TAX.containsMatchIn(plain) && !WITH_TAX.containsMatchIn(plain)
    val ofPart = PART_OF_TOTAL.containsMatchIn(plain) && !AFTER_DISCOUNT.containsMatchIn(plain)
    if (ofTax || ofPart || CHANGE.containsMatchIn(plain)) return 0
    return when {
        TO_PAY.containsMatchIn(plain) -> RANK_TO_PAY
        TOTAL.containsMatchIn(plain) -> RANK_TOTAL
        AMOUNT_NAMED.containsMatchIn(plain) -> RANK_AMOUNT
        else -> 0
    }
}

/** The amount of a line that holds nothing else: large totals are often set below their name. */
private fun amountAlone(line: Line?): List<ReceiptAmount> {
    if (line == null || line.amounts.size != 1) return emptyList()
    val letters = CURRENCY_ALONE.replace(line.text, "").count { it.isLetter() }
    return if (letters == 0) line.amounts else emptyList()
}

/** One amount of a row: the household's currency before another one, then the largest (net, tax and gross stand side by side). */
private fun pick(
    amounts: List<ReceiptAmount>,
    currency: String,
): ReceiptAmount =
    amounts
        .filter { it.currency == currency }
        .ifEmpty { amounts.filter { it.currency == null } }
        .ifEmpty { amounts }
        .maxBy { it.minor }

/** How often the rest of the receipt says the amount: the same number in other rows, more for a payment, most for cash less change. */
private fun confirmations(
    lines: List<Line>,
    candidate: TotalCandidate,
): Int {
    val minor = candidate.amount.minor
    val rows =
        lines.withIndex().sumOf { (index, line) ->
            when {
                index == candidate.index || line.amounts.none { it.minor == minor } -> 0
                CARD.containsMatchIn(line.plain) || CASH.containsMatchIn(line.plain) -> 2
                else -> 1
            }
        }
    val given = lines.filter { CASH.containsMatchIn(it.plain) }.flatMap { line -> line.amounts.map { it.minor } }
    val change = lines.filter { CHANGE.containsMatchIn(it.plain) }.flatMap { digitsOf(it) }
    return rows + if (given.any { g -> change.any { g - it == minor } }) 3 else 0
}

/** The amounts of a row whatever their sign: change is printed both ways. */
private fun digitsOf(line: Line): List<Long> =
    AMOUNT
        .findAll(line.withoutDates)
        .mapNotNull { match ->
            val (whole, fraction) = match.destructured
            if (fraction.first().isDigit()) whole.filter { it.isDigit() }.toLong() * 100 + fraction.toLong() else null
        }.toList()

/** The currency of an amount that stands alone: the household's when the receipt names it or none, else the only one it names. */
private fun ReceiptAmount.withCurrencyOf(
    lines: List<Line>,
    household: String,
): ReceiptAmount {
    if (currency != null) return this
    val said = lines.flatMap { line -> CURRENCY_ALONE.findAll(line.text).mapNotNull { currencyIn(it.value) } }.toSet()
    return copy(currency = if (said.isEmpty() || household in said || said.size > 1) household else said.first())
}

// ---- the date

private class FoundDate(
    val date: String,
    val score: Int,
)

private val NUMBER_DATE = Regex("(\\d{1,2}) ?[./-] ?(\\d{1,2}) ?[./-] ?(20\\d{2}(?=\\D|$|\\d{1,2}:\\d{2})|\\d{2}(?=\\D|$|\\d{1,2}:\\d{2}))")
private val ISO_DATE = Regex("(20\\d{2})-(\\d{2})-(\\d{2})(?!\\d)")
private const val MONTH_NAMES =
    "jan|feb|fev|mar|apr|avr|mai|may|mag|jun|juin|giu|jul|juil|lug|aug|aou|ago|sep|set|oct|okt|ott|nov|dec|dez|dic"
private val WORD_DATE = Regex("(\\d{1,2})(?:\\.|er|st|nd|rd|th)? ?(marz|$MONTH_NAMES)[a-z]*\\.? ?(20\\d{2})")
private val ENGLISH_DATE = Regex("($MONTH_NAMES)[a-z]*\\.? (\\d{1,2})(?:st|nd|rd|th)?, ?(20\\d{2})")
private val TIME = Regex("\\d{1,2}[:.h]\\d{2}(?::\\d{2})?(?=\\D|$)")
private val DATE_NAMED = Regex("datum|(?:^|[^a-z])(?:date|data|kaufdatum)(?![a-z])")
private val DATE_OF_BILL = Regex("rechnungsdatum|belegdatum|date (?:de )?facture|invoice date|data fattura")
private val OTHER_DATE =
    Regex(
        "(?:^|[^a-z])(?:bis|until|jusqu)(?![a-z])|fallig|gultig|garantie|zeitraum|periode|valable|echeance|scadenza|valid|expir|" +
            "lieferdatum|mindestens|geburt|due date",
    )
private const val YEARS_BACK = 10

private fun datesOf(
    lines: List<Line>,
    today: String,
): List<FoundDate> {
    val found =
        lines.map { line -> line to datesIn(line.text).filter { it <= today && it.take(4).toInt() >= today.take(4).toInt() - YEARS_BACK } }
    val counts = found.flatMap { it.second }.groupingBy { it }.eachCount()
    return found.flatMap { (line, dates) ->
        val score =
            when {
                OTHER_DATE.containsMatchIn(line.plain) -> -5
                DATE_OF_BILL.containsMatchIn(line.plain) -> 8
                DATE_NAMED.containsMatchIn(line.plain) -> 6
                TIME.containsMatchIn(maskDates(line.text)) -> 4
                else -> 0
            }
        val oneOfSeveral = if (dates.size > 1) -1 else 0
        dates.map { FoundDate(it, score + if (score < 0) 0 else max(0, oneOfSeveral + min((counts[it] ?: 1) - 1, 1))) }
    }
}

private fun datesIn(text: String): List<String> {
    val plain = plainLetters(text)
    val iso = ISO_DATE.findAll(text).mapNotNull { m -> dateOf(m.groupValues[1], m.groupValues[2], m.groupValues[3]) }
    val numbers =
        NUMBER_DATE
            .findAll(ISO_DATE.replace(text) { "#".repeat(it.value.length) })
            .filterNot { DIGIT_BEFORE.containsMatchIn(text.substring(0, it.range.first)) }
            .mapNotNull(::numberDate)
    val words = WORD_DATE.findAll(plain).mapNotNull { m -> dateOf(m.groupValues[3], monthOf(m.groupValues[2]), m.groupValues[1]) }
    val english = ENGLISH_DATE.findAll(plain).mapNotNull { m -> dateOf(m.groupValues[3], monthOf(m.groupValues[1]), m.groupValues[2]) }
    return (iso + numbers + words + english).toList()
}

private fun numberDate(match: MatchResult): String? {
    val (day, month, year) = match.destructured
    val full = if (year.length == 2) "20$year" else year
    return dateOf(full, month, day) ?: dateOf(full, day, month)
}

private fun dateOf(
    year: String,
    month: String,
    day: String,
): String? = "$year-${month.padStart(2, '0')}-${day.padStart(2, '0')}".takeIf(Dates::isValid)

private fun monthOf(name: String): String =
    when (name.take(3)) {
        "jan" -> "1"
        "feb", "fev" -> "2"
        "mar" -> "3"
        "apr", "avr" -> "4"
        "mai", "may", "mag" -> "5"
        "jun", "giu" -> "6"
        "jul", "lug" -> "7"
        "aug", "aou", "ago" -> "8"
        "sep", "set" -> "9"
        "oct", "okt", "ott" -> "10"
        "nov" -> "11"
        "dec", "dez", "dic" -> "12"
        else ->
            if (name.startsWith("jui")) {
                if (name.startsWith("juil")) {
                    "7"
                } else {
                    "6"
                }
            } else {
                ""
            }
    }

/** Dates and times hold the same signs as amounts, so they are taken out before amounts are looked for. */
private fun maskDates(text: String): String {
    val withoutIso = ISO_DATE.replace(text) { "#".repeat(it.value.length) }
    val withoutDates = NUMBER_DATE.replace(withoutIso) { if (numberDate(it) == null) it.value else "#".repeat(it.value.length) }
    return CLOCK.replace(withoutDates) { "#".repeat(it.value.length) }
}

private val CLOCK = Regex("\\d{1,2}:\\d{2}(?::\\d{2})?|\\d{1,2}[.h]\\d{2} ?Uhr")

// ---- the shop

private val NO_WORD = Regex("[^a-z0-9]+")
private const val HEAD_ROWS = 14
private const val SHORT_NAME = 4
private val NOT_A_SHOP =
    Regex(
        "strasse|(?:^|[^a-z])(?:\\S*str\\.|\\S*(?:weg|gasse|platz|allee|ring|quai|matte?|rain) ?\\d|rue|via|viale|piazza|avenue|chemin|" +
            "route|place|postfach|case postale|c/o)(?![a-z])|" +
            "(?:^|[^\\d])\\d{4,5} [a-z]{3}|www|http|@|\\.(?:ch|com|de|at|li|org|fr|it|net)(?![a-z])|" +
            "(?:^|[^a-z])(?:tel|telefon|telephone|fax|mwst|ust|uid|tva|iva|vat|che|steuer)(?![a-z])|ust-id|" +
            "(?:^|[^a-z])(?:rechnung|quittung|beleg|kassenbon|kassenzettel|kaufbeleg|bon|ticket|facture|fattura|scontrino|ricevuta|recu|" +
            "receipt|invoice|willkommen|herzlich|bienvenue|benvenuti|welcome|danke|vielen dank|merci|grazie|datum|date|data|zeit|" +
            "kasse|filiale|seite|page|kunde|kundennr|client|tisch|table|familie|herr|frau|fam|kopie|copie|original|kundenbeleg|" +
            "handlerbeleg|bestellung|offnungszeiten|artikel|bezeichnung|preis|betrag|total|summe|chf|eur|menge)(?![a-z])",
    )

/**
 * The shop: the largest print at the head of the receipt that is not an address, a number or a greeting. Between lines of one size
 * the first one wins.
 */
private fun shopOf(
    rows: List<List<PlacedText>>,
    lines: List<Line>,
): String? {
    val heights = rows.flatten().map { it.height }.sorted()
    if (heights.isEmpty()) return null
    val usual = max(heights[heights.size / 2], 1e-6)
    val end = lines.indexOfFirst { it.amounts.isNotEmpty() }.let { if (it <= 0) HEAD_ROWS else min(it, HEAD_ROWS) }
    val pieces = rows.take(end).flatMapIndexed { index, row -> row.map { index to it } }
    val best =
        pieces
            .filter { (_, piece) -> looksLikeAShop(piece.text) }
            .maxByOrNull { (index, piece) -> piece.height / usual - index * ROW_COSTS }
            ?: return null
    val name = cleanShop(best.second.text) ?: return null
    return inPrintedCase(name, lines)
}

/** How much larger a line has to be to win over the one above it. */
private const val ROW_COSTS = 0.12

private fun looksLikeAShop(text: String): Boolean {
    val letters = text.count { it.isLetter() }
    return letters >= 3 && letters > text.count { it.isDigit() } * 2 && !NOT_A_SHOP.containsMatchIn(plainLetters(text))
}

private fun cleanShop(text: String): String? =
    text
        .trim { !it.isLetterOrDigit() && it != '.' && it != ')' }
        .replace(Regex("\\s+"), " ")
        .take(COST_PAYEE_MAX)
        .takeIf { name -> name.count { it.isLetter() } >= 2 }

/**
 * A name in one case, as a logo prints it, the way the receipt writes it elsewhere, else in capitals with its long words in small
 * letters: "SONNMARKT" becomes "Sonnmarkt".
 */
private fun inPrintedCase(
    name: String,
    lines: List<Line>,
): String {
    val small = name.none { it.isUpperCase() }
    if (!small && name.any { it.isLowerCase() }) return name
    return name.split(' ').joinToString(" ") { word ->
        val elsewhere =
            lines
                .flatMap { it.text.split(' ', ',', '.') }
                .firstOrNull { it.equals(word, ignoreCase = true) && it.any(Char::isLowerCase) && it.first().isUpperCase() }
        elsewhere ?: if (small || word.count { it.isLetter() } <= SHORT_NAME) word else word.lowercase().replaceFirstChar { it.uppercase() }
    }
}

/** Small letters without accents, so "Rückgeld", "RUCKGELD" and "à payer" are found by one spelling. The length stays the same. */
internal fun plainLetters(text: String): String =
    buildString(text.length) {
        for (c in text.lowercase()) {
            append(
                when (c) {
                    'ä', 'à', 'â', 'á' -> 'a'
                    'ö', 'ô', 'ò', 'ó' -> 'o'
                    'ü', 'û', 'ù', 'ú' -> 'u'
                    'é', 'è', 'ê', 'ë' -> 'e'
                    'î', 'ï', 'ì', 'í' -> 'i'
                    'ç' -> 'c'
                    'ß' -> 's'
                    ' ', ' ' -> ' '
                    else -> c
                },
            )
        }
    }
