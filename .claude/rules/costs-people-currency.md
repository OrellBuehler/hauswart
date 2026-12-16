---
paths:
  - "src/lib/server/costs/{people,payers,conversion,participants,parties,spend,exchange-rates,entry-payers,entry-conversion,group-books}*.ts"
  - "src/lib/server/costs/{ledger,books,move,balances,summary,settlements,totals}*.ts"
  - "src/lib/costs/exchange*.ts"
  - "src/lib/api/schemas/{costs,cost-books,settlements}.ts"
  - "src/lib/server/api/handlers/{costs,cost-books,settlements}.ts"
  - "src/routes/api/v1/costs/{exchange-rates,people-currency.test.ts}"
  - "src/routes/api/v1/cost-books/**"
  - "src/routes/api/v1/settlements/**"
---

# Several payers, other currencies and people outside the household

Three additions to the costs, all in migration `0035` (issues #42, #41, #40; `0036` only adds the indexes on `entry_id` of the shares and the payers, see "Tables"), all **additive on the wire** (released apps keep working, see
"Old clients"). The ledger rules of `costs.md` ("Split math", "Settlements and balances") still hold; this file says what changed in them.

## One id space for people

A **person id** is a household member's user id or the id of a person outside the household in a group book (`cost_book_participants.id`). Both
are random UUIDs, so one id never names both, and everything that divides, orders or settles money keys by it (`compareIds`, never
`localeCompare`; `split-guard.test.ts` still fails on it). Wire fields that hold a person id are called `userId` (kept for old clients and
for members) and `participantId` (the same id for an outside person, null for a member); `outside: true` marks the second kind. In the
database a person is **two columns, one of them null** (`user_id` XOR `participant_id`, a CHECK on `cost_entry_shares`,
`cost_entry_payers` and both sides of `settlements`); `people.ts` (`PersonRef`, `refOf`, `columnsOf`, `personOfRow`) is the one place that
maps between the two. Inside the services a person is `{userId: <person id>, outside?: true}`, so `ledger.ts` and `allocate` do not know
the difference.

## Several payers (#42)

- **Stored** in `cost_entry_payers (entry_id, user_id | participant_id, amount_minor > 0)` **only when it must be**: several payers, or an
  outside payer (`storedPayers` in `costs/payers.ts`). One member who paid all of it stays in `cost_entries.paid_by_user_id` as ever, so every
  existing entry, query and old client is untouched. With payer rows `paid_by_user_id` names the member who paid most (the earlier id on a
  tie; null when only outside people paid). `payersOf(entry, rows)` is the one reader: rows win, else the column pays the whole amount, else
  nobody paid.
- **Request**: `payers: [{userId | participantId, amountMinor}]` (positive magnitudes, also for a refund, each person once, adding up to the
  absolute amount, 400 on `payers`), `paidByParticipantId` (one outside person paid all of it), `paidByUserId` as before (`null` = nobody).
  Naming more than one of the three is a 400 on `payers` / `paidByParticipantId`. Entries answer `payers: [{userId, participantId, name,
outside, amountMinor, convertedAmountMinor}]` (always present; signed like the entry; one row for a single payer, none when nobody paid).
- **PATCH**: `payers` replaces (one row makes that person the only payer), `paidByUserId` / `paidByParticipantId` make one person the only
  payer, `paidByUserId: null` clears. **A `paidByUserId` equal to the one the entry shows while it has payer rows is "no change"** (a client
  that sends back what it read keeps the 60/40 entry). A change of the amount scales the payers by largest remainder (`scalePayers`: they keep
  adding up; a payer who would pay nothing drops out), a change of sign flips them.
- **Ledger**: `bookEntry(ledger, entry, shares, payers)` credits each payer what they paid (or the converted part, see below); an entry with
  no payer counts in `unassignedPayerCount` as before. `GET /costs?paidBy=` matches any payer. The CSV `payers` cell (`Name 60.00, Name
40.00`, ordered by `compareIds`) exists only for entries with payer rows. A finance `link` suggestion never matches an entry with payer
  rows (the bank transaction has one payer). A `POST /costs` retry with the same idempotency key compares the payers it names.

## Other currencies (#41)

- **Frozen conversion** on `cost_entries` and `settlements`: `exchange_rate` (text, a plain decimal with a point, at most 6 digits before it and
  12 after, more than zero; `isExchangeRate` in `lib/costs/exchange.ts`, client-safe so a form previews the same number), `base_amount_minor`
  (signed like the amount) and `base_currency` (the household currency when it was entered). All null without one. The wire has
  `exchangeRate`, `convertedAmountMinor`, `convertedCurrency` on entries and payments. **Exact integer arithmetic only** (BigInt in
  `exchange.ts`: `convertMinor` rounds half up on the magnitude, a refund rounds like its expense; `impliedRate` shows the rate a converted
  amount stands for with up to 12 places, trailing zeros dropped; the minor-unit digits of both currencies are taken into account, JPY 0).
- **Request**: `exchangeRate` or `convertedAmountMinor` (positive; at most one: 400 on `convertedAmountMinor`), only for a currency other than
  the household's (400 on the field that named it), a result of zero or beyond `MAX_COST_MINOR` is a 400 on `exchangeRate`. With the converted
  amount the implied rate is stored. PATCH: naming either sets it, `null` for either clears it; **else `carryConversion`**: the same amount and
  currency keeps it, another amount or sign converts again at the stored rate (400 on `amountMinor` when that gives zero or too much), another
  currency drops it. A conversion into a currency the household no longer uses is never counted (`householdAmount` in `exchange.ts`) and is
  dropped with the next change of the amount.
- **What counts**: `householdAmount(row, currency)` is the one rule: the amount itself in the household currency, else the frozen converted
  amount, else nothing. SQL uses `countsIn` / `amountIn` (`costs/spend.ts`), JS `ledgerEntryOf`. So balances, `GET /costs/summary`, the
  dashboard's `costsYearToDate` (and its `byBook`), budgets, vehicle statistics and the cost sums on defects and service log entries
  (`costsOfSql`) count a converted entry by its converted amount, and `otherCurrencyCount` is only the rows **without** a usable
  conversion. A payment in another currency moves the balances by its converted amount the same way (`paymentIn`).
- **Parts of a converted entry**: the conversion is of the whole entry; each person's part (bearer or payer) is the **largest-remainder split of
  the converted amount in proportion to their parts in the entry's own currency** (`convertParts` in `ledger.ts`, ties to the earlier id), so
  the household-currency parts add up exactly. Entries answer them as `bearers[].convertedAmountMinor` and `payers[].convertedAmountMinor` (`shares[]` keeps exactly the fields it always had).
- **`GET /costs/exchange-rates`** (`costsExchangeRates`, scope `read`): `{baseCurrency, items: [{currency, rate, date}]}`, the rate used most
  recently per foreign currency (by date, then when it was entered, then id) over entries and payments whose conversion is into the current
  household currency; sorted by currency; empty while nothing was converted. **No external rate source**; the household's own numbers only
  (`latestExchangeRates`), to prefill a form.
- **Not converted**: the spreadsheet import, recurring costs, the fuel log and the finance inbox book as before (other currencies without a
  conversion, counted in `otherCurrencyCount`; edit the entry afterwards). Converting is a request field of `POST|PATCH /costs` and
  `POST|PATCH /settlements` only.
- **CSV**: `exchange_rate`, `amount_household` (what the entry comes to in the household currency, signed: its own amount in that currency, the converted amount with a conversion (`householdAmount`), empty for another currency without one) and `payers` are
  appended **after `tags`**, which is no longer the last column (columns are only ever added at the end; the hauswart-CSV layout of the import
  reads the first 16 and ignores the rest).

## People outside the household: group books (#40)

- **A group book** is a cost book with rows in `cost_book_participants (book_id, user_id | name, archived_at, sort_order)` (unique user per
  book, unique `lower(name)` per book, name 1 to 60 characters, a CHECK that exactly one of `user_id` and `name` is set; rows go with the book
  and with a member). It lists its people: household members who take part and people outside the household. A book with no rows is an
  ordinary book and has every household member (`loadRoster` in `people.ts`: `Roster {group, all}`; `activePeople` = not archived, by id).
  DTO: `group` and `participants` (`{id, userId, participantId, name, outside, archived}`; for a group book its own rows in the order they were
  given, archived last; **for an ordinary book every member, so a client has one code path**).
- **`PUT /cost-books/{id}/participants`** (`costBooksParticipantsPut`, `costs:write`; `costs/participants.ts` `applyParticipants`, inside one
  transaction): the list is the people of the book from now on, in that order. Items: `{userId}` a member, `{participantId, name?}` an outside
  person already in the book (their id and entries stay; `name` renames), `{name}` a new outside person, `archived: true` closes a person to new
  entries (a new person cannot start archived; `false` or nothing restores). **At least two** (400 on `participants`; the same on
  `POST /cost-books` with `participants`, where only `userId` and `name` can be named), a member or a name twice (names compared by `nameKey`),
  an unknown member or a `participantId` that is not in this book: 400 on `participants`. **A person who is part of entries or payments
  (as bearer or payer, or in a payment) cannot be left out: 409 `conflict` with `details.people[] = {userId, participantId, name,
entryCount, settlementCount}`**; list them (archived, if they take nothing new). Everybody else left out is removed. **An empty list makes
  the book ordinary again**: 409 with the same details while a person outside the household is part of anything; members need nothing. Making
  a book that has entries a group book needs every member who is part of them in the list (else the same 409). A default split of `ownership`
  becomes `equal`.
- **No `ownership` split** (it weighs household members by their ownership share): `POST|PATCH /costs` with `splitMode: ownership` in a group
  book is a 400 on `splitMode`, `defaultSplitMode: ownership` on a group book a 400 on `defaultSplitMode`; an entry without `splitMode` takes the
  book's default (`equal` for a group book). `equal` without a list is everybody of the book who is **not archived**; `participantIds`
  (members) and `outsideParticipantIds` (outside people) narrow it; `custom` takes `shares` / `shareAmounts` with `userId` or
  `participantId`. `none` does not split.
- **Only people of the book may be named** (`requirePerson` in `people.ts`): a payer, bearer, participant or payment side the book does not have
  is a 400 on the field that named it (`paidByUserId`, `paidByParticipantId`, `payers`, `shares`, `shareAmounts`, `participantIds`,
  `outsideParticipantIds`), an archived person is refused on a new entry (an entry that has them already keeps them when it is edited), an
  outside person in an ordinary book is refused too.
- **The default book is never a group book** (`defaultCostBook` is where an entry without `bookId`, an accepted finance suggestion, a recurring
  cost or an import without `defaults.bookId` goes, and those are member-only requests that cannot name an outside person): `isDefault: true` on
  a group book is a 400 on `isDefault` (`POST /cost-books` with `participants`, and `PATCH`); `PUT /cost-books/{id}/participants` with
  people on the **default** book is a 409 with `details.isDefault: true` (make another book the default first; an empty list on a book that
  is not a group book is still fine); archiving or deleting the default hands the flag to the first open **ordinary** book (`firstOpenOrdinary`,
  by `ordering`), never to a group book, so the last open book without people of its own cannot be archived or deleted while group books are
  open (409 `details.lastOrdinaryBook: true`, beside the old 409 for the last open book of all). A legacy flag on a group book (a book given
  people before this rule) is ignored: `flaggedDefault` requires an ordinary book and `currentDefault` falls back to the first open ordinary
  one, so an entry never lands in a group book by accident. With no open ordinary book left (an archived household) `defaultCostBook` is a 400
  on `bookId`: create or restore a book without people outside the household.
- **Moving entries** (`PATCH bookId`, `POST /costs/move-to-book`, also `dryRun`): an entry that names somebody the target book does not have
  (a member the group book lacks, an outside person of another book: outside people belong to the book they were added to) cannot move: 400 on
  `bookId` with the number of such entries (`entriesWithOtherPeople` in `move.ts`), nothing moves. **So cannot an entry split by `ownership` into a
  group book**, which has no such split (`entriesSplitByOwnership`): the same 400 on `bookId`, counted the same way in a bulk move and its `dryRun`; a
  PATCH that moves it may send another `splitMode` in the same request (`equal` among the people named, `custom`, `none`) and then goes through; a bulk
  move has to be preceded by changing the split of those entries. **Both refusals say which they are**: `error.details.code` `book_people` or
  `book_split` and `details.entryCount` (`bookSplitRefusal`; the people are checked first, so an entry with both problems reads `book_people` until that
  is fixed; the English message is no contract). A book that does not exist or is archived has no code. Frozen shares and payers stay. An entry that was
  `ownership` before its book became a group book keeps that mode and its frozen member shares (history); only a new split cannot be `ownership`.
- **Balances are the group's own**: `costBalances` for a group book's `bookId` answers `group: true`, `parties` (everybody with
  `paidMinor`, `shareMinor`, `sentMinor`, `receivedMinor`, `balanceMinor`; an archived person only while they have something in the book) and
  `suggestedTransfers` (`settle` over all parties: a short list of payments between any two people, each side `{userId | participantId, name,
outside}`; `settle` is greedy, the largest debtor pays the largest creditor, so it squares everybody in at most one payment fewer than there are people but is not always the smallest possible list). The old fields keep their meaning for old clients: `people` lists the members of the book only, `suggestedPayments` is empty
  (a payment between two members would not square what outsiders owe). `GET /costs/summary?bookId=` has `parties` and `suggestedTransfers`
  too, `people` members only, `settlement` empty. **Everything household-wide leaves group books out** (SQL `notInGroupBook` /
  `groupBookIds`): `GET /costs/balances` without a book or with `all=true`, `dashboardBalances`, the household year's `people` and
  `settlement`. Every view has `group` and `parties` (members only outside a group book).
- **Expenses count the household's part**: what the household's members bear of a group book's entry is the household's expense
  (`householdSpend` in `ledger.ts`, the one place; an entry that is not split is the household's alone; the converted amount if there is a
  conversion): `GET /costs/summary` (all books and with the group's `bookId`), `costsYearToDate` and `byBook`, budgets, vehicle statistics
  (`groupBookSpend` in `spend.ts` reads the shares and adds them to the SQL totals). **The cost sums on defects and service log entries**: `costsOfSql`
  (a correlated subquery in the list select) cannot read the shares, so its `total` leaves a group entry out and its `count` counts every linked entry
  as it always did (also one in another currency without a conversion, which has no amount to add); the readers add what the members bear of the
  group entries (`groupBookCostsOf` in `totals.ts`: one read for the page, `groupBookSpend` keyed by `defectId` / `serviceLogId`), so a defect whose only
  cost is in a group book shows the members' part with `count: 1`, never a count without a sum. **`otherCurrencyCount` of the vehicle statistics counts
  a group book's entry in another currency without a conversion too** (like the summary and the balances do); `costsYearToDate` and the budgets have no
  such counter.
- **Payments**: `POST /settlements` takes `fromParticipantId` / `toParticipantId` instead of `fromUserId` / `toUserId` (exactly one per side,
  `settlements.ts` `checkParties`). A person outside the household needs the group book in `bookId` (400 on `bookId` without one; in a book
  that does not have the person, 400 on `fromParticipantId`/`toParticipantId`), both sides must belong to the book (400 on the field; archived
  people may still be paid), and a CHECK keeps outside people out of payments across all books. The answer has `fromParticipantId`,
  `toParticipantId`, `fromOutside`, `toOutside`; **`fromUserId` / `toUserId` always hold the person id** (the participant id for an outside
  person), so the schema stays non-null for old clients. **`GET /settlements` is the list next to the balance** (`listSettlements`): without
  `bookId` it leaves **every payment recorded in a group book** out, between two members too (`notInGroupBook("settlements.book_id")`), as
  `costBalances` without a book does, so the list adds up to the household's `people[].sentMinor` / `receivedMinor`; payments with an outside person
  are out unless `includeOutside=true`. With the `bookId` of a group book its payments between members are listed and those with outside people need
  `includeOutside=true`. `includeOutside=true` without a `bookId` lists everything (the MCP tool `list_settlements` always sends it); `false` in so
  many words keeps the household's list. `userId` may be a participant id, which asks for the payments with outside people (`includeOutside` is then
  true, unless the request sends `includeOutside=false` itself). One payment is still read by its id (`GET /settlements/{id}`) wherever it was
  recorded. Not affected: `crossBookSettlements` (payments across all books only, so never a group book's) and the CSV export (entries only, no
  payments). PATCH can replace a side with either form. **Who may record them** is the rule of `costs.md` ("Settlements and balances"): the receiver, an administrator,
  and **any member when the receiver is the person outside the household** (`toParticipantId`: `mayRecordPayment` with `outside: true`), so the household can
  write down "Ben paid Carla" without Carla having a login. A payment _from_ Carla to a member is the member's to record. A PATCH is checked as it is and as
  it would be (a payment cannot be moved to a member who is not the caller, except by an administrator); `canRecord` of `suggestedTransfers` follows the
  same rule per transfer, `canEdit` per payment.
- **Import**: a group book takes no import (named in a sheet it is `unknown_book`, as `defaults.bookId` it is `mapping_invalid`; the default
  book is never a group book, so an import without `defaults.bookId` always has an ordinary one; payments there are never rows). The row codes are unchanged: a new enum
  value would break released apps. Recurring costs, the fuel log and the finance inbox stay member-only requests; booking one into a group book
  is checked like any entry (a template with `ownership` fails there, a payer or bearer who is not in the book fails).

## Old clients

Released apps keep talking to newer servers. What they read and send stays valid: `shares[]` lists members only and `bearers[]` is complete;
`paidByUserId` is always the member who paid most (or the single payer); `people` and `suggestedPayments` keep their meaning; settlements
keep non-null `fromUserId` / `toUserId`; every new response field is `.optional()` in the schema; new request fields are optional. What an
old client cannot do: edit a group-book entry's people. A `shares` it sends back replaces the split with members only (it is a `shares`
request like any other), and so does `participantIds` without `outsideParticipantIds` (an equal split among those members: an outside person who
bore the entry stops bearing it; an old app sends the split only when its person changed it, never with the other fields). `outsideParticipantIds`
has at least one person (`minItems` 1), so the web app and the MCP tools say "no outside people" by leaving the list out. The generated Kotlin client keeps its names: the item types of `shares` and `shareAmounts` keep the order
`userId, shareBps | amountMinor, participantId` (the schemas list `payers` after `shareAmounts` so the shared item class keeps the old name).

## Tables

`cost_entry_shares` and `cost_entry_payers` have two **partial** unique indexes (member, outside person), which SQLite cannot use for `where entry_id = ?`: reading an
entry's people and the foreign key cascade of deleting an entry scanned the table (4,000 entries: 74 ms before `0035`, 20 s after it). Migration `0036` adds
`cost_entry_shares_entry_id_idx` and `cost_entry_payers_entry_id_idx`; `migrations.test.ts` pins the query plan (an index, no `SCAN`) on a fresh database and
on one that stopped at `0035`. A new table of the entry's people needs a whole index on `entry_id` too.

## Tests

`payers.test.ts`, `entry-payers.test.ts` (payers through the service), `lib/costs/exchange.test.ts` and `entry-conversion.test.ts`
(conversion math and PATCH rules, settlements, exchange rates), `group-books.test.ts` (rosters, 409, moves, balances, payments),
`spend.test.ts` (budgets, the cost sums of defects and service log entries, vehicle stats), `group-books-moves.test.ts` (moving `ownership` entries into a group book), `import/import-groups.test.ts`, `migrations.test.ts` (0035 with rows: shares and
payments keep their members, CHECKs and unique indexes of the rebuilt tables; 0036: the query plans), `routes/api/v1/costs/people-currency.test.ts` (the three "done
when" scenarios through the API, scopes, 400 and 409 shapes).
`group-books-defaults.test.ts` (the default is never a group book), `group-books-payments.test.ts` (the payments list next to the household's balance).
`split-guard.test.ts` also fails on a reader of `cost_entry_payers` that does not select `payerColumns`.

## Not built (on purpose)

- A rate source on the internet; rates of other days; converting the import, recurring costs, the fuel log or the finance inbox.
- A group book as the default book, in the household's balances or in the household's payments list, or a person outside the household with a login; a cross-book view of outside people; moving a
  person between books (they belong to the book they were added to).
- `parts` (a percent shortcut for several payers): a client computes `payers` from it.
- A new import row code for group books or other currencies.
- Group books for finance, fuel and recurring costs through MCP (they stay members only), renaming an outside person there and `byParts` for payers. The MCP tools for payers, exact shares or parts, a rate and people outside the household exist (`create_cost`, `update_cost`, `save_cost_book`, `get_balances`, `record_settlement`, ...): see `.claude/rules/mcp.md`.
