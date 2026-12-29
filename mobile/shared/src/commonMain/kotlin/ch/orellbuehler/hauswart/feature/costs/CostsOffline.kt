package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.FEATURE_COST_FORECAST
import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.generated.CostBalances
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostBudgetStatus
import ch.orellbuehler.hauswart.api.generated.CostBudgetsListResponse
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.CostForecast
import ch.orellbuehler.hauswart.api.generated.CostRecurrencesListResponse
import ch.orellbuehler.hauswart.api.generated.CostTagsListResponse
import ch.orellbuehler.hauswart.api.generated.CostsSummary
import ch.orellbuehler.hauswart.api.generated.ExchangeRates
import ch.orellbuehler.hauswart.api.generated.RecentCategories
import ch.orellbuehler.hauswart.api.generated.Settlement
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.Detail
import ch.orellbuehler.hauswart.offline.KeyGroup
import ch.orellbuehler.hauswart.offline.OfflineCache
import ch.orellbuehler.hauswart.offline.OfflineReads
import ch.orellbuehler.hauswart.offline.ReplicaSource
import ch.orellbuehler.hauswart.offline.keysOf
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the cost screens keep for reading and entering without a connection (see `OfflineReads`): the keys of the answers and
 * the calls that fetch them whole. A list of a book and year is kept per book and year as far as it was looked at.
 */
internal object CostKeys : KeyGroup() {
    val BOOKS = key("costs.books", ListSerializer(CostBook.serializer()))
    val BOOKS_OPEN = key("costs.books.open", ListSerializer(CostBook.serializer()))
    val RECENT = key("costs.recent", RecentCategories.serializer())
    val TAGS = key("costs.tags", CostTagsListResponse.serializer())
    val RATES = key("costs.rates", ExchangeRates.serializer())
    val REVIEW = key("costs.review", ListSerializer(CostEntry.serializer()))
    val LIST = family("costs.list.", ListSerializer(CostEntry.serializer()))
    val SUMMARY = family("costs.summary.", CostsSummary.serializer())
    val BALANCES = family("costs.balances.", CostBalances.serializer())
    val SETTLEMENTS = family("costs.settlements.", ListSerializer(Settlement.serializer()))
    val BUDGETS = key("costs.budgets", CostBudgetsListResponse.serializer())
    val BUDGET_STATUS = family("costs.budget-status.", CostBudgetStatus.serializer())
    val RECURRING = key("costs.recurring", CostRecurrencesListResponse.serializer())
    val FORECAST = key("costs.forecast", CostForecast.serializer())
}

internal val BOOKS_SERIALIZER = CostKeys.BOOKS.serializer
internal val ENTRIES_SERIALIZER = CostKeys.LIST.serializer

internal fun listKey(
    bookId: String,
    year: Int,
) = CostKeys.LIST.of(bookId.ifEmpty { "all" }, year.toString())

internal fun summaryKey(
    bookId: String,
    year: Int,
) = CostKeys.SUMMARY.of(bookId.ifEmpty { "all" }, year.toString())

internal fun balancesKey(bookId: String) = CostKeys.BALANCES.of(bookId.ifEmpty { "all" })

internal fun settlementsKey(
    bookId: String,
    year: Int,
    person: String,
) = CostKeys.SETTLEMENTS.of(bookId.ifEmpty { "all" }, year.toString(), person.ifEmpty { "all" })

/** Every book, archived ones too. */
internal suspend fun fetchAllBooks(app: HauswartApp): List<CostBook> =
    fetchAll { cursor ->
        val page = app.api.costs.costBooksList(cursor = cursor, limit = 200, includeArchived = true)
        page.items to page.nextCursor
    }

/**
 * The cost books, whole (one request), and the books that are not archived from the same answer (what a receipt can be booked to).
 */
internal val COST_BOOKS_SOURCE =
    ReplicaSource("cost-books", setOf("costs"), keysOf(CostKeys.BOOKS, CostKeys.BOOKS_OPEN)) {
        val books = fetchAllBooks(app)
        keep(CostKeys.BOOKS, books)
        keep(CostKeys.BOOKS_OPEN, books.filter { it.archivedAt == null })
    }

/** The last year the copy holds the entries of (and the one before): what the lists open on and what the summary compares with. */
internal const val LEDGER_YEARS = 2

/** The years of [today] the ledger keeps: this one and the one before. */
internal fun ledgerYears(today: String): List<Int> {
    val year = today.take(4).toInt()
    return (0 until LEDGER_YEARS).map { year - it }
}

/** What a book's row says about its ledger: the whole row (entry count, payment count, its changes); the stamp of its details. */
internal fun bookStamp(book: CostBook): String = OfflineCache.hashOf(ApiHttp.JSON.encodeToString(CostBook.serializer(), book))

private fun allBooksStamp(books: List<CostBook>): String = OfflineCache.hashOf(books.joinToString("|") { bookStamp(it) })

/** The order of the server's list (newest day first, then the later entered first): the union of several books is sorted the same way. */
internal fun mergeEntries(lists: List<List<CostEntry>>): List<CostEntry> =
    lists.flatten().sortedWith(compareByDescending<CostEntry> { it.date }.thenByDescending { it.createdAt })

/** How many ledger details a full pass fetches again although the rows of their books did not change. */
internal const val LEDGER_QUOTA = 2

/**
 * The ledger of every book: the entries and the summary of this year and the year before (`costs.list.<book>.<year>`,
 * `costs.summary.<book>.<year>`), and the balances and all payments of every book (`costs.balances.<book>`,
 * `costs.settlements.<book>.0.all`). The list and the summary of "all books" are the union of the books' own lists and their own
 * request. A book's details are fetched again when its row changed (a new entry or payment changes its counts), when the person
 * wrote to it ([ch.orellbuehler.hauswart.offline.Replica.invalidate] `costs/<book>`) and by the rolling quota of [LEDGER_QUOTA]
 * per full pass; an edit of an entry by somebody else that leaves the counts alone is seen by the rolling revalidation.
 */
internal val COST_LEDGER_SOURCE =
    ReplicaSource(
        "cost-ledger",
        setOf("costs"),
        keysOf(CostKeys.LIST, CostKeys.SUMMARY, CostKeys.BALANCES, CostKeys.SETTLEMENTS),
    ) {
        val books = kept(CostKeys.BOOKS) ?: fetchAllBooks(app)
        val years = ledgerYears(today)
        val wanted = mutableListOf<Detail>()
        books.forEachIndexed { index, book ->
            val stamp = bookStamp(book)
            years.forEach { wanted += Detail("${book.id}.$it", stamp + it, index, rolling = true) }
            wanted += Detail("${book.id}.ledger", stamp, index, rolling = true)
        }
        val everything = allBooksStamp(books)
        years.forEach { wanted += Detail("all.$it", everything + it, books.size, rolling = true) }
        wanted += Detail("all.ledger", everything, books.size, rolling = true)
        details("costs", wanted, minOf(rollingQuota(), LEDGER_QUOTA)) { id ->
            val book = id.substringBefore('.')
            val part = id.substringAfter('.')
            val filter = book.takeIf { it != "all" }
            if (part == "ledger") {
                val group = isGroupBook(books.firstOrNull { it.id == book })
                keep(
                    balancesKey(filter.orEmpty()),
                    if (filter ==
                        null
                    ) {
                        app.api.costs.costsBalances(all = true)
                    } else {
                        app.api.costs.costsBalances(bookId = filter)
                    },
                )
                keep(settlementsKey(filter.orEmpty(), 0, ""), fetchSettlements(app, filter, null, null, group))
            } else {
                val year = part.toInt()
                keep(summaryKey(filter.orEmpty(), year), app.api.costs.costsSummary(year = year.toLong(), bookId = filter))
                if (filter == null) {
                    val lists = books.map { b -> kept(listKey(b.id, year)) ?: fetchEntries(app, b.id, year) }
                    keep(listKey("", year), mergeEntries(lists))
                    // a book that could not be refreshed in this pass leaves the union built from its old list: do not stamp it as current
                    if (books.any { !detailKept("costs", "${it.id}.$year", bookStamp(it) + year) }) incomplete()
                } else {
                    keep(listKey(filter, year), fetchEntries(app, filter, year))
                }
            }
        }
    }

/**
 * One entry: from the server, else out of the lists of the books the copy holds (this year and the year before, and every list a screen
 * kept); an entry of an older year that was never listed is not there, and the screen shows the failure.
 */
internal suspend fun OfflineReads.costEntry(
    app: HauswartApp,
    id: String,
): CostEntry =
    readPart(
        CostKeys.BOOKS,
        { app.api.costs.costsGet(id) },
        { books ->
            val today = app.household.today()
            books
                .flatMap { b -> ledgerYears(today).map { y -> listKey(b.id, y) } }
                .firstNotNullOfOrNull { key ->
                    app.offline
                        .load(key.name, key.serializer)
                        ?.value
                        ?.firstOrNull { it.id == id }
                }
        },
    )

/** The entries of a book (all books for an empty [bookId]) in a year, as the list screen asks for them. */
internal suspend fun fetchEntries(
    app: HauswartApp,
    bookId: String,
    year: Int,
): List<CostEntry> =
    fetchAll { cursor ->
        val page = app.api.costs.costsList(cursor = cursor, limit = 200, bookId = bookId.ifEmpty { null }, year = year.toLong())
        page.items to page.nextCursor
    }

/** The payments of a book, as the balances screen asks for them; null filters are not sent. */
internal suspend fun fetchSettlements(
    app: HauswartApp,
    bookId: String?,
    year: Int?,
    person: String?,
    group: Boolean,
): List<Settlement> =
    fetchAll { cursor ->
        val page =
            app.api.costs.settlementsList(
                cursor = cursor,
                limit = 200,
                bookId = bookId,
                year = year?.toLong(),
                userId = person,
                includeOutside = if (group) true else null,
            )
        page.items to page.nextCursor
    }

/**
 * The payments a screen asks the server for with these filters; without the server they are taken out of the book's whole list
 * (all years, all people) the copy holds.
 */
internal suspend fun OfflineReads.settlements(
    app: HauswartApp,
    bookId: String,
    year: Int,
    person: String,
    group: Boolean,
): List<Settlement> =
    if (year == 0 && person.isEmpty()) {
        read(settlementsKey(bookId, 0, "")) { fetchSettlements(app, bookId.ifEmpty { null }, null, null, group) }
    } else {
        settlementsPart(app, bookId, year, person, group)
    }

private suspend fun OfflineReads.settlementsPart(
    app: HauswartApp,
    bookId: String,
    year: Int,
    person: String,
    group: Boolean,
): List<Settlement> =
    readPart(
        settlementsKey(bookId, 0, ""),
        { fetchSettlements(app, bookId.ifEmpty { null }, year.takeIf { it != 0 }, person.ifEmpty { null }, group) },
        { all ->
            all.filter { s ->
                (year == 0 || s.date.startsWith(year.toString())) &&
                    (
                        person.isEmpty() ||
                            person in listOfNotNull(s.fromUserId, s.toUserId, s.fromParticipantId, s.toParticipantId)
                    )
            }
        },
    )

/**
 * Tags, the rates, the categories the newest entries used, the entries that need a look, the budgets and where they stand this month,
 * and the recurring costs: one request each (the review list one for every 200 entries). Budget status of another month than
 * the current one is online-only.
 */
internal val COST_EXTRAS_SOURCE =
    ReplicaSource(
        "cost-extras",
        setOf("costs"),
        keysOf(
            CostKeys.TAGS,
            CostKeys.RATES,
            CostKeys.RECENT,
            CostKeys.REVIEW,
            CostKeys.BUDGETS,
            CostKeys.BUDGET_STATUS,
            CostKeys.RECURRING,
        ),
    ) {
        keep(CostKeys.TAGS, app.api.costs.costTagsList())
        keep(CostKeys.RATES, app.api.costs.costsExchangeRates())
        keep(CostKeys.RECENT, app.api.costs.costsRecentCategories())
        keep(
            CostKeys.REVIEW,
            fetchAll { cursor ->
                val page = app.api.costs.costsList(cursor = cursor, limit = 200, reviewNeeded = true)
                page.items to page.nextCursor
            },
        )
        keep(CostKeys.BUDGETS, app.api.costs.costBudgetsList())
        val (year, month) = today.take(7).split('-').map { it.toInt() }
        keep(budgetStatusKey(year, month), app.api.costs.costBudgetsStatus(year = year.toLong(), month = month.toLong()))
        keep(CostKeys.RECURRING, app.api.costs.costRecurrencesList())
    }

/** What the forecast is worked out from: when one of these moves, it is another one. */
internal val FORECAST_TOPICS = arrayOf("costs", "insurance", "tasks", "assets", "parts")

/** The cost forecast, one request; it starts today, so it is another one every day. Nothing is kept of a server from before it. */
internal val COST_FORECAST_SOURCE =
    ReplicaSource("cost-forecast", FORECAST_TOPICS.toSet(), keysOf(CostKeys.FORECAST), daily = true) {
        if (app.household.supports(FEATURE_COST_FORECAST)) keep(CostKeys.FORECAST, app.api.costs.costForecastGet())
    }

internal fun budgetStatusKey(
    year: Int,
    month: Int,
) = CostKeys.BUDGET_STATUS.of(year.toString(), month.toString())

/** The books that are not archived (what a receipt can be booked to). */
internal suspend fun fetchOpenBooks(app: HauswartApp): List<CostBook> =
    fetchAll { cursor ->
        val page = app.api.costs.costBooksList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/**
 * The rates the household used last, to prefill a conversion; null when they cannot be read, and the person types the rate
 * then (the form works without).
 */
internal suspend fun fetchRates(
    app: HauswartApp,
    reads: OfflineReads,
): ExchangeRates? =
    try {
        reads.read(CostKeys.RATES) { app.api.costs.costsExchangeRates() }
    } catch (e: CancellationException) {
        throw e
    } catch (e: ApiException) {
        null
    }

/** The rate per foreign currency of [table], when it is into the household currency [household]; none otherwise. */
internal fun ratesOf(
    table: ExchangeRates?,
    household: String,
): Map<String, String> =
    if (table != null && table.baseCurrency == household) table.items.associate { it.currency to it.rate } else emptyMap()
