package ch.orellbuehler.hauswart.feature.inventory

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.Asset
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * What a camera read: the contents of barcodes and QR codes, the lines of text it recognised, and the words the system has for what
 * is in the picture (English nouns such as "dishwasher"; only the system's own camera search gives them).
 */
data class CameraReading(
    val codes: List<String> = emptyList(),
    val texts: List<String> = emptyList(),
    val labels: List<String> = emptyList(),
)

/** An asset a camera reading stands for, as a search result shows it. */
data class AssetMatch(
    val id: String,
    val kind: String,
    val title: String,
    /** Room, car, plate, manufacturer and model. */
    val subtitle: String,
)

/** Shorter numbers count only when a code or a line of text is nothing but them. */
private const val MIN_PART = 5

/** From this length a number may sit anywhere inside a code (a GS1 code strings its parts together without a separator). */
private const val MIN_INSIDE_CODE = 8

/** Letters and digits that a camera takes for each other are compared as one only in numbers at least this long. */
private const val MIN_LOOKALIKE = 6

private const val MIN_WORD = 2
private const val MIN_LABEL = 4

private const val LOOKALIKE_FROM = "OQILSBZG"
private const val LOOKALIKE_TO = "00115826"

/**
 * Letters and digits only, in capitals, and where a number could begin or end in the original: at a separator or where letters
 * and digits meet. Without that "12345" would be found in the middle of "9912345678".
 */
private class Compact(
    text: String,
    lookalikes: Boolean = false,
) {
    val value: String
    private val edges: BooleanArray

    init {
        val chars = StringBuilder()
        val cuts = ArrayList<Boolean>()
        var separated = true
        for (raw in text) {
            if (!raw.isLetterOrDigit()) {
                separated = true
                continue
            }
            val upper = raw.uppercaseChar()
            val at = if (lookalikes) LOOKALIKE_FROM.indexOf(upper) else -1
            val char = if (at >= 0) LOOKALIKE_TO[at] else upper
            cuts += separated || chars.last().isDigit() != char.isDigit()
            chars.append(char)
            separated = false
        }
        value = chars.toString()
        edges = BooleanArray(value.length + 1) { it == value.length || cuts[it] }
    }

    fun holds(part: String): Boolean {
        if (part.isEmpty()) return false
        var at = value.indexOf(part)
        while (at >= 0) {
            if (edges[at] && edges[at + part.length]) return true
            at = value.indexOf(part, at + 1)
        }
        return false
    }
}

private fun compact(text: String?): String = if (text == null) "" else Compact(text).value

private fun words(text: String?): List<String> =
    text
        .orEmpty()
        .lowercase()
        .split(Regex("[^\\p{L}\\p{N}]+"))
        .filter { it.isNotEmpty() }

private fun List<String>.holdsPhrase(phrase: List<String>): Boolean =
    phrase.isNotEmpty() && phrase.size <= size && (0..size - phrase.size).any { subList(it, it + phrase.size) == phrase }

/** The slug of the address on a label printed by hauswart (`https://<server>/d/<slug>`, whatever the server is called today). */
private fun labelSlug(code: String): String? {
    val text = code.trim()
    if (!text.startsWith("http://", ignoreCase = true) && !text.startsWith("https://", ignoreCase = true)) return null
    val path = text.substringAfter("://").substringBefore('#').substringBefore('?')
    val parts = path.split('/').drop(1).filter { it.isNotEmpty() }
    return if (parts.size == 2 && parts[0] == "d") parts[1] else null
}

private fun isProductCode(number: String): Boolean = number.length >= MIN_INSIDE_CODE && number.all { it.isDigit() }

/** A product code of 12 digits is the same as the one of 13 or 14 with zeros in front. */
private fun sameNumber(
    a: String,
    b: String,
): Boolean = a == b || (isProductCode(a) && isProductCode(b) && a.trimStart('0') == b.trimStart('0'))

private class Reading(
    reading: CameraReading,
) {
    private val slugs = reading.codes.mapNotNull(::labelSlug).toSet()
    private val codes =
        reading.codes
            .filter { labelSlug(it) == null }
            .map { Compact(it) }
            .filter { it.value.isNotEmpty() }
    private val lines = reading.texts.map { Compact(it) }.filter { it.value.isNotEmpty() }
    private val lookalikes = reading.texts.map { Compact(it, lookalikes = true) }.filter { it.value.isNotEmpty() }
    private val textWords = reading.texts.map(::words)
    private val labelWords = reading.labels.map(::words)

    private fun inCode(number: String): Boolean =
        codes.any {
            sameNumber(it.value, number) ||
                (number.length >= MIN_INSIDE_CODE && number in it.value) ||
                (number.length >= MIN_PART && it.holds(number))
        }

    private fun inText(number: String): Boolean =
        lines.any { sameNumber(it.value, number) || (number.length >= MIN_PART && it.holds(number)) }

    private fun almostInText(raw: String): Boolean {
        val number = Compact(raw, lookalikes = true).value
        return number.length >= MIN_LOOKALIKE && lookalikes.any { it.holds(number) }
    }

    /** How sure it is that this is the very asset: its own label, a number that belongs to it, or that number misread. 0: not. */
    fun certainty(asset: Asset): Int {
        if (asset.qrSlug in slugs) return 5
        val serial = compact(asset.serialNumber)
        val barcode = compact(asset.barcode)
        val plate = compact(asset.vehicle?.plate)
        return when {
            serial.isNotEmpty() && (inCode(serial) || inText(serial)) -> 4
            barcode.isNotEmpty() && (inCode(barcode) || inText(barcode)) -> 3
            plate.isNotEmpty() && lines.any { it.value == plate } -> 3
            almostInText(asset.serialNumber.orEmpty()) -> 2
            else -> 0
        }
    }

    private fun named(value: String?): Boolean {
        val phrase = words(value)
        return phrase.sumOf { it.length } >= MIN_WORD && (textWords + labelWords).any { it.holdsPhrase(phrase) }
    }

    private fun labelled(value: String?): Boolean {
        val own = words(value)
        return labelWords.any { label -> label.sumOf { it.length } >= MIN_LABEL && own.holdsPhrase(label) }
    }

    private fun modelRead(asset: Asset): Boolean {
        val model = compact(asset.model)
        val number = model.length >= MIN_PART && model.any { it.isDigit() }
        return (number && (codes + lines).any { it.holds(model) }) || named(asset.model)
    }

    /** How much speaks for an asset of this kind: its model on the type plate, its brand, its name or what the system sees. */
    fun likeness(asset: Asset): Int {
        var score = 0
        if (modelRead(asset)) score += 4
        if (named(asset.manufacturer)) score += 2
        if (named(asset.name) || labelled(asset.name) || labelled(asset.species)) score += 2
        if (named(asset.category) || labelled(asset.category)) score += 1
        return score
    }
}

/**
 * The assets a camera reading stands for, best first. When a label printed by hauswart, a serial number, a barcode or a number plate
 * was read, only the assets it belongs to (several devices of one model share a barcode); otherwise those whose model, brand, name or
 * category was seen. Archived assets are left out.
 */
fun matchAssets(
    assets: List<Asset>,
    reading: CameraReading,
): List<Asset> {
    val read = Reading(reading)
    val here = assets.filter { it.archivedAt == null }

    fun best(score: (Asset) -> Int): List<Asset> =
        here
            .map { it to score(it) }
            .filter { it.second > 0 }
            .sortedWith(compareByDescending<Pair<Asset, Int>> { it.second }.thenBy { it.first.name.lowercase() })
            .map { it.first }
    return best(read::certainty).ifEmpty { best(read::likeness) }
}

/** The one asset whose printed label was scanned. */
internal fun labelledAsset(
    assets: List<Asset>,
    code: String,
): Asset? = labelSlug(code)?.let { slug -> assets.firstOrNull { it.qrSlug == slug } }

/** What a scanned code puts into a field: its text without the control characters that separate the parts of a GS1 code. */
fun scannedCode(code: String): String = code.filterNot { it.isISOControl() }.trim()

private val SERIAL_LABEL =
    Regex(
        "^\\s*(?:s\\s*/\\s*n|" +
            "(?:s\\.\\s*n\\.?|sn|snr|" +
            "ser(?:ial|ie|ien)?[\\s.\\-]*(?:number|nummer|num|no|nr)|serial|" +
            "fabr?(?:ik)?[\\s.\\-]*(?:nummer|no|nr))" +
            "(?=$|[^A-Za-z0-9]))[\\s.:#]*",
        RegexOption.IGNORE_CASE,
    )

/**
 * The serial number in a recognised text: what follows "S/N", "Serial No." or "Seriennummer" (on the same line or the next one),
 * else the first line with a digit, else the first line.
 */
fun scannedSerial(text: String): String {
    val lines = text.lines().map { scannedCode(it) }.filter { it.isNotEmpty() }
    lines.forEachIndexed { index, line ->
        val label = SERIAL_LABEL.find(line) ?: return@forEachIndexed
        val rest = line.substring(label.range.last + 1).trim()
        val value = rest.ifEmpty { lines.getOrNull(index + 1).orEmpty() }
        if (value.any { it.isDigit() }) return numberAtStart(value)
    }
    return lines.firstOrNull { line -> line.any { it.isDigit() } } ?: lines.firstOrNull().orEmpty()
}

/** "SN 1234 5678 Made in Italy" is the number up to the first word without a digit after it. */
private fun numberAtStart(text: String): String {
    val taken = mutableListOf<String>()
    var number = false
    for (word in text.split(Regex("\\s+"))) {
        val digits = word.any { it.isDigit() }
        if (number && !digits) break
        number = number || digits
        taken += word
    }
    return taken.joinToString(" ")
}

internal fun assetMatch(
    asset: Asset,
    today: String,
): AssetMatch {
    val row = assetRow(asset, today, showRoom = true)
    return AssetMatch(row.id, row.kind, row.name, row.subtitle)
}

/**
 * Finds assets for the system: its camera search and its shortcuts ask while the app is closed, so this reads the copy on the
 * device and asks the server only when there is none. Nobody signed in, or no copy and no server: nothing is found.
 */
class AssetFinder(
    private val app: HauswartApp,
) {
    /** What the camera sees, at most [limit] assets. */
    fun matching(
        reading: CameraReading,
        limit: Int,
        onDone: (List<AssetMatch>) -> Unit,
    ) = answer(onDone) { matchAssets(it, reading).take(limit) }

    /** The assets with these ids, as far as they are still there. */
    fun withIds(
        ids: List<String>,
        onDone: (List<AssetMatch>) -> Unit,
    ) = answer(onDone) { all -> all.filter { it.id in ids } }

    /** The assets a typed text finds, as the inventory's own search does; all of them for an empty text. */
    fun named(
        text: String,
        limit: Int,
        onDone: (List<AssetMatch>) -> Unit,
    ) = answer(onDone) { all ->
        filterAssets(all, AssetFilter(query = text), app.household.today()).sortedBy { it.name.lowercase() }.take(limit)
    }

    private fun answer(
        onDone: (List<AssetMatch>) -> Unit,
        choose: (List<Asset>) -> List<Asset>,
    ) {
        app.background.launch {
            val today = app.household.today()
            onDone(choose(keptAssets(app)).map { assetMatch(it, today) })
        }
    }
}

/** Every asset as the device's copy has it, else from the server; empty when neither has an answer. */
internal suspend fun keptAssets(app: HauswartApp): List<Asset> {
    if (!app.session.state.value.signedIn) return emptyList()
    val kept = app.offline.load(InventoryKeys.ASSETS_ALL.name, InventoryKeys.ASSETS_ALL.serializer)
    if (kept != null) return kept.value
    return try {
        fetchAllAssets(app)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        // The camera then finds nothing, and the search that follows a scan in the app says itself that the server is missing.
        emptyList()
    }
}
