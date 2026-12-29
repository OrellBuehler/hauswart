package ch.orellbuehler.hauswart.feature.activity

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.generated.ActivityEntry
import ch.orellbuehler.hauswart.core.Dates
import ch.orellbuehler.hauswart.core.Store
import ch.orellbuehler.hauswart.core.UiError
import ch.orellbuehler.hauswart.feature.applink.AppLink
import ch.orellbuehler.hauswart.feature.applink.routeForUrl
import ch.orellbuehler.hauswart.feature.appointments.appointmentDayHeading
import ch.orellbuehler.hauswart.feature.tasks.ChoiceOption
import ch.orellbuehler.hauswart.i18n.tr
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay

/** What the panel narrows the log to; an empty field narrows nothing. */
data class ActivityFilter(
    val person: String = "",
    val area: String = "",
    val action: String = "",
    val source: String = "",
    /** The first and the last day, `YYYY-MM-DD`. */
    val from: String = "",
    val to: String = "",
) {
    val count: Int get() = listOf(person, area, action, source, from, to).count { it.isNotEmpty() }
}

/** One entry as the screen shows it, or (in [related]) another record the same action touched. */
data class ActivityRow(
    val id: String,
    /** `created`, `updated`, `archived`, `restored`, `undone` or `deleted`; a newer server may send others. */
    val action: String,
    val title: String,
    /** "Gerät geändert · Anna · Assistent «Laptop»" */
    val meta: String,
    /** "14:30"; empty in [related]. */
    val time: String,
    /** Where a tap on the entry leads; null once the record is gone. */
    val link: AppLink?,
    /** "Nur für dich sichtbar", or null. */
    val onlyYou: String?,
    /** The changes to show now, and whether what was before is crossed out (not when all of it is gone anyway). */
    val changes: List<ActivityChangeView>,
    val crossed: Boolean,
    /** "15 Angaben": opens and closes the changes that are not shown at once; null when there are none. */
    val detailsLabel: String?,
    val detailsOpen: Boolean,
    /** A text shown was shortened, [ActivityStore.showWhole] gets it whole. */
    val cut: Boolean,
    /** "13 weitere Änderungen": what else the same action did; null when nothing. */
    val relatedLabel: String?,
    val relatedOpen: Boolean,
    val related: List<ActivityRow>,
    val relatedMore: Boolean,
    /** Something of this entry is being fetched. */
    val busy: Boolean,
)

data class ActivityDay(
    val date: String,
    /** "Heute · Sa, 21.11." */
    val title: String,
    val rows: List<ActivityRow>,
)

data class ActivityState(
    val loading: Boolean = true,
    val error: UiError? = null,
    val query: String = "",
    val filter: ActivityFilter = ActivityFilter(),
    /** The log shows only the history of one record: "Nur «Backofen»"; empty for the whole log. */
    val recordText: String = "",
    /** A filter, a search or a record narrows the log. */
    val filtered: Boolean = false,
    val people: List<ChoiceOption> = emptyList(),
    val days: List<ActivityDay> = emptyList(),
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    /** What a tap on "more" could not fetch; the list is still shown. */
    val actionError: UiError? = null,
    /** "Offline. Stand: ..." while the list is the last answer kept on the device, else null. */
    val offlineText: String? = null,
)

/** An edit shows its first changes at once; what a new or deleted entry held is asked for. */
private const val SHOWN_CHANGES = 3

private class RelatedEntries(
    val items: List<ActivityEntry>,
    val cursor: String?,
)

/**
 * Who added, changed or deleted what, newest first: of the whole household, or with [entityType] and [entityId] the history of one
 * record. What one action did is one row, [toggleRelated] shows the rest of it.
 */
class ActivityStore(
    private val app: HauswartApp,
    private var entityType: String,
    private var entityId: String,
) : Store<ActivityState>(ActivityState(filtered = entityId.isNotEmpty())) {
    constructor(app: HauswartApp) : this(app, "", "")

    private var items: List<ActivityEntry> = emptyList()
    private var cursor: String? = null

    /** [items] answer an earlier question: they stay on screen until the new answer is there, or go when none comes. */
    private var outdated = false
    private var wholeTexts: Map<String, ActivityEntry> = emptyMap()
    private var related: Map<String, RelatedEntries> = emptyMap()
    private var detailsOpen: Set<String> = emptySet()
    private var relatedOpen: Set<String> = emptySet()
    private var busy: Set<String> = emptySet()
    private var job: Job? = null
    private var moreJob: Job? = null

    init {
        onChange(app, *ACTIVITY_TOPICS.toTypedArray()) { load() }
        load()
    }

    fun refresh() = load()

    fun search(query: String) {
        if (query == current.query) return
        update { it.copy(query = query) }
        narrow(delayed = true)
    }

    fun setPerson(value: String) = setFilter(current.filter.copy(person = value))

    fun setArea(value: String) = setFilter(current.filter.copy(area = value))

    fun setAction(value: String) = setFilter(current.filter.copy(action = value))

    fun setSource(value: String) = setFilter(current.filter.copy(source = value))

    fun setFrom(value: String) = setFilter(current.filter.copy(from = value))

    fun setTo(value: String) = setFilter(current.filter.copy(to = value))

    /** From the history of one record to the whole log. */
    fun clearRecord() {
        entityType = ""
        entityId = ""
        narrow()
    }

    fun resetFilters() {
        entityType = ""
        entityId = ""
        update { it.copy(query = "", filter = ActivityFilter()) }
        narrow()
    }

    fun loadMore() {
        val next = cursor ?: return
        if (moreJob?.isActive == true) return
        update { it.copy(loadingMore = true, actionError = null) }
        moreJob =
            launch({ e -> update { it.copy(loadingMore = false, actionError = e) } }) {
                val page = fetch(next)
                items = items + page.items
                cursor = page.nextCursor
                show { it.copy(loadingMore = false) }
            }
    }

    fun toggleDetails(id: String) {
        detailsOpen = if (id in detailsOpen) detailsOpen - id else detailsOpen + id
        show()
    }

    fun toggleRelated(id: String) {
        when {
            id in relatedOpen -> relatedOpen = relatedOpen - id
            id in related -> relatedOpen = relatedOpen + id
            else -> return loadRelated(id)
        }
        show()
    }

    /** The next of the other records an action touched (an import has many), and the first when none were asked for yet. */
    fun loadRelated(id: String) {
        val entry = items.firstOrNull { it.id == id } ?: return
        work(id) {
            val known = related[id]
            val page = app.api.activity.activityList(batchId = entry.batchId, limit = 50, cursor = known?.cursor)
            related =
                related + (id to RelatedEntries(known?.items.orEmpty() + page.items.filter { it.id != id }, page.nextCursor))
            relatedOpen = relatedOpen + id
        }
    }

    /** Gets the texts of an entry that were shortened. */
    fun showWhole(id: String) = work(id) { wholeTexts = wholeTexts + (id to app.api.activity.activityGet(id)) }

    fun dismissActionError() {
        update { it.copy(actionError = null) }
    }

    private fun setFilter(filter: ActivityFilter) {
        if (filter == current.filter) return
        update { it.copy(filter = filter) }
        narrow()
    }

    private fun narrow(delayed: Boolean = false) {
        outdated = true
        load(delayed)
    }

    private fun work(
        id: String,
        block: suspend () -> Unit,
    ) {
        if (id in busy) return
        busy = busy + id
        show { it.copy(actionError = null) }
        launch({ e ->
            busy = busy - id
            show { it.copy(actionError = e) }
        }) {
            block()
            busy = busy - id
            show()
        }
    }

    private suspend fun fetch(from: String?) =
        app.api.activity.activityList(
            cursor = from,
            limit = ACTIVITY_PAGE,
            area = current.filter.area.ifEmpty { null },
            entityType = entityType.ifEmpty { null },
            entityId = entityId.ifEmpty { null },
            actorId = current.filter.person.ifEmpty { null },
            source = current.filter.source.ifEmpty { null },
            action = current.filter.action.ifEmpty { null },
            from = current.filter.from.ifEmpty { null },
            to = current.filter.to.ifEmpty { null },
            q =
                current.query
                    .trim()
                    .take(MAX_QUERY)
                    .ifEmpty { null },
        )

    private fun load(delayed: Boolean = false) {
        job?.cancel()
        moreJob?.cancel()
        val filtered = entityId.isNotEmpty() || current.filter.count > 0 || current.query.isNotBlank()
        update { it.copy(loading = items.isEmpty(), loadingMore = false, error = null, filtered = filtered) }
        job =
            launch({ e ->
                if (outdated) items = emptyList()
                show { it.copy(loading = false, error = e) }
            }) {
                if (delayed) delay(SEARCH_DELAY_MS)
                val members = app.household.get().members
                val reads = app.reads()
                val page = if (filtered) fetch(null) else reads.read(ActivityKeys.LIST) { fetchActivityPage(app) }
                // A reload keeps the older pages the person already asked for, unless so much is new that there would be a gap.
                val fresh = page.items.map { it.id }.toSet()
                val older = if (!outdated && items.any { it.id in fresh }) items.filter { it.id !in fresh } else emptyList()
                outdated = false
                items = page.items + older
                if (older.isEmpty()) cursor = page.nextCursor
                show {
                    it.copy(
                        loading = false,
                        people = listOf(ChoiceOption("", tr("activity_filter_all"))) + members.map { m -> ChoiceOption(m.id, m.name) },
                        offlineText = reads.hint(),
                    )
                }
            }
    }

    /** Works out the rows again and publishes them in one step with [change]. */
    private fun show(change: (ActivityState) -> ActivityState = { it }) {
        val zone = app.household.timezone
        val today = app.household.today()
        val days =
            items.groupBy { Dates.dateOf(it.at, zone) ?: it.at }.map { (date, entries) ->
                ActivityDay(date, appointmentDayHeading(date, today), entries.map { rowOf(it, zone, nested = false) })
            }
        // "More" is offered only while the list is live: the older pages are not on the device.
        update {
            val next = change(it)
            next.copy(days = days, recordText = recordText(), hasMore = cursor != null && next.offlineText == null)
        }
    }

    /** What the record is called whose history is shown, by its newest entry. */
    private fun recordText(): String {
        if (entityId.isEmpty()) return ""
        val title =
            items.firstNotNullOfOrNull { entry ->
                if (entry.entityId == entityId) entry.title else entry.parent?.takeIf { it.entityId == entityId }?.title
            }
        return if (title == null) tr("activity_of_unnamed") else tr("activity_of", "title" to title)
    }

    private fun rowOf(
        entry: ActivityEntry,
        zone: String,
        nested: Boolean,
    ): ActivityRow {
        val changes = (wholeTexts[entry.id] ?: entry).changes
        val shown =
            when {
                entry.action != "updated" -> 0
                // one more line instead of a button for one line
                changes.size == SHOWN_CHANGES + 1 -> changes.size
                else -> SHOWN_CHANGES
            }
        val open = entry.id in detailsOpen
        val visible = if (open) changes else changes.take(shown)
        val hidden = changes.size - shown
        val what = activityWhat(entry)
        val title = entry.title ?: entry.parent?.title
        val others = related[entry.id]
        val withRelated = !nested && entry.related > 0
        return ActivityRow(
            id = entry.id,
            action = entry.action,
            title = title ?: what,
            meta =
                listOfNotNull(
                    if (title == null) null else what,
                    entry.parent?.title?.takeIf { it != title },
                    if (nested) null else activityWho(entry),
                ).joinToString(" · "),
            time = if (nested) "" else Dates.timeOf(entry.at, zone).orEmpty(),
            link = routeForUrl(entry.url),
            onlyYou = if (entry.onlyYou) tr("activity_only_you") else null,
            changes = visible.map { activityChangeView(entry.entityType, it, zone) },
            crossed = entry.action != "deleted",
            detailsLabel = if (hidden > 0) tr("activity_details", "count" to hidden) else null,
            detailsOpen = open,
            cut = visible.any { it.cut },
            relatedLabel = if (withRelated) tr("activity_related", "count" to entry.related) else null,
            relatedOpen = entry.id in relatedOpen,
            related = if (entry.id in relatedOpen) others?.items.orEmpty().map { rowOf(it, zone, nested = true) } else emptyList(),
            relatedMore = entry.id in relatedOpen && others?.cursor != null,
            busy = entry.id in busy,
        )
    }

    private companion object {
        const val SEARCH_DELAY_MS = 300L
        const val MAX_QUERY = 100
    }
}
