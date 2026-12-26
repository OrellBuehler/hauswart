package ch.orellbuehler.hauswart.feature.search

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.SearchHit
import ch.orellbuehler.hauswart.api.generated.SearchHitCost
import ch.orellbuehler.hauswart.feature.appointments.AppointmentKeys
import ch.orellbuehler.hauswart.feature.budgets.budgetPeriodLabel
import ch.orellbuehler.hauswart.feature.contacts.ContactKeys
import ch.orellbuehler.hauswart.feature.costs.CostKeys
import ch.orellbuehler.hauswart.feature.costs.costCategoryLabel
import ch.orellbuehler.hauswart.feature.costs.ledgerYears
import ch.orellbuehler.hauswart.feature.costs.listKey
import ch.orellbuehler.hauswart.feature.defects.DefectKeys
import ch.orellbuehler.hauswart.feature.docs.DocKeys
import ch.orellbuehler.hauswart.feature.documents.DocumentKeys
import ch.orellbuehler.hauswart.feature.insurance.InsuranceKeys
import ch.orellbuehler.hauswart.feature.inventory.InventoryKeys
import ch.orellbuehler.hauswart.feature.parts.PartKeys
import ch.orellbuehler.hauswart.feature.tasks.TaskKeys
import ch.orellbuehler.hauswart.offline.CacheKey
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** One thing of the copy, with its words ready to compare. */
private class CopyEntry(
    val hit: SearchHit,
    private val body: String,
    /** Searched, but not shown: a number without its separators. */
    codes: List<String> = emptyList(),
) {
    val title: List<String> = wordsOf(hit.title).map(::foldText)
    val text: List<String> = (wordsOf(body) + codes.flatMap(::wordsOf)).map(::foldText)

    /** [hit] with the part of the text around the first of [words] it has. */
    fun shown(words: List<SearchWord>): SearchHit = hit.copy(snippet = snippetOf(body, words))
}

/** A word of the search text as it is compared: its spellings, and the words it may be a typo of. */
private class SearchWord(
    word: String,
    val similar: Set<String> = emptySet(),
) {
    val forms: List<String> = spellings(word)
    val inside: Boolean = searchableInside(word)

    /** How well the word fits [entry], 0 is best: at the start of a word, inside of one, a typo, each in the title before the text. Null for not at all. */
    fun rank(entry: CopyEntry): Int? =
        when {
            entry.title.any(::starts) -> 0
            entry.text.any(::starts) -> 1
            inside && entry.title.any(::holds) -> 2
            inside && entry.text.any(::holds) -> 3
            similar.isNotEmpty() && entry.title.any { it in similar } -> 4
            similar.isNotEmpty() && entry.text.any { it in similar } -> 5
            else -> null
        }

    fun starts(term: String): Boolean = forms.any { term.startsWith(it) }

    fun holds(term: String): Boolean = forms.any { it in term }

    fun fits(term: String): Boolean = starts(term) || (inside && holds(term)) || term in similar
}

/**
 * The search in the copy of the household on this device, for when the server cannot be reached: the same kinds, fields and rules as
 * on the server (`.claude/rules/docs-attachments-search-backup.md`), over what the copy has. A documentation page is found by its title and the
 * start of its text, a cost entry only in the years the copy keeps.
 */
internal class SearchCopy private constructor(
    private val entries: List<CopyEntry>,
    /** "Offline. Stand: ..." */
    val hint: String?,
) {
    private val vocabulary: Set<String> by lazy { entries.flatMapTo(HashSet()) { it.title + it.text } }

    suspend fun find(query: String): List<SearchHit> = withContext(Dispatchers.Default) { matches(query) }

    private fun matches(query: String): List<SearchHit> {
        val typed = wordsOf(query).take(MAX_WORDS)
        if (typed.isEmpty()) return emptyList()
        // several words with a digit may be one number, typed as it is printed
        val code = typed.joinToString("").takeIf { typed.size > 1 && it.length >= MIN_CODE_LENGTH && hasDigit(it) }?.let { SearchWord(it) }
        val words = typed.map { SearchWord(it) }
        val strict = ranked(words, code)
        if (strict.isNotEmpty()) return strict
        val loose =
            typed.zip(words) { text, word ->
                if (vocabulary.any(word::fits)) word else SearchWord(text, closestTerms(text, vocabulary))
            }
        return if (loose.any { it.similar.isNotEmpty() }) ranked(loose, code) else emptyList()
    }

    private fun ranked(
        words: List<SearchWord>,
        code: SearchWord?,
    ): List<SearchHit> =
        entries
            .mapNotNull { entry ->
                val ranks = words.map { it.rank(entry) }
                val rank = (if (null in ranks) null else ranks.maxOf { it!! }) ?: code?.rank(entry) ?: return@mapNotNull null
                // cost entries stay the newest first: many carry the same title, so where the word stands says little
                entry to if (entry.hit.type == TYPE_COST) rank / 2 * 2 else rank
            }.sortedBy { it.second }
            .groupBy { it.first.hit.type }
            .flatMap { (_, found) -> found.take(MAX_PER_KIND) }
            .map { it.first.shown(words + listOfNotNull(code)) }

    companion object {
        private const val MAX_PER_KIND = 50
        private const val TYPE_COST = "cost"

        /** The copy as it is on the device now; null when nothing of it is there. */
        suspend fun load(app: HauswartApp): SearchCopy? {
            val reads = app.reads()
            var found = false

            suspend fun <T> kept(
                key: CacheKey<List<T>>,
                entry: (T) -> CopyEntry?,
            ): List<CopyEntry> {
                val items = reads.fromDevice(key) ?: return emptyList()
                found = true
                return withContext(Dispatchers.Default) { items.mapNotNull(entry) }
            }

            val entries = ArrayList<CopyEntry>()
            entries +=
                kept(DocKeys.ALL) { page ->
                    page.takeIf { it.archivedAt == null }?.let { entry("page", it.id, it.title, "/docs/${it.slug}", it.excerpt) }
                }
            entries +=
                kept(InventoryKeys.ASSETS_ALL) { asset ->
                    asset.takeIf { it.archivedAt == null }?.let {
                        entry(
                            "asset",
                            it.id,
                            it.name,
                            "/assets/${it.id}",
                            it.manufacturer,
                            it.model,
                            it.serialNumber,
                            it.barcode,
                            it.category,
                            it.species,
                            it.vehicle?.plate,
                            it.notes,
                            codes = listOfNotNull(it.serialNumber, it.barcode, it.vehicle?.plate),
                        )
                    }
                }
            entries += kept(InventoryKeys.ROOMS) { entry("room", it.id, it.name, "/rooms/${it.id}", it.notes) }
            entries += kept(TaskKeys.LIST) { entry("task", it.id, it.title, "/tasks/${it.id}", it.descriptionMd) }
            entries += kept(DefectKeys.LIST) { entry("defect", it.id, it.title, "/defects/${it.id}", it.locationDetail, it.descriptionMd) }
            entries += kept(ContactKeys.ALL) { entry("contact", it.id, it.name, "/contacts/${it.id}", it.company, it.notes) }
            entries +=
                kept(PartKeys.ALL) { part ->
                    part.takeIf { it.archivedAt == null }?.let {
                        entry("part", it.id, it.name, "/parts/${it.id}", it.partNumber, it.supplier, it.notes)
                    }
                }
            entries += kept(InventoryKeys.HINTS) { entry("asset_hint", it.id, it.title, "/assets/${it.assetId}", it.bodyMd) }
            entries +=
                kept(InsuranceKeys.ACTIVE) { entry("insurance_policy", it.id, it.title, "/insurance/${it.id}", it.policyNumber, it.notes) }
            listOf(AppointmentKeys.UPCOMING, AppointmentKeys.PAST).forEach { key ->
                entries += kept(key) { entry("appointment", it.id, it.title, "/appointments/${it.id}", it.location, it.notes) }
            }
            ledgerYears(app.household.today()).forEach { year ->
                entries +=
                    kept(listKey("", year)) {
                        entry(
                            TYPE_COST,
                            it.id,
                            it.title,
                            "/costs/${it.id}",
                            it.payee,
                            it.notes,
                            cost = SearchHitCost(it.amountMinor, it.currency, it.date),
                        )
                    }
            }
            reads.fromDevice(CostKeys.RECURRING)?.items?.mapTo(entries) {
                entry(
                    "recurring_cost",
                    it.id,
                    it.title,
                    "/costs/recurring/${it.id}",
                    it.payee,
                    it.notes,
                    cost = SearchHitCost(it.amountMinor, it.currency, null),
                )
            }
            reads.fromDevice(CostKeys.BUDGETS)?.items?.mapTo(entries) {
                val category = it.category?.let(::costCategoryLabel)
                val name = if (category != null && it.bookName != null) "$category (${it.bookName})" else category ?: it.bookName.orEmpty()
                entry(
                    "budget",
                    it.id,
                    name,
                    "/costs/budgets",
                    budgetPeriodLabel(it.period),
                    cost = SearchHitCost(it.amountMinor, it.currency, null),
                )
            }
            entries +=
                kept(DocumentKeys.LINKS) { link ->
                    val title = link.document?.title ?: return@kept null
                    val url = link.ownerUrl ?: return@kept null
                    entry("document", "${link.provider}:${link.externalId}", title, url, link.ownerTitle)
                }
            return if (found) SearchCopy(entries.distinctBy { it.hit.type to it.hit.id }, reads.hint()) else null
        }

        private fun entry(
            type: String,
            id: String,
            title: String,
            url: String,
            vararg texts: String?,
            codes: List<String> = emptyList(),
            cost: SearchHitCost? = null,
        ) = CopyEntry(
            SearchHit(type, id, title, "", url, cost),
            texts.mapNotNull { text -> text?.let(::withoutSecrets)?.takeIf { it.isNotBlank() } }.joinToString(" "),
            codes.map { code -> code.filter { it.isLetterOrDigit() } },
        )
    }
}

/** What the server leaves out of its index: a text that mentions a secret ends at its first block, so a hit never shows one. */
internal fun withoutSecrets(text: String): String = if (text.contains("secret", ignoreCase = true)) text.substringBefore(":::") else text

/** Words around the first word of [body] that fits one of [words], on one line; the start when none does. */
private fun snippetOf(
    body: String,
    words: List<SearchWord>,
): String {
    val parts = body.split(' ', '\n', '\t').filter { it.isNotBlank() }
    if (parts.size <= SNIPPET_WORDS) return parts.joinToString(" ")
    val at = parts.indexOfFirst { part -> wordsOf(part).any { term -> words.any { it.fits(foldText(term)) } } }
    val from = (at - SNIPPET_BEFORE).coerceIn(0, parts.size - SNIPPET_WORDS)
    val text = parts.subList(from, from + SNIPPET_WORDS).joinToString(" ")
    return (if (from > 0) "…" else "") + text + if (from + SNIPPET_WORDS < parts.size) "…" else ""
}

private const val SNIPPET_WORDS = 14
private const val SNIPPET_BEFORE = 4
