---
paths:
  - "src/lib/server/costs/import/**"
  - "src/lib/testing/fixtures/spreadsheets.ts"
  - "scripts/build-import-parser.ts"
  - "scripts/docker-smoke.sh"
  - "third_party/**"
---

# Reading an uploaded spreadsheet

The parser half of the spreadsheet import (see "Importing cost entries from a spreadsheet", `costs-import.md`, for what the rows become):
how an upload is read, in a process of its own, without SheetJS ever seeing the upload's own markup or container.

- **Dependency**: SheetJS CE 0.20.3, **vendored** as `third_party/xlsx-0.20.3.tgz` (from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`;
  the npm `xlsx` is frozen at 0.18.5 with High advisories: never install it), `"xlsx": "file:third_party/xlsx-0.20.3.tgz"`. Provenance, hashes
  and the update procedure are in `third_party/README.md`. Whether Bun's own check of the lockfile's integrity protects a local tarball depends
  on its cache (Bun 1.4.2 refuses a changed tarball with an empty cache and installs the cached original without reading the file with a
  warm one), so the sha256 is checked by both install stages of the Dockerfile (`sha256sum -c`) and the sha512 (the lockfile's integrity)
  and sha256 by `vendor.test.ts`. `bun audit`, `trivy fs` and Dependabot do not see it (Dependabot ignores `xlsx`): check
  **https://cdn.sheetjs.com/advisories** by hand before every release. `fflate` (>= 0.8.3; older ones have GHSA-px8p-9vwx-vf98) is a
  direct dependency. Only the parser imports either; the server never loads SheetJS.
- **The parser process** (`runner.ts`, `parser.child.ts`): every file is read by a process of its own, started per import
  (`process.execPath --smol --no-env-file`, in the working directory `/`; `./parser.child.ts` in a checkout and in tests,
  `build/server/cost-import.parser.js` in the build, bundled by `scripts/build-import-parser.ts`; the runner looks for
  `../cost-import.parser.js` and `./cost-import.parser.js` next to its chunk). Its environment is `PATH`, `BUN_JSC_forceRAMSize` and its own
  budget (`PARSER_RSS_BYTES`, `PARSER_TIMEOUT_MS`), plus what the shell exports by itself (`PWD=/`; bash and busybox ash also `SHLVL`), and
  nothing else: Bun loads a `.env` and a `bunfig.toml` from the working directory even when
  `env` is given, so wherever the server runs next to a `.env` holding `HAUSWART_SECRET_KEY` the parser had it; `--no-env-file` and `/` keep it
  out (`runner.test.ts` puts a canary in a `.env` and reads the parser's environment). The file goes in on stdin (a length-prefixed JSON
  header `{sheet, bytes}`, then the file; input that ends before `bytes` did, because the server is gone, ends the parser with exit 3 and
  no output), the sheet comes back on stdout as JSON with a table of distinct strings (`grid.ts` `encodeParsed`), at most 24 MiB (the
  largest legitimate workbook answers 9.8 MB; more is `too_large` `memory`), and the answer is checked with a Zod schema
  (`parserAnswerSchema`) before the server uses it: anything else is `unreadable`, logged as garbled. That check runs on the server's main
  thread: the largest workbook's answer (320'000 cells, 10 MB) takes 100-120 ms to decode, `JSON.parse`, check and turn into rows (the schema
  70-85 ms of it); an answer at the caps, 6000 rows of 64 distinct texts (a 3.3 MB CSV, a 7.4 MB answer), 270-290 ms (the schema 190-205 ms;
  the fourth review measured about 165 ms at the caps). **Three bounds, the hard ones needing nothing of the server**:
  1. **The kernel's**: a shell sets them and `exec`s Bun (`parserCommand`): CPU time (SIGXCPU at 10 s, SIGKILL at 12 s), data segment 3 GiB,
     core dumps off (`ulimit -c 0`: Docker's default core size is unlimited and an abort at the data limit would write the upload to disk).
     Each is what is wanted or the hard limit the server inherited, whichever is lower, so a server started under tighter limits still
     imports; only a shell that cannot set even those exits 97, and the runner answers `busy` and logs `costs.import_parser_limits_failed`:
     never a parse without them. The data limit is the last resort, not the budget: below about 2.5 GiB JavaScriptCore (Bun 1.4.2) collects
     without pause (the largest legitimate workbook took 14 s instead of 1.45 s at 768 MiB to 2 GiB, and an inherited hard limit that low
     makes imports time out), and `ulimit -v` cannot be used at all (Bun reserves far more address space than it touches). Checked with
     dash, bash and busybox ash 1.30 (the image runs busybox ash; the Docker workflow's smoke step imports through it).
  2. **The parser's own watchdog**: a worker thread (`startWatchdog`) reads `VmRSS + VmSwap` from `/proc/self/status` (where that does not
     exist, macOS, `process.memoryUsage().rss`) every 20 ms and kills its own process at **512 MiB** (`SIGKILL`) or after **5 s** (`SIGXCPU`):
     it needs neither the parser's main thread, busy inside SheetJS, nor the server's event loop, which a booking may hold for one or two
     seconds. `runner.test.ts` pins it with the server's watch switched off (`serverWatch: false`: the parser ends itself at its memory
     and its time, `killedBy` null) and by starting the parser alone without input (it ends itself by `SIGXCPU`).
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
     1.66-1.69 s and 420-422 MiB of the 512; the hostile files of the four reviews (`hostile.test.ts`, two runs each) are refused in 65-300 ms
     at 38-110 MiB (most in 65-100 ms below 65 MiB; three million empty shared strings 290-300 ms at 97-109 MiB) or read in 80-990 ms at
     52-170 MiB (4.2 million empty cells 850-890 ms at 115-130 MiB; formula strings of ampersands, the heaviest, 950-990 ms at 128-170 MiB,
     the peak depending on when the collector runs); a compound file built to make `XLSX.CFB.read` walk
     as much as `checkCfb` allows peaks at 440 MiB (see "xls"). The third review measured every hostile input it tried ending within about 5 s
     and 575 MiB at worst, also with the server blocked or killed: that is the bound, the figures above are what the checks in front of
     SheetJS make of today's files. **Residual risks**: one member can keep the single parse slot busy within the rate limit (20 files a
     minute, each up to 5 s), so others get `busy` meanwhile, and five members (one parse running, four waiting, one each) make every other
     person's import `busy`; one member booking at the caps 20 times a minute keeps the server's main thread busy 30-60 % of the time (a
     booking holds it 1-2 s, see "Duplicates, idempotency and booking" in `costs-import.md`); and imports grow the ledger fast (up to the
     entry cap, 15'000, per booking), which the import itself no longer scales with but other endpoints (lists, summaries, balances, the CSV)
     may.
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
  size and CRC, each at most 16 MiB (workbook, relationships, styles 4 MiB) and all together 20 MiB as declared (`unzipped`); **what is
  written** from them is counted too (`WrittenBudget`, 24 Mi characters across all parts, `unzipped` beyond: the largest legitimate workbook
  writes 21 million), and text is cut to what a cell can keep (`clip`: 8000 characters, 28'000 where `_xHHHH_` codes may shorten it).
  **The reader** (`xml.ts` `XmlReader`) is strict and linear: every token starts where the last ended and every search starts there (16 MiB of
  `<`, `<c`, `<!--` or unclosed attributes take about 0.2 s, a well-formed part of that size as long; the old scanner took 5 s for 64 KB of
  `<`); it skips comments and processing instructions, reads CDATA as text, resolves the five entities and numeric references and the
  namespace prefixes, and refuses (`unreadable`) a DOCTYPE, a `<` inside an attribute value, a close tag that does not match its open tag
  exactly (prefix included), an unclosed element, a name over 256 characters, more than 64 attributes, nesting deeper than 256. **Only
  elements of the spreadsheet namespaces are read** (transitional and strict; the relationships' own namespace for relationships, `r:id`
  in the document relationships namespace): an element in another namespace (`mc:AlternateContent`, an extension, a foreign `c`) is not a
  cell, and a part in no namespace at all is no worksheet. **What is written** (`ooxml.ts`): content types and package relationships; a
  workbook whose sheets are named `s1`, `s2`, ... (the real names, their hidden state and the 1904 flag are kept by us and handed to
  `readWorkbook`; an empty name, or two names equal without regard to case or as SheetJS would read `_x0041_`, are `unreadable`); every
  worksheet as a fixed `<worksheet><sheetData>` with only `<row r>` and `<c r s t>` and the value we escaped (text: `&`, `<`, `>`; quotes only in
  attribute values, escaping them made a part of quotes six times larger); `r` computed the way SheetJS does (a cell without one follows
  the one before, a row without one the row before); `unreadable`: a row number past 1,048,576 (also one reached by counting), a cell
  reference that is malformed or past column XFD (also by counting), **rows or cells out of order**: row numbers must rise and so must cell
  positions (row, then column) through the sheet, as Excel, LibreOffice, SheetJS and the other libraries we know write them (Excel reports
  cells out of order as damaged content and repairs the sheet, which is why writers sort them). That refuses **two cells in one place** (Excel shows one; which a reader keeps is not for us to guess)
  without remembering any position: the set of positions it used to keep held 4.2 million empty `<c/>` of a 20 KB file, 420-440 MiB; `s`
  only when it names a cell format; shared, inline and formula strings, booleans, errors; **numbers in their canonical
  form** (an `xsd:double` without INF and NaN, written as JavaScript prints it: `12abc`, which SheetJS's `parseFloat` read as 12, is an error
  cell); a shared string index only as plain digits naming a string (else an error cell, not SheetJS's TypeError); an ISO date cell,
  `t="d"`, becomes the calendar date as written, so `+02:00` never moves it to another day; cells right of the first 64 columns are reduced
  to the first one per row that holds a value, placed in column 65, so the row is still refused while no row is thousands of cells wide;
  **hidden rows** (`hidden="1"`, by hand or by a filter) that hold a cell are listed per sheet and come back as `GridRow.hidden`, read with the warning
  `hidden_row` (a legacy workbook does not say: SheetJS reads row flags only with `cellStyles`, which is off). Everything else in a worksheet
  (hyperlinks, merges, validations, filters; a second `sheetData` is refused) is never even read. The shared strings as plain texts (a first
  child `t` is the text, else the `t` of every run outside phonetic runs, as SheetJS reads them; at most 100'000 elements, `strings`: a
  `</si>` without its `<si>` is malformed, not a string); the styles as number formats (at most 1000, codes up to 1000 characters) and cell
  formats with their `numFmtId` (at most 65'536), `styles`; at most 50 worksheets (`sheets`) and 450'000 cells written (`cells`). Stored
  without compression. An archive without `xl/workbook.xml` (xlsb, ods, Numbers, any other zip) is not a supported type.
  **`ooxml.test.ts`** generates 400 workbooks with everything a writer may vary (prefixes, quotes, white space, entities in every form,
  CDATA, rich text with phonetic runs, rows and cells without positions, styles, wide rows) and checks that the rebuilt file reads exactly
  like SheetJS reading the original (it showed one difference, fixed by the rebuild: SheetJS turns a numeric reference to a character above
  0x7F inside a formula string's value into U+FFFD).
- **xls** (`cfb.ts` `checkCfb`, `xls.ts` `rebuildXls`): read the way an xlsx is, **SheetJS's workbook reader never sees the upload's
  container**. SheetJS 0.20.3 trusts the compound file: it builds a buffer for the chain from every sector not yet seen (quadratic without
  any loop), follows the chain of a large stream that starts mid-chain without a loop check (10 KB, 2.8 GB in 4 s), recurses along the
  DIFAT chain as often as the header says, and builds the entries' paths (`build_full_paths`) by following parent links without a cycle
  check, treating every link of 0 as entry 0 (3.5 KB, 543 MB in 0.84 s), with paths quadratic in a deep chain. `checkCfb` runs the same sector
  walks first with a budget of 4 x sectors + 64 steps and a visited set; reads every directory entry the way SheetJS does (the name from
  `ceil(length / 2)` UTF-16 units with every NUL removed, kept for the path even where SheetJS empties the entry) and refuses a **name length
  past the 64 bytes of the name field** (SheetJS reads as many bytes as the length says, one character at a time, for every entry, used or
  not: 40'599 entries claiming 65'535 bytes ran past 25 s) and **entries whose contents together read more than the file holds** (SheetJS
  copies every entry's content while it reads the directory, a stream in the sectors its size but at most its chain, one in the mini stream
  `ceil(size / 64)` mini sectors; 40'000 entries reading the same 4 KB of the mini stream took 450 MiB, the same 8 KB chain 3.4 GB; a
  legitimate file's streams do not overlap); then `checkLinks`
  requires one root entry, the first, **without siblings**, runs **SheetJS's `build_full_paths` step for step** (`fullPaths`, with its
  quirks) within `8 x entries + 64` steps and `256 x entries + 4096` characters of paths, and checks the tree besides (`checkTree`).
  `cfb.test.ts` checks every directory of three entries and 300'000 trees of four to nine entries with links changed at random against a
  copy of SheetJS's code (everything accepted finishes there with the same paths), and 3000 directories with odd name lengths, slashes,
  NULs and emptied entries against `XLSX.CFB.read` (the same full paths; every one with a name length past 64 refused). **What these checks
  add**: `XLSX.CFB.read`'s work is linear in the file (every walk within the budget, 32 characters a name, contents at most the file's
  size, paths within theirs), not that it is cheap: SheetJS holds every chain it walks as an array of numbers, 8 bytes and more for each byte
  of the file, so a plain 5 MiB compound file costs the parser 234 MiB and one whose chains run into one another as far as the walk budget
  allows 440 MiB of the 512 (0.45 s, then `unreadable`). What bounds its memory is the parser's own limits, as for everything SheetJS
  does; the checks keep it linear. Then **SheetJS's own `CFB.find`** picks the stream its xls reader would read (`/Workbook`, else `/Book`): that one stream, if it is a
  stream with content (else `unreadable`; none is `unsupported_type`), goes alone into a new compound file (`CFB.utils.cfb_new`, `cfb_add`,
  `CFB.write`) for `XLSX.read`. So no other stream, no property set (`SummaryInformation` with a property count of 0xFFFFFFFF made SheetJS
  allocate fastest of all), no `CompObj` and no name that leads SheetJS to another reader (`PerfectOffice_MAIN`, `NativeContent_MAIN`, `MN0`:
  Quattro Pro, Works) reaches it, and which stream is read is SheetJS's lookup, not a second reading of the names (two files of the third
  review reached the Quattro Pro reader through odd name lengths and slash names). `EncryptionInfo`/`EncryptedPackage` (a password protected
  xlsx) and `/encryption` are `encrypted`; SheetJS's own "password-protected" errors (a BIFF FILEPASS record) also become `encrypted`. BIFF
  hyperlinks only touch cells that exist and merges stay ranges, so the worksheet records need no rewriting. What SheetJS's xls reader
  allocates from that stream (at most 5 MiB) is bounded by the parser's limits alone, not by any check of ours (an xls of 1.15 million
  unknown records: 0.33 s, 277 MiB).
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
