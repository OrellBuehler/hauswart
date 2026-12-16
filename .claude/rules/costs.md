---
paths:
  - "src/lib/server/costs/**"
  - "src/lib/server/finance/**"
  - "src/lib/money.ts"
  - "src/lib/costs/**"
  - "src/lib/api/schemas/{costs,cost-books,settlements,finance}.ts"
  - "src/lib/server/api/handlers/{costs,cost-books,settlements,finance}.ts"
  - "src/routes/api/v1/{costs,cost-books,settlements,finance}/**"
  - "mcp/src/tools/{costs,cost-books,finance}.ts"
---

# Costs and finance providers

Importing entries from a spreadsheet (`POST /costs/import`, `costs/import/`) has its own file: see "Importing cost entries from a spreadsheet"
(`costs-import.md`). Several payers on an entry, amounts in other currencies with a frozen conversion and people outside the household
(group books) are in "Several payers, other currencies and people outside the household" (`costs-people-currency.md`); where a rule below
says "members", "household currency only" or "the user who paid", that file says what changed.

- **Cost entries** (`cost_entries`, domain data shared by the household): `bookId` (see "Cost books"), `date`, `title`,
  `amountMinor` (positive = expense, negative = refund, never 0) + `currency`, `category`
  (`repair|utilities|renewal_fund|purchase|mortgage_interest|mortgage_principal|insurance|renovation|maintenance|fuel|taxes_fees|groceries|household|dining|leisure|travel|health|gifts|transport|subscriptions|other`;
  the everyday ones count as an expense by default like all but `mortgage_principal`),
  optional asset, room, defect and service log entry (a service log entry or defect fills in
  asset/room when none is given; deleting the target only unlinks), `payee`, `notes`,
  `paidByUserId`, `splitMode`, `countsAsExpense`, `deductible` (`unknown|maintenance|investment|no`: the
  Swiss tax distinction between value-preserving and value-increasing work; only for tax relevant books, see
  "Cost books"), `source`
  (`manual|finance_transaction|finance_bill|recurring`), `tags` and `recurrenceId` (see "Tags, budgets and recurring costs"), `financeLinked`. `countsAsExpense` defaults to false for
  `mortgage_principal` (equity, not a cost) and follows a category change unless the person overrode it.
  Entries can be commented on and carry receipts (attachments, owner `cost`). `reviewNeeded` (with `reviewedAt` and
  `reviewedByUserId`; migration `0028`) says that a person still has to look at the entry: the receipt queue sets it on what an
  assistant booked, `POST /costs/{id}/review` (scope `costs:write`, any member) clears it and records who and when, and
  reviewing an entry nobody has to review changes nothing (the first reviewer stays). It changes no total, split or balance.
  `POST /costs` takes an optional `idempotencyKey` (8 to 128 characters, migration `0029`, unique per person who books whatever credential they
  use, exactly like `POST /settlements`): a retry returns the first entry with 200 instead of 201, the same key for another entry (amount,
  currency, category or title; book, date or payer when the retry names them; the split as far as the retry names it, see "Split as amounts";
  notes, payee and device do not count) is a 409, and the key is free again once the entry is deleted (`recordCost`; `createCost` stays the plain booking, also used by the finance inbox and the fuel log).
  **The 409s say which they are** (`error.details.code`, `COST_CONFLICT_CODES` in `enums.ts`, built by `costConflict` in `costs/conflicts.ts`):
  `idempotency_key_reused` (also on `POST /settlements` and `POST /ai-tasks`), `suggestion_decided` (the suggestion named by `financeSuggestionId` is
  accepted or dismissed already, or its transaction is booked; also on accepting and dismissing a suggestion), `entry_tied` (`PATCH` of an entry that
  is tied to a finance item already, and accepting a link to such an entry) and `receipt_task_closed` (with `details.status`). A 409 without a code (the
  fuel log lock has `details.fuelLogId`, a book that still has entries carries its counts) is told apart by its other details. The client reads the code with
  `costConflictCode` (`lib/costs/conflict.ts`), so `isKeyConflict` and `tieRefused` no longer guess from the status and from what the form sent.
  `GET /costs?reviewNeeded=true|false` filters; `GET /costs/summary` carries `reviewNeededCount` (the entries of its own scope: the year
  and the asset or book if one was asked for, any currency, expense or not) and the dashboard `reviewNeededCount` (every year and book).
  The fuel log of a vehicle books its
  fills as `fuel` entries (see "Vehicles"); such an entry carries `fuelLogId` and keeps its amount, currency, date and
  device and its existence in step with that fill (`updateCost`/`deleteCost` refuse with 409 `conflict`,
  `details.fuelLogId`; everything else stays editable).
- **Split math** (`money.ts` `allocate`, `costs/split.ts`): shares are frozen per entry in
  `cost_entry_shares` (basis points, sum exactly 10000), so a later ownership change never rewrites
  history. `ownership` weighs people by `users.ownership_bps` (normalised, 0% pays nothing, all zero
  falls back to equal), `equal` weighs everybody the same - or only the `participantIds` (create and PATCH;
  household members, each once, 1 to 20; refused for any other mode with a 400 on `participantIds`; a
  PATCH with `participantIds` and no `splitMode` needs the entry to be `equal` already), `custom` takes
  exactly one of `shares` (percent, sum 10000) or `shareAmounts`, `none` is not shared. There is no stored participant list: the frozen shares are
  the participants (a person who joins later bears nothing of an old entry). A person's part of an amount is the
  largest-remainder split of its absolute value (parts add up to the amount exactly; a refund splits exactly like
  the expense it reverses); ties go to the earlier user id. **User ids are ordered by code unit** (`compareIds` in `money.ts`)
  wherever money is divided or settled, never with `localeCompare`: a collation follows the host's locale (Danish puts "aa"
  after "z") and the order decides who gets a remainder, so stored entries would read differently on another machine
  (`split-guard.test.ts` fails on `localeCompare` of ids anywhere in `costs/`, the import included). An omitted `splitMode` on create is the book's
  default split. PATCH with `splitMode` ownership/equal splits again by today's shares (`equal`: everybody);
  changing only the amount keeps the frozen shares.
  **Split as amounts** ("of 1000.00 Anna bears 333.33, Ben 666.67", which basis points cannot hold; migration `0031`):
  `shareAmounts: [{userId, amountMinor}]` on `POST /costs` and `PATCH /costs/{id}`, only with `custom` (the entry's mode or the one set in
  the same request; else a 400 on `shareAmounts`), never together with `shares` (400 on `shareAmounts`); household members, each once,
  1 to 20, each a positive integer magnitude (also for a refund; a person who bears nothing is left out) adding up to exactly the absolute
  amount the entry has after the change (400 on `shareAmounts`). `custom` without either is a 400 on `shares`. They are stored in
  `cost_entry_shares.share_minor` (null for every other split) and `share_bps` is still written, derived from the amounts
  (`sharesFromAmounts`) so old clients and everything that reads basis points keep working. **The derivation** (the mobile app mirrors
  it in `CustomSplit.kt`, the rows of `DERIVATIONS` in `split.test.ts` are the shared table): people in id order; nobody reserved at
  first; each round splits 10000 minus one per reserved person among the others by their amounts (largest remainder, the earlier id
  first on a tie); if somebody got 0 they are reserved too and the round repeats, else the reserved get exactly 1. So the rows add up to
  10000, **a part too small for a basis point** (1 cent of 1'000'000) still gets 1, a larger amount never gets fewer points than a
  smaller one (taking the point from the largest share did: [500001, 499998, 1] gave [4999, 5000, 1], now [5000, 4999, 1]), and where
  nobody would get 0 it is the plain largest-remainder split. Every row keeps at least 1 bps, as `shares` input and `sharesFor` always
  guaranteed, so a client that sends back the shares it read is **accepted** - but that is a `shares` request like any other: it replaces
  the exact amounts with those percentages (`customSplitBy` reads `percent` and the parts follow the basis points). **Reading**:
  `amountsFor` (`costs/split.ts`) is the one place that decides a part: the stored amount with the entry's sign while every row has a
  positive one and they add up to the absolute amount, else the basis point split. Its read type (`Share`) has `shareMinor` required, so a
  query that selects only the basis points does not compile, and `split-guard.test.ts` fails on any `.from(costEntryShares)` whose select
  does not take `shareColumns` and on raw SQL against the table. The entry DTO (`shares[].amountMinor`, which every
  split mode has carried all along, signed like the entry) and `bookEntry` (summary, its settlement, balances, dashboard) read it;
  every reader of the table selects `shareColumns` so none drops the amounts. `customSplitBy` on the entry (`percent|amount`, null for other
  splits; optional in the schema so a mobile app can still read an older server) says how a custom split was entered, by the same rule.
  **Changes**: `shareAmounts` replace the split; `shares`, `participantIds` or another mode replace it and leave no amounts. A change of the
  amount's size without new `shareAmounts` (any caller: `PATCH`, the fuel log keeping its entry in step) clears `share_minor` and keeps the
  frozen bps, so the entry stays `custom`, reads `percent` and splits the new amount in proportion; never a 400, so an app that edits only
  the amount keeps working. The same amount again or the same amount with the other sign keeps them; going back to the old amount does not
  bring them back. **A change of currency alone keeps them too**: the amounts are minor units of the entry's currency like `amountMinor`
  itself, so while that number stays they still add up and say exactly what they said (the person corrected the currency, not the split);
  a currency change that comes with another minor amount (a conversion) changes the size and drops them like any other. Moving between books (`PATCH bookId`, `move-to-book`) keeps them. A `POST /costs` retry (`idempotencyKey`, `sameCostRequest`)
  compares the split it names: `splitMode` the mode, `shares` a split entered in percent with the same basis points per person, `shareAmounts`
  one entered as amounts with the same amount per person, `participantIds` the same people bearing the entry; a difference is the 409
  `idempotency_key_reused`, a retry that names no split gets the first entry (200) as before. The CSV has no per-person column, so
  it is unchanged; the MCP `create_cost` and `update_cost` take `shares` as exact amounts per person (or parts the tool divides by largest
  remainder into amounts) and send `shareAmounts`, never percentages (see `mcp.md`), and their `list_costs` rows show every bearer's part; the finance inbox's
  accept and the fuel log take `shares` only.
- **Cost books** (`cost_books`, migration `0026`; `costs/books.ts`; `/cost-books`, reads `read`, writes `costs:write`): the
  ledgers entries are booked into. `name` (60, unique without regard to case, umlauts included: `nameKey`), `slug`, `icon` (a key the client maps),
  `defaultSplitMode` (`ownership|equal|none`), `taxRelevant`, `archivedAt`, `sortOrder`. The migration creates Wohnung
  (tax relevant, `ownership`), Haushalt and Auto (`equal`) and puts every earlier entry into Wohnung. SQLite cannot
  add a NOT NULL reference to a table with rows, so it rebuilds `cost_entries`; it was written for a migrator with foreign
  keys on, where `DROP TABLE` cascade-deleted `cost_entry_shares` and nulled the fuel log links, so both are set aside and
  restored and the delete triggers are created again. It is the one migration that still runs with foreign keys on
  (`MIGRATIONS_WITH_FOREIGN_KEYS` in `migrator.ts`); every other one runs with them off (see `migrations.md`), and
  `migrations.test.ts` pins both. `cost_entries.book_id` is NOT NULL, `ON DELETE RESTRICT`. **The default book** (`defaultCostBook`,
  `isDefault` in the DTO) is the book flagged `cost_books.is_default` (migration `0027`, which flagged the book that was
  the first one not archived), where an entry without `bookId` goes (so does an accepted finance suggestion and a fuel
  log's cost entry of a vehicle that remembers no book). Exactly one book that is not archived has the flag (a partial
  unique index and the service keep it so): `PATCH /cost-books/{id}` with `isDefault: true` (also on create) moves it in one
  transaction, `isDefault: false` on the default is a 409, an archived book that stays archived cannot get it (400 on
  `isDefault`), archiving or deleting the default hands it to the first book that is still open and has no people outside the household,
  restoring a book does not give it back and **reordering never moves it**. The last book that is not archived can be
  neither archived nor deleted (409), so there always is one; so can the last open book without people of its own while group books are open
  (409 `details.lastOrdinaryBook`): a group book is never the default (see `costs-people-currency.md`). A book with entries or payments cannot be deleted (409,
  `details.entryCount`/`settlementCount`): archive it, which closes it to new entries (400 on `bookId` when creating
  or moving into it; an entry may stay and be edited) while it still counts in the balances. **Tax class**:
  `deductible` other than `unknown` is a 400 on `deductible` in a book that is not tax relevant (the entry's own value
  may be repeated); moving an entry into such a book resets it to `unknown` unless the request sets it; switching
  `taxRelevant` off keeps what entries say, and `byDeductible` of the summary counts tax relevant books only. `bookId`
  filters the list, `GET /costs/summary` (every number is then that book's) and the CSV; a `bookId` that names no book is
  a 404 on all of them (and on the balances and on `GET /settlements`), never an empty answer. The entry DTO carries `bookName` and
  `bookTaxRelevant` (whether `deductible` means anything for it). **Moving entries**: `PATCH /costs/{id}` with `bookId` moves one; `POST /costs/move-to-book {bookId, ids | assetId}`
  (scope `costs:write`, `costs/move.ts`) moves up to 500 named entries or every entry of a device, all or nothing in one
  transaction (an unknown id is a 400 on `ids`, an unknown device on `assetId`, an unknown or archived target on
  `bookId`), answers `{bookId, moved, unchanged, deductibleReset, dryRun, years}` and changes the ledger only: split, payer and frozen
  shares stay, a tax class the target book cannot have is reset. **`dryRun: true`** does everything but write (the same
  checks, the same counts; `dryRun: true` comes back) and `years` is `{from, to}`, the first and last year of the dates of
  the entries that move or would (null when none does), so a client can say "23 Einträge aus 2024–2026, 5 verlieren ihre
  Steuerklasse" before a move of a whole device is confirmed. Entries a fuel log entry booked may move too (their lock
  covers amount, currency, date and device only).
- **Currency**: entries may be in any currency. Every total, the settlement, the balances and the dashboard count the household
  currency: an entry or payment in another one counts by the conversion frozen with it (`exchangeRate`, `convertedAmountMinor`, see
  "Several payers, other currencies and people outside the household"), else it is left out and `otherCurrencyCount` counts it (the CSV
  has them all).
- **Summary** (`GET /costs/summary?year=&assetId=&bookId=`): `expenseTotalMinor` and the per category / month (always 12) /
  asset (top 10) / tax class breakdowns count entries with `countsAsExpense`; `equityTotalMinor` is the rest. With an
  `assetId` or `bookId` every number in it, the settlement included, is that asset's or book's alone. It is a
  year of entries: recorded payments are not in it (and so not in the dashboard's `costsYearToDate`).
  **Settlement** covers every split entry with a payer, equity included (it is about who paid cash):
  `balanceMinor` = paid - share (positive = the others owe this person), `settlement` = greedy payments
  from the largest debtor to the largest creditor ("A owes B CHF x"). Split entries without a payer are
  counted in `unassignedPayerCount`, never guessed. The dashboard carries `costsYearToDate`, `balances` and `pendingFinanceSuggestions` (the
  caller's own pending offers, shown as a card linking to the inbox). **`costsYearToDate`** answers "what did the year
  cost" and nothing else: `totalMinor` and `byCategory` (top three) over all books together plus `byBook` (per book,
  largest first, only books with an expense this year, archived ones too, each with `taxRelevant` so a client can tell the
  apartment from the everyday books); household currency, entries that count as an expense, the same numbers as
  `costsSummary` (a test pins it), grouped in SQL without a ledger. It no longer has a `settlement`: a year of entries
  knows nothing of recorded payments, so it would have disagreed with the balance. **`balances`** answers "where do I
  stand": `{currency, myBalanceMinor, hasActivity, suggestedPayments (the first three, between any two people),
suggestedPaymentCount}`, the caller's own place across all books with recorded payments included, from one read of the
  same ledger as `GET /costs/balances` (four queries however many entries there are; a test pins that). It is one of two
  parts of the dashboard that may fail on their own (`orNull` in the handler): when it cannot be worked out the handler answers `balances: null`
  (the schema is nullable) and logs `dashboard.balances_failed` with the error's name and code, so the tasks and the
  rest of the dashboard still open. The other is **`budgetAlerts`** (`dashboardBudgetAlerts`, `costs/budgets.ts`): `{exceeded, warning, top}` from the
  status of today's month and year (the same numbers as `GET /costs/budgets/status`), `exceeded` and `warning` counting the active budgets over their amount and from 80 % up, `top` the most
  urgent three (exceeded before warning, then the higher share used, then the order they were made in; each with book, category, period, amount, spent, `percentUsed`, `state`); household data, the same for every member; all zeros and `top: []` while every budget is
  within its amount, `null` and `dashboard.budget_alerts_failed` when it cannot be worked out.
- **Settlements and balances** (`settlements`, migration `0026`; `costs/settlements.ts`, `balances.ts`, `ledger.ts`;
  `/settlements`, `GET /costs/balances`): a settlement is a payment between two members ("Ben paid Anna 50"):
  `fromUserId` differs from `toUserId` (both members, else 400 on the field), `amountMinor` is positive (also a CHECK),
  `currency` defaults to the household's, then `date`, `note`, and `bookId` (null = across all books; the book may be
  archived, paying back a closed trip is the normal order). A side may also be a person outside the household of a group book
  (`fromParticipantId`, `toParticipantId`, with the group book in `bookId`), and a payment in another currency may carry a frozen
  conversion (`exchangeRate` / `convertedAmountMinor`): see `costs-people-currency.md`. It is **not a cost**: no expense total counts it, it only
  moves the balances. Users cannot be deleted, so its user foreign keys are `RESTRICT`. `POST /settlements` takes an
  optional `idempotencyKey` (8 to 128 characters, migration `0027`, unique per person who records whatever credential
  they use): a retry returns the first payment with 200 instead of 201, the same key for different people, amount, currency
  or book is a 409 (date and note do not count), and the key is free again once the payment is deleted
  (`recordSettlement`). **Who may record, change or delete a payment** (`lib/costs/settlement-rights.ts` `mayRecordPayment`, client-safe so the web
  form says the same before it sends): the person who **receives** it (`toUserId` is the caller), **any member** when the receiver is a person outside the
  household (`toParticipantId`: nobody else could confirm the money arrived) and an **administrator**; anybody else (the one who pays, a bystander) gets a 403
  `forbidden` with `details.code` `settlement_receiver_only` (`SETTLEMENT_FORBIDDEN_CODES` in `enums.ts`; the English message is no contract). Enforced in
  `costs/settlements.ts`, which the handlers call with `ctx.user` (`{id, role}`): `recordSettlement` checks the request's receiver **first** (before the key
  is looked up and before the 400s, so a non-receiver never learns whether a key exists; for the receiver every 400 and 409 is as before, and `createdBy` is
  now always the caller); `updateSettlement` and `deleteSettlement` read the payment (404 first), check it as it is (`canEditSettlement`) and, for a PATCH, check
  the payment **as it would be after the change** once the 400s on people and book have passed, so the receiver cannot hand a payment to somebody else's name
  (only an administrator, or a move to a person outside the household, may). `createSettlement` is the unchecked primitive (tests, seeds, other services);
  nothing but the three functions above reaches it from a request. The **spreadsheet import** books its payments through `insertSettlementsInBulk`, which is as unchecked as
  `createSettlement`, so it applies the rule itself in its row planning (`mayRecordRequest`, `costs-import.md`, "Payments between two people"): the payment rows
  the caller may not record are left out as `payments_skipped`, in the preview too, and an administrator imports every payment; the finance inbox, bill tasks,
  recurring costs, the fuel log and the seed and demo scripts create no payments. Reading is unchanged: every member sees every payment. **Hints for clients** (additive, optional, an older
  server leaves them out and a client reads absent as allowed): `canEdit` on every payment (`wireSettlement`; GET, list, create, update), `canRecord` on every
  `suggestedPayments` row and every `suggestedTransfers` row of `GET /costs/balances` and on the dashboard's `balances.suggestedPayments`
  (`costBalances(ctx, filter, viewer)`, `dashboardBalances(ctx, userId, role)`; without a viewer the field is left out, `GET /costs/summary` never carries it).
  `GET /costs/balances` is all
  time: per member `paidMinor - shareMinor + sentMinor - receivedMinor` (`sentMinor` = payments handed over, a positive
  balance = the others owe this person, zero-sum per currency), household currency only (an entry or payment in another currency
  counts by its frozen conversion; `otherCurrencyCount` = those without one, `unassignedPayerCount` as in the summary; a group book's
  entries and payments are not part of the household's balances but have their own, see `costs-people-currency.md`) and `suggestedPayments` from the same greedy `settle`
  as the year summary. With `bookId`: that book's entries and its own payments (payments across all books cannot be
  attributed and stay out; `crossBookSettlements: {count, totalMinor}` says how many of them there are, household
  currency, null for the view of all books); with `all=true` or no parameter: every book, archived ones and payments
  across all books included; `bookId` with `all=true`, or `all=false` without a book, is a 400, an unknown book a 404. `ledger.ts`
  (`bookEntry`, `bookSettlement`, `personBalances`) is the one place paid/share are added up, for the summary and the
  balances alike.
- **CSV** (`GET /costs/export.csv?year=&bookId=&tagId=`, binary `text/csv`): UTF-8 with BOM, `;` separated, CRLF,
  fixed English column names (`costs/csv.ts` `CSV_COLUMNS`; columns are only ever added at the end: `tags` follows `book`, then
  `exchange_rate`, `amount_household` and `payers`; the file of one book is named `hauswart-costs-<year>-<book slug>.csv`), amounts as plain decimals with a point, no
  thousands separator and the currency's own precision (`-12.50`, `1500` for JPY) so they parse the same
  everywhere; text cells that start with `= + - @` tab or CR get an apostrophe (formula injection).
- **Recent categories** (`GET /costs/recent-categories?bookId=`, scope `read`; `costs/recent-categories.ts`): how often each category was used by the newest
  100 entries of each book (`RECENT_CATEGORY_ENTRIES`, newest = the list's order, every entry, archived books too) as rows `{bookId, category, count}` per
  book in the order of the books, most used first; with `bookId` that book alone (404 when it does not exist). It is what the quick entry ranks its category
  chips by (`rankCategories` adds the counts) instead of reading a hundred whole entries.
- **Defects and service log entries** carry `costs: {totalMinor, count}` (household currency, refunds netted; `totalMinor` counts an entry in another
  currency by its frozen conversion and leaves one without it out, `count` is every entry linked to it; their legacy `costEntryId` column is unused).
  The sum is a correlated subquery in the list select (`costsOfSql`) plus, for the entries of group books, what the household's members bear of them
  (`groupBookCostsOf`, one extra read per page, see `costs-people-currency.md`), so a defect whose only cost is in a group book shows that part, never a
  count without a sum.
- **The inbox** (`finance_suggestions`): what a finance provider offers one person - `cost`, `asset`, `bill_task` or
  `link` (see "Matching with entries made by hand") - with the status `pending|accepted|dismissed` and a payload shaped like the API's. It is
  **private to its owner**: the list, accept and dismiss only ever select `user_id = caller`, another
  person's id is a 404 exactly like a missing one, and the finance address of an entry
  (`providerUrl`) is shown only to the person who booked it. `(connection, kind, ref)` is unique: a
  seen item keeps its status (a dismissed one stays dismissed, an accepted one never changes, only a
  pending one takes a fresher payload). A cost suggestion's payload may carry `bookId`, the cost book the
  connection's settings offer for it (the accept dialog preselects it; the API shows null once that book is archived or
  deleted, and legacy payloads without it read as null). Accepting books the cost (paid by the owner, into the book the body
  names, else the one offered with the suggestion while it is open, else the default book, and
  split as it says unless the body overrides book (`bookId`), category, title, asset/room/defect/service log,
  payer, split, participants, expense flag, deductible), creates the asset (with `externalSource: finance_transaction`; the cost of the same
  transaction gets the asset, in either order) or the bill task, in one transaction. A cost booked from a
  provider item remembers it (`providerConnectionId` + `providerRef`, unique) so it is never booked twice,
  even after the entry is deleted.
- **Provider seam**: an adapter calls `registerFinanceProvider({kind, sync})`; `POST /finance/sync` runs
  the caller's own connection now (404 without one, a provider failure is a normal `ok: false` answer).
  `GET /integrations/{kind}/categories|accounts` are pickers for the caller's own connection.
- **Back-links** are the provider's business but the bookkeeping is generic: a provider entry has
  `providerLinkId` and `linkSyncedAt` (null = to write; set again to null when title or asset change); a
  deleted entry with a written link queues a `cost_link_removals` row in the same transaction; the core
  emits `financeLinksPending`. Failures stay queued and are retried by the next sync.
- **Bill tasks** (`finance/bill-tasks.ts`): a task with `externalSource: finance_bill`, `externalRef:
<connectionId>:<billId>` (the connection in the reference keeps two people's bills apart), category
  `payment`, assigned to the connection's owner (fixed, notify the assignee), trigger `kept_bill`
  (`status` open/overdue/paid/cancelled). A paid bill completes it with a system completion
  (`source` = the provider's name, no user; none if a person already settled the occurrence `bill:<id>`), a bill
  that becomes payable again revokes that system completion only (never one a person recorded), a cancelled bill
  settles it without a completion, archived tasks are never touched again, bills without a due date are
  skipped. The task is **visible to the whole household** with creditor, invoice number, amount and due
  date: that is what the person consents to by switching `billTasks` on. The description carries what is still
  to pay while the bill needs paying, the invoiced total once it is settled. The address of the bill in the
  finance app (`externalUrl`) is **not** part of that consent: the task endpoints return it only to the person
  whose connection the task follows (`billUrlVisibility`), `null` for everybody else; the task page shows
  "open in finance app" for that person. Title, description, due date and status are overwritten at every sync
  (the task form says so); deleting the task of a still open bill makes the next sync create it again, so the
  delete dialog points to archiving, which is respected. Housekeeping archives tasks
  settled for 90 days and those of a deleted connection.
- **Notes as Markdown**: the `notes` of a cost entry are rendered like comments and answered as `notesHtml` by the single entry
  (`GET`, create, `PATCH`, `review`), never by the list or the CSV; the notes of the finance suggestion that become an entry's `notes` are
  Markdown too; see "Notes and descriptions as Markdown" in `parts-defects-comments.md`.
