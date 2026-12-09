package ch.orellbuehler.hauswart.feature.costs

import ch.orellbuehler.hauswart.HauswartApp
import ch.orellbuehler.hauswart.api.ApiException
import ch.orellbuehler.hauswart.api.generated.Asset
import ch.orellbuehler.hauswart.api.generated.CostBook
import ch.orellbuehler.hauswart.api.generated.CostEntry
import ch.orellbuehler.hauswart.api.generated.ExchangeRates
import ch.orellbuehler.hauswart.core.fetchAll
import ch.orellbuehler.hauswart.offline.OfflineReads
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.builtins.ListSerializer

/**
 * What the cost screens keep for reading and entering without a connection (see `OfflineReads`): the keys of the answers and
 * the calls that fetch them whole. A list of a book and year is kept per book and year as far as it was looked at.
 */
internal const val BOOKS_KEY = "costs.books"
internal const val BOOKS_OPEN_KEY = "costs.books.open"
internal const val RECENT_KEY = "costs.recent"
internal const val TAGS_KEY = "costs.tags"
internal const val ASSETS_KEY = "assets.all"
internal const val RATES_KEY = "costs.rates"

internal val BOOKS_SERIALIZER = ListSerializer(CostBook.serializer())
internal val ENTRIES_SERIALIZER = ListSerializer(CostEntry.serializer())
internal val ASSETS_SERIALIZER = ListSerializer(Asset.serializer())

internal fun listKey(
    bookId: String,
    year: Int,
): String = "costs.list.${bookId.ifEmpty { "all" }}.$year"

internal fun summaryKey(
    bookId: String,
    year: Int,
): String = "costs.summary.${bookId.ifEmpty { "all" }}.$year"

internal fun balancesKey(bookId: String): String = "costs.balances.${bookId.ifEmpty { "all" }}"

internal fun settlementsKey(
    bookId: String,
    year: Int,
    person: String,
): String = "costs.settlements.${bookId.ifEmpty { "all" }}.$year.${person.ifEmpty { "all" }}"

internal const val REVIEW_KEY = "costs.review"

/** Every book, archived ones too. */
internal suspend fun fetchAllBooks(app: HauswartApp): List<CostBook> =
    fetchAll { cursor ->
        val page = app.api.costs.costBooksList(cursor = cursor, limit = 200, includeArchived = true)
        page.items to page.nextCursor
    }

/** The books that are not archived (what a receipt can be booked to). */
internal suspend fun fetchOpenBooks(app: HauswartApp): List<CostBook> =
    fetchAll { cursor ->
        val page = app.api.costs.costBooksList(cursor = cursor, limit = 200)
        page.items to page.nextCursor
    }

/** Every device, plant and vehicle an entry can be tied to. */
internal suspend fun fetchAllAssets(app: HauswartApp): List<Asset> =
    fetchAll { cursor ->
        val page = app.api.assets.assetsList(cursor = cursor, limit = 200)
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
        reads.read(RATES_KEY, ExchangeRates.serializer()) { app.api.costs.costsExchangeRates() }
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
