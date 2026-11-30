---
paths:
  - "src/lib/server/costs/import/**"
  - "src/lib/api/schemas/cost-import*.ts"
  - "src/routes/api/v1/costs/import/**"
  - "src/routes/api/v1/costs/import.test.ts"
  - "src/lib/testing/fixtures/spreadsheets.ts"
  - "scripts/build-import-worker.ts"
---

# Importing cost entries from a spreadsheet

`POST /api/v1/costs/import` (`costsImport`, multipart: `file` plus the JSON text `options`, `costImportOptionsSchema`; scope `costs:write`,
any member, session or token; `costs/import/`). For moving off Splid (its only export is a legacy `.xls`), Splitwise and Tricount CSVs,
people's own Excel sheets, and the hauswart CSV export itself. **Stateless**: the file is never stored; the client sends the same file
again to remap or to book. `dryRun` (default true) answers a preview and writes nothing; `dryRun: false` books in one transaction.

- **Refusals** are 400 `invalid_request` with `details.code` from `COST_IMPORT_ERROR_CODES` (`enums.ts`; `CostImportError` in
  `import/errors.ts`, mapped in `api/errors.ts`): `empty`, `too_large` (413, `details.limit` `file|entries|unzipped`), `unsupported_type` (415),
  `encrypted`, `unreadable`, `timeout`, `too_many_rows`, `too_many_columns`, `no_header_row` (`details.rows`: the first 20 rows as text so a
  client can let the person pick), `unknown_sheet` (`details.sheets`), `mapping_invalid` (`details.field`, the options path), `invalid_rows`
  (`details.invalid` and the first 20 row errors); `busy` is 503 `internal`. 30 imports per person and minute (`costImportLimiter`, 429).
- **Never logged**: cell contents, names, file names. The worker logs `costs.import_parse_failed` with the error's name only.

## The file and the fence around SheetJS

- **Dependency**: SheetJS CE 0.20.3 from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` (the npm `xlsx` is frozen at 0.18.5 with
  High advisories: never install it), lockfile integrity `sha512-oLDq3jw7…uH+3AJA==`. `bun audit`, `trivy fs` and Dependabot do not see a
  tarball dependency, so **https://cdn.sheetjs.com/advisories is checked by hand** before every release; Dependabot ignores `xlsx`
  (`.github/dependabot.yml`) so it never moves it back to npm. `fflate` (>= 0.8.3; older ones have GHSA-px8p-9vwx-vf98) is a direct dependency.
  Only the parse worker imports either; `scripts/build-import-worker.ts` bundles it to `build/server/cost-import.worker.js` (the runner
  finds `./import.worker.ts` in a checkout, `../cost-import.worker.js` or `./cost-import.worker.js` in the build).
- **What is read** is decided by the bytes, never the name (`container.ts` `sniff`): `50 4B 03 04` an xlsx archive, `D0 CF 11 E0 A1 B1 1A E1`
  a legacy workbook (compound file), anything else text read as CSV by our own reader. At most 5 MiB (`COST_IMPORT_MAX_FILE_BYTES`; the
  request body may be 5 MiB + 576 KiB for the options). SheetJS never sees text, so its HTML, XML, RTF, SYLK and CSV guessers never run.
- **xlsx** (`prepareZip`): our own central directory reader checks everything before a byte is unpacked: at most 500 entries, no ZIP64, no
  encrypted entries (`encrypted`), methods 0 and 8 only for the parts that are read, each read part at most 24 MiB and all of them 32 MiB as
  declared, every part unpacked into a buffer of exactly its declared size (fflate never grows a buffer it is given) and checked against
  its declared size and CRC (a lying header is `unreadable`). Only `.xml`/`.rels` parts outside media, embeddings, drawings, charts, pivot
  caches, external links, docProps and the like are kept (`keepsPart`); `xl/workbook.xml` is required (xlsb, ods, any other zip:
  `unsupported_type`). The kept parts are packed again **stored** (`zipSync(..., {level: 0})`), so SheetJS (which allocates whatever a local
  header declares) never inflates anything from the upload.
- **xls** (`cfb.ts` `checkCfb`): SheetJS 0.20.3 trusts the compound file's sector tables. It builds a buffer for the chain from every sector
  not yet seen, so chains that run into each other are copied again for each start (quadratic memory without any loop); it follows the
  chain of a large stream that starts mid-chain without a loop check (a 10 KB file drove it to 2.8 GB in 4 s); and it recurses along the DIFAT
  chain as often as the header says. `checkCfb` walks the same chains first with a budget of 4 x sectors + 64 steps and a visited set, and
  refuses (`unreadable`) what loops or overflows. `EncryptionInfo`/`EncryptedPackage` streams (a password protected xlsx) are `encrypted`; a
  compound file without a `Workbook` or `Book` stream (Word & co.) is `unsupported_type`. SheetJS's own "password-protected" errors (a BIFF
  FILEPASS record) also become `encrypted`.
- **The worker** (`runner.ts`, `import.worker.ts`): one worker, at most 4 waiting (`busy` beyond), 5 s per parse, then the worker is
  terminated and a fresh one serves the next job (`timeout`). Bun ignores worker `resourceLimits`, so memory is bounded by the checks above
  and CPU by the timeout. A max-size file (10000 rows, near 5 MiB) parses in about 1 s.
- **SheetJS options** (`workbook.ts`): `dense`, `nodim` (a declared `A1:XFD1048576` costs nothing), `cellFormula: false` (formulas are never
  evaluated; the cached value is read), `cellNF: true` (only to tell date and percent formats), `cellDates: false` (dates stay serials;
  SheetJS would convert through the server zone and ignore the 1904 flag), no styles, stubs, VBA, files or `sheet_to_json`. **No `sheetRows`**:
  SheetJS's xlsx reader drops rows beyond it without saying so, which would cut a sheet silently; the size caps bound memory instead. Cells
  become `Cell` values (`grid.ts`): text, number, boolean, `{serial}` (date formats), `{percent}`, `{date}` (ISO date cells, read in UTC),
  `{error}`. At most 64 columns (a value further right is `too_many_columns`) and 11000 rows with values (the precise cap is applied after
  the header). All sheets are listed (`hidden` for hidden and very hidden ones); the one read is `options.sheet` (exact, then without regard
  to case), else the first visible sheet with values. A CSV file is the one sheet `csv`.
- **CSV** (`csv-text.ts`): UTF-8 (BOM or not), UTF-16 with BOM, else Windows-1252; NUL bytes, `<`, `{\rtf`, `%PDF` and `MIME-Version:` at
  the start are `unsupported_type`. RFC 4180 quoting, any line end, an Excel `sep=` line; the separator is the one of `; , tab |` that splits
  the first 30 lines most evenly. A leading `'` before `= + - @ tab CR` (the export's formula guard) is taken off.

## Reading cells (`cells.ts`)

- **Amounts** are counted in fine units (1/10000 of a minor unit) until they are booked. A number cell goes through
  `Number(v.toPrecision(15))` as plain decimal text (19.989999999999998 is 19.99), never the formatted text. Text: `1'234.50`, `1 234,50`,
  `1.234,50`, `1,234.50`, a leading minus, `−`, a trailing minus, parentheses, a currency code or symbol before or after (`CHF`, `Fr.`, `€`,
  `$`, `£`, `¥`), a percent sign. A single `.` or `,` before exactly three digits (`1.234`) reads both ways: the column decides
  (`columnDecimalSeparator`, from values that read one way only), else `mapping.decimalSeparator`, else the row error `invalid_amount`. More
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
- **Layouts** (`layout` in the answer): `hauswart_csv` (the first 16 `CSV_COLUMNS` exactly; every column mapped, book and tags too),
  `splitwise` (`Date, Description, Category, Cost, Currency` or the German five, then one balance-change column per member: `net`),
  `tricount` (`Paid by X` / `Paid for X`, German `Bezahlt von X` / `Bezahlt für X`: `paid_and_share`), `splid` (`Titel, Betrag, Währung,
Von, Datum` and `Erstellt am`; **nothing public documents Splid's sheet, this is unconfirmed**: per-member columns as `X bezahlt`/`X Anteil`,
  names over bare labels in the row above or below, or else two columns per member after the base columns, paid then share, the name on the
  first), `generic` (fields by the German and English aliases of `FIELD_ALIASES`; columns named exactly after a member are that member's
  share; `X bezahlt` counts only when X is a member). Per-person names match a member's display name or user name without regard to case
  (`personMap` first); a person column of a known layout whose name matches nobody belongs to a non-member (`userId: null`).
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
  All three lists in `unmatched` (at most 200 texts each).

## Rows (`rows.ts`)

- Data rows are the rows with values below the header; entirely empty rows are counted (`counts.empty`) and skipped; trailing rows with a
  total word (`Total`, `Total balance`, `Summe`, `Gesamtsaldo`, ...) or with numbers but no date, title or payee are footers (skipped,
  `counts.footer`). More than 10000 data rows is `too_many_rows` (never cut).
- Fields: currency (column, else the amount's own, else the default), book, amount, date, title (cut to 200 with `title_truncated`; empty
  takes the payee with `title_from_payee`, else `missing_value`), payee (200), notes (4000), category, payer, recipient, tags (split at `,`/`;`,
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
  0.1 points per person; a percent-formatted cell holds 0.5 for 50 %. Shares may be written negative for a refund (mixed signs: `invalid_share`).
- **paid_and_share**: the shares as above, the payments the same way (`paid_does_not_add_up`). While the paid columns name a payer, the
  payer column is only a label and is not read (Splid writes "Anna, Ben" there); nobody paid and no payer: `payer_undetermined`.
- **net** (Splitwise): each person's balance change; they must cancel out within a minor unit per person. The payer is the payer column's
  person, else the one person whose balance went up; nobody or several is `payer_undetermined`. Shares: payer's = amount - change, others' =
  -change.
- **A column of somebody who is not a member** must be empty or zero (`non_member_value`).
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

Booked through `recordSettlement` from the one who paid to the one who received, in the row's book, the title as note. A row is a payment
when a `rowOverrides` entry says so; else when the `kind` column says `Zahlung`, `Payment`, `Transfer`, `Überweisung`, `Ausgleich`,
`Rückzahlung`, `Settle up`, ... (any other text there: an entry); else when the category is `Payment`/`Zahlung` (Splitwise); else when the row
moves the whole amount from one person to exactly one other (paid_and_share: one payer, one other bearer; net: one gained and one lost the
whole amount; share: the payer bears nothing and one other all; none: a recipient column names another person) **and** its title is such a
word. A row that moves the whole amount but has no such word is booked as an entry with the warning `looks_like_payment` (never guessed
silently); `rowOverrides` `payment` turns it into one. A payment row that does not name exactly two people is `payment_parties`.
`payments: skip` leaves every payment out (`payments_skipped`).

## Duplicates, idempotency and booking

- **Keys**: every entry gets `idempotencyKey` `imp1.` + 43 base64url characters of SHA-256(file SHA-256, sheet, row, part) (`importKey`;
  parts `e0`, `e1`, ... per payer, `p` for a payment), so the key depends on the file and the row, never the mapping. Keys are per person
  (`recordCost`). Before booking, the caller's entries and payments with the file's keys are read (`findCostsByKeys`): a row whose parts
  exist with the same values (`sameCostRequest`, which also compares the split the request names) is `alreadyImported` and skipped; one that
  was booked with other values (a changed mapping, category or split) is the row error **`imported_differently`**, so a re-run with another
  mapping is refused per row instead of creating near-duplicates; deleting that entry frees the row. A part deleted since is booked again.
  Another person booking the same file has other keys: their rows are caught as duplicates instead.
- **Duplicates**: an existing entry with the same book, date, amount, currency and title (NFC, German lower case, single spaces), or a
  payment with the same book, date, people, amount and currency, makes a row `duplicate`, one existing record per row (two identical rows
  and one existing entry: one duplicate). Entries matched by key do not count. Duplicates are skipped unless `includeDuplicates`.
- **Skipping**, in this order: `override` (`rowOverrides` `skip`), `invalid` (errors), `payments_skipped`, `already_imported`, `duplicate`.
  With `dryRun: false` booking is refused (`invalid_rows`) while a row is invalid, unless `skipInvalid`.
- **Booking** (`book` in `import.ts`): one transaction: new tags (`createCostTag`), then each row in sheet order through `recordCost` /
  `recordSettlement` (nested transactions are savepoints); any failure rolls everything back. Entries keep `source` `manual` (adding an enum
  value would break released apps), get no review flag, and link a waiting finance offer like any `POST /costs` (`linkWaitingOffer`). Other
  currencies are booked as they are (no conversion); `counts.otherCurrency` says how many rows the balances and totals leave out.
- **The answer** (`costImportResultSchema`): `rows` are the data rows of `preview` (`offset`, `limit` default 100, at most 500; footers are listed
  too, empty rows not), `issues` every row with an error, a warning or the duplicate flag (at most 500, `issuesTruncated`); `counts`, `totals`
  (per currency, what is booked), `unmatched` and `newTags` always cover the whole sheet. `booked` (entries, payments, tags created) only
  when booked.
- **Round trip**: the hauswart CSV export imported into a ledger without its entries (same people, books, devices, rooms, defects) and
  exported again is the same file except the `id` column, as long as the entries are `manual` and equal splits were among everybody (the CSV
  names neither the participants nor a custom split's shares) (`import-booking.test.ts`).
- **Not built**: an MCP tool; conversion between currencies; creating books or people from a sheet; reading formulas or evaluating them;
  codepage tables for BIFF5 workbooks (Excel 95; BIFF8 text is Unicode).
