// Generated from docs/openapi.json by `bun run mobile:api`. Do not edit.
@file:OptIn(ExperimentalSerializationApi::class)

package ch.orellbuehler.hauswart.api.generated

import ch.orellbuehler.hauswart.api.ApiHttp
import ch.orellbuehler.hauswart.api.BinaryBody
import ch.orellbuehler.hauswart.api.Patch
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

class CostsApi internal constructor(
    private val http: ApiHttp,
) {
    /**
     * List cost entries
     *
     * Newest first by date. Filter by book (`bookId`; an unknown book is a 404, not an empty list), year or a date range (`from`/`to`), category, asset, room, defect, who paid (`paidBy`, a user id or `me`), whether a person still has to review the entry (`reviewNeeded=true|false`), the tag it carries (`tagId`; an unknown tag is a 404) and a search text over title, payee and notes. Amounts are minor units of the entry's currency: positive = expense, negative = refund. Every entry carries its book and whether that book is tax relevant (`bookTaxRelevant`) and its tags. `paidBy` also finds an entry several people paid (any of its payers). `payers` (who paid what, signed like the entry) and `bearers` (everybody who bears a part, people outside the household of a group book included) are always present; `shares` lists household members only, for clients from before group books. An entry in another currency with a frozen conversion carries `exchangeRate`, `convertedAmountMinor` and `convertedCurrency`.
     *
     * @param category repair | utilities | renewal_fund | purchase | mortgage_interest | mortgage_principal | insurance | renovation | maintenance | fuel | taxes_fees | groceries | household | dining | leisure | travel | health | gifts | transport | subscriptions | other
     */
    suspend fun costsList(
        cursor: String? = null,
        limit: Long? = null,
        bookId: String? = null,
        year: Long? = null,
        from: String? = null,
        to: String? = null,
        category: String? = null,
        assetId: String? = null,
        roomId: String? = null,
        defectId: String? = null,
        paidBy: String? = null,
        tagId: String? = null,
        reviewNeeded: Boolean? = null,
        q: String? = null,
    ): CostsListResponse =
        http.json("GET", "/api/v1/costs", listOf("cursor" to cursor, "limit" to limit, "bookId" to bookId, "year" to year, "from" to from, "to" to to, "category" to category, "assetId" to assetId, "roomId" to roomId, "defectId" to defectId, "paidBy" to paidBy, "tagId" to tagId, "reviewNeeded" to reviewNeeded, "q" to q), CostsListResponse.serializer())

    /**
     * Book a cost
     *
     * `bookId` defaults to the default book (`isDefault` in `GET /cost-books`; an archived book is a 400 on `bookId`), `currency` to the household's, `date` to today. `splitMode` defaults to the book's default split: `ownership` divides by the people's current ownership shares, `equal` equally among everybody or, with `participantIds`, among those household members only (each listed once), `custom` by exactly one of `shares` (percent as basis points, sum 10000) or `shareAmounts` (each person's exact part: household members, each once, positive minor units adding up to the absolute amount, also for a refund; a person who bears nothing is left out), `none` does not split; `participantIds` with any other split, and `shares` or `shareAmounts` with any other than `custom`, are a 400 on the field, both together a 400 on `shareAmounts`, `custom` with neither a 400 on `shares`. The shares are frozen with the entry; the parts (`shares[].amountMinor`) add up to the amount exactly (the amounts entered, else largest remainder, ties to the earlier user id), and `customSplitBy` says how a custom split was entered (`percent` or `amount`). `countsAsExpense` defaults to false for a mortgage repayment (equity), else true. `deductible` other than `unknown` needs a tax relevant book (400 on `deductible` otherwise). `tagIds` label the entry with tags (`/cost-tags`; 400 on `tagIds` for one that does not exist). A finance provider's transaction is booked by accepting its suggestion; `financeSuggestionId` instead ties an entry you book by hand to one of your own pending cost suggestions from the finance app (`GET /finance/matches` finds them): in the same transaction the suggestion is accepted and the entry remembers the transaction, so it is never booked twice and its back-link is written (404 for a suggestion that is not yours, 400 on the field when it is not a cost or its amount or currency differs from the entry's, 409 when it is decided already). Without `financeSuggestionId`, when exactly one of the payer's pending cost suggestions looks like the new entry (same amount and currency, at most 3 days apart, similar text) it becomes a `link` suggestion to this entry in the same transaction (a recurring booking does the same); nothing is accepted by itself, and several fitting suggestions change nothing. `receiptTaskId` books the entry for a task of the receipt queue (`/ai-tasks`): in the same transaction the entry is flagged `reviewNeeded` and recorded on the task (`bookedSoFar` of `GET /ai-tasks/{id}`, `receiptTaskId` on the entry), so an interrupted client or another one sees what is booked already; an unknown task is a 400 on the field, a task that is done or dismissed a 409 `conflict` (`details.status`). A repeated `idempotencyKey` (8 to 128 characters; unique per person who books, whatever credential they use) returns the first entry with status 200 and books nothing; the same key for a different entry (amount, currency, category, title or receipt task; book, date or payer when the retry names them; the split as far as the retry names it: the mode, the same basis points per person for `shares` on an entry split in percent, the same amounts per person for `shareAmounts` on one split as amounts, the same people for `participantIds`) is a 409 `conflict`; once the entry is deleted its key is free again. Send one per attempt to save, and keep it for a retry that got no answer. A 409 `conflict` carries `details.code` so a client does not have to guess: `idempotency_key_reused` (the key stands for another entry), `suggestion_decided` (the suggestion named by `financeSuggestionId` was accepted or dismissed already, or its transaction is booked) or `receipt_task_closed` (the receipt task is not waiting any more; `details.status`). A refused request books nothing and spends no key. **Several payers**: `payers: [{userId | participantId, amountMinor}]` (positive minor units of the entry's currency, adding up to the absolute amount, each person once; 400 on `payers`) says who paid what, also for a refund; never together with `paidByUserId` or `paidByParticipantId` (400 on `payers`), which name one person who paid all of it (`paidByUserId: null`: nobody). An entry with several payers names in `paidByUserId` the member who paid most (the earlier user id on a tie). **Other currency**: `exchangeRate` (household units per 1 unit of `currency`, a plain decimal with a point, at most 6 digits before it and 12 after, more than zero: `0.9432`) or `convertedAmountMinor` (what the entry came to in the household currency, positive; the rate it implies is stored) freezes a conversion with the entry. At most one of them (400 on `convertedAmountMinor`), only for a currency other than the household's (400 on the field), and a converted amount of zero or beyond the largest entry is a 400 on `exchangeRate`. Balances, totals, budgets and statistics then count the entry by the converted amount (`convertedAmountMinor` and `convertedCurrency` in the answer, signed like the amount; each person's part by `bearers[].convertedAmountMinor`); an entry in another currency without one stays out of them and is counted in `otherCurrencyCount`. `GET /costs/exchange-rates` offers the rates the household used last. **People outside the household**: in a group book (`group` in `GET /cost-books/{id}`) an entry names people by `userId` (a member of the book) or `participantId` (a person outside the household in that book): `paidByParticipantId` names who paid, `shares` and `shareAmounts` take `participantId` instead of `userId`, `outsideParticipantIds` narrow an `equal` split together with `participantIds` (an `equal` split without either is everybody of the book who is not archived). Only people of the book may be named (400 on the field that names them), an archived person takes no new entry, and a group book has no `ownership` split (400 on `splitMode`). The answer lists everybody who bears a part in `bearers` and every payer in `payers` (`shares` stays the members only, as before).
     */
    suspend fun costsCreate(
        body: CostsCreateRequest,
    ): CostEntry =
        http.json("POST", "/api/v1/costs", emptyList(), CostsCreateRequest.serializer(), body, CostEntry.serializer())

    /**
     * Costs of a year: totals and settlement
     *
     * Totals per category, month and asset (top ten) and per tax class count entries in the household currency that count as an expense; mortgage repayments are reported as `equityTotalMinor`; the tax classes count the entries of tax relevant books only. `people` and `settlement` cover every split entry with a payer of the year: `balanceMinor` = paid - share, and `settlement` lists who pays whom to square the balances. Recorded payments (`/settlements`) are not part of a year: the running balance with them is `GET /costs/balances`. With `assetId`, `bookId` or `tagId` only the entries of that asset, book or tag are counted; a `bookId` or `tagId` that names nothing is a 404. An entry in another currency counts by the conversion frozen with it, `otherCurrencyCount` counts those that have none. In a group book (people outside the household) `expenseTotalMinor` and the breakdowns count what the household's members bear of an entry; with that book's `bookId` `parties` lists everybody (`{userId | participantId, name, outside, paidMinor, shareMinor, sentMinor, receivedMinor, balanceMinor}`) and `suggestedTransfers` the payments between any two people that would square them, while `people` stays the members only and `settlement` is empty; the year of all books leaves the balances of group books out of `people`, `settlement` and `parties`.
     */
    suspend fun costsSummary(
        year: Long? = null,
        assetId: String? = null,
        bookId: String? = null,
        tagId: String? = null,
    ): CostsSummary =
        http.json("GET", "/api/v1/costs/summary", listOf("year" to year, "assetId" to assetId, "bookId" to bookId, "tagId" to tagId), CostsSummary.serializer())

    /**
     * The exchange rates the household used last
     *
     * To prefill the rate of a foreign-currency entry or payment: for every currency other than the household's that an entry or a payment was converted from into the household currency (`exchangeRate` on `POST /costs` and `POST /settlements`), the rate used most recently, by the date of the entry or payment, then by when it was entered: `{currency, rate, date}` sorted by currency, with the household currency as `baseCurrency`. A rate is household units per one unit of the foreign currency ("0.9432": 1 EUR is 0.9432 CHF). Only what the household entered itself is offered, there is no external source of rates; empty while nothing was converted. Read scope.
     */
    suspend fun costsExchangeRates(): ExchangeRates =
        http.json("GET", "/api/v1/costs/exchange-rates", emptyList(), ExchangeRates.serializer())

    /**
     * The categories the newest entries used
     *
     * How often each category was used by the newest 100 entries of each book (`entriesPerBook`), as rows `{bookId, category, count}` per book in the order of the books, most used first: what a form needs to offer the likely categories first without reading whole entries. Every entry counts, refunds and other currencies too; archived books are included. With `bookId` only that book is answered (a book that does not exist is a 404). Read scope.
     */
    suspend fun costsRecentCategories(
        bookId: String? = null,
    ): RecentCategories =
        http.json("GET", "/api/v1/costs/recent-categories", listOf("bookId" to bookId), RecentCategories.serializer())

    /**
     * Move cost entries to another book
     *
     * Moves the entries in `ids` (1 to 500) or every entry of the device `assetId` into the book `bookId`, all or nothing in one transaction; give exactly one of `ids` and `assetId` (400 on `ids` otherwise). The book must be open (400 on `bookId` for an unknown or archived one), an unknown id is a 400 on `ids` and nothing moves, an unknown device a 400 on `assetId`. Entries already in the book are counted as `unchanged`. An entry keeps its split, payer and frozen shares: moving changes which ledger it counts in (summaries, balances, the book's CSV), not who bears it. Entries booked by a fuel log entry move too (the fill owns their amount, currency, date and device only). Moving into a book that is not tax relevant resets a tax class other than `unknown` to `unknown` (`deductibleReset` counts them). With `dryRun: true` nothing is written: the same checks and the same numbers come back with `dryRun: true`, `moved` and `deductibleReset` saying what a move would do and `years` the first and last year of the dates of the entries that would move (null when none would), so a client can show "23 entries from 2024-2026, 5 lose their tax class" before the person confirms. A real move answers `dryRun: false` and the same `years` of what it moved. Entries that name somebody the target book does not have (a member a group book lacks, a person outside the household of another book) cannot move there: a 400 on `bookId` with `details.code` `book_people` and the number of such entries in `details.entryCount`, and nothing moves (a dry run says the same). So can an entry split by ownership shares not move into a group book, which has no ownership split: the same 400 with `details.code` `book_split` (checked after the people; give those entries another split first).
     */
    suspend fun costsMoveToBook(
        body: CostsMoveToBookRequest,
    ): MoveCostsToBookResult =
        http.json("POST", "/api/v1/costs/move-to-book", emptyList(), CostsMoveToBookRequest.serializer(), body, MoveCostsToBookResult.serializer())

    /**
     * Cost entries of a year as CSV
     *
     * UTF-8 with a byte order mark, semicolon separated and CRLF line ends (opens in Swiss Excel). Amounts are plain decimals with a point and no thousands separator (`-12.50`), so they parse the same everywhere. Text that would be read as a formula is prefixed with an apostrophe. Columns are only ever added at the end (`tags` is the last one: the tag names of the entry, by name, separated by a comma and a space). With `bookId` or `tagId` only that book's or tag's entries are exported (404 for one that does not exist). Since conversions and several payers the columns `exchange_rate` (the frozen rate), `amount_household` (what the entry comes to in the household currency: its amount in that currency, the converted amount with a conversion, empty for another currency without one) and `payers` (only for an entry that several people or a person outside the household paid: `Name 60.00, Name 40.00`, in the entry's currency, ordered by id) follow `tags`, so `tags` is no longer the last column.
     */
    suspend fun costsExport(
        year: Long? = null,
        bookId: String? = null,
        tagId: String? = null,
    ): BinaryBody =
        http.binary("GET", "/api/v1/costs/export.csv", listOf("year" to year, "bookId" to bookId, "tagId" to tagId))

    /**
     * Get a cost entry
     */
    suspend fun costsGet(
        id: String,
    ): CostEntry =
        http.json("GET", "/api/v1/costs/${ApiHttp.segment(id)}", emptyList(), CostEntry.serializer())

    /**
     * Change a cost entry
     *
     * Setting `splitMode` to `ownership` or `equal` splits again by the people's current shares (`equal` among everybody); `shares` (basis points) and `shareAmounts` (each person's exact part, positive minor units adding up to the absolute amount the entry has after the change, also for a refund) need `custom` (the entry's, or the one set in the same request), never both (400 on `shareAmounts`), and `custom` set on an entry with another split needs one of them (400 on `shares`); `participantIds` need an `equal` split (the entry's, or the one set in the same request) and split again among those members. `shareAmounts` replace the split; `shares`, `participantIds` or another mode replace it and leave no exact amounts (`customSplitBy` reads `percent` then), even `shares` that repeat the `shareBps` the entry answers with. Changing only the amount keeps the frozen shares: an entry split as amounts whose amount changes in size without new `shareAmounts` drops its exact amounts and keeps the proportions (its basis points), so it stays `custom` and reads `customSplitBy: percent`; the same amount again, or with the other sign, keeps them, and so does a change of `currency` alone (the amounts are minor units like `amountMinor`; a currency change with another `amountMinor` drops them). `tagIds` replaces the entry's tags (an empty list removes them all). `financeSuggestionId` ties the entry to one of your own pending cost suggestions from the finance app as when booking (checked against the amount and currency the entry has after the change; 409 for an entry that is tied to a finance item already, unless it is that very suggestion, which changes nothing). `bookId` moves the entry to another book that is not archived (an entry may stay in an archived book); moving it to a book that is not tax relevant resets its `deductible` to `unknown` unless the request sets it, and `deductible` other than `unknown` (and other than the entry's own) is a 400 there. An entry booked from a finance provider keeps its source; its back-link in the provider is refreshed. An entry a fuel log entry booked (`fuelLogId` is set) keeps its amount, currency, date and device as that entry has them: asking for other values is a 409 `conflict` with `details.fuelLogId` (the first three change with `PATCH /fuel-logs/{id}`, the device is the vehicle and stays); sending the current values is fine, and category, title, notes, payee, payer, split, deductibility, room, defect and service log entry stay editable here. A 409 about the finance link carries `details.code`: `entry_tied` (the entry is tied to a finance item already) or `suggestion_decided` (the suggestion named by `financeSuggestionId` is decided already); the fuel log lock has `details.fuelLogId` instead. `payers`, `paidByParticipantId`, `exchangeRate`, `convertedAmountMinor`, `outsideParticipantIds` and the `participantId` forms of `shares` and `shareAmounts` work as on create. **Payers**: `payers` replaces who paid (one row makes that person the only payer); `paidByUserId` or `paidByParticipantId` makes that one person the only payer, `paidByUserId: null` nobody; a `paidByUserId` equal to the one the entry shows while it has several payers is no change (a client that sends back what it read keeps them); a change of the amount scales the payers in proportion (largest remainder, they keep adding up to the amount) and a change of its sign flips them. **Conversion**: `exchangeRate` or `convertedAmountMinor` sets it, `null` for either clears it (at most one of the two); a change of the amount or its sign converts again at the stored rate (400 on `amountMinor` when that gives zero or too much: name a new conversion), a change of currency drops the conversion unless the request names a new one, and while neither changes it stays. Moving an entry with `bookId` into or out of a group book is a 400 on `bookId` while the entry names somebody the target book does not have (`details.code` `book_people`, `details.entryCount` 1) or, into a group book, while it is split by ownership shares, which a group book has none of (`details.code` `book_split`; send another `splitMode` in the same request to move it).
     */
    suspend fun costsUpdate(
        id: String,
        body: CostsUpdateRequest,
    ): CostEntry =
        http.json("PATCH", "/api/v1/costs/${ApiHttp.segment(id)}", emptyList(), CostsUpdateRequest.serializer(), body, CostEntry.serializer())

    /**
     * Delete a cost entry
     *
     * Removes the entry with its comments and attachments, and its back-link in the finance provider. A transaction booked from a provider is not offered again. An entry a fuel log entry booked (`fuelLogId` is set) goes with that entry: 409 `conflict` with `details.fuelLogId`, delete it with `DELETE /fuel-logs/{id}`.
     */
    suspend fun costsDelete(
        id: String,
    ) =
        http.empty("DELETE", "/api/v1/costs/${ApiHttp.segment(id)}", emptyList())

    /**
     * Mark a cost entry as reviewed
     *
     * Clears `reviewNeeded` and records who looked at the entry and when (`reviewedByUserId`, `reviewedAt`). Entries booked from a receipt in the receipt queue (`/ai-tasks`) are flagged until somebody does this. Reviewing an entry nobody has to review changes nothing and answers 200 with the entry as it is (the first reviewer stays), so a retry is harmless. No request body.
     */
    suspend fun costsReview(
        id: String,
    ): CostEntry =
        http.json("POST", "/api/v1/costs/${ApiHttp.segment(id)}/review", emptyList(), CostEntry.serializer())

    /**
     * Where everybody stands: running balances and suggested payments
     *
     * All-time balance per household member: paid - share over the split entries with a payer, plus the payments they made (settlements) minus those they received; positive means the others owe this person. Pass `bookId` for one book (its settlements only; payments across all books cannot be attributed and stay out) or `all=true` for every book together, archived ones and payments across all books included; without parameters all books are used. A book together with `all=true`, or `all=false` without a book, is a 400; an unknown `bookId` is a 404. In the view of one book `crossBookSettlements` says how many recorded payments across all books (and for how much, household currency) the view leaves out; in the view of all books it is null. Only the household currency is counted (`otherCurrencyCount` says how many entries and payments were left out). `suggestedPayments` are the fewest payments that square the balances; each says in `canRecord` whether the caller may record it as paid (its receiver is the caller, or an administrator asks; for a person outside the household in `suggestedTransfers` any member), so a client shows the button or says who confirms the receipt without trying. A server from before the rule leaves it out; read that as allowed. The per-year settlement in `GET /costs/summary` is separate and does not include recorded payments. **Other currencies**: an entry or a payment in another currency with a frozen conversion counts by the converted amount; `otherCurrencyCount` counts only those without one. **Group books**: a book with people outside the household (see `PUT /cost-books/{id}/participants`) has balances of its own: its entries and payments are not part of the household-wide view (no `bookId`, `all=true`, the dashboard), and with its `bookId` the answer has `group: true`, `parties` (every person of the book who is not archived or still has something in it, `{userId | participantId, name, outside, paidMinor, shareMinor, sentMinor, receivedMinor, balanceMinor}`) and `suggestedTransfers` (the fewest payments between any two people that square them, each with `fromUserId | fromParticipantId`, `toUserId | toParticipantId`, the names and `outside` flags). `people` then lists the household members of the book only and `suggestedPayments` is empty, so a client from before group books reads what it always read. Every view carries `group` and `parties`.
     */
    suspend fun costsBalances(
        bookId: String? = null,
        all: Boolean? = null,
    ): CostBalances =
        http.json("GET", "/api/v1/costs/balances", listOf("bookId" to bookId, "all" to all), CostBalances.serializer())

    /**
     * List cost books
     *
     * The ledgers entries are booked into (by default `Wohnung`, `Haushalt` and `Auto`). Active books by sort order; archived ones only with `includeArchived=true`, after the active ones. `isDefault` marks the book an entry without `bookId` goes to: exactly one book has it, never an archived one and never a group book (a book with people outside the household), and reordering the books does not move it.
     */
    suspend fun costBooksList(
        cursor: String? = null,
        limit: Long? = null,
        includeArchived: Boolean? = null,
    ): CostBooksListResponse =
        http.json("GET", "/api/v1/cost-books", listOf("cursor" to cursor, "limit" to limit, "includeArchived" to includeArchived), CostBooksListResponse.serializer())

    /**
     * Create a cost book
     *
     * `slug` is derived from the name, `defaultSplitMode` is `ownership` (or `equal`, `none`), `taxRelevant` false (only a tax relevant book takes a `deductible` class on its entries) and the book goes to the end of the list. `isDefault: true` makes it the default book (the previous one stops being it; a group book cannot be the default: 400 on `isDefault` together with `participants`). Names are unique without regard to case, umlauts included (409 `conflict`). `participants` (see `PUT /cost-books/{id}/participants`; a member by `userId`, a person outside the household by `name`) makes it a group book from the start: at least two people (400 on `participants`), the default split is `equal` and `ownership` is a 400 on `defaultSplitMode`. The answer carries `group` and `participants` (an ordinary book lists every household member).
     */
    suspend fun costBooksCreate(
        body: CostBooksCreateRequest,
    ): CostBook =
        http.json("POST", "/api/v1/cost-books", emptyList(), CostBooksCreateRequest.serializer(), body, CostBook.serializer())

    /**
     * Get a cost book
     */
    suspend fun costBooksGet(
        id: String,
    ): CostBook =
        http.json("GET", "/api/v1/cost-books/${ApiHttp.segment(id)}", emptyList(), CostBook.serializer())

    /**
     * Change, archive or restore a cost book
     *
     * `archived` archives (closed to new entries; its entries and payments stay and still count in the balances) or restores. The last book that is not archived cannot be archived (409 `conflict`), nor the last open book without people outside the household while group books are open (409 `conflict`, `details.lastOrdinaryBook`: the default has to be one of them). `isDefault: true` makes the book the default in the same step the previous default loses it (400 on `isDefault` for an archived book that stays archived, and for a group book: the default is never one; restore and default may be sent together); `isDefault: false` on the default book is a 409, name another default instead. Archiving the default book hands the default to the first book that is still open and has no people outside the household (by sort order); restoring a book never makes it the default. Switching `taxRelevant` off keeps what its entries say about their tax class; it stays out of the tax breakdown. A group book cannot take `ownership` as its default split (400 on `defaultSplitMode`); its people are changed with `PUT /cost-books/{id}/participants`.
     */
    suspend fun costBooksUpdate(
        id: String,
        body: CostBooksUpdateRequest,
    ): CostBook =
        http.json("PATCH", "/api/v1/cost-books/${ApiHttp.segment(id)}", emptyList(), CostBooksUpdateRequest.serializer(), body, CostBook.serializer())

    /**
     * Delete an empty cost book
     *
     * Only a book without entries, payments and recurring costs can be deleted; otherwise 409 `conflict` with `details.entryCount` and `details.settlementCount` (or `details.recurrenceCount`): archive it instead. The last book that is not archived cannot be deleted either, nor the last open book without people outside the household while group books are open (409 `conflict`, `details.lastOrdinaryBook`). Deleting the default book hands the default to the first book that is still open and has no people outside the household. The book's budgets go with it.
     */
    suspend fun costBooksDelete(
        id: String,
    ) =
        http.empty("DELETE", "/api/v1/cost-books/${ApiHttp.segment(id)}", emptyList())

    /**
     * Set the people of a cost book (a group book)
     *
     * Replaces the people of the book with the list in `participants`, in that order: a household member by `userId`, a person outside the household that is in the book already by `participantId` (their id and entries stay; `name` renames them), a new one outside the household by `name` (1 to 60 characters, unique in the book without regard to case); `archived: true` closes a person to new entries while they stay in the entries and balances they are part of. A list of at least two people makes it a **group book**: the balances of its entries and payments are the group's own and no longer part of the household's (`GET /costs/balances` without a book, the dashboard), entries name people by `userId` or `participantId` and only people of the book may be named (400 on the field), the default split is never `ownership` (it becomes `equal`), and what the household's members bear of an entry is what counts as the household's expense. One person (400 on `participants`), a member or a name twice, an unknown member or a `participantId` that is not in this book are a 400 on `participants`. A person who is part of entries or payments cannot be left out (409 `conflict`, `details.people[]` = `{userId, participantId, name, entryCount, settlementCount}`): list them, archived if they take no new entries; everybody else left out is removed. An empty list makes the book an ordinary one again (every household member, nobody outside), a 409 with the same details while a person outside the household is part of entries or payments. The default book cannot be given people of its own: a list of people on it is a 409 `conflict` with `details.isDefault` true, make another book the default first. The answer is the book with `group` and `participants`.
     */
    suspend fun costBooksParticipantsPut(
        id: String,
        body: CostBooksParticipantsPutRequest,
    ): CostBook =
        http.json("PUT", "/api/v1/cost-books/${ApiHttp.segment(id)}/participants", emptyList(), CostBooksParticipantsPutRequest.serializer(), body, CostBook.serializer())

    /**
     * List cost tags
     *
     * The labels cost entries carry, by name without regard to case, with the number of entries that carry each. Not paged: there are at most 200.
     */
    suspend fun costTagsList(): CostTagsListResponse =
        http.json("GET", "/api/v1/cost-tags", emptyList(), CostTagsListResponse.serializer())

    /**
     * Create a cost tag
     *
     * `color` is a key the client maps to a colour and defaults to `gray`. Names are unique without regard to case, umlauts included (409 `conflict`), and there are at most 200 tags (409).
     */
    suspend fun costTagsCreate(
        body: CostTagsCreateRequest,
    ): CostTag =
        http.json("POST", "/api/v1/cost-tags", emptyList(), CostTagsCreateRequest.serializer(), body, CostTag.serializer())

    /**
     * Get a cost tag
     */
    suspend fun costTagsGet(
        id: String,
    ): CostTag =
        http.json("GET", "/api/v1/cost-tags/${ApiHttp.segment(id)}", emptyList(), CostTag.serializer())

    /**
     * Rename or recolour a cost tag
     */
    suspend fun costTagsUpdate(
        id: String,
        body: CostTagsUpdateRequest,
    ): CostTag =
        http.json("PATCH", "/api/v1/cost-tags/${ApiHttp.segment(id)}", emptyList(), CostTagsUpdateRequest.serializer(), body, CostTag.serializer())

    /**
     * Delete a cost tag
     *
     * The entries (and recurring costs) that carried the tag stay, without it.
     */
    suspend fun costTagsDelete(
        id: String,
    ) =
        http.empty("DELETE", "/api/v1/cost-tags/${ApiHttp.segment(id)}", emptyList())

    /**
     * List cost budgets
     *
     * What the household wants to spend in a book, a category or both, per calendar month or year, in the order the budgets were made; inactive ones included. Where they stand is `GET /costs/budgets/status`.
     */
    suspend fun costBudgetsList(): CostBudgetsListResponse =
        http.json("GET", "/api/v1/cost-budgets", emptyList(), CostBudgetsListResponse.serializer())

    /**
     * Set a cost budget
     *
     * For a book (`bookId`), a category (`category`) or both (400 on `bookId` when it names neither), per `month` or `year`, in the household currency of the day. One budget per book, category and period (409 `conflict`). Deleting a book deletes its budgets.
     */
    suspend fun costBudgetsCreate(
        body: CostBudgetsCreateRequest,
    ): CostBudget =
        http.json("POST", "/api/v1/cost-budgets", emptyList(), CostBudgetsCreateRequest.serializer(), body, CostBudget.serializer())

    /**
     * Where the active budgets stand
     *
     * For every active budget: what the entries in its scope add up to (entries that count as an expense, refunds netted off, in the budget's currency) in the month `year`/`month` for a monthly budget or in the whole `year` for a yearly one, what is left, the whole percent used and a `state`: `ok`, `warning` from 80 % (`warningPercent`) or `exceeded` from 100 %. `year` and `month` default to today in the household zone, each on its own. Nothing is announced by a notification; a client shows the state.
     */
    suspend fun costBudgetsStatus(
        year: Long? = null,
        month: Long? = null,
    ): CostBudgetStatus =
        http.json("GET", "/api/v1/costs/budgets/status", listOf("year" to year, "month" to month), CostBudgetStatus.serializer())

    /**
     * What the next 12 months will cost
     *
     * Worked out from what the household already has: recurring costs, insurance premiums, open bills of the finance app, payments that repeat in the booked entries, tasks that cost something (`expectedCostMinor`, else what they cost before, else the parts to buy) and devices that reach the end of their expected life. Every line says where it comes from and whether its amount is agreed (`certain`) or a guess. A payment that shows up in several places is counted once: the other lines have the state `duplicate`. Everyday spending and fuel are not part of it. Household data, the same for every member; nothing is stored.
     */
    suspend fun costForecastGet(): CostForecast =
        http.json("GET", "/api/v1/costs/forecast", emptyList(), CostForecast.serializer())

    /**
     * Leave a line out of the cost forecast or count it
     *
     * `exclude` takes a line out of the totals, `include` counts one the server took for a duplicate, null takes the decision back. It holds for the whole household and stays until it is changed. `include` changes nothing for a line that is in no total for another reason (no amount, another currency, past its expected life).
     */
    suspend fun costForecastChoose(
        body: CostForecastDecision,
    ): CostForecastDecision =
        http.json("PUT", "/api/v1/costs/forecast/choices", emptyList(), CostForecastDecision.serializer(), body, CostForecastDecision.serializer())

    /**
     * Get a cost budget
     */
    suspend fun costBudgetsGet(
        id: String,
    ): CostBudget =
        http.json("GET", "/api/v1/cost-budgets/${ApiHttp.segment(id)}", emptyList(), CostBudget.serializer())

    /**
     * Change a cost budget
     *
     * `null` for `bookId` or `category` removes that half of the scope; what is left must name a book or a category (400 on `bookId`). `active: false` keeps the budget but leaves it out of the status. A change that makes it the same as another budget is a 409.
     */
    suspend fun costBudgetsUpdate(
        id: String,
        body: CostBudgetsUpdateRequest,
    ): CostBudget =
        http.json("PATCH", "/api/v1/cost-budgets/${ApiHttp.segment(id)}", emptyList(), CostBudgetsUpdateRequest.serializer(), body, CostBudget.serializer())

    /**
     * Delete a cost budget
     */
    suspend fun costBudgetsDelete(
        id: String,
    ) =
        http.empty("DELETE", "/api/v1/cost-budgets/${ApiHttp.segment(id)}", emptyList())

    /**
     * List recurring costs
     *
     * The costs that repeat (rent, insurance, a subscription): the ones that book first, soonest `nextDate` first, then the paused and finished ones by title. `active=true` lists the ones that book, `active=false` the paused and finished ones; `bookId` narrows to one book. Not paged: there are at most 200.
     */
    suspend fun costRecurrencesList(
        active: Boolean? = null,
        bookId: String? = null,
    ): CostRecurrencesListResponse =
        http.json("GET", "/api/v1/cost-recurrences", listOf("active" to active, "bookId" to bookId), CostRecurrencesListResponse.serializer())

    /**
     * Set up a recurring cost
     *
     * The template of an entry (the fields of `POST /costs` without a date) and a rule: every `interval` months (`monthly`), quarters or years, counted from the month of `startDate`, on `dayOfMonth` (default: the day of `startDate`; a day a shorter month does not have means its last day, so 31 gives 31 January, 28 February, 31 March). The first occurrence is the first one on or after `startDate`; `endDate` (included) closes the series. The template is checked as booking would be (400 on the field for an unknown book, asset, room, payer or tag, a book that is archived, a split that does not fit, a tax class in a book without one; 400 on `endDate` when it leaves no occurrence). A scheduler books each occurrence that falls due, on its date in the household time zone, as an entry with `source: recurring`, `recurrenceId` set and no review flag; an occurrence is booked once even if the run is repeated, and a server that was down books each occurrence it missed. A `startDate` in the past is therefore booked right away, up to 120 occurrences per call. The split is worked out when an entry is booked, so a changed ownership share applies to later entries only.
     */
    suspend fun costRecurrencesCreate(
        body: CostRecurrencesCreateRequest,
    ): CostRecurrence =
        http.json("POST", "/api/v1/cost-recurrences", emptyList(), CostRecurrencesCreateRequest.serializer(), body, CostRecurrence.serializer())

    /**
     * Get a recurring cost
     */
    suspend fun costRecurrencesGet(
        id: String,
    ): CostRecurrence =
        http.json("GET", "/api/v1/cost-recurrences/${ApiHttp.segment(id)}", emptyList(), CostRecurrence.serializer())

    /**
     * Change, pause or resume a recurring cost
     *
     * Changes the template for the entries booked from now on (the ones booked already stay as they are) and the rule. After a change of the rule the series continues after the newest occurrence that was booked. `active: false` pauses it; `active: true` on a paused one resumes it at the first occurrence on or after today, skipping what fell due meanwhile. Touching the template asks for an open book (400 on `bookId` for an archived one: move it to another); pausing or changing only the rule does not. `splitMode` `equal` without `participantIds` splits among everybody again, also for a template that was narrowed to some people. A tax class (`deductible`) means something in a tax relevant book only: moving the template to a book that is not tax relevant resets it to `unknown` unless the request sets it, and a class other than `unknown` (and other than the template's own) is a 400 on `deductible` there; entries booked from a template whose book lost its tax class get `unknown`. A new `category` brings the default of `countsAsExpense` along unless the template's value was set on purpose or the request names it, as for an entry. Occurrences already due after the change are booked right away. Any change clears `lastError`.
     */
    suspend fun costRecurrencesUpdate(
        id: String,
        body: CostRecurrencesUpdateRequest,
    ): CostRecurrence =
        http.json("PATCH", "/api/v1/cost-recurrences/${ApiHttp.segment(id)}", emptyList(), CostRecurrencesUpdateRequest.serializer(), body, CostRecurrence.serializer())

    /**
     * Delete a recurring cost
     *
     * The entries it booked stay (with `source: recurring`, but no longer tied to it: `recurrenceId` becomes null).
     */
    suspend fun costRecurrencesDelete(
        id: String,
    ) =
        http.empty("DELETE", "/api/v1/cost-recurrences/${ApiHttp.segment(id)}", emptyList())

    /**
     * Book the next due occurrence now
     *
     * Books the next occurrence if it is due (on or before today in the household time zone), exactly one, so a series that is behind needs several calls; `entry` is the new entry. Nothing is booked, and `entry` is null, for a paused or finished recurring cost or one whose next occurrence is still ahead. A booking that fails (the book is archived: 400 on `bookId`) is also recorded as `lastError`. No request body.
     */
    suspend fun costRecurrencesRun(
        id: String,
    ): CostRecurrenceRun =
        http.json("POST", "/api/v1/cost-recurrences/${ApiHttp.segment(id)}/run-now", emptyList(), CostRecurrenceRun.serializer())

    /**
     * List recorded payments between the people
     *
     * Newest first by date. Filter by book (`bookId`; payments across all books are not listed then; a book that does not exist is a 404, not an empty list), year or a date range, and by a person who made or received them (`userId`, a user id or `me`). **Group books**: without `bookId` the list is the one that explains the household-wide balance (`GET /costs/balances` leaves group books out): the payments recorded in a group book are not listed, between household members too, and neither are payments with a person outside the household, so a client from before group books never meets an id it does not know. `bookId` of a group book lists its payments between household members; the payments with outside people there need `includeOutside=true`; `includeOutside=true` without `bookId` lists every payment, group books included. `userId` may also be the id of a person outside the household, which asks for the payments with outside people (`includeOutside` is then true unless the request says `false`). Payments in another currency carry `exchangeRate`, `convertedAmountMinor` and `convertedCurrency` when they were converted.
     */
    suspend fun settlementsList(
        cursor: String? = null,
        limit: Long? = null,
        bookId: String? = null,
        year: Long? = null,
        from: String? = null,
        to: String? = null,
        userId: String? = null,
        includeOutside: Boolean? = null,
    ): SettlementsListResponse =
        http.json("GET", "/api/v1/settlements", listOf("cursor" to cursor, "limit" to limit, "bookId" to bookId, "year" to year, "from" to from, "to" to to, "userId" to userId, "includeOutside" to includeOutside), SettlementsListResponse.serializer())

    /**
     * Record a payment between two people
     *
     * "Ben paid Anna 50": `fromUserId` handed `amountMinor` over to `toUserId`. It is not a cost (no expense total counts it); it moves the balances in `GET /costs/balances`. `bookId` omitted or null settles across all books; a book may be archived (paying back a closed trip is the normal order). `currency` defaults to the household's, `date` to today. The two people must differ and be household members (400 on the field otherwise). A repeated `idempotencyKey` (unique per person who records, whatever credential they use) returns the first payment with status 200 and records nothing; the same key for a different payment (other people, amount, currency or book) is a 409 `conflict` with `details.code` `idempotency_key_reused`; once the payment is deleted its key is free again. **People outside the household**: a side may be a person outside the household of a group book (`fromParticipantId`, `toParticipantId`; exactly one of `...UserId` and `...ParticipantId` per side); it needs the group book in `bookId` (400 on `bookId`) and both people must belong to that book (400 on the field that names them). The answer has `fromParticipantId` and `toParticipantId` with `fromOutside` and `toOutside`, while `fromUserId` and `toUserId` always hold the person's id (the participant id for a person outside the household). **Other currency**: `exchangeRate` or `convertedAmountMinor` freezes the conversion into the household currency as on `POST /costs` (at most one, only for a currency other than the household's; 400 on the field) and the payment then moves the balances by the converted amount (`exchangeRate`, `convertedAmountMinor` and `convertedCurrency` in the answer); without one it stays out of them and counts in `otherCurrencyCount`. A retry with the same key also compares the conversion as far as it names one. **Who may**: the person who receives the payment (`toUserId` is the caller), any household member when the receiver is a person outside the household of a group book (`toParticipantId`; nobody else could confirm the money arrived), and an administrator. Anybody else gets a 403 `forbidden` with `details.code` `settlement_receiver_only`, before the rest of the request is looked at (a retry's key included).
     */
    suspend fun settlementsCreate(
        body: SettlementsCreateRequest,
    ): Settlement =
        http.json("POST", "/api/v1/settlements", emptyList(), SettlementsCreateRequest.serializer(), body, Settlement.serializer())

    /**
     * Get a recorded payment
     *
     * Every member can read every payment. `canEdit` says whether the caller may change or delete it (`PATCH`, `DELETE`): the person who receives it, anybody for a payment to a person outside the household, an administrator. A server from before the rule leaves the field out; read that as allowed.
     */
    suspend fun settlementsGet(
        id: String,
    ): Settlement =
        http.json("GET", "/api/v1/settlements/${ApiHttp.segment(id)}", emptyList(), Settlement.serializer())

    /**
     * Change a recorded payment
     *
     * Naming a person on a side (`fromUserId` or `fromParticipantId`, never both) replaces that side; the people are checked against the book the payment has after the change (a person outside the household needs a group book that has them). `exchangeRate` and `convertedAmountMinor` (at most one) set the frozen conversion, `null` for either removes it; without them it stays while the amount and the currency stay, converts a changed amount again at its own rate (400 on `amountMinor` when that gives zero or too much) and goes with a change of currency. The same rule as `POST /settlements` holds for the payment as it is (the existing receiver, or any member for a person outside the household, or an administrator: else 403 `settlement_receiver_only`) **and** as it would be after the change, so a payment cannot be handed to another receiver by anybody but an administrator (a 400 for a missing person or a book that does not fit comes before the second check).
     */
    suspend fun settlementsUpdate(
        id: String,
        body: SettlementsUpdateRequest,
    ): Settlement =
        http.json("PATCH", "/api/v1/settlements/${ApiHttp.segment(id)}", emptyList(), SettlementsUpdateRequest.serializer(), body, Settlement.serializer())

    /**
     * Delete a recorded payment
     *
     * The balances move back: the payment counts as never made. Only the person who receives it, any member for a payment to a person outside the household, or an administrator may delete it (else 403 `settlement_receiver_only`).
     */
    suspend fun settlementsDelete(
        id: String,
    ) =
        http.empty("DELETE", "/api/v1/settlements/${ApiHttp.segment(id)}", emptyList())
}

@Serializable
data class CostsListResponse(
    val items: List<CostEntry>,
    val nextCursor: String?,
)

@Serializable
data class CostsCreateRequestSharesItem(
    val userId: String? = null,
    val shareBps: Long,
    val participantId: String? = null,
)

@Serializable
data class CostsCreateRequestShareAmountsItem(
    val userId: String? = null,
    val amountMinor: Long,
    val participantId: String? = null,
)

@Serializable
data class CostsCreateRequest(
    val bookId: String? = null,
    /** date */
    val date: String? = null,
    val title: String,
    val amountMinor: Long,
    val currency: String? = null,
    /** repair | utilities | renewal_fund | purchase | mortgage_interest | mortgage_principal | insurance | renovation | maintenance | fuel | taxes_fees | groceries | household | dining | leisure | travel | health | gifts | transport | subscriptions | other */
    val category: String,
    val assetId: String? = null,
    val roomId: String? = null,
    val defectId: String? = null,
    val serviceLogId: String? = null,
    val payee: String? = null,
    val notes: String? = null,
    val paidByUserId: String? = null,
    val paidByParticipantId: String? = null,
    /** ownership | equal | custom | none */
    val splitMode: String? = null,
    val shares: List<CostsCreateRequestSharesItem>? = null,
    val shareAmounts: List<CostsCreateRequestShareAmountsItem>? = null,
    val participantIds: List<String>? = null,
    val outsideParticipantIds: List<String>? = null,
    val payers: List<CostsCreateRequestShareAmountsItem>? = null,
    val exchangeRate: String? = null,
    val convertedAmountMinor: Long? = null,
    val countsAsExpense: Boolean? = null,
    /** unknown | maintenance | investment | no */
    val deductible: String? = null,
    val tagIds: List<String>? = null,
    val financeSuggestionId: String? = null,
    val receiptTaskId: String? = null,
    val idempotencyKey: String? = null,
) {
    companion object {
        val CATEGORY_VALUES: List<String> = listOf("repair", "utilities", "renewal_fund", "purchase", "mortgage_interest", "mortgage_principal", "insurance", "renovation", "maintenance", "fuel", "taxes_fees", "groceries", "household", "dining", "leisure", "travel", "health", "gifts", "transport", "subscriptions", "other")
        val SPLIT_MODE_VALUES: List<String> = listOf("ownership", "equal", "custom", "none")
        val DEDUCTIBLE_VALUES: List<String> = listOf("unknown", "maintenance", "investment", "no")
    }
}

@Serializable
data class CostsMoveToBookRequest(
    val bookId: String,
    val ids: List<String>? = null,
    val assetId: String? = null,
    val dryRun: Boolean? = null,
)

@Serializable
data class CostsUpdateRequestSharesItem(
    val userId: String? = null,
    val shareBps: Long,
    val participantId: String? = null,
)

@Serializable
data class CostsUpdateRequestShareAmountsItem(
    val userId: String? = null,
    val amountMinor: Long,
    val participantId: String? = null,
)

@Serializable
data class CostsUpdateRequest(
    val bookId: String? = null,
    /** date */
    val date: String? = null,
    val title: String? = null,
    val amountMinor: Long? = null,
    val currency: String? = null,
    /** repair | utilities | renewal_fund | purchase | mortgage_interest | mortgage_principal | insurance | renovation | maintenance | fuel | taxes_fees | groceries | household | dining | leisure | travel | health | gifts | transport | subscriptions | other */
    val category: String? = null,
    val assetId: Patch<String> = Patch.Keep,
    val roomId: Patch<String> = Patch.Keep,
    val defectId: Patch<String> = Patch.Keep,
    val serviceLogId: Patch<String> = Patch.Keep,
    val payee: Patch<String> = Patch.Keep,
    val notes: Patch<String> = Patch.Keep,
    val paidByUserId: Patch<String> = Patch.Keep,
    val paidByParticipantId: String? = null,
    /** ownership | equal | custom | none */
    val splitMode: String? = null,
    val shares: List<CostsUpdateRequestSharesItem>? = null,
    val shareAmounts: List<CostsUpdateRequestShareAmountsItem>? = null,
    val participantIds: List<String>? = null,
    val outsideParticipantIds: List<String>? = null,
    val payers: List<CostsUpdateRequestShareAmountsItem>? = null,
    val exchangeRate: Patch<String> = Patch.Keep,
    val convertedAmountMinor: Patch<Long> = Patch.Keep,
    val countsAsExpense: Boolean? = null,
    /** unknown | maintenance | investment | no */
    val deductible: String? = null,
    val tagIds: List<String>? = null,
    val financeSuggestionId: String? = null,
) {
    companion object {
        val CATEGORY_VALUES: List<String> = listOf("repair", "utilities", "renewal_fund", "purchase", "mortgage_interest", "mortgage_principal", "insurance", "renovation", "maintenance", "fuel", "taxes_fees", "groceries", "household", "dining", "leisure", "travel", "health", "gifts", "transport", "subscriptions", "other")
        val SPLIT_MODE_VALUES: List<String> = listOf("ownership", "equal", "custom", "none")
        val DEDUCTIBLE_VALUES: List<String> = listOf("unknown", "maintenance", "investment", "no")
    }
}

@Serializable
data class CostBooksListResponse(
    val items: List<CostBook>,
    val nextCursor: String?,
)

@Serializable
data class CostBooksCreateRequestParticipantsItem(
    val userId: String? = null,
    val participantId: String? = null,
    val name: String? = null,
    val archived: Boolean? = null,
)

@Serializable
data class CostBooksCreateRequest(
    val name: String,
    val slug: String? = null,
    val icon: String? = null,
    /** ownership | equal | none */
    val defaultSplitMode: String? = null,
    val taxRelevant: Boolean? = null,
    val sortOrder: Long? = null,
    val isDefault: Boolean? = null,
    val participants: List<CostBooksCreateRequestParticipantsItem>? = null,
) {
    companion object {
        val DEFAULT_SPLIT_MODE_VALUES: List<String> = listOf("ownership", "equal", "none")
    }
}

@Serializable
data class CostBooksUpdateRequest(
    val name: String? = null,
    val slug: String? = null,
    val icon: Patch<String> = Patch.Keep,
    /** ownership | equal | none */
    val defaultSplitMode: String? = null,
    val taxRelevant: Boolean? = null,
    val sortOrder: Long? = null,
    val archived: Boolean? = null,
    val isDefault: Boolean? = null,
) {
    companion object {
        val DEFAULT_SPLIT_MODE_VALUES: List<String> = listOf("ownership", "equal", "none")
    }
}

@Serializable
data class CostBooksParticipantsPutRequestParticipantsItem(
    val userId: String? = null,
    val participantId: String? = null,
    val name: String? = null,
    val archived: Boolean? = null,
)

@Serializable
data class CostBooksParticipantsPutRequest(
    val participants: List<CostBooksParticipantsPutRequestParticipantsItem>,
)

@Serializable
data class CostTagsListResponse(
    val items: List<CostTag>,
)

@Serializable
data class CostTagsCreateRequest(
    val name: String,
    /** gray | red | orange | amber | green | teal | blue | violet | pink */
    val color: String? = null,
) {
    companion object {
        val COLOR_VALUES: List<String> = listOf("gray", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink")
    }
}

@Serializable
data class CostTagsUpdateRequest(
    val name: String? = null,
    /** gray | red | orange | amber | green | teal | blue | violet | pink */
    val color: String? = null,
) {
    companion object {
        val COLOR_VALUES: List<String> = listOf("gray", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink")
    }
}

@Serializable
data class CostBudgetsListResponse(
    val items: List<CostBudget>,
)

@Serializable
data class CostBudgetsCreateRequest(
    val bookId: String? = null,
    /** repair | utilities | renewal_fund | purchase | mortgage_interest | mortgage_principal | insurance | renovation | maintenance | fuel | taxes_fees | groceries | household | dining | leisure | travel | health | gifts | transport | subscriptions | other */
    val category: String? = null,
    /** month | year */
    val period: String,
    val amountMinor: Long,
    val active: Boolean? = null,
) {
    companion object {
        val CATEGORY_VALUES: List<String> = listOf("repair", "utilities", "renewal_fund", "purchase", "mortgage_interest", "mortgage_principal", "insurance", "renovation", "maintenance", "fuel", "taxes_fees", "groceries", "household", "dining", "leisure", "travel", "health", "gifts", "transport", "subscriptions", "other")
        val PERIOD_VALUES: List<String> = listOf("month", "year")
    }
}

@Serializable
data class CostBudgetsUpdateRequest(
    val bookId: Patch<String> = Patch.Keep,
    /** repair | utilities | renewal_fund | purchase | mortgage_interest | mortgage_principal | insurance | renovation | maintenance | fuel | taxes_fees | groceries | household | dining | leisure | travel | health | gifts | transport | subscriptions | other */
    val category: Patch<String> = Patch.Keep,
    /** month | year */
    val period: String? = null,
    val amountMinor: Long? = null,
    val active: Boolean? = null,
) {
    companion object {
        val CATEGORY_VALUES: List<String> = listOf("repair", "utilities", "renewal_fund", "purchase", "mortgage_interest", "mortgage_principal", "insurance", "renovation", "maintenance", "fuel", "taxes_fees", "groceries", "household", "dining", "leisure", "travel", "health", "gifts", "transport", "subscriptions", "other")
        val PERIOD_VALUES: List<String> = listOf("month", "year")
    }
}

@Serializable
data class CostRecurrencesListResponse(
    val items: List<CostRecurrence>,
)

@Serializable
data class CostRecurrencesCreateRequestSharesItem(
    val userId: String,
    val shareBps: Long,
)

@Serializable
data class CostRecurrencesCreateRequest(
    val bookId: String? = null,
    val title: String,
    val amountMinor: Long,
    val currency: String? = null,
    /** repair | utilities | renewal_fund | purchase | mortgage_interest | mortgage_principal | insurance | renovation | maintenance | fuel | taxes_fees | groceries | household | dining | leisure | travel | health | gifts | transport | subscriptions | other */
    val category: String,
    val assetId: String? = null,
    val roomId: String? = null,
    val payee: String? = null,
    val notes: String? = null,
    val paidByUserId: String? = null,
    /** ownership | equal | custom | none */
    val splitMode: String? = null,
    val shares: List<CostRecurrencesCreateRequestSharesItem>? = null,
    val participantIds: List<String>? = null,
    val tagIds: List<String>? = null,
    val countsAsExpense: Boolean? = null,
    /** unknown | maintenance | investment | no */
    val deductible: String? = null,
    /** monthly | quarterly | yearly */
    val frequency: String,
    val interval: Long? = null,
    val dayOfMonth: Long? = null,
    /** date */
    val startDate: String,
    /** date */
    val endDate: String? = null,
    val active: Boolean? = null,
) {
    companion object {
        val CATEGORY_VALUES: List<String> = listOf("repair", "utilities", "renewal_fund", "purchase", "mortgage_interest", "mortgage_principal", "insurance", "renovation", "maintenance", "fuel", "taxes_fees", "groceries", "household", "dining", "leisure", "travel", "health", "gifts", "transport", "subscriptions", "other")
        val SPLIT_MODE_VALUES: List<String> = listOf("ownership", "equal", "custom", "none")
        val DEDUCTIBLE_VALUES: List<String> = listOf("unknown", "maintenance", "investment", "no")
        val FREQUENCY_VALUES: List<String> = listOf("monthly", "quarterly", "yearly")
    }
}

@Serializable
data class CostRecurrencesUpdateRequestSharesItem(
    val userId: String,
    val shareBps: Long,
)

@Serializable
data class CostRecurrencesUpdateRequest(
    val bookId: String? = null,
    val title: String? = null,
    val amountMinor: Long? = null,
    val currency: String? = null,
    /** repair | utilities | renewal_fund | purchase | mortgage_interest | mortgage_principal | insurance | renovation | maintenance | fuel | taxes_fees | groceries | household | dining | leisure | travel | health | gifts | transport | subscriptions | other */
    val category: String? = null,
    val assetId: Patch<String> = Patch.Keep,
    val roomId: Patch<String> = Patch.Keep,
    val payee: Patch<String> = Patch.Keep,
    val notes: Patch<String> = Patch.Keep,
    val paidByUserId: Patch<String> = Patch.Keep,
    /** ownership | equal | custom | none */
    val splitMode: String? = null,
    val shares: List<CostRecurrencesUpdateRequestSharesItem>? = null,
    val participantIds: List<String>? = null,
    val tagIds: List<String>? = null,
    val countsAsExpense: Boolean? = null,
    /** unknown | maintenance | investment | no */
    val deductible: String? = null,
    /** monthly | quarterly | yearly */
    val frequency: String? = null,
    val interval: Long? = null,
    val dayOfMonth: Long? = null,
    /** date */
    val startDate: String? = null,
    /** date */
    val endDate: Patch<String> = Patch.Keep,
    val active: Boolean? = null,
) {
    companion object {
        val CATEGORY_VALUES: List<String> = listOf("repair", "utilities", "renewal_fund", "purchase", "mortgage_interest", "mortgage_principal", "insurance", "renovation", "maintenance", "fuel", "taxes_fees", "groceries", "household", "dining", "leisure", "travel", "health", "gifts", "transport", "subscriptions", "other")
        val SPLIT_MODE_VALUES: List<String> = listOf("ownership", "equal", "custom", "none")
        val DEDUCTIBLE_VALUES: List<String> = listOf("unknown", "maintenance", "investment", "no")
        val FREQUENCY_VALUES: List<String> = listOf("monthly", "quarterly", "yearly")
    }
}

@Serializable
data class SettlementsListResponse(
    val items: List<Settlement>,
    val nextCursor: String?,
)

@Serializable
data class SettlementsCreateRequest(
    val bookId: String? = null,
    val fromUserId: String? = null,
    val fromParticipantId: String? = null,
    val toUserId: String? = null,
    val toParticipantId: String? = null,
    val amountMinor: Long,
    val currency: String? = null,
    val exchangeRate: String? = null,
    val convertedAmountMinor: Long? = null,
    /** date */
    val date: String? = null,
    val note: String? = null,
    val idempotencyKey: String? = null,
)

@Serializable
data class SettlementsUpdateRequest(
    val bookId: Patch<String> = Patch.Keep,
    val fromUserId: String? = null,
    val fromParticipantId: String? = null,
    val toUserId: String? = null,
    val toParticipantId: String? = null,
    val amountMinor: Long? = null,
    val currency: String? = null,
    val exchangeRate: Patch<String> = Patch.Keep,
    val convertedAmountMinor: Patch<Long> = Patch.Keep,
    /** date */
    val date: String? = null,
    val note: Patch<String> = Patch.Keep,
)
