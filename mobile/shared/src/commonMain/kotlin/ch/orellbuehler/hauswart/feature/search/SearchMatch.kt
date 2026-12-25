package ch.orellbuehler.hauswart.feature.search

/*
 * What counts as a match in the copy on the device: the rules of the server's search (`src/lib/server/search/match.ts`), so that a
 * search without a connection finds what it finds with one. A change there is made here too; the rows of `SearchMatchTest` are
 * those of `match.test.ts`.
 */

internal const val MAX_WORDS = 8

/** Shorter words are found at the start of a word only: "öl" is inside of too much. */
private const val MIN_INSIDE_LENGTH = 3

/** The same for a word with a digit, and for a number written in groups ("2 l", "3 5"). */
internal const val MIN_CODE_LENGTH = 4

/** From this length on a word may have a typo, and from this one two. */
private const val MIN_TYPO_LENGTH = 4
private const val MIN_TWO_TYPOS_LENGTH = 9

private const val ACCENTED = "äöüàáâãåāăąçćčďèéêëēęěğìíîïīłñńňòóôõōőøŕřśšşťţùúûūůűýÿžźż"
private const val PLAIN = "aouaaaaaaaacccdeeeeeeegiiiiilnnnooooooorrsssttuuuuuuyyzzz"

/** The accents of a letter written as signs of their own ("u" and U+0308). */
private val COMBINING = '\u0300'..'\u036f'

/** Letters without case and accents. */
internal fun foldText(text: String): String =
    buildString(text.length) {
        text.lowercase().forEach { c ->
            val accent = if (c.code < 128) -1 else ACCENTED.indexOf(c)
            when {
                accent >= 0 -> append(PLAIN[accent])
                c !in COMBINING -> append(c)
            }
        }
    }

internal fun hasDigit(word: String): Boolean = word.any { it.isDigit() }

/** The words of a search text or a title in lower case, letters and digits only. */
internal fun wordsOf(text: String): List<String> {
    val words = ArrayList<String>()
    val word = StringBuilder()
    text.lowercase().forEach { c ->
        if (c.isLetterOrDigit() || (c in COMBINING && word.isNotEmpty())) {
            word.append(c)
        } else if (word.isNotEmpty()) {
            words += word.toString()
            word.clear()
        }
    }
    if (word.isNotEmpty()) words += word.toString()
    return words
}

/**
 * A word as typed and, when it was typed without umlauts ("kueche"), with them ("küche"); folded. A pair after a vowel stays as it
 * is: "feuer" and "bauer" are no umlauts.
 */
internal fun spellings(word: String): List<String> {
    val umlauts =
        buildString {
            var i = 0
            while (i < word.length) {
                val pair = word.getOrNull(i + 1) == 'e' && word[i] in "aou" && (i == 0 || word[i - 1] !in "aeiouäöü")
                append(word[i])
                i += if (pair) 2 else 1
            }
        }
    return listOf(foldText(word), foldText(umlauts)).distinct()
}

/** Whether [word] is long enough to be looked for in the middle of a word. */
internal fun searchableInside(word: String): Boolean = word.length >= if (hasDigit(word)) MIN_CODE_LENGTH else MIN_INSIDE_LENGTH

/** Typos a word may have: none in a number or a short word, one from 4 letters on, two from 9 on. */
internal fun allowedTypos(word: String): Int =
    when {
        hasDigit(word) || word.length < MIN_TYPO_LENGTH -> 0
        word.length < MIN_TWO_TYPOS_LENGTH -> 1
        else -> 2
    }

/**
 * How many typos (a letter missing, added, wrong or swapped with the next) [word] is away from [term], or from the part of it that
 * fits best, so a typo is found inside a compound too. A word of 4 letters is compared with the whole term, because three of its
 * letters are inside of too many words. Both are folded. Null when that is more than [max].
 */
internal fun typos(
    word: String,
    term: String,
    max: Int,
): Int? {
    val inside = word.length > MIN_TYPO_LENGTH
    val width = term.length
    if (width < word.length - max || (!inside && width > word.length + max)) return null
    var before = IntArray(width + 1)
    var last = IntArray(width + 1) { if (inside) 0 else it }
    for (i in 1..word.length) {
        val row = IntArray(width + 1)
        row[0] = i
        var best = i
        for (j in 1..width) {
            var cost = minOf(last[j] + 1, row[j - 1] + 1, last[j - 1] + if (word[i - 1] == term[j - 1]) 0 else 1)
            if (i > 1 && j > 1 && word[i - 1] == term[j - 2] && word[i - 2] == term[j - 1]) {
                cost = minOf(cost, before[j - 2] + 1)
            }
            row[j] = cost
            best = minOf(best, cost)
        }
        if (best > max) return null
        before = last
        last = row
    }
    val found = if (inside) last.min() else last[width]
    return found.takeIf { it <= max }
}

/** The [terms] closest to [word] when it is taken for a typo: only those with the fewest typos. [terms] are folded. */
internal fun closestTerms(
    word: String,
    terms: Collection<String>,
): Set<String> {
    var max = allowedTypos(word)
    if (max == 0) return emptySet()
    val forms = spellings(word)
    val closest = HashSet<String>()
    for (term in terms) {
        if (hasDigit(term)) continue
        val found = forms.mapNotNull { typos(it, term, max) }.minOrNull() ?: continue
        if (found < max) {
            max = found
            closest.clear()
        }
        closest += term
    }
    return closest
}
