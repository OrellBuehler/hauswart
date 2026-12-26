---
paths:
  - "src/routes/*/costs/**"
  - "src/routes/*/settings/cost-books/**"
  - "src/routes/*/settings/cost-tags/**"
  - "src/lib/components/costs/**"
  - "src/lib/components/dashboard/**"
  - "src/lib/costs/**"
  - "src/lib/attachments/receipt-*.ts"
  - "src/lib/idempotency.ts"
  - "src/lib/reorder.ts"
---

# Costs in the web app

- **The costs page keeps the entries in view** (the apps do the same): above them only the books, the year, one summary card, the tabs and one row with the
  search and the button "Filter". **One add button** (`Fab` on phones, the header from `md`, the empty state): `addHref`, the quick entry, for a group book the full form.
  `CostsMoreMenu` holds what is used rarely: budgets, recurring costs, CSV export, import, "Einträge auswählen" and moving a device's entries; inbox and
  receipts stay in the header because they carry a count. **All filters are in the panel** behind "Filter", the review flag too (`activeFilterCount` counts it); it
  never opens by itself: while it is closed `FilterChips` (`lib/costs/filter-chips.ts`) names each filter that is set, a tap takes that one off. On phones the
  summary is the year's total and one line that leads to the Saldo page (payments and notes stand there), the note naming the book is left out (the chips
  are right above), and so is the count while nothing is filtered. A detail page shows only fields that have a value, never "–".
- **Costs in the web app** (books, balances, settlements): the address carries the book, `/costs?book=<id>|all`. The address wins; without
  one the book the person looked at last applies (localStorage `hauswart:cost-book:<user id>`, `book-memory.ts`, written by an effect once the
  address names a book). `chooseBook` (`lib/costs/books.ts`) decides in the load, which `redirect(307)`s to the explicit address (on a hard
  reload that is a native navigation, SvelteKit's own rule for a redirect that only the browser can make); an address that narrows by device,
  room, search ... (`narrowsBeyondBook`) ignores the memory, so `/costs?asset=` still shows that device's costs. `book` goes to the list,
  summary, CSV and balances (`costsQuery`, `costsSummaryQuery`, `costsExportQuery`, `balancesQuery`). `BookSwitcher` is a row of links (a
  scrolling row on phones that keeps the book on screen in view), the second summary card is the running balance (`BalanceOverview`, from
  `GET /costs/balances`; the year's settlement of the summary is no longer shown, it ignores recorded payments). `/costs/balances` is the Saldo
  page: balance per person with paid / share / payments sent / received, suggested payments with "Als bezahlt erfassen" (opens
  `SettlementDialog` prefilled by `draftFromSuggestion`: book = the one on screen or all books, so the person only confirms or edits), a
  dismissible note "settled before?" while no payment was ever recorded, and the recorded payments (year and person filters, edit, delete).
  **Only the receiver records** (`costs.md`, "Settlements and balances"): `SuggestedPayments` shows the button only for a payment with `canRecord`
  (`SuggestedPayment.canRecord`: the server's `canRecord`, absent from an older server read as allowed), else the muted line "Anna bestätigt den Eingang"
  (`balances_receiver_confirms`, the receiver's name); the page's "new payment" button opens `SettlementDialog` with the person as the **receiver**
  (`emptySettlementDraft({toUserId})`, no payer yet) because they cannot record anything else; the dialog is given the `caller` (`PaymentCaller`,
  `{id, role}` of the page's user) and `check()` answers a receiver the rule refuses with an error on "An" (`settlement_receiver_only`, from
  `mayRecordPayment` of `lib/costs/settlement-rights.ts`) before anything is sent, a person from outside the household being open to every member, and the swap button is disabled while the turned-around payment
  would have another member as receiver (`canSwapParties`, so a member is never led into that error; an administrator, a swap to oneself or to an outside
  person stay open); a
  403 `settlement_receiver_only` that still comes back (`isReceiverOnlyRefusal`, by `details.code`) is worded the same, also in the delete dialog. The row
  menu (edit, delete) appears only for a payment with `canEdit` (`canEditPayment`).
  Balances are worded, never signed (`balanceWording`, `youWording`, `viewerLine`: "bekommt" / "schuldet"). Books are managed under
  `/settings/cost-books` (create, edit, icon, default split, tax relevant, move, archive, restore, delete; a 409 is worded from `details`
  by `bookConflictMessage`), "new book" is also a chip on the costs page. The cost form picks the book first (`BookPicker`: buttons up to
  four books, else a select); a new entry takes the book's default split until the person chose a split (`withBook`, `splitAfterBook`); "Für wen"
  are member checkboxes of an equal split (`participants`, sent as `participantIds` only when narrowed, and a PATCH sends `splitMode: "equal"`
  again when the set changed); the tax class is only offered, and sent, for a tax relevant book (`taxClassApplies`). The inbox's accept dialog
  has the same picker and checkboxes. The dashboard's `CostsCard` reads `dashboard.balances` ("Du bekommst / Du schuldest" across all books, the first three payments and how many more there are, no request of its own; `null` shows "Der Saldo konnte nicht geladen werden." under the year's costs) and labels the year total "Ausgaben 2026, alle Bücher" with the per-book list of `costsYearToDate.byBook` under it;
  `tryLoadBalances` lets a page open when only the balances fail (the card says so).
  `chooseBook` never hands on an id the server would 404 on; a remembered book that was deleted comes back as `staleMemory`, and the loads forget it (`forgetBook`).
  The single-book balance cards and the Saldo page name the payments across all books they leave out (`crossBookNote`, from `crossBookSettlements`). The tax card measures its rows against
  the sum of `byDeductible` (`taxTotal`, tax relevant books only), not against the year's expenses. The "Für wen" preview of an equal split divides the basis points first and the amount by those (`equalPreview`),
  so it shows what the server books (300.00 among three: 100.02, 99.99, 99.99). Under `/settings/cost-books` a book that takes entries gets "Als Standard festlegen" (`isDefault`; the badge follows it, reordering never moves it).
  Reordering (rooms, books, hints) goes through `lib/reorder.ts`: `saveOrder` waits for every request, a failed one included, then refreshes, so the order shown is the server's.
  **Moving entries**: "Einträge auswählen" in the menu (checkboxes in the cards and the table, a sticky bar with the count, at most 500) and, on a list narrowed to a device, "Alle Einträge dieses Geräts verschieben"
  open `MoveCostsDialog` (`POST /costs/move-to-book`; `moveSummary` words moved / unchanged / tax class reset, `moveFailure` the 400s; for a device it first asks a dry run for the chosen book, again whenever the book changes, and shows `movePreview` above the buttons - a failed preview is worded and does not block the move). **Vehicles**: the asset form's "Kostenbuch" picks `costBookId` (every save sends it, a PUT would clear it),
  `VehicleCard` names the book, the fuel dialog offers a book (the vehicle's while it takes entries, else the default; a new fill takes that book's split; no "Für wen", the fuel API has no participants) and the list shows each fill's `bookName`.
- **The custom split typed as amounts** (`lib/costs/custom-split.ts`, the rules and cases of the apps' `CustomSplit.kt`; `shares.ts` holds the percent
  helpers): `SplitEditor` with `allowAmounts` (only the cost form: recurring costs, the accept dialog and the fuel log take percentages only and never
  offer it) shows "Aufteilen nach" Prozent / Betrag under `custom`. Amount mode: a money field per member (blank or 0 bears nothing, magnitudes also for
  a refund), the status line (`shareAmountsStatus`: Summe / es fehlen noch / zu viel), "Gleichmässig verteilen" to the cent, "Rest übernehmen (x)" under an
  empty field while the others are readable and something is open (`restFor`), and under each name the percent the part stands for (the server's
  `sharesFromAmounts`, compared with it in the test), never a re-allocation by basis points. One marker `sharesTypedIn` (percent, amount or none): a
  switch refills the target way unless the person typed into it last, percent -> amount always, amount -> percent only when every part comes back to
  the cent, else the percentages stay and `cost_share_amounts_not_convertible` says so; amounts nobody typed follow the entry's amount (`normalized`),
  typed ones never do. An entry with `customSplitBy` `amount` opens in amount mode from the absolute stored parts (`draftFromEntry`). Create sends
  `shares` or `shareAmounts` by mode, never both; `entrySplitPatch` sends `shareAmounts` when the split becomes one by amount, the parts differ from the
  stored ones, or the size of the amount changed in amount mode (else the server would drop the parts), `shares` when an entry stored by amount is
  saved in percent or the basis points differ, nothing on a sign flip of the same size; typed parts are checked against the amount as it stands
  (`customSplitError`, on `shareAmounts` or `shares`). The detail page names the mode with `entrySplitLabel` ("Individuell nach Betrag") and shows each
  person's `amountMinor`. Ids are ordered with `compareIds` (`money.ts`) like the server, never `localeCompare`.
- **Importing a spreadsheet** (`/costs/import?book=`, see "Importing cost entries from a spreadsheet"): reached by "Importieren" in the page's menu (members with `costs:write`), the book on screen preselects where rows without a book go (`importBook`). The page keeps the `File` and sends
  it again with every change through `LatestOnly` (`lib/costs/import-queue.ts`: one request at a time, a change while one runs waits, newer ones
  replace it, only the latest answer is applied; changes within 400 ms go out as one and at most 15 a minute, `IMPORT_PACING`, below the server's 20,
  so a booking and a retry still fit, the wait shown as "Vorschau in n s"; a new file or leaving the page drops what runs). The page's decisions are
  pure functions in `lib/costs/import-page.ts`: the answer on screen is stale (`previewStale`: dimmed, `aria-busy`, booking off) until the answer for
  the current form is in, and the booking bar says why booking is off (`bookingBlock`: waiting, updating, failed preview, per-person problem,
  nothing new, nothing to book). The default currency is a `CurrencySelect` (a code the household does not offer stays on the list), so there is
  no draft to commit and no code to get wrong. While a new file, sheet or header row is read the page says so ("Datei wird gelesen" or the wait).
  `ImportForm` (`lib/costs/import-form.ts`) holds only what the person decided and `importOptions` turns it into `options` (the proposal does the
  rest): `columns` the fields assigned (a column or null), `persons` the per-person columns as a whole once touched, `dateOrder`, `decimalSeparator`,
  `defaults`, the three maps, `payments`, `includeDuplicates`, `rowOverrides`, `preview` (200 rows a request, rendered 50 at a time, so
  looking through a file costs few uploads; an offset past the rows is clamped to the last page, `clampOffset`). `effectiveMapping` lays the form over the
  echoed `mapping`; the columns are edited column by column (`assignColumn`: a field picked for a column leaves the one it was at, whatever the column
  was before is not any more; "Spalte einer Person" starts mode `share` and guesses member and role from the header; the last person's column gone
  means mode `none`); `withPersonMode` keeps what the new mode allows; `personsProblem` stops a mapping the server would refuse before it is sent.
  Another sheet (hidden ones marked) or header row starts the mapping again (`withSheet`, `withHeaderRow`, no `mapping` sent). `no_header_row` lists
  `details.rows` to pick from, or "Keine Kopfzeile". `no_header_row`, `too_many_rows` and `too_many_columns` name the workbook's sheets
  (`details.sheets` / `details.sheet`): the pickers offer them (`sheetsAfterFailure`, `sheetChoice`; also when the first sheet of a new file is over
  the row cap and there is no answer yet) and the wording says to pick another sheet when there is one. The sheets last told
  stay on screen: a file that cannot be read or a sheet that cannot be read at all takes the answer away (`failureClearsAnswer`), a sheet over the
  row or column cap and a mapping that books too many entries (`too_large` `costs`) keep it, dimmed, so another sheet can be picked. `importQuestions` asks for the
  date order while `dates.needsOrder` and for the decimal separator while `amounts.needsSeparator` (both also once answered; the select shows
  `dates.order` / `amounts.separator` as the current reading). Texts to map come from the answer alone (`textsToResolve`): the open ones from
  `unmatched`, those a map resolved from `mapped` (so they stay on screen, still editable); what each stands for is the form's map. `newTags` are
  listed as created when booking. The default payer "Niemand" says that such entries count in no balance. Preview: the data rows split as the answer counts them, adding up to
  `counts.rows` (with entries - and how many entries -, payments, left out), why rows are left out (from `counts.skippedBy`: already imported, with
  errors, existing already, payments between people left out, left out by the person), totals per currency, the duplicate and payment switches (the payment switch
  also stays while payments are left out because the person does not receive them, `counts.skippedBy.payments_skipped`; its hint says who records a payment), notes
  (duplicates, several payers, other currency), the issues ("Fehler und Hinweise", 20 at a time; focus moves on to the next one when a decided row
  leaves the list, `nextFocusRow`; the total lines at the end of `issues` are shown as information, "Summenzeile, wird nicht gebucht", and counted
  neither among the rows to check nor among those with errors, `issueCounts`; the summary names the total lines only when the issues do not list
  them, `footersNotListed`) and the rows a page at a time, each with its entries (one per
  payer), payment or skip reason, translated errors and warnings, and "Wie vorgeschlagen / Als Ausgabe / Als Zahlung / Auslassen" (a decided row says so and
  offers "Rückgängig"); `looks_like_payment` rows get "Als Zahlung buchen". Booking is a `ConfirmDialog` naming the numbers and the book ("212 Einträge und 4 Zahlungen ins Buch «Haushalt»
  buchen?"), naming the currency rows take (`defaultCurrencyNote`), with "die fehlerhaften Zeilen auslassen" (`skipInvalid`) when rows have errors; unticked, nothing is
  sent (`bookingRefusal`: it would be refused and cost an import). A booking whose answer got lost says that it is unclear whether it booked and that
  booking again books nothing twice; the done card (`doneWording`) then counts the rows the first attempt booked as booked. Done shows `booked`,
  names `booked.years` when they are not just the current year ("in den Jahren 2019–2025", runs of years as ranges, `yearRanges`) and links to
  `bookedListQuery`: the book, and `year=` the latest year booked unless that is the current year (the load's `today`, the household's zone).
  **The same file again** reads as "already imported" from the answer alone, whatever the options: such rows offer no decision, the warning
  `imported_differently` says they were booked earlier with other settings and are not booked again, and what they cannot be read for is shown as
  information ("hindert nichts"), not as an error, and not counted among the rows with errors. Every refusal is worded from `details.code` (`importErrorMessages` with the limit, field or
  count; `too_large` by `details.limit` (`COST_IMPORT_TOO_LARGE_LIMITS`), each saying what to do (`importTooLargeMessages`, `request` included); numbers
  come from `cost-import-limits.ts` and the schemas, except the cap on entries, which is the household's (`details.max`, lower with many members) and
  never a constant (without `max` no number is named); `busy` says that a file of the person's is still being read or the importer is busy; a 413 without a code is a body limit in front of the app (`BODY_SIZE_LIMIT` or a proxy, the client never sends a file over the cap), worded as such:
  whoever runs hauswart has to raise it; 429 counts down `retryAfterSeconds`; `busy` and network failures offer a retry), the size is checked
  before sending (`fileProblem`), and `import-labels.test.ts` fails when a value of any import enum has no label in either language.
- **Quick entry, receipts and the review flag in the web app**: `/costs/quick` is for one hand on a phone (no bottom bar, a sticky save bar of its
  own; the costs page's add button leads there, the dashboard's costs card and the home screen shortcuts too; `?book=` names the book, `?mode=receipt`
  opens on the receipt). The load reads nothing from the address (`untrack`), so the mode switch and `?book` fetch nothing again. **Expense**: a big
  amount field (`inputmode="decimal"`, the household currency, "12." and "12,5" read as typed), book chips (`chooseQuickBook`: the address, then the
  book of the last quick entry - `loadQuickBook`, kept apart from the costs page's remembered book -, then that one, then the default; up to five
  open books as chips, else a select), category chips ranked by `rankCategories` (the book's recent entries first, then all recent entries, then a
  fixed order, the apartment's for a tax relevant book; the form asks `GET /costs/recent-categories` once it is on screen - `loadRecentCategories`, not part of the page load,
  and the chips keep their fixed order without it or once a category was picked), eight
  shown and "more" for the rest, none chosen at the start. **The essentials are the amount, the book (chips, only with several) and the category**; everything
  else is in "Weitere Angaben" (`FormMore`, `quickMoreFilled` / `quickMoreSummary` / `needsMoreSection` in `lib/costs/more.ts` and `quick.ts`, the same functions in `CostsFormMore.kt`): payer chips
  (default me), "für wen" chips, receipt, tags, date, payee, title (empty = payee, else the category) and device. The closed section says who pays and how it is split
  when that is not the default ("Bezahlt von dir, nach Eigentum geteilt", `payerPhrase` / `splitPhrase`) and opens by itself when a field in it has an error. "für wen" chips: as the book has them (everybody, nobody for a
  book that does not share) sends no split so the book's own applies, any other choice is `equal` among the ticked (`quickSplit`). **Nobody ticked is not guessed**: in a book that shares it is `unchosen`
  (a warning under the chips, the save refused with an error on `participants`) until the person ticks somebody or taps the chip "Nicht teilen" (`notShared`, which
  sends `none`; ticking a person ends it); in a book that does not share, nobody ticked is the book's own "not shared" and the chip is on. A sentence under the
  chips says what the chips mean. "Ausführliches Formular"
  hands the whole draft over (`lib/costs/handover.ts`: `handOver` / `takeHandover`, once; `draftFromQuick`): the cost form opens in place of the quick
  entry (`replaceState`) with everything typed, the receipt and the save's key, and counts as changed from the start. A full form that cannot be loaded leaves the quick entry as it is. `LeaveGuard` asks before a typed amount, a picked receipt or another choice is thrown away; it is switched off once the entry is booked. `POST /costs`, then `uploadAttachment` (owner `cost`): done = `/costs?book=` plus a 10 s toast with "Rückgängig" (`DELETE`) and "Noch eine";
  a failed upload keeps the entry and offers retry, "ohne Beleg fertig" and undo. **Every draft has a key** (`newIdempotencyKey()`,
  `lib/idempotency.ts`; sent as `idempotencyKey` with `POST /costs` and `POST /ai-tasks`): a save that got no answer is simply tried again with
  the same key (the words say so: the entry is not booked twice), the key is renewed after the entry is booked and when the server answers
  409 `idempotency_key_reused` (the key stands for another entry: "look in the list"; a 409 `suggestion_decided` spends no key, it releases the
  bank transaction and says so under the list), and the receipt's key also when the upload is another receipt (`receiptKeyFor`); the receipt's
  network error says that nothing is booked and links to `/costs/receipts`. Mistakes are cleared as the field changes. **Receipt**: `ReceiptPicker` (camera button
  with `capture="environment"` only on touch, in CSS so hydration does not move the page; any image or PDF in the file picker). A HEIC photo is
  turned into a JPEG through a canvas where the browser decodes it (`prepareReceiptFile`, Safari; the decision `heicPlan` is tested, the canvas is
  not) and refused with the server's `attach_error_heic` wording otherwise. **Receipt only** (`POST /ai-tasks`, multipart, optional note, book and
  device hints) ends on the page `/costs/receipts` with a toast offering undo (`DELETE /ai-tasks/{id}`): open tasks are always read completely and
  listed first (`mergePendingFirst`), the history comes 30 at a time ("Mehr laden"), `?status=` filters; each row shows the thumbnail (the lightbox
  for pictures, a new tab for a PDF), uploader, note, hints, for a done task the booked entries as links with their "Zu prüfen" mark, for a dismissed one the
  reason; "Nicht verbuchen" (`dismiss`: anybody, reason optional, final; the receipt stays in the list as "Nicht verbucht") is a button, deleting (`canDeleteTask`: the uploader and administrators; gone for good) is apart from it in the row's menu, in the apps too. The wording says receipts are
  "über die MCP-Verbindung verbucht". **Fuel receipt** (`kind=fuel_receipt`; type chips above the photo, only while the household has a car that is
  not archived): the car (chips, a select beyond five; preselected when it is the only one or the address names it), the odometer in the car's unit
  (`OdometerReadingField` with `prefill={false}`, so an old reading is never sent silently), "Voll getankt" and the day (today); book and note are in
  "Weitere Angaben" (`fuelReceiptMoreFilled`) and there is no device picker. `?mode=receipt&kind=fuel&asset=<id>` (`fuelReceiptHref`, from the car's
  fuel log) opens it with the car chosen, and cancel, the back links and sending lead back to that fuel log. A refused reading names the neighbouring
  one and says the day can be changed (`receiptTaskErrors`: never "force", never the server's English). The key changes with photo, kind, car,
  reading, fill type or day, not with note, book or device. An electric car (`hasBattery`, asked per car: `VehicleReading`, `electricCarIds`) is worded
  as charging. Its queue row shows car (or that it was deleted), reading, fill type and day. **Review flag**: `CostFlags` shows "Zu prüfen", the detail page a notice with the button "Als geprüft markieren" (`POST /costs/{id}/review`; "Geprüft" stays the word for an entry that was reviewed)
  and who reviewed when, the costs page a filter "Zu prüfen" (`?review=1`; `?year=all` lists every year and is only honoured with the review filter,
  because that list is short), a notice under the summary that links to the entries it counts (`reviewFilters`) and the dashboard a card for
  `reviewNeededCount` that opens `REVIEW_ALL_HREF` (every book and year).
- **Tags, budgets, recurring costs and bank matching in the web app**: **Tags** are managed under `/settings/cost-tags` (name and one of the nine palette colours, `TAG_COLOR_STYLES`;
  deleting names the entry count) and carried as `tagIds`. `TagPicker` (toggle chips, at most 10; `creatable` makes a tag by name on the spot in the least used colour) sits in the cost form, the
  recurring cost form and the accept dialog; the quick entry shows it only when tags exist. `TagChips` shows them on rows and the detail page. The costs page filters by `?tag=` (`CostFilters.tagId`;
  `withKnownTag` drops a tag that no longer exists, which the API answers with a 404): list, summary and CSV follow it, the balances do not (the note under the summary says so). **Budgets** have their own
  page, `/costs/budgets?period=month|year&year=&month=` (it measures a month or a year by itself, not the list's filters): active budgets of one period type, the ones needing attention first
  (`itemsForPeriod`), each with a bar, the state as a word and an icon (never colour alone), what is left or the overspend, and a link to the entries it measured (`budgetEntriesQuery`). The dashboard's
  costs card adds one line when a budget is almost used up or exceeded (from `dashboard.budgetAlerts`, no call of its own; nothing when it is null). **Recurring costs**: `/costs/recurring` (active, paused, finished), `/[id]` (rhythm,
  next three dates - `RecurrenceUpcoming`, which for a paused one lists none and says it goes on from the next date when resumed -, template) and `/new`, `/[id]/edit` with `RecurrenceForm` (the entry's draft without date plus the rule; `splitPatch` is shared with the entry form; the payer defaults to the person).
  A recurring cost in another currency than the household's says, with its own text (`recurrence_currency_other_hint`: there is no rate on the rule), that the entries it books count in the
  totals and the balances only once a rate is entered on the entry. `RecurrenceControls` runs pause, resume and "Jetzt buchen" (enabled only for a due booking, `isDue`: the API never books ahead). `ruleWording` words the rule, `clampNote` explains month-end clamping, and
  `RecurrencePreview` adds the next three dates and, while saving books something, "Bucht sofort n Einträge seit ..." (`immediateBookings`, at most `RECURRENCE_BOOKING_CAP` = 120 per run). An entry's
  "Wiederkehrend" badge links to its recurring cost on the detail page. **Bank matching**: `FinanceMatches` (cost form, quick entry) asks `GET /finance/matches` 400 ms after amount, currency and date are
  valid (`matchQuery`), only for a person with a working finance connection (`tryLoadFinanceConnected`); the chosen transaction goes along as `financeSuggestionId` and is released when the entry stops fitting
  it (`matchFits`) or the server refuses it (`tieRefused`), which asks again and says why. In the inbox a `link` suggestion shows the transaction and the matching entry; "Nicht verknüpfen" dismisses it.
- **Payers, parts, other currencies and people outside the household in the web app** (the contract is `costs-people-currency.md`):
  **One person-id space.** A person is a household member (`userId`) or somebody outside the household of a group book (`participantId`), and
  the wire shapes carry `userId` / `participantId` / `outside`, never an `id` (read `participantId ?? userId`). `lib/costs/people.ts`: `peopleOf(book, directory)`
  lists the book's `participants` for a group book (archived ones last, not choosable for a new entry, kept on an entry that has them) and the
  directory in its own order for every other book; `personRef` names one by exactly one of the two; `personLabel` and the "extern" mark show who is
  outside; remainders and ties stay with `compareIds`, `localeCompare` only orders what is shown (`byAmount`, in the page's language, never the host's). Picking another book in a form runs
  `reconcilePeople` (`book-change.ts`): what still fits is kept (payers, bearers, participants), the rest is dropped and a note names who, and an
  ownership split becomes an equal one for a group book. **A new entry and an existing one differ.** A new entry that was for everybody is for everybody of
  the new book, and the person writing it pays if the old payer is not there. An existing entry never grows or hands its payment over by a change of
  book: the people of the new book who bore it still bear it (people outside the household do not suddenly bear part of a household entry, also when it
  moves out of ownership), a payer the new book lacks leaves the entry with nobody paying (`paidByUserId` empty, the note names who was dropped), and
  several payers keep the amounts they were showing (a payer dropped from amounts nobody typed freezes the shown ones as typed, so the rest does not swell
  to the whole amount): the status line then says what is missing and the person decides. Names of people and books are compared by `nameKey`
  (`names.ts`, trimmed, NFC, German lower case), also in the book form's people (`book-people.ts`), so a name with a combining accent meets the server's rule
  before the server's 400. **The server's default book is a book without people of its own** (a group book is never the
  default; a 400 on `isDefault` and `bookDefaultMessage`, no "Als Standard festlegen" for a group book, a 409 `lastOrdinaryBook` worded by `bookConflictMessage`,
  a 409 `isDefault` on the participants worded by `defaultBookConflict`), so a form that sends no `bookId` is right only while its choice is the server's
  (`acceptedWithoutBook` names the book whenever it differs).
  **Several payers** (`payers.ts`, `PayersEditor`): the payer select ends in "Mehrere"; then one amount per person that must add up to the entry
  (`payersStatus`, "Rest übernehmen", `payerView`), sent as `payers` (a magnitude per row, also for a refund); one payer sends `paidByUserId` or
  `paidByParticipantId`. A PATCH sends nothing while the payers are as the entry has them (`payerUpdate`): an echoed `paidByUserId` is "no change" to
  the server while the entry has payer rows, so one person who is to become the only payer of such an entry goes as `payers` with one row, and
  "nobody" as `paidByUserId: null`; the rows are sent again when the size of the amount changed while they are several. The list, cards and detail
  page name them (`payerSummary`, `payerLine`: "Anna CHF 60.00, Ben CHF 40.00", "Mehrere Zahler"), largest first.
  **Parts** ("2 : 1") are a third way under `custom` besides percent and amount (`SPLIT_WAYS` in `custom-split.ts`): whole numbers per person (blank or 0 bears
  nothing, at most `MAX_PARTS` each), turned into exact amounts to the cent by the same largest remainder (`CheckedParts`, ids in `compareIds` order) and
  sent as `shareAmounts`, never as a third kind of request; the field of each person shows what the parts come to. Entries read back as `amount`.
  **Other currencies** (`exchange-form.ts`, `ExchangeFields`, `entry-display.ts`): a currency other than the household's shows "Umrechnung in CHF" with a rate
  or the amount charged (one gives the other, what was typed last is sent: `exchangeRate` or `convertedAmountMinor`, never both), prefilled from the last rate the household
  used (`GET /costs/exchange-rates`, `lastRate`; a failed read leaves the fields empty, never blocks), "Ohne Kurs" is allowed and says the entry does not count.
  Such an entry shows "EUR 100.00 · CHF 94.33" (`conversionLine`) and, without a conversion (`lacksRate`), the badge "zählt nicht mit" (`CostFlags`; it is missing from the totals and the balances alike), on its detail
  page an alert with "Kurs ergänzen" to the edit form; a conversion into another currency than the household's does not count (the server's rule). The
  summary's "Ausgaben in der Ansicht" is `expensesShown` (`spend.ts`): the conversion where there is one, entries without one counted apart, and for the entries of a
  group book only what the household's members bear (`householdPart`, per entry on the list of every book). The Saldo page and `SettlementDialog` take the same
  fields for a payment (`payment` words them for a payment, "die Zahlung zählt im Saldo mit").
  **Group books** (`book-people.ts`, `BookPeopleEditor` in `BookFormDialog`): under "Personen" a book is for "Alle im Haushalt" or has "Eigene Personen": members to tick, people from outside to
  add (Enter adds without saving the dialog; a name typed and not added refuses the save, `pending`), rename, remove, and, for a book that is a group book already, archive or
  restore. Saving a book that was an ordinary one or has other people sends `PUT /cost-books/{id}/participants` first (a first step that worked is not repeated when the
  second fails), then the PATCH. A 409 names the people who have entries or payments and cannot be left out and offers "Stattdessen archivieren" (`archiveConflicting`).
  A group book shows "Gruppe" in the switcher, the list and the pickers, its balances come from `parties` and `suggestedTransfers` (`/costs/balances?book=<id>`: "extern" marks, "Als bezahlt erfassen" with
  an outside person goes with `bookId`), payments with outside people are listed with `includeOutside=true`, and the household's views (all books, dashboard) leave it
  out of the balances with one line that links to it (`balances_group_books_note`). **Places that name household members only offer no group book and say so
  once** (`GroupBooksNote`, `memberBooks`, `memberBookChoices`, `memberDefaultBook`): the quick entry and the quick receipt, recurring costs, the fuel log, the vehicle's book,
  the finance inbox's accept dialog, the spreadsheet import (`importBook`) and the Kept book settings (`keptBookOptions`); entries for a group book are made in the cost form.
  Moving entries into a group book is refused with a 400 `bookId` whose `details.code` is `book_people` (an entry names somebody the book does not have) or `book_split` (an
  entry split by ownership), worded by `moveFailure` with the number of entries (`entryCount`).
- **Notes** (cost entry, recurring cost, accepting a suggestion): the detail pages show `notesHtml` through `NoteText` (plain text when the
  server sent none), the textareas say `common_markdown_hint` under them; see "Notes and descriptions as Markdown" in `parts-defects-comments.md`.
- **Fewer fields at once** (`.claude/rules/ui.md`, "Forms"; the apps do the same and use the same decisions, `CostsFormMore.kt` mirrors `lib/costs/more.ts` and both have the same test table): every form shows its essentials and puts the rest into one
  "Weitere Angaben" (`FormMore`, closed for a new and an existing entry, "n ausgefüllt", the summary line for who pays and how it is split, opens on a field error also the server's).
  `lib/costs/more.ts` holds one tested pair per form (`costMoreFilled` / `costMoreSummary`, `recurrenceMore*`, `acceptMore*`, `quickMore*`, `settlementMore*`, `bookMore*`) and the list of request fields inside
  (`COST_MORE_FIELDS`, ...): a server error on one of them opens the section (`hasMoreError`).
  **A new entry in the cost form** and a new recurring cost start without a category (`category: ""`, required). A new entry takes a receipt under "Zuordnung"
  (uploaded after the booking; one that fails is named in a toast and can be added on the entry's page) and sends an `idempotencyKey` like the quick entry; when a save got no
  answer, what was changed before it is sent again is saved with a `PATCH` on the entry the first one booked.
  **Cost form**: Buch (only with several books), Titel, Betrag (the label names the currency, `cost_amount_in`, while the picker sits behind the section), Datum, Kategorie, the bank matches directly under; "Betrag" (Art, Währung,
  Umrechnung), "Bezahlung und Aufteilung" (payer or several payers, split, who, payee, counts as expense, tax class) and "Zuordnung" (device, room, defect, service entry, tags, notes) are inside. **Recurring cost**: Buch, Titel, Betrag, Kategorie,
  Häufigkeit, Beginn and the rule preview; inside Art, Währung, "Abstand" (a select 1 to 12 with the unit) and "Tag im Monat" (a select 1 to 31, 31 is "Letzter Tag des Monats"), Ende and the rest. **Payment**: Von, swap, An, Betrag;
  inside the book (the summary says "Gilt für alle Bücher" or the book), currency, date, note. **Book**: name and people; icon, default split (one hint for the chosen way) and tax relevance inside. **Accepting a suggestion** (cost): Titel, Buch, Kategorie;
  payer, split, device, room, flags, tags and notes inside. Budget, tag, "move" and the receipt dialog stay as they are. A currency is always picked (`CurrencySelect`: cost form, recurring cost, payment, import defaults).
  Closing a changed form asks first: `FormDialog` has `dirty` (a snapshot of the draft taken when it opens), the pages (cost form, recurring cost, quick entry, quick receipt) have `LeaveGuard` and set `leaving` before their own `goto`.
