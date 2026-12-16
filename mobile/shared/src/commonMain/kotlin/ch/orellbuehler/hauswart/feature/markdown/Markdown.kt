package ch.orellbuehler.hauswart.feature.markdown

import ch.orellbuehler.hauswart.feature.docs.DOC_BASE_URL
import ch.orellbuehler.hauswart.feature.docs.DocLinkTarget
import ch.orellbuehler.hauswart.feature.docs.classifyDocLink

/** Blockquote and list levels that are kept; a line nested deeper is shown as plain text (the web allows 20). */
const val MARKDOWN_MAX_NESTING = 12

/** Emphasis characters (`*`, `_`, `~`) outside code that a text may hold; a text with more shows them as typed, so inline nesting stays shallow. */
const val MARKDOWN_MAX_EMPHASIS = 300

private const val MAX_SLUG = 64

/** How far the text of an image or the address behind it is looked for, so a hostile line of `![` cannot take quadratic time. */
private const val MAX_LINK_SPAN = 2000

/**
 * The text of a free-text field as the apps hand it to their Markdown renderer. It reads the way the
 * web's comment profile does, so the same text looks the same everywhere:
 *
 * - Raw HTML is text, never markup: a `<` that starts a tag, a closing tag, a comment or a processing
 *   instruction is escaped (`Filter <G4>` shows as typed). Autolinks like `<https://example.org>` stay.
 * - An image is a link to its address (alt text as the label), so reading a note loads nothing from outside.
 * - `[[slug]]` and `[[slug|label]]` link to the documentation page.
 * - Lines nested deeper than [MARKDOWN_MAX_NESTING] lose their first marker, so a hostile text cannot
 *   overflow the stack of the parser. A text with more than [MARKDOWN_MAX_EMPHASIS] emphasis characters
 *   outside code shows them as typed, for the same reason.
 *
 * Fenced code, indented code and code spans are left alone. Single line breaks and the look of headings are
 * the renderers' business (both apps show a line break as a line break and a heading as a bold line).
 */
fun markdownForDisplay(source: String): String {
    val lines =
        source
            .replace("\r\n", "\n")
            .replace('\r', '\n')
            .trimEnd()
            .split('\n')
            .dropWhile { it.isBlank() }
    val first = render(lines, Emphasis(escape = false))
    if (first.second <= MARKDOWN_MAX_EMPHASIS) return first.first
    return render(lines, Emphasis(escape = true)).first
}

private class Emphasis(
    val escape: Boolean,
    var count: Int = 0,
)

private fun render(
    lines: List<String>,
    emphasis: Emphasis,
): Pair<String, Int> {
    val out = ArrayList<String>(lines.size)
    var fence: Fence? = null
    var previousBlank = true
    var inIndentedCode = false
    for (raw in lines) {
        val open = fence
        if (open != null) {
            val quoteless = withoutQuote(raw)
            if (open.quoted && quoteless == null) {
                fence = null
            } else {
                out += raw
                if (closesFence(quoteless ?: raw, open)) fence = null
                continue
            }
        }
        val quoteless = withoutQuote(raw)
        val opening = openingFence(quoteless ?: raw)
        if (opening != null) {
            fence = Fence(opening.char, opening.length, quoteless != null)
            out += raw
            previousBlank = false
            inIndentedCode = false
            continue
        }
        val blank = raw.isBlank()
        if (blank) {
            out += raw
            previousBlank = true
            continue
        }
        inIndentedCode = indentOf(raw) >= 4 && (previousBlank || inIndentedCode)
        previousBlank = false
        out += if (inIndentedCode) raw else escapeLine(limitNesting(raw), emphasis)
    }
    return out.joinToString("\n") to emphasis.count
}

/**
 * What a tap on a link of a Markdown text does. A path of the app (`/docs/boiler`, as `[[boiler]]` and
 * written links have it) counts as a link of the documentation address, so every kind is decided by
 * [classifyDocLink]: a screen of the app, an attachment, the system (http, https, mailto, tel), or nothing.
 */
fun classifyMarkdownLink(
    url: String,
    serverUrl: String?,
): DocLinkTarget {
    val text = url.trim()
    if (text.startsWith("www.", ignoreCase = true)) return classifyDocLink("https://$text", serverUrl)
    val resolved = if (text.startsWith("/") && !text.startsWith("//")) DOC_BASE_URL.trimEnd('/') + text else text
    return classifyDocLink(resolved, serverUrl)
}

private class Fence(
    val char: Char,
    val length: Int,
    val quoted: Boolean = false,
)

/** [line] without its blockquote markers (`>` with up to three spaces before and one after, repeated); null when it has none. */
private fun withoutQuote(line: String): String? {
    var i = 0
    var quoted = false
    while (true) {
        var j = i
        while (j < line.length && j - i < 3 && line[j] == ' ') j++
        if (j >= line.length || line[j] != '>') break
        quoted = true
        i = j + 1
        if (i < line.length && line[i] == ' ') i++
    }
    return if (quoted) line.substring(i) else null
}

private fun indentOf(line: String): Int {
    var columns = 0
    for (c in line) {
        when (c) {
            ' ' -> columns++
            '\t' -> columns += 4
            else -> return columns
        }
    }
    return columns
}

private fun openingFence(line: String): Fence? {
    var i = 0
    while (i < line.length && i < 3 && line[i] == ' ') i++
    if (i >= line.length) return null
    val char = line[i]
    if (char != '`' && char != '~') return null
    var run = i
    while (run < line.length && line[run] == char) run++
    if (run - i < 3) return null
    if (char == '`' && line.indexOf('`', run) >= 0) return null
    return Fence(char, run - i)
}

private fun closesFence(
    line: String,
    fence: Fence,
): Boolean {
    var i = 0
    while (i < line.length && i < 3 && line[i] == ' ') i++
    var run = i
    while (run < line.length && line[run] == fence.char) run++
    if (run - i < fence.length) return false
    return line.substring(run).all { it == ' ' || it == '\t' }
}

private fun isDigit(c: Char) = c in '0'..'9'

private fun isBlankChar(c: Char) = c == ' ' || c == '\t'

/**
 * [line] with the backslash in front of its first quote or list marker when it nests deeper than [MARKDOWN_MAX_NESTING]
 * (quote and list markers plus half the indentation in front of the first one); any other line unchanged.
 */
private fun limitNesting(line: String): String {
    var markers = 0
    var columns = 0
    var escapeAt = -1
    var i = 0
    val end = line.length
    scan@ while (i < end) {
        val c = line[i]
        when {
            c == ' ' || c == '\t' -> {
                if (markers == 0) columns += if (c == '\t') 4 else 1
                i++
            }
            c == '>' -> {
                if (escapeAt == -1) escapeAt = i
                markers++
                i++
            }
            (c == '-' || c == '*' || c == '+') && (i + 1 >= end || isBlankChar(line[i + 1])) -> {
                if (escapeAt == -1) escapeAt = i
                markers++
                i++
            }
            isDigit(c) -> {
                var j = i
                while (j < end && j - i < 9 && isDigit(line[j])) j++
                val delimiter = if (j < end) line[j] else ' '
                if (j < end && (delimiter == '.' || delimiter == ')') && (j + 1 >= end || isBlankChar(line[j + 1]))) {
                    if (escapeAt == -1) escapeAt = j
                    markers++
                    i = j + 1
                } else {
                    break@scan
                }
            }
            else -> break@scan
        }
    }
    val depth = markers + (columns shr 1)
    if (depth <= MARKDOWN_MAX_NESTING || markers == 0 || escapeAt < 0) return line
    return line.substring(0, escapeAt) + "\\" + line.substring(escapeAt)
}

private val autolink =
    Regex(
        "<(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\\s<>]*|" +
            "[A-Za-z0-9.!#%&'*+/=?^_{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?" +
            "(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>",
    )

private val wikiLink = Regex("\\[\\[([^\\[\\]\\n|]{1,200}?)(?:\\|([^\\[\\]\\n]{1,200}?))?\\]\\]")

private fun startsHtml(c: Char) = c in 'A'..'Z' || c in 'a'..'z' || c == '/' || c == '!' || c == '?'

/** The line with raw HTML escaped, images turned into links and wiki links resolved; code spans and escapes are kept as they are. */
private fun escapeLine(
    line: String,
    emphasis: Emphasis,
): String {
    val out = StringBuilder(line.length + 8)
    var i = 0
    while (i < line.length) {
        val c = line[i]
        when {
            c == '\\' -> {
                out.append(c)
                if (i + 1 < line.length) out.append(line[i + 1])
                i += 2
            }
            c == '`' -> {
                var run = i
                while (run < line.length && line[run] == '`') run++
                val close = closingTicks(line, run, run - i)
                if (close < 0) {
                    out.append(line, i, run)
                    i = run
                } else {
                    out.append(line, i, close + (run - i))
                    i = close + (run - i)
                }
            }
            c == '<' -> {
                val link = if (i + 1 < line.length && startsHtml(line[i + 1])) autolink.matchAt(line, i) else null
                when {
                    link != null -> {
                        out.append(link.value)
                        i += link.value.length
                    }
                    i + 1 < line.length && startsHtml(line[i + 1]) -> {
                        out.append("\\<")
                        i++
                    }
                    else -> {
                        out.append(c)
                        i++
                    }
                }
            }
            c == '!' && i + 1 < line.length && line[i + 1] == '[' -> {
                val closing = closingBracket(line, i + 1)
                val follows = if (closing > 0 && closing + 1 < line.length) line[closing + 1] else ' '
                if (closing > 0 && (follows == '(' || follows == '[')) {
                    val empty = closing == i + 2
                    val address = if (empty && follows == '(') addressAfter(line, closing + 1) else null
                    if (address != null) {
                        out.append('[').append(escapeText(address)).append(']')
                        i = closing + 1
                    } else {
                        i++
                    }
                } else {
                    out.append(c)
                    i++
                }
            }
            c == '[' && i + 1 < line.length && line[i + 1] == '[' -> {
                val wiki = wikiLink.matchAt(line, i)
                val slug =
                    wiki
                        ?.groupValues
                        ?.get(1)
                        ?.trim()
                        .orEmpty()
                if (wiki != null && slug.isNotEmpty()) {
                    val label = wiki.groupValues[2].trim().ifEmpty { slug }
                    out
                        .append('[')
                        .append(escapeText(label))
                        .append("](/docs/")
                        .append(slugOf(slug))
                        .append(')')
                    i += wiki.value.length
                } else {
                    out.append(c)
                    i++
                }
            }
            c == '*' || c == '_' || c == '~' -> {
                emphasis.count++
                val marker =
                    c == '*' &&
                        (i + 1 >= line.length || isBlankChar(line[i + 1])) &&
                        line.substring(0, i).all { it == '>' || isBlankChar(it) }
                if (emphasis.escape && !marker) out.append('\\')
                out.append(c)
                i++
            }
            else -> {
                out.append(c)
                i++
            }
        }
    }
    return out.toString()
}

/** Where the run of [ticks] backticks that closes a code span opened before [from] starts; -1 when there is none. */
private fun closingTicks(
    line: String,
    from: Int,
    ticks: Int,
): Int {
    var i = from
    while (i < line.length) {
        if (line[i] != '`') {
            i++
            continue
        }
        var run = i
        while (run < line.length && line[run] == '`') run++
        if (run - i == ticks) return i
        i = run
    }
    return -1
}

/** The `]` that closes the `[` at [open] (brackets may nest, a backslash escapes), or -1; looks at [MAX_LINK_SPAN] characters at most. */
private fun closingBracket(
    line: String,
    open: Int,
): Int {
    var depth = 0
    var i = open
    val end = minOf(line.length, open + MAX_LINK_SPAN)
    while (i < end) {
        when (line[i]) {
            '\\' -> i++
            '[' -> depth++
            ']' -> {
                depth--
                if (depth == 0) return i
            }
        }
        i++
    }
    return -1
}

/** The address in the `(...)` that starts at [open]: up to the first space, without `<>`; null when it is not closed or empty. */
private fun addressAfter(
    line: String,
    open: Int,
): String? {
    var close = -1
    var i = open
    val end = minOf(line.length, open + MAX_LINK_SPAN)
    while (i < end && close < 0) {
        if (line[i] == ')') close = i
        i++
    }
    if (close < 0) return null
    val inside = line.substring(open + 1, close).trim()
    val address =
        inside
            .split(' ', '\t')
            .first()
            .removePrefix("<")
            .removeSuffix(">")
    return address.ifEmpty { null }
}

private const val MARKDOWN_SPECIAL = "\\`*_~[]<>|"

/** [text] with every character that Markdown would read as markup escaped, to be shown as typed. */
private fun escapeText(text: String): String =
    buildString(text.length + 4) {
        text.forEach {
            if (it in MARKDOWN_SPECIAL) append('\\')
            append(it)
        }
    }

private val umlauts = mapOf('ä' to "ae", 'ö' to "oe", 'ü' to "ue", 'ß' to "ss", 'æ' to "ae", 'œ' to "oe", 'ø' to "o", 'å' to "a")
private const val ACCENTED = "àáâãçèéêëìíîïñòóôõùúûýÿ"
private const val PLAIN = "aaaaceeeeiiiinooooouuuyy"

/** The address of a documentation page as the server writes it: `Küche & Bad` is `kueche-bad`, never empty. */
internal fun slugOf(name: String): String {
    val mapped =
        buildString {
            name.lowercase().forEach { c ->
                val accent = ACCENTED.indexOf(c)
                when {
                    c in umlauts -> append(umlauts.getValue(c))
                    accent >= 0 -> append(PLAIN[accent])
                    else -> append(c)
                }
            }
        }
    val slug =
        mapped
            .replace(Regex("[^a-z0-9]+"), "-")
            .trim('-')
            .take(MAX_SLUG - 6)
            .trimEnd('-')
    return slug.ifEmpty { "item" }
}
