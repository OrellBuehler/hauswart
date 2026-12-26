package ch.orellbuehler.hauswart.feature.search

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.SearchHit
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Money
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.applink.AppLink
import ch.orellbuehler.hauswart.feature.applink.LINK_ASSET
import ch.orellbuehler.hauswart.feature.applink.routeForUrl
import ch.orellbuehler.hauswart.feature.inventory.AssetMatch
import ch.orellbuehler.hauswart.feature.inventory.CameraReading
import ch.orellbuehler.hauswart.feature.inventory.assetMatch
import ch.orellbuehler.hauswart.feature.inventory.keptAssets
import ch.orellbuehler.hauswart.feature.inventory.labelledAsset
import ch.orellbuehler.hauswart.feature.inventory.matchAssets
import ch.orellbuehler.hauswart.feature.inventory.scannedCode
import ch.orellbuehler.hauswart.feature.inventory.scannedSerial
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay

/** The kinds of hit in the order the groups appear. */
val SEARCH_TYPES: List<String> = SearchHit.TYPE_VALUES

fun searchTypeLabel(type: String): String =
    when (type) {
        "asset_hint" -> tr("search_type_hint")
        else -> tr("search_type_$type")
    }

/** One hit. [link] is null for a hit whose address the app does not follow. */
data class SearchHitRow(
    val key: String,
    val type: String,
    val title: String,
    /** What stands below the title: the text around the match, after the day and the amount for a cost. */
    val snippet: String,
    val link: AppLink?,
)

/** The [SearchHitGroup.type] of the devices that fit what was scanned: a group of its own above the hits of the server. */
const val SEARCH_GROUP_SCAN = "scan"

/** The hits of one kind. */
data class SearchHitGroup(
    val type: String,
    val title: String,
    val hits: List<SearchHitRow>,
)

/** A filter chip: one kind (empty [type] for all) with its number of hits. */
data class SearchTypeFilter(
    val type: String,
    val title: String,
    val count: Int,
)

data class SearchState(
    /** What the person typed. */
    val query: String = "",
    /** Nothing typed yet. */
    val idle: Boolean = true,
    val loading: Boolean = false,
    val error: UiError? = null,
    /** The server cannot be reached and there is no copy on the device to search either. Not an error. */
    val needsConnection: Boolean = false,
    /** "Offline. Stand: ..." and what the copy leaves out, while the hits come from the copy on the device. */
    val offlineText: String? = null,
    /** What this person last searched for on this device, the latest first; shown while nothing is typed. */
    val recent: List<String> = emptyList(),
    /** The kind shown; empty for all. */
    val type: String = "",
    /** Chips for "all" and every kind that has hits; empty while there are fewer than two kinds. */
    val filters: List<SearchTypeFilter> = emptyList(),
    val groups: List<SearchHitGroup> = emptyList(),
    /** Hits of the search, whatever the kind filter. */
    val total: Int = 0,
    /** Hits shown with the kind filter. */
    val shown: Int = 0,
    /** Counts the scans that set [query] ([SearchStore.scanned]): the field follows the query when this moves. */
    val scans: Int = 0,
) {
    /** A search ran and found nothing. */
    val empty: Boolean get() = !idle && !loading && error == null && !needsConnection && total == 0
}

/**
 * Full-text search over pages, devices, rooms, tasks, defects, contacts, parts, hints, costs and more. The server searches; while it cannot
 * be reached the copy on the device does ([SearchCopy]).
 */
class SearchStore(
    private val app: HauswartApp,
) : Store<SearchState>(SearchState(recent = RecentSearches(app.settings).list())) {
    private val recent = RecentSearches(app.settings)
    private var hits: List<SearchHit> = emptyList()

    /** The copy as it was read for the first search without the server; read again after the next answer. */
    private var copy: SearchCopy? = null

    /** The devices that fit the scan [current]`.query` came from; found on the device, so they are there without the server. */
    private var scanned: List<SearchHitRow> = emptyList()

    /** The last search got no answer. */
    private var unanswered = false
    private var running: Job? = null
    private var generation = 0

    init {
        // the server answers again: the search that needed it is run once more
        onChange(app) { if (unanswered && running?.isActive != true) search() }
    }

    fun setQuery(query: String) {
        if (query == current.query) return
        scanned = emptyList()
        search { it.copy(query = query) }
    }

    /**
     * The camera read [value], a barcode or QR code ([isCode]) or a line of text: it becomes the query, and the devices it belongs to
     * stand above what the server finds. A label printed by hauswart becomes the name of its device.
     */
    fun scanned(
        value: String,
        isCode: Boolean,
    ) {
        launch({ e -> update { it.copy(idle = false, loading = false, error = e) } }) {
            val assets = keptAssets(app)
            val labelled = if (isCode) labelledAsset(assets, value) else null
            val reading = if (isCode) CameraReading(codes = listOf(value)) else CameraReading(texts = value.lines())
            scanned = matchAssets(assets, reading).map { row(assetMatch(it, app.household.today())) }
            val query = labelled?.name ?: if (isCode) scannedCode(value) else scannedSerial(value)
            hits = emptyList()
            search { shown(it.copy(query = query, type = "", scans = it.scans + 1)) }
        }
    }

    private fun row(match: AssetMatch) =
        SearchHitRow("$SEARCH_GROUP_SCAN:${match.id}", "asset", match.title, match.subtitle, AppLink(LINK_ASSET, match.id))

    fun setType(type: String) {
        update { shown(it.copy(type = type)) }
    }

    fun retry() {
        search()
    }

    /** The person used the search as it stands (opened a hit, or pressed "search"): it is among the recent ones from now on. */
    fun remember() {
        recent.add(current.query.take(MAX_QUERY))
        update { it.copy(recent = recent.list()) }
    }

    fun clearRecent() {
        recent.clear()
        update { it.copy(recent = emptyList()) }
    }

    /** Searches for the query as [change] leaves it. Every step is one update: a state never says "done" before its hits are in it. */
    private fun search(change: (SearchState) -> SearchState = { it }) {
        running?.cancel()
        val ticket = ++generation
        val next = change(current)
        val text = next.query.trim().take(MAX_QUERY)
        if (text.isEmpty()) {
            hits = emptyList()
            unanswered = false
            update { SearchState(query = next.query, scans = next.scans, recent = next.recent) }
            return
        }
        unanswered = false
        update { next.copy(idle = false, loading = true, error = null, needsConnection = false) }
        running =
            launch({ e ->
                if (ticket == generation) {
                    update { it.copy(loading = false, error = e, needsConnection = false, offlineText = null) }
                }
            }) {
                delay(DELAY_MS)
                // known to be away: the copy answers at once, and the server is asked all the same
                if (app.connection.unreachable) searchCopy(text, ticket)
                // a proxy's page or a gateway's error gives no answer either: "needs a connection", not an error of the server's
                val result =
                    try {
                        app.api.search.search(q = text, costs = true, limit = LIMIT)
                    } catch (e: ApiException) {
                        if (!e.isUnreachable) throw e
                        if (ticket == generation && !unanswered) searchCopy(text, ticket)
                        return@launch
                    }
                if (ticket != generation) return@launch
                unanswered = false
                copy = null
                hits = result.items.filter { safe(it.url) && it.type in SEARCH_TYPES }
                update { shown(it.copy(loading = false, needsConnection = false, offlineText = null)) }
            }
    }

    /** Shows what the copy on the device has for [text]; without a copy only what was scanned, or that a connection is needed. */
    private suspend fun searchCopy(
        text: String,
        ticket: Int,
    ) {
        val source = copy ?: SearchCopy.load(app)
        val found = source?.find(text)
        if (ticket != generation) return
        copy = source
        unanswered = true
        hits = found.orEmpty()
        val hint = source?.hint?.let { tr("m_search_copy", "hint" to it) }
        update {
            shown(it.copy(loading = false, error = null, offlineText = hint, needsConnection = source == null && scanned.isEmpty()))
        }
    }

    /** [state] with the groups, filters and counts of [hits] and [scanned] under its kind filter. */
    private fun shown(state: SearchState): SearchState {
        val own = scanned.mapNotNull { it.link?.id }.toSet()
        val others = hits.filter { it.type != "asset" || it.id !in own }
        val counts =
            SEARCH_TYPES.associateWith { type -> others.count { it.type == type } + if (type == "asset") scanned.size else 0 }
        val total = others.size + scanned.size
        val type = state.type.takeIf { (counts[it] ?: 0) > 0 }.orEmpty()
        val visible = if (type.isEmpty()) others else others.filter { it.type == type }
        val fitting = if (type.isEmpty() || type == "asset") scanned else emptyList()
        val found =
            SEARCH_TYPES.mapNotNull { kind ->
                val members = visible.filter { it.type == kind }
                if (members.isEmpty()) {
                    null
                } else {
                    SearchHitGroup(
                        kind,
                        searchTypeLabel(kind),
                        members.map {
                            SearchHitRow("${it.type}:${it.id}", it.type, it.title, detailOf(it), routeForUrl(it.url))
                        },
                    )
                }
            }
        val groups =
            if (fitting.isEmpty()) found else listOf(SearchHitGroup(SEARCH_GROUP_SCAN, tr("m_scan_group"), fitting)) + found
        val kinds = SEARCH_TYPES.filter { (counts[it] ?: 0) > 0 }
        val filters =
            if (kinds.size < 2) {
                emptyList()
            } else {
                listOf(SearchTypeFilter("", tr("search_filter_all"), total)) +
                    kinds.map { SearchTypeFilter(it, searchTypeLabel(it), counts.getValue(it)) }
            }
        return state.copy(type = type, groups = groups, filters = filters, total = total, shown = visible.size + fitting.size)
    }

    private fun detailOf(hit: SearchHit): String {
        val cost = hit.cost ?: return hit.snippet
        val amount = Money.format(cost.amountMinor, cost.currency)
        return listOfNotNull(cost.date?.let(Dates::format), amount, hit.snippet.ifBlank { null }).joinToString(" · ")
    }

    /** A hit's url is an app path; anything else (another origin, a `//host` url) is not followed. */
    private fun safe(url: String): Boolean = url.startsWith("/") && !url.startsWith("//") && !url.contains('\\')

    private companion object {
        const val MAX_QUERY = 100
        const val LIMIT = 50L
        const val DELAY_MS = 250L
    }
}
