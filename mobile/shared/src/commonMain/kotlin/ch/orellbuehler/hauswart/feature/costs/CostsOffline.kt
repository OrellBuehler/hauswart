package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.CostBalances
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.CostTagsListResponse
import ch.orellbuehler.hauswart.api.generated.CostsSummary
import ch.orellbuehler.hauswart.api.generated.ExchangeRates
import ch.orellbuehler.hauswart.api.generated.RecentCategories
import ch.orellbuehler.hauswart.api.generated.Settlement
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.KeyGroup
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
 * The cost books, whole (one request): the forms of other areas read them to book into (the fuel form offers them and starts from the
 * default split of the book). The rest of the costs is not copied yet; a screen of the costs keeps its own answers as before.
 */
internal val COST_BOOKS_SOURCE =
    ReplicaSource("cost-books", setOf("costs"), keysOf(CostKeys.BOOKS)) {
        keep(CostKeys.BOOKS, fetchAllBooks(app))
    }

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
