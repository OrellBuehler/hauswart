---
paths:
  - "src/lib/server/costs/import/**"
  - "src/lib/api/schemas/cost-import*.ts"
  - "src/routes/api/v1/costs/import/**"
  - "src/routes/api/v1/costs/import.test.ts"
  - "src/lib/testing/fixtures/spreadsheets.ts"
  - "scripts/build-import-parser.ts"
  - "third_party/**"
---

# Importing cost entries from a spreadsheet

`POST /api/v1/costs/import` (`costsImport`, multipart: `file` plus the JSON text `options`, `costImportOptionsSchema`; scope `costs:write`,
any member, session or token; payments follow the receiver rule, see "Payments between two people"; `costs/import/`). For moving off Splid (its only export is a legacy `.xls`), Splitwise and Tricount CSVs,
people's own Excel sheets, and the hauswart CSV export itself. **Stateless**: the file is never stored; the client sends the same file
again to remap or to book. `dryRun` (default true) answers a preview and writes nothing; `dryRun: false` books in one transaction.

- **Refusals** are 400 `invalid_request` with `details.code` from `COST_IMPORT_ERROR_CODES` (`enums.ts`; `CostImportError` in
  `import/errors.ts`, mapped in `api/errors.ts`): `empty`, `too_large` (413; `details.limit` from `COST_IMPORT_TOO_LARGE_LIMITS` says
  which limit: `request` (the body is over `COST_IMPORT_MAX_REQUEST_BYTES`; raised by `bind` itself from the registry entry's
  `tooLargeDetails`, so no other endpoint's 413 changes; a deployment whose `BODY_SIZE_LIMIT` is below that limit answers an empty 413
  from Bun first, the image's 30M is above it), `file` (5 MiB), `entries` (zip entries), `unzipped` (parts read), `sheets`, `cells`,
  `strings`, `styles`, `memory` (the parser died at its memory budget or of an allocation the kernel refused, or its answer was too
  large), `costs` (more cost entries to book than this household's cap, with `details.max` and `details.entries`); `CostImportError` is
  typed so a `too_large` without one of these limits does not compile), `unsupported_type` (415), `encrypted`, `unreadable`, `timeout`,
  `too_many_rows`, `too_many_columns`, `no_header_row` (`details.rows`: the first 20 rows as text so a client can let the person pick),
  `unknown_sheet` (`details.sheets`, names only), `mapping_invalid` (`details.field`, the options path), `invalid_rows`
  (`details.invalid` and the first 20 row errors); `busy` is 503 `internal`. `no_header_row`, `too_many_rows` and `too_many_columns`
  also carry `details.sheets` (as in the answer: name, hidden, rows) and `details.sheet` (the one read), so a client can offer the
  workbook's other sheets. 20 imports per person and minute (`costImportLimiter`, 429), and one parse per person at a time (a second
  one while the first runs or waits is `busy` at once): a mapping screen that previews on every change (debounced, one request at a
  time) never gets near either.
- **Never logged**: cell contents, names, file names. The parser process prints nothing: `quiet.ts`, imported first, replaces every
  `console` method, and the runner discards its stderr (`stderr: "ignore"`). SheetJS prints a line per BIFF record it does not know
  (1.2 million lines, 42 MB, for one 4.6 MiB file) and, on some paths, names and references from the file; none of it reaches the log
  (`runner.test.ts` reads the parser's stderr: empty). Only the runner logs, event names with codes, signals and error names:
  `costs.import_parse_failed` (the name of an unexpected error, which the parser answers instead of printing, logged only when it is a
  plain name, `/^[A-Za-z]{1,64}$/`, else `Unknown`), `costs.import_parser_missing|_failed|_garbled|_input_lost|_crashed|_limits_failed`
  and `costs.import_oom_score_unavailable`.

## The file and the fence around SheetJS

How an upload is read (the parser process and its bounds, the rebuilt xlsx, the checked and rebuilt xls, SheetJS's options, CSV, and why
no pattern runs over long text) has its own file: see "Reading an uploaded spreadsheet" (`costs-import-parser.md`).

## Reading cells (`cells.ts`)

- **Amounts** are counted in fine units (1/10000 of a minor unit) until they are booked. A number cell goes through
  `Number(v.toPrecision(15))` as plain decimal text (19.989999999999998 is 19.99), never the formatted text. Text: `1'234.50`, `1 234,50`,
  `1.234,50`, `1,234.50`, a leading minus, `−`, a trailing minus, parentheses, a currency before or after: a symbol or name first (`€`,
  `$`, `£`, `¥`, `Fr.`, `SFr` are EUR, USD, GBP, JPY, CHF), else only a real ISO 4217 code (`Intl.supportedValuesOf("currency")`, so
  "12 Stk" is no amount and `STK` no currency); the currency column takes the same and is `invalid_currency` otherwise; a percent sign. A single `.` or `,` before exactly three digits (`1.234`) reads both ways: the column decides
  (`columnDecimalSeparator`, from the amount and the person columns' values that read one way only), else `mapping.decimalSeparator`,
  else the row error **`amount_ambiguous`** (`field` `amount`, or `persons` for a person's column; anything else that is no amount stays
  `invalid_amount` / `invalid_share`), and the answer's `amounts` (`{separator, needsSeparator}`, beside `dates`) says which separator was
  used and whether one is needed. More
  decimals than the currency has are rounded half away from zero (warning `amount_rounded`); zero is `zero_amount`; beyond `MAX_COST_MINOR`
  `amount_out_of_range`. Negative amounts are refunds.
- **Dates**: a serial by integer day math (`serialToDate`: 1900 system from 1899-12-30, serials below 61 refused; 1904 system, from the
  workbook's flag, from 1904-01-01; 45000 is 2023-03-15, 39448 is 2008-01-01), a number like `20240315`, a bare serial number, or text by
  explicit formats only (`readTextDate`: `2024-03-15` with or without a time, `2024/03/15`, `15.03.2024`, `15.3.24`, slashes and dashes either
  way, German and English month names, `20240315`). Dots are day first. Slashed dates with both parts up to 12 read both ways: the column
  decides (`columnDateOrder`), else `mapping.dateOrder`, else the row error `date_ambiguous` and `dates.needsOrder` is true. Two-digit years
  below 70 are 20xx. Plausible: 1990-01-01 (the reports' first year) to a year after today, else `date_out_of_range`.

## Header, layouts and the mapping (`headers.ts`)

- **Header row**: `options.headerRow` (as the spreadsheet numbers it; 0 = none), else the row among the first 20 whose texts name the most
  fields and name an amount (`findHeaderRow`); none is `no_header_row`. A row right under it that holds only bare `Bezahlt`/`Anteil`
  (`paid`/`share`) labels is a second header line, not data. Headers are compared normalized (NFC, German lower case, single spaces, no
  trailing `:`/`*`, parentheses dropped for aliases: `Betrag (CHF)` is `betrag`).
- **Layouts** (`layout` in the answer): `hauswart_csv` (the first 16 `CSV_COLUMNS` exactly; every column mapped, book and tags too; the columns the export added after `tags` - `exchange_rate`, `amount_household`, `payers` - are not read),
  `splitwise` (`Date, Description, Category, Cost, Currency` or the German five, then one balance-change column per member: `net`),
  `tricount` (`Paid by X` / `Paid for X`, German `Bezahlt von X` / `Bezahlt für X`: `paid_and_share`), `splid` (`Titel, Betrag, Währung,
Von, Datum` and `Erstellt am`, English `Title, Amount, Currency, By, Date, Created On, Category`; read from a real export of December 2026:
  two title lines above the header, then two columns per member after the base columns, paid then share with the shares written negative,
  the name on the first; an entry without a date has `–` in `Date` and in `Category`. Other shapes it may have had are still read: per-member
  columns as `X bezahlt`/`X Anteil`, names over bare labels in the row above or below), `generic` (fields by the German and English aliases of `FIELD_ALIASES`; columns named exactly after a member are that member's
  share; `X bezahlt` counts only when X is a member). Per-person names match a member's display name or user name without regard to case
  (`personMap` first; text over 256 characters matches nobody); a person column of a known layout whose name matches nobody belongs to
  a non-member (`userId: null`).
- **The mapping used** is echoed in full (`mapping`): every field of `mapping.columns` the request names (a column index, or null for none)
  replaces the proposal's; `mapping.persons` replaces the proposed persons as a whole and is checked (`mapping_invalid`): roles fit the mode
  (`share`: share; `paid_and_share`: paid and share; `net`: net), each column once, not also a field column, members only, at least one
  column unless `none`. `defaults` (`bookId` an open book, else the default book; `paidByUserId` a member or null; `category`, `other` by
  default; `currency`, the household's; `splitMode` for rows the persons do not split, else the book's) and the maps (`categoryMap`, `bookMap`,
  `personMap`, keyed by normalized text) are checked too.
- **Categories** (`categories.ts`): the request's map, then the enum values, the app's labels in German and English (Paraglide messages with
  an explicit locale) and a small alias table (Splitwise's categories among them); anything else takes `defaults.category` and is listed in
  `unmatched.categories` with its row count. `Payment`/`Zahlung` as a category marks a payment. **Books** by name (`nameKey`) or slug, `bookMap`
  first; unknown is `unknown_book`, archived `book_archived`. **Payer and recipient** by name; unknown or mapped to null is `unknown_person`.
  All three lists in `unmatched` (at most 200 texts each, a text counted once per row, payer and recipient together), each holding only
  texts that matched nothing and that no map names. **`mapped`** echoes the map entries that resolved texts of the sheet (`{text, count,
category | bookId | userId}`, `text` as the request gave it, the later of two entries with the same normalized text winning, sorted by
  count): entries whose text the sheet does not have are left out, and so are texts that matched by themselves. A person mapped to null
  is in `mapped.people` with `userId: null` (its rows stay `unknown_person`), not in `unmatched`, so a client renders the open texts from
  `unmatched` and the resolved ones from `mapped` without remembering anything.

## Rows (`rows.ts`)

- Data rows are the rows with values below the header; entirely empty rows are counted (`counts.empty`) and skipped; trailing rows are
  footers (skipped, `counts.footer`, and listed in `issues`, named by their total word, so the person sees what was left out) when they are
  **titled** with a total word (`Total`, `Total balance`, `Summe`, `Gesamtsaldo`, ...: the title cell, or the first text cell where no column
  is the title; a payee called "Total" is no total line) and have no date or no amount (Splitwise's `Total balance` line has a date but no
  cost), or numbers but no date, title or payee (in a workbook; a CSV's values are text). A row titled with a total word that has a date and
  an amount (`2026-05-03;Total;30.00`, maybe the sum of the rows above) is a row, booked, with the warning `looks_like_total`. More than 5000
  data rows is `too_many_rows` (never cut).
- A field cell that holds only a dash (`-`, `–`, `—`) is empty (not the people's columns).
- **Date**: the `date` column; where it is empty the `createdOn` column (`Erstellt am`, `Created On`, `Created`, `Created at`: a mapping
  field like the others) with the warning `date_from_created`; a row with neither is `missing_value`.
- Fields: currency (column, else the amount's own, else the default), book, amount, date, title (cut to 200 with `title_truncated`; empty
  takes the payee with `title_from_payee`, else `missing_value`), payee (`COST_PAYEE_MAX`, 200, with `payee_truncated`), notes (4000), category, payer, recipient, tags (split at `,`/`;`,
  once each, at most 10 (`too_many_tags`) of at most 40 characters (`tag_invalid`); unknown names are created gray when booking, listed in
  `newTags`, refused with `tag_limit` once 200 tags would be exceeded), and the hauswart CSV's split (`custom` has no shares in the CSV: the
  book's split applies, warning `split_not_reproduced`), counts-as-expense, tax class (reset with `deductible_reset` in a book that is not
  tax relevant) and device, room and defect by name (`#<number>` for a defect; not found or not unique: left out with a warning).
- Every planned entry and payment is parsed with `createCostRequestSchema` / `createSettlementRequestSchema` before booking.
- `payer_missing` warns only when a mapped payer column is empty in a row that is split; a sheet without a payer column books entries
  without a payer (unless `defaults.paidByUserId`), which the preview's `defaults` shows once.

## Per-person columns (`persons.ts`)

- **share** (`shareUnit` `amount` by default, `percent`, `weight`): amounts that are whole minor units and add up exactly are the parts;
  amounts off by at most **one minor unit per person who has one**, or with more decimals than the currency, are weights divided by largest
  remainder (warning `shares_as_weights`); further off is `shares_do_not_add_up`, all zero `no_share`. Percentages must add up to 100 within
  0.1 points per person, and a set that is not exactly 100 is divided in proportion with the same warning; a percent-formatted cell holds
  0.5 for 50 %. Shares may be written negative for a refund (mixed signs: `invalid_share`).
- **paid_and_share**: the shares as above, the payments the same way (`paid_does_not_add_up`; payments a minor unit off per payer are divided
  in proportion and say so with `shares_as_weights`, so 60.00 / 40.01 of 100.00 books 59.99 and 40.01 with that warning). While the paid columns name a payer, the
  payer column is only a label and is not read (Splid writes "Anna, Ben" there); nobody paid and no payer: `payer_undetermined`.
- A value of a person's column that cannot be read (`invalid_share`, `amount_ambiguous`, mixed signs) is the row's error, and what the
  other values add up to is not judged then (no `no_share`, `shares_do_not_add_up`, `paid_does_not_add_up` or `payer_undetermined` on
  top); a value in a non-member's column (`non_member_value`) still is.
- **net** (Splitwise): each person's balance change; they must cancel out within a minor unit per person. The payer is the payer column's
  person, else the one person whose balance went up; nobody or several is `payer_undetermined`. Shares: payer's = amount - change, others' =
  -change.
- **A column of somebody who is not a member** must be empty or zero (`non_member_value`).
- **User ids are ordered by code unit** (`compareIds` from `money.ts`) wherever a remainder is handed out, never by `localeCompare`, so a
  re-import on another host splits exactly alike.
- **equal or custom**: parts that are exactly what the server's own equal split of the amount among those people gives are booked `equal`
  (with `participantIds` unless that is everybody), so the entry stays easy to edit; anything else `custom` with `shareAmounts`. The equal split
  divides basis points first, so 300.00 among three is 100.02/99.99/99.99 and a sheet's exact thirds stay `custom`: the parts are always the
  sheet's to the minor unit.
- **Several payers** (`paid_and_share` with more than one person paying): one entry per payer with what that payer paid, the title unchanged,
  warning `several_payers`; the shares are split across the entries in proportion to the payments (`splitAmongPayers`: each payer but the last
  takes by largest remainder its share of what every person still bears, the last the rest), so every entry adds up and every person's total
  share and every payer's total paid are exact to the minor unit. (One entry for the main payer plus a payment from each other payer to the
  main payer would be exact too and simpler; it was not built because it records payments nobody made.)

## Payments between two people

Booked through `insertSettlementsInBulk` (the bulk path of `createSettlement`, not `recordSettlement`: no key lookup, no request per row) from the one who
paid to the one who received, in the row's book, the title as note. **Only the receiver records a payment, here too** (`costs.md`, "Settlements and
balances"): `buildImport` takes the caller `{id, role}` (`ctx.user`, the role they hold now) and asks `mayRecordRequest` of `settlements.ts` (`mayRecordPayment`
on the request's receiver, `toParticipantId` an outside person included) for every payment row it plans. A payment the caller may not record, the one who
pays or a bystander as a member, is **left out as `payments_skipped`** (the reason of `payments: skip`; no new code, released apps read it), in the
preview as well as when booking, so the preview already tells the truth; it is no `duplicate` of anything. The receiver's own payments
and an administrator's (a whole history moves over) are booked as before. A group book takes no import, so no row has a person outside the household
as receiver today; the check resolves the receiver as the settlements service does and would hold if that changed. Entries are not payments: a row
booked as an entry (`rowOverrides` `entry`, `looks_like_payment`) is every member's. A row is a payment
when a `rowOverrides` entry says so; else when the `kind` column says `Zahlung`, `Payment`, `Transfer`, `Überweisung`, `Ausgleich`,
`Rückzahlung`, `Settle up`, ... (any other text there: an entry); else when the category is `Payment`/`Zahlung` (Splitwise); else when the row
moves the whole amount from one person to exactly one other (paid_and_share: one payer, one other bearer; net: one gained and one lost the
whole amount; share: the payer bears nothing and one other all; none: a recipient column names another person) **and** its title is such a
word. A row that moves the whole amount but has no such word is booked as an entry with the warning `looks_like_payment` (never guessed
silently); `rowOverrides` `payment` turns it into one. A payment row that does not name exactly two people is `payment_parties`.
`payments: skip` leaves every payment out (`payments_skipped`), and so does the receiver rule for the payments the caller may not record.

## Duplicates, idempotency and booking

- **Keys**: every entry gets `idempotencyKey` `imp1.` + 43 base64url characters of SHA-256(file SHA-256, sheet, row, part) (`importKey`;
  parts `e0`, `e1`, ... per payer, `p` for a payment), so the key depends on the file and the row, never the mapping. Keys are per person
  (the unique index on the booking person and the key, as for `POST /costs`).
- **Booked before** (`earlierOf` in `import.ts`): the caller's entries and payments under **every key a row can have** are read, whatever
  this run makes of the row: `e0` ... `e<members - 1>` (one entry per payer, so never more than there are members) and `p`
  (`findCostsByKeys`; 5000 rows of a household of three are 20'000 keys, read in 0.3-0.7 s). With P the keys this run would book for the row
  and S those that exist: S empty is a fresh row. **Every key of P exists** (also with more in S, also P a payment): `alreadyImported`,
  skipped as `already_imported`, nothing booked, and the warning **`imported_differently`** when a stored part differs from the planned one
  (`sameCostRequest` for entries, which compares the split the request names; people, amount, currency and book for a payment) or S has
  keys beyond P. **None of P exists but other keys do** (booked as the other kind: a payment now read as an entry or the reverse, or as
  other parts of several payers): the same, always with the warning. **Some of P exist, others not** (only a row of several payers): when
  every existing part is the same as planned and S has nothing beyond P, the missing parts are booked (a part deleted since comes back;
  the row is not `alreadyImported`, `entries` lists all its parts); else the row error **`imported_partially`** (the row cannot be completed as
  it was booked: leave it out, or delete what is left of it). A row this run cannot read at all (errors) with anything under its keys is
  `alreadyImported` too, its errors shown but stopping nothing (not `invalid`). So a re-run with another mapping, category, default or
  override is never refused for rows booked before and never books them again, and a client needs no memory of the options a file was
  booked with. Deleting what was booked from a row frees it. Another person booking the same file has other keys: their rows are caught as
  duplicates instead.
- **Duplicates**: an existing entry with the same book, date, amount, currency and title (NFC, German lower case, single spaces), or a
  payment with the same book, date, people, amount and currency, makes a row `duplicate`, one existing record per row (two identical rows
  and one existing entry: one duplicate). Entries matched by key do not count. Duplicates are skipped unless `includeDuplicates`.
- **Skipping**, in this order: `override` (`rowOverrides` `skip`; such a row is not looked up), `already_imported` (also for a payment the caller could
  not record now: what was booked stays booked), `invalid` (errors), `payments_skipped` (`payments: skip`, or a payment the caller may not record), `duplicate`. With `dryRun: false` booking is refused (`invalid_rows`) while a row is invalid, unless `skipInvalid`.
- **Booking** (`book` in `import.ts`, `bulk.ts`): one transaction: new tags (`createCostTag`), then every entry and every payment in sheet
  order through `insertCostsInBulk` / `insertSettlementsInBulk`, which book **exactly what `insertCost` and `createSettlement` book**
  (`bulk.test.ts` books the same requests both ways and compares every row, the shares, the tags and the finance offer it links): the same
  checks with the same field errors, but people, books, tags, the referenced devices, rooms, defects and service log entries, and who has
  pending finance offers are read once, the rows go in as multi-row inserts, and `linkWaitingOffer` runs only for entries whose payer has a
  pending cost offer. Any failure rolls everything back. The keys were looked up in the same synchronous run, so no request books one of
  them in between (the unique index would still refuse it). **The cap on entries** (several payers make one row several entries) is
  `min(COST_IMPORT_MAX_ENTRIES, floor(COST_IMPORT_MAX_SHARES / members))`: 15'000 up to six members, 5000 with twenty, because every
  entry may book a share row for each member and booking time grows with the share rows (15'000 entries split among 20 took 3.9 s).
  Entries are counted while the rows are read, so a file over the cap is refused (`too_large`, `details.limit` `costs`, `details.max` the
  cap that applied, `details.entries` the count when it was passed) without reading the rest, in a preview too (a 100'000-entry file in a
  household of 20: 0.2 s instead of 3.5 s). **Measured** at the caps, all on the main thread (preview / booking / the same file again):
  three members, 5000 rows of one payer 0.24 / 0.47 / 0.29 s, 15'000 entries split among all 0.44 / 1.13 / 0.61 s; twenty members, 5000
  rows of one payer split among all 0.55 / 1.44 / 0.88 s, 5000 entries with shares of all 0.84 / 1.56 / 1.0 s. **What a member can grow
  does not count**: books are looked up in maps by id, name and slug (5000 rows naming unknown books: 99 ms against 3003 books, 11.9 s
  before with a scan per row), members by a name index built once, and the duplicate check reads only the sheet's own days and the six
  columns it compares (1000 rows against 90'000 entries with 3000-character notes in their span: 40 ms and no heap to speak of, 524 ms and
  360 MiB before). **Residual risk**: a booking at the caps holds the main thread for 1-2 s, and so does every one of up to 20 previews a
  minute per person at the caps (20 bookings a minute: the main thread busy 30-60 % of the time); the figures do not grow with the number
  of books or the size of the ledger, but every booking may add up to 15'000 entries to it, and other endpoints read the whole ledger (all
  residual risks of the import are listed under "The parser process" in `costs-import-parser.md`). Entries keep `source` `manual` (adding an
  enum value would break released apps), get no review flag, and link a waiting finance offer like any `POST /costs`. Other currencies
  are booked as they are (no conversion); `counts.otherCurrency` says how many rows the balances and totals leave out.
- **The answer** (`costImportResultSchema`): `rows` are the data rows of `preview` (`offset`, `limit` default 100, at most 500; footers are listed
  too, empty rows not), `issues` every row with an error, a warning or the duplicate flag, then the footers (at most 500,
  `issuesTruncated`); `counts`, `totals` (per currency, what is booked), `unmatched`, `mapped` and `newTags` always cover the whole sheet.
  `booked` (entries, payments, tags created, and `years`: the years of what was booked, each once, ascending, so a client can open the
  list on them) only when booked. A payment that is left out (`payments: skip`, or one the caller may not record) is never flagged `duplicate`. `counts.skippedBy` has every
  reason a data row can be skipped for (`override`, `invalid`, `already_imported`, `payments_skipped`, `duplicate`), each present, adding
  up to `skipped`; both are required in the schema. **The counts have one base**, the data rows (`rows`: below the header, with a value, not a total line):
  `rows = entryRows + payments + skipped` (`entryRows` books entries, one or one per payer; `payments` records one payment each; `skipped`
  every other reason) and `rows = valid + invalid` (`invalid`: `skipReason` `invalid` only); `empty` and `footer` are counted apart and
  `preview.total = rows + footer`. `entries` counts entries, not rows. `expectCountsAddUp` in `import-booking.test.ts` checks every identity
  against the listed rows.
- **Round trip**: the hauswart CSV export imported into a ledger without its entries (same people, books, devices, rooms, defects) and
  exported again is the same file except the `id` column, as long as the entries are `manual`, have no frozen conversion and no payer rows (the import reads neither) and equal splits were among everybody (the CSV
  names neither the participants nor a custom split's shares) (`import-booking.test.ts`).
- **Not built**: an MCP tool; conversion between currencies (an other-currency row is booked without a conversion; an entry can get one afterwards, see `costs-people-currency.md`); one entry with several payers per row (a row still makes one entry per payer); a cost book with people outside the household as the target (it is `unknown_book`, as `defaults.bookId` `mapping_invalid`); creating books or people from a sheet; reading formulas or evaluating them;
  codepage tables for BIFF5 workbooks (Excel 95; BIFF8 text is Unicode).
