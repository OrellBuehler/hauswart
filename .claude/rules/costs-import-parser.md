---
paths:
  - "internal/sheet/**"
  - "internal/process/**"
  - "src/lib/testing/fixtures/spreadsheets.ts"
  - "scripts/docker-smoke.sh"
---

# Reading an uploaded spreadsheet

The parser half of the spreadsheet import (see "Importing cost entries from a spreadsheet", `costs-import.md`, for what the rows become):
how an upload is read, in a process of its own, by our own readers (`internal/sheet`). No spreadsheet library is used.

- **The parser process** (`internal/sheet/process.go`, `internal/process`): every file is read by a process of its own, the binary started
  again for each import (`__job costs.import_parser`; `process.Main()` runs first in `main` and in the `TestMain` of tests that parse). It
  starts in `/` with an empty environment, and nothing it prints is read. The file goes in on stdin (a JSON line with the sheet asked for,
  then the bytes); the sheet comes back on stdout as JSON with a table of distinct strings, at most 24 MiB (more is `too_large` `memory`).
  An answer that does not decode is `unreadable`, logged as garbled. **Three bounds, the hard ones needing nothing of the server**:
  1. **The kernel's**: the process sets them before it reads anything: CPU time (10 s), data segment (3 GiB), no core dumps (an abort would
     write the upload to disk). Each is what is wanted or the hard limit the server inherited, whichever is lower. If one cannot be set it
     ends with exit 97, the answer is `busy` and `costs.import_parser.limits_failed` is logged: never a parse without them.
  2. **The process's own watch**: it reads `VmRSS + VmSwap` from `/proc/self/status` every 25 ms and kills itself at **512 MiB**, and it
     ends after **5 s**; it also runs on one thread with a soft memory limit of 256 MiB. Where `/proc` does not exist only the time applies.
  3. **The server's watch and timer**: the same memory figure from `/proc/<pid>/status` every 25 ms (`too_large`, `details.limit` `memory`)
     and a 5 s timer (`timeout`), both a kill. The process is also the first one the kernel's OOM killer takes (`oom_score_adj` 1000).

  How the process ended decides the answer: killed by the server for memory or time as such. `SIGXCPU`, its own time exit and a `SIGKILL`
  after 90 % of the CPU limit are `timeout`; any other `SIGKILL` (its own memory watch, the OOM killer) is `too_large` `memory`, and so are
  `SIGABRT`, `SIGSEGV`, `SIGBUS`, `SIGTRAP`, `SIGILL` and the Go runtime's exit without memory (logged
  `costs.import_parser.child_crashed`); exit 97 is `busy`; any other exit is `unreadable`, logged. One parse at a time, at most 4 waiting,
  one per person, `busy` beyond; a process that cannot be started is `busy` too and logged. **Residual risks**: one member can keep the
  single parse slot busy within the rate limit (20 files a minute, each up to 5 s), so others get `busy` meanwhile, and five members (one
  parse running, four waiting, one each) make every other person's import `busy`; and imports grow the ledger fast (up to the entry cap,
  15'000, per booking), which other endpoints (lists, summaries, balances, the CSV) read in full.

- **What is read** is decided by the bytes, never the name (`Read` in `sheet.go`): `50 4B 03 04` an xlsx archive, `D0 CF 11 E0 A1 B1 1A E1`
  a legacy workbook (compound file), anything else text read as CSV. At most 5 MiB (`COST_IMPORT_MAX_FILE_BYTES`; the request body may be
  5 MiB + 576 KiB for the options).
- **xlsx** (`zip.go`, `xlsx.go`, `xml.go`): the central directory is checked before a byte is unpacked (at most 500 entries, no ZIP64, no
  encrypted entries (`encrypted`), no backslash in a name, no two names that differ only in case, methods 0 and 8 only for the parts that
  are read). Only `xl/workbook.xml`, its relationships, the worksheets they name (inside `xl/worksheets/`, each in a part of its own), the
  shared strings and the styles are unpacked, each into exactly its declared size and checked against size and CRC, each at most 16 MiB
  (workbook, relationships, styles 4 MiB) and all together 20 MiB as declared (`unzipped`). What is kept of them is counted too, at its
  length written out as XML (24 Mi characters across all parts, `unzipped` beyond).
  **The XML reader** is strict and linear: every token starts where the last ended and every search starts there; it skips comments and
  processing instructions, reads CDATA as text, resolves the five entities and numeric references and the namespace prefixes, and refuses
  (`unreadable`) a DOCTYPE, a `<` inside an attribute value, a close tag that does not match its open tag exactly (prefix included), an
  unclosed element, a name over 256 characters, more than 64 attributes, nesting deeper than 256. **Only elements of the spreadsheet
  namespaces are read** (transitional and strict; the relationships' own namespace for relationships, `r:id` in the document relationships
  namespace): an element in another namespace (`mc:AlternateContent`, an extension, a foreign `c`) is not a cell, and a part in no
  namespace at all is no worksheet.
  **Refused** as `unreadable`: an empty sheet name, or two names equal without regard to case or once their `_x0041_` codes are read; a row
  number past 1,048,576 (also one reached by counting); a cell reference that is malformed or past column XFD (also by counting); a second
  `sheetData`; **rows or cells out of order**: row numbers must rise and so must cell positions (row, then column) through the sheet, as
  the common spreadsheet programs write them, which also refuses two cells in one place without remembering any position. A cell without
  a reference follows the one before, a row without a number the row before.
  **Cells**: shared, inline and formula strings, booleans, errors; numbers only as an `xsd:double` without INF and NaN (`12abc` is an error
  cell); a shared string index only as plain digits naming a string (else an error cell); an ISO date cell, `t="d"`, becomes the calendar
  date as written, so `+02:00` never moves it to another day. Formulas are never evaluated or read; the cached value is. Of the columns
  past the first 64 only the first value of a row is kept, so the row is still refused while no row is thousands of cells wide.
  **Hidden rows** (`hidden="1"`, by hand or by a filter) that hold a cell come back as hidden, read with the warning `hidden_row` (a legacy
  workbook does not say). Everything else in a worksheet (hyperlinks, merges, validations, filters) is never read. The shared strings are
  plain texts (a first child `t` is the text, else the `t` of every run outside phonetic runs; at most 100'000, `strings`); the styles are
  number formats (at most 1000, codes up to 1000 characters) and cell formats with their `numFmtId` (at most 65'536), `styles`; at most 50
  worksheets (`sheets`) and 450'000 cells (`cells`). An archive without `xl/workbook.xml` (xlsb, ods, Numbers, any other zip) is not a
  supported type.
- **xls** (`cfb.go`, `xls.go`): the compound file is hostile too. Its sector chains are walked with a budget of 4 x sectors + 64 steps and a
  visited set; a directory name longer than the 64 bytes of its field, and entries whose contents together are more than the file holds,
  are refused; the directory must have one root entry, the first, without siblings, be a tree, and its paths must be built within
  `8 x entries + 64` steps and `256 x entries + 4096` characters. Then one stream is read: `/Workbook`, else `/Book`, which must be a
  stream with content (else `unreadable`; none is `unsupported_type`). No other stream or property set is read.
  `EncryptionInfo`/`EncryptedPackage` (a password protected xlsx), `/encryption` and a BIFF FILEPASS record are `encrypted`. Of the BIFF
  records only those that give a cell its value, a sheet its name or a number its format are read. BIFF 2 to 4 are not read
  (`unreadable`).
- **Cells and sheets** (`grid.go`): text (cut to 4000 characters, the longest any field takes), number, boolean, serial (a date format),
  percent, error. Whether a number is a date or a percentage follows from its number format (`format.go`); a date stays a serial, with the
  workbook's 1904 flag kept beside it. At most 64 columns (a value further right is `too_many_columns`) and 6000 rows with values (the
  precise cap is applied after the header). All sheets are listed (`hidden` for hidden and very hidden ones); the one read is
  `options.sheet` (exact, then without regard to case), else the first visible sheet with values. A CSV file is the one sheet `csv`.
- **CSV** (`csv.go`, in the parser process too): UTF-8 (BOM or not), UTF-16 with a BOM, else Windows-1252; NUL bytes, `<`, `{\rtf`, `%PDF`
  and `MIME-Version:` at the start are `unsupported_type`. RFC 4180 quoting (a quote opens a quoted field only before any other text of it),
  any line end, an Excel `sep=` line; the separator is the one of `; , tab |` that splits the first 30 lines most evenly. A leading `'`
  before `= + - @ tab CR` (the export's formula guard) is taken off.
- **Long text**: headers, categories, names and words over 256 characters match nothing (`normalizeHeader`), and amounts and dates refuse
  text over 64.
- **Tests**: `internal/sheet/sheet_test.go` replays recorded files (`testdata/sheet.json.gz`) both in-process and through the parser
  process, `fuzz_test.go` fuzzes the zip, XML, compound file and BIFF readers, `internal/process/process_test.go` pins the bounds and the
  queue, and `scripts/docker-smoke.sh` imports a CSV and an xlsx through the built image.
