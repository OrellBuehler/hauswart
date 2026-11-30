---
paths:
  - "src/lib/server/costs/import/**"
  - "src/lib/api/schemas/cost-import*.ts"
  - "src/routes/api/v1/costs/import/**"
  - "src/routes/api/v1/costs/import.test.ts"
  - "src/lib/testing/fixtures/spreadsheets.ts"
  - "scripts/build-import-parser.ts"
  - "vendor/**"
---

# Importing cost entries from a spreadsheet

`POST /api/v1/costs/import` (`costsImport`, multipart: `file` plus the JSON text `options`, `costImportOptionsSchema`; scope `costs:write`,
any member, session or token; `costs/import/`). For moving off Splid (its only export is a legacy `.xls`), Splitwise and Tricount CSVs,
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
  `costs.import_parse_failed` (the name of an unexpected error, which the parser answers instead of printing),
  `costs.import_parser_missing|_failed|_garbled|_input_lost|_crashed|_limits_failed` and `costs.import_oom_score_unavailable`.

## The file and the fence around SheetJS

- **Dependency**: SheetJS CE 0.20.3, **vendored** as `vendor/xlsx-0.20.3.tgz` (from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`;
  the npm `xlsx` is frozen at 0.18.5 with High advisories: never install it), `"xlsx": "file:vendor/xlsx-0.20.3.tgz"`. Provenance, hashes
  and the update procedure are in `vendor/README.md`. Whether Bun's own check of the lockfile's integrity protects a local tarball depends
  on its cache (Bun 1.4.2 refuses a changed tarball with an empty cache and installs the cached original without reading the file with a
  warm one), so the sha256 is checked by both install stages of the Dockerfile (`sha256sum -c`) and the sha512 (the lockfile's integrity)
  and sha256 by `vendor.test.ts`. `bun audit`, `trivy fs` and Dependabot do not see it (Dependabot ignores `xlsx`): check
  **https://cdn.sheetjs.com/advisories** by hand before every release. `fflate` (>= 0.8.3; older ones have GHSA-px8p-9vwx-vf98) is a
  direct dependency. Only the parser imports either; the server never loads SheetJS.
- **The parser process** (`runner.ts`, `parser.child.ts`): every file is read by a process of its own, started per import
  (`process.execPath --smol`; `./parser.child.ts` in a checkout and in tests, `build/server/cost-import.parser.js` in the build, bundled by
  `scripts/build-import-parser.ts`; the runner looks for `../cost-import.parser.js` and `./cost-import.parser.js` next to its chunk). The
  file goes in on stdin (a length-prefixed JSON header `{sheet, bytes}`, then the file; input that ends before `bytes` did, because the
  server is gone, ends the parser with exit 3 and no output), the sheet comes back on stdout as JSON with a table of distinct strings
  (`grid.ts` `encodeParsed`), at most 64 MiB. Its environment is `PATH`, `BUN_JSC_forceRAMSize` and its own budget. **Three bounds, none
  needing the server's event loop for the hard one**:
  1. **The kernel's**: `/bin/sh -c 'ulimit -S -t 10 && ulimit -H -t 12 && ulimit -d 3145728 || exit 97; exec "$0" "$@"'` (CPU time: SIGXCPU
     at 10 s, SIGKILL at 12 s; data segment 3 GiB). They hold when the server is blocked or gone. A shell that cannot set them (exit 97)
     makes the runner answer `busy` and log `costs.import_parser_limits_failed`: never a parse without them. The data limit is the last
     resort, not the budget: below about 2.5 GiB JavaScriptCore (Bun 1.4.2) collects without pause (the largest legitimate workbook took
     14 s instead of 1.45 s at 768 MiB to 2 GiB), and `ulimit -v` cannot be used at all (Bun reserves far more address space than it
     touches). Checked with dash, bash and busybox ash 1.30 (Alpine's image runs busybox ash; the smoke script's dry runs would be `busy`
     without the limits).
  2. **The parser's own watchdog**: a worker thread (`startWatchdog`) reads `process.memoryUsage().rss` every 20 ms and kills its own process
     at **512 MiB** (`SIGKILL`) or after **5 s** (`SIGXCPU`): it needs neither the parser's main thread, busy inside SheetJS, nor the
     server's event loop, which a booking of another person may hold for a second or two (`runner.test.ts` blocks the server for 1.5 s:
     the parser is gone before the block ends). It works on macOS too (untested there).
  3. **The server's watchdog and timer**: `/proc/<pid>/status` `VmRSS + VmSwap` every 25 ms (`too_large`, `details.limit` `memory`) and a 5 s
     timer (`timeout`), both `SIGKILL`; where `/proc` does not exist only the timer.
     How the parser ended decides the answer: killed by the server for memory or time as such; `SIGXCPU` `timeout`; `SIGKILL` from anyone
     else (the parser itself, the kernel's OOM killer, whose `oom_score_adj` is set to 1000 for it) `too_large` `memory`; `SIGABRT`, `SIGSEGV`,
     `SIGBUS`, `SIGTRAP`, `SIGILL` (an allocation the data limit refused in native code) `too_large` `memory`, logged
     `costs.import_parser_crashed`; JavaScriptCore's `RangeError: Out of memory` is answered by the parser as `too_large` `memory`; exit 97
     `busy`; exit 3 and any other exit `unreadable`, logged. Nothing a file makes SheetJS allocate outlives the parse. One parse at a time, at
     most 4 waiting, one per person (`owner`), `busy` beyond; a missing parser script is `busy` too and logged. Starting the parser costs
     50-80 ms with the bundle (130-170 ms with the TypeScript entry in development), so CSV goes through it too. **Measured** (this machine,
     Bun 1.4.2, peak from `/usr/bin/time`): the largest workbook the caps allow (5000 x 64, 18 MiB of XML, 95k long distinct shared strings)
     1.48 s and 424-432 MiB of the 512 (with the server blocked for 1.5 s meanwhile: the same peak; before `Bun.gc` between the rebuild and
     SheetJS it was 460-494 MiB); every hostile file of both reviews is refused in 65-300 ms at 56-89 MiB, the server blocked or not.
- **What is read** is decided by the bytes, never the name (`container.ts` `sniff`): `50 4B 03 04` an xlsx archive, `D0 CF 11 E0 A1 B1 1A E1`
  a legacy workbook (compound file), anything else text read as CSV by our own reader. At most 5 MiB (`COST_IMPORT_MAX_FILE_BYTES`; the
  request body may be 5 MiB + 576 KiB for the options). SheetJS never sees text, so its HTML, XML, RTF, SYLK and CSV guessers never run.
- **xlsx** (`container.ts` `prepareZip`, `ooxml.ts`, `xml.ts`): SheetJS decides how to read a zip by what it finds in it (`META-INF/manifest.xml`
  or `objectdata.xml` route to its OpenDocument reader, which expands repeated rows and columns cell by cell: 3 GB from a 1 KB file),
  looks parts up without regard to case or slash direction, reads XML with regular expressions (a `sheetData` ends at the first
  `</x:sheetData>` whatever its prefix, a tag pattern cannot cross a `<`, markup inside a comment counts) and expands some worksheet
  ranges cell by cell (a hyperlink over `A1:XFD1048576`: 500 MB-1.3 GB). So **nothing of the upload's markup reaches it: every part
  SheetJS reads is written by us** from what our own reader read. The central directory is checked before a byte is unpacked (at most 500
  entries, no ZIP64, no encrypted entries (`encrypted`), no backslash in a name, no two names that differ only in case, methods 0 and 8
  only for the parts that are read); only `xl/workbook.xml`, its relationships, the worksheets they name (inside `xl/worksheets/`, each in
  a part of its own), the shared strings and the styles are unpacked, each into a buffer of exactly its declared size and checked against
  size and CRC, each at most 16 MiB (workbook, relationships, styles 4 MiB) and all together 20 MiB as declared (`unzipped`).
  **The reader** (`xml.ts` `XmlReader`) is strict and linear: every token starts where the last ended and every search starts there (16 MiB of
  `<`, `<c`, `<!--` or unclosed attributes take under 0.5 s; the old scanner took 5 s for 64 KB of `<`); it skips comments and processing
  instructions, reads CDATA as text, resolves the five entities and numeric references, and refuses (`unreadable`) a DOCTYPE, a `<` inside
  an attribute value, a close tag that does not match its open tag exactly (prefix included), an unclosed element, a name over 256
  characters, more than 64 attributes, nesting deeper than 256. **What is written** (`ooxml.ts`): content types and package relationships;
  a workbook whose sheets are named `s1`, `s2`, ... (the real names, their hidden state and the 1904 flag are kept by us and handed to
  `readWorkbook`; an empty name, or two names equal without regard to case or as SheetJS would read `_x0041_`, are `unreadable`); every
  worksheet as a fixed `<worksheet><sheetData>` with only `<row r>` and `<c r s t>` and the value we escaped (`r` computed the way SheetJS
  does: a cell without one follows the one before, a row without one the row before; a row number beyond 1,048,576 or a malformed
  reference is `unreadable`; `s` only when it names a cell format; shared, inline and formula strings, booleans, errors, numbers; an ISO
  date cell, `t="d"`, becomes the calendar date as written, so `+02:00` never moves it to another day; a shared string index that does not
  exist becomes an error cell instead of SheetJS's TypeError; cells right of the first 64 columns are reduced to the first one per row that
  holds a value, placed in column 65, so the row is still refused while no row is thousands of cells wide); everything else in a
  worksheet (hyperlinks, merges, validations, filters, a second `sheetData` is refused) is never even read; the shared strings as plain
  texts (a first child `t` is the text, else the `t` of every run outside phonetic runs, as SheetJS reads them; at most 100'000 elements,
  `strings`: a `</si>` without its `<si>` is malformed, not a string); the styles as number formats (at most 1000, codes up to 1000
  characters) and cell formats with their `numFmtId` (at most 65'536), `styles`; at most 50 worksheets (`sheets`) and 450'000 cells
  written (`cells`). Stored without compression. An archive without `xl/workbook.xml` (xlsb, ods, Numbers, any other zip) is not a supported
  type. **`ooxml.test.ts`** generates 400 workbooks with everything a writer may vary (prefixes, quotes, white space, entities in every
  form, CDATA, rich text with phonetic runs, rows and cells without positions, styles, wide rows) and checks that the rebuilt file reads
  exactly like SheetJS reading the original (it showed one difference, fixed by the rebuild: SheetJS turns a numeric reference to a
  character above 0x7F inside a formula string's value into U+FFFD).
- **xls** (`cfb.ts` `checkCfb`): SheetJS 0.20.3 trusts the compound file. It builds a buffer for the chain from every sector not yet seen
  (quadratic without any loop), follows the chain of a large stream that starts mid-chain without a loop check (10 KB, 2.8 GB in 4 s),
  recurses along the DIFAT chain as often as the header says, and builds the entries' paths (`build_full_paths`) by following parent
  links without a cycle check, treating every link of 0 as entry 0 (3.5 KB, 543 MB in 0.84 s), and with paths quadratic in a deep chain.
  `checkCfb` runs the same sector walks first with a budget of 4 x sectors + 64 steps and a visited set; reads every directory entry the
  way SheetJS does (the name from the first `min(length, 128)` bytes with every NUL removed; size and start both negative make an unknown
  entry); then `checkLinks` requires one root entry, the first, **without siblings** (left and right `-1`), runs **SheetJS's
  `build_full_paths` step for step** (`fullPaths`, with SheetJS's quirks: it reads the last entry's links in its second loop) within a
  budget of `8 x entries + 64` steps and `256 x entries + 4096` characters of paths, and checks the tree besides (`checkTree`, a second
  layer). `cfb.test.ts` checks every directory of three entries (3 x 4^9) and 300'000 trees of four to nine entries with links changed
  at random against a copy of SheetJS's code: everything accepted finishes there with the same paths. **The stream SheetJS reads** must be
  safe to read: `Workbook`, else `Book`, by name without regard to case, must be the only entry of that name, a stream (not a storage)
  directly under the root and not empty, else `unreadable` (a storage named `Workbook` made SheetJS look for a Quattro Pro stream); an
  entry named `PerfectOffice_MAIN`, `NativeContent_MAIN` or `MN0` (Quattro Pro, Works) anywhere is `unsupported_type`; a compound file
  without either stream is `unsupported_type`; `EncryptionInfo`/`EncryptedPackage` (a password protected xlsx) are `encrypted`; SheetJS's
  own "password-protected" errors (a BIFF FILEPASS record) also become `encrypted`. BIFF hyperlinks only touch cells that exist and merges
  stay ranges, so the worksheet records need no rewriting; what SheetJS allocates for an xls is bounded by its 5 MiB and the parser's
  bounds (an xls of 1.15 million unknown records: 0.33 s, 277 MiB).
- **SheetJS options** (`workbook.ts`): `dense`, `nodim` (a declared `A1:XFD1048576` costs nothing), `cellFormula: false` (formulas are never
  evaluated or even read, shared and array formula ranges included; the cached value is read), `cellNF: true` (only to tell date and
  percent formats), `cellDates: false` (dates stay serials; SheetJS would convert through the server's zone and ignore the 1904 flag), no
  styles, stubs, VBA, files or `sheet_to_json`. **No `sheetRows`**: SheetJS's xlsx reader drops rows beyond it without saying so, which
  would cut a sheet silently; the caps above bound the work instead. Cells become `Cell` values (`grid.ts`): text (cut to 4000 characters,
  the longest any field takes), number, boolean, `{serial}` (date formats), `{percent}`, `{error}` (SheetJS never answers a date cell: an xlsx
  `t="d"` is written as its calendar date by the rebuild, a legacy workbook has none).
  At most 64 columns (a value further right is `too_many_columns`) and 6000 rows with values (the precise cap is applied after the header).
  All sheets are listed (`hidden` for hidden and very hidden ones); the one read is `options.sheet` (exact, then without regard to case),
  else the first visible sheet with values. A CSV file is the one sheet `csv`.
- **CSV** (`csv-text.ts`, in the parser process too): UTF-8 (BOM or not), UTF-16 with a BOM, else Windows-1252; NUL bytes, `<`, `{\rtf`, `%PDF`
  and `MIME-Version:` at the start are `unsupported_type`. RFC 4180 quoting (a quote opens a quoted field only before any other text of it,
  a flag, not a trim of the field so far), any line end, an Excel `sep=` line; the separator is the one of `; , tab |` that splits the first
  30 lines most evenly. A leading `'` before `= + - @ tab CR` (the export's formula guard) is taken off.
- **No pattern ever runs over long text** (the preview runs on the server's main thread): `normalizeHeader` (headers, categories, names,
  words) is a loop and answers "" (matches nothing) for text over 256 characters, amounts and dates refuse text over 64 before any
  pattern, `columnKind` reads amounts through `readAmountText`, parentheses are dropped by a loop. 5000 x 64 cells of 8000 characters of
  `:`, spaces, `(`, `1.`, `15/` ... preview in about 1 s (`hostile-text.test.ts`).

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
- **Layouts** (`layout` in the answer): `hauswart_csv` (the first 16 `CSV_COLUMNS` exactly; every column mapped, book and tags too),
  `splitwise` (`Date, Description, Category, Cost, Currency` or the German five, then one balance-change column per member: `net`),
  `tricount` (`Paid by X` / `Paid for X`, German `Bezahlt von X` / `Bezahlt für X`: `paid_and_share`), `splid` (`Titel, Betrag, Währung,
Von, Datum` and `Erstellt am`; **nothing public documents Splid's sheet, this is unconfirmed**: per-member columns as `X bezahlt`/`X Anteil`,
  names over bare labels in the row above or below, or else two columns per member after the base columns, paid then share, the name on the
  first), `generic` (fields by the German and English aliases of `FIELD_ALIASES`; columns named exactly after a member are that member's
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
  footers (skipped, `counts.footer`, and listed in `issues` so the person sees what was left out) when they hold a total word (`Total`,
  `Total balance`, `Summe`, `Gesamtsaldo`, ...) and no date or no amount (a real last row `2026-05-03;Total;55.00` stays a row;
  Splitwise's `Total balance` line has a date but no cost), or numbers but no date, title or payee (in a workbook; a CSV's values are
  text). More than 5000 data rows is `too_many_rows` (never cut).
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
- **Skipping**, in this order: `override` (`rowOverrides` `skip`; such a row is not looked up), `already_imported`, `invalid` (errors),
  `payments_skipped`, `duplicate`. With `dryRun: false` booking is refused (`invalid_rows`) while a row is invalid, unless `skipInvalid`.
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
  rows of one payer split among all 0.55 / 1.44 / 0.88 s, 5000 entries with shares of all 0.84 / 1.56 / 1.0 s. Entries keep `source` `manual` (adding an
  enum value would break released apps), get no review flag, and link a waiting finance offer like any `POST /costs`. Other currencies
  are booked as they are (no conversion); `counts.otherCurrency` says how many rows the balances and totals leave out.
- **The answer** (`costImportResultSchema`): `rows` are the data rows of `preview` (`offset`, `limit` default 100, at most 500; footers are listed
  too, empty rows not), `issues` every row with an error, a warning or the duplicate flag, then the footers (at most 500,
  `issuesTruncated`); `counts`, `totals` (per currency, what is booked), `unmatched`, `mapped` and `newTags` always cover the whole sheet.
  `booked` (entries, payments, tags created, and `years`: the years of what was booked, each once, ascending, so a client can open the
  list on them) only when booked. A payment left out with `payments: skip` is never flagged `duplicate`. `counts.skippedBy` has every
  reason a data row can be skipped for (`override`, `invalid`, `already_imported`, `payments_skipped`, `duplicate`), each present, adding
  up to `skipped`. `skippedBy` and `booked.years` are optional in the schema only so the web's fixtures written before them still compile;
  the server always sends them. **The counts have one base**, the data rows (`rows`: below the header, with a value, not a total line):
  `rows = entryRows + payments + skipped` (`entryRows` books entries, one or one per payer; `payments` records one payment each; `skipped`
  every other reason) and `rows = valid + invalid` (`invalid`: `skipReason` `invalid` only); `empty` and `footer` are counted apart and
  `preview.total = rows + footer`. `entries` counts entries, not rows. `expectCountsAddUp` in `import-booking.test.ts` checks every identity
  against the listed rows.
- **Round trip**: the hauswart CSV export imported into a ledger without its entries (same people, books, devices, rooms, defects) and
  exported again is the same file except the `id` column, as long as the entries are `manual` and equal splits were among everybody (the CSV
  names neither the participants nor a custom split's shares) (`import-booking.test.ts`).
- **Not built**: an MCP tool; conversion between currencies; creating books or people from a sheet; reading formulas or evaluating them;
  codepage tables for BIFF5 workbooks (Excel 95; BIFF8 text is Unicode).
