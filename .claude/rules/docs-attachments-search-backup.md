---
paths:
  - "internal/core/docs*.go"
  - "internal/core/attachments*.go"
  - "internal/core/search*.go"
  - "internal/core/backup*.go"
  - "internal/files/**"
  - "internal/markdown/**"
  - "internal/pdf/**"
  - "src/lib/docs/**"
  - "src/lib/attachments/**"
  - "src/lib/api/schemas/{docs,attachments,search}.ts"
  - "internal/api/{docs,attachments,search}.go"
  - "tests/api/v1/{pages,attachments,search}/**"
  - "src/lib/components/{docs,attachments,search}/**"
  - "src/routes/*/docs/**"
---

# Documentation, attachments, search and backup

- **Pages** (`doc_pages`, `doc_page_revisions`; `core/docs_pages.go`): `bodyMd` is the source; the
  renderings are caches written on save by `renderPage` through `internal/markdown`
  (`renderedHtmlMember` with secret blocks, `renderedHtmlGuest` without, `plainText` WITHOUT secrets,
  `headingsJson` = `{member, guest}`). A refused text is 400 `invalid_request` with
  `details.code` `too_large` / `too_complex`; a refused file (`files.Error`) is 400/413/415 with
  `details.code` (`fileError` in `core/attachments.go`). `PATCH` needs `rev` (409 `conflict`, `details.currentRev`; the
  update itself is guarded by `rev`); every successful save bumps `rev` and writes a revision (50
  kept). Restoring saves the old title/body as a new revision. Backlinks are computed on read from
  `[[slug]]` references in other pages. `preview` is a reserved slug (static route). Pages are
  written with the `docs:write` scope; `read` sees everything including secret blocks (members and
  tokens alike; only the guest rendering strips them).
- **Link resolution at render time**: `attachment:<id>` resolves only to attachments that exist
  (member: `/api/v1/attachments/<id>/content`; guest: only guest-visible ones, as
  `/g/{token}/files/<id>`), `[[slug]]` to `/docs/<slug>` (guest: `/g/{token}/docs/<slug>`; slug as
  `Slugify` writes it). The guest HTML keeps the literal `{token}`; the guest pages fill it in when
  they are served (`fillGuestToken`). Deleting an attachment or
  flipping `guestVisible` re-renders the pages that embed it (`OnAttachmentsChanged` listener in
  `core/docs_pages.go`, in the background after the commit; only the two HTML caches change, guarded by `rev`).
- **Attachments** (`attachments`): one row per upload, generic owner `ownerType` + `ownerId` without
  foreign keys (`asset|room|page|task|defect|service_log|part|asset_hint|contact|cost|insurance_policy|asset_note|tire_set|appointment|ai_task|task_step`), files stored
  once by sha256 in `HAUSWART_FILES_DIR` (`internal/files/store.go`: images re-encoded, metadata stripped,
  thumbnail; PDFs as uploaded; HEIC/SVG/HTML/GIF refused, and a binary glTF too: `Sniff` and `Put` take images and PDFs only). `internal/files/images.go` stores
  pixels only: upright, at most 4000 px, in sRGB (`colours.go` converts Display P3, Adobe RGB and other profiles of a matrix and
  tone curves; pixels with a profile of another kind stay as they are), of an animated WebP the first frame. A file that ends early is
  taken with what is there (`cutoff.go`: the missing pixels are black, transparent or the first colour of the palette, a WebP goes on
  with more of the same), and so is a JPEG up to a damaged part; a file without anything to show and a damaged PNG are
  `corrupt_image`. The size that is checked before decoding has to be the one the decoder will use: PNG and JPEG can state several.
  **Stored files have two kinds of owner**: attachment rows and `vehicle_models` (the 3D model of a vehicle, stored through
  `files.PutChecked`, which writes bytes the feature checked itself: no sniffing, no re-encoding; see "3D model" in `vehicles.md`).
  `isShaReferenced` in `core/attachments.go` is the one place that asks whether a file is still used (the orphan sweep,
  `sweepStoredFile`, `DeleteAttachment`, a vehicle's model all go through it): **a new owner of stored files is added there**, or the
  daily sweep deletes what it holds. The map `attachmentOwners` there names the table of each owner type, to check that the owner
  exists. A new owner type is added to it (and to `ATTACHMENT_OWNER_TYPES` in `enums.ts`) and calls
  `removeOwnedAttachments(c, type, ids...)` from its delete service (done for all sixteen; deleting an
  asset also removes the attachments of its service log entries, hints, notes and tire sets, and deleting a task those of its steps, whose rows go by cascade
  without a foreign key to follow; `removeOwnedAttachments` takes one owner id or several, and `deleteOwnedAttachmentRows` + `releaseAttachments` are its two halves for a service that deletes inside its own transaction). A type that is not in the map is a 400 field error on `ownerType`. Uploading, patching or deleting an attachment of a page needs `docs:write`,
  of a cost entry or a receipt-queue task `costs:write`, others `write`. `files.DeleteIfUnreferenced` keeps files younger than a minute, so a daily orphan sweep
  (job `attachments.sweep`) removes what deletions left behind. `assets.photoAttachmentId` must be an
  image attachment owned by that asset (set it with an update; it cannot be set on create); the asset
  also carries `photoUrl`, the thumbnail URL for `<img src>`.
- **Binary endpoints** (file content, PDF exports): `responseType: "binary"` + `contentTypes` in the
  registry, `response: binaryResponseSchema` as placeholder. The function in `internal/api` returns a
  `contract.Binary` (status, headers, and a file, bytes or stream); `bind` authenticates, parses, sends
  it, and adds `Cache-Control: no-store` when it set none. OpenAPI documents `string/binary` per content type. `createApiClient().call`
  returns the raw `Response` (for downloads with a token); use `endpointUrl(endpoint, {params, query})`
  for `<img src>` and plain download links. Stored files are served with `files.Answer` (nosniff,
  CSP, ETag = sha256, `private, immutable`); the PDF export is `application/pdf`, `no-store`. The 3D model file
  (`GET /assets/{id}/vehicle/model/file`, `model/gltf-binary`) is the one stored file outside the allow-list that keeps its
  own type (`files.ModelMime`), always as an attachment and sandboxed, and `private, no-cache` instead of `immutable` because its address
  stays when the file is replaced. `callRoute` returns `model/gltf-binary` bodies as bytes like images and PDFs. PDF
  exports are drawn by `internal/pdf`.
- **From an address, and the assistant's preview**: `POST /attachments/from-url` downloads a file from a public web address and stores it like an upload; `GET /attachments/{id}/preview` sends an image scaled for a model or a PDF whole or a range of its pages (`X-Page-Count`). Both are described in `task-steps.md` (the strict host policy and the pinned connection, the limits, the error codes); a PDF is only ever opened in a process of its own with a time and memory limit (`files/pdfpages.go`, `internal/process`), never in the server.
- **Multipart bodies** are passed to `api.call` as a plain object (files as `File`, the rest
  strings); the client builds the `FormData`. In route tests use `callRoute(..., { form })`.
- **Search** (`search_fts`, FTS5, created in custom migration `0006_search_index`): triggers on pages,
  assets, rooms, tasks, defects (title, description, location), contacts (name, company, notes; never
  phone, e-mail or address), parts (name, part number, supplier, notes), asset hints (title, body) and insurance
  policies (title, policy number, notes; custom migration `0018`), appointments (title, place, notes; custom migration `0023`), cost entries and recurring costs (title, payee, notes; custom migration `0043_search_costs`) keep it current (archived assets, tasks, pages and
  parts are dropped). The plate of a vehicle is part of its asset's row (custom migration `0016_vehicle_search`:
  replaces `search_assets_au`, adds triggers on `vehicle_details`); nothing else of `vehicle_details` is indexed. The serial number and the
  barcode of an asset are in its row as entered and, when that differs, once more without spaces, hyphens, dots, slashes and colons (custom part of migration `0041_asset_barcode`, which
  replaces all five triggers that write an asset's row and writes the rows again), so `SN 12-34` is found by `SN1234`. **Those five triggers share one body**: a new
  indexed column of `assets` replaces all of them. No secret text enters the
  index: pages index `plain_text`; every other free text is cut off at the first `:::` when it
  mentions "secret" anywhere. Hit `url`s are the UI routes (`/docs/<slug>`, `/assets/<id>` also for
  plants and hints, `/rooms/<id>`, `/tasks/<id>`, `/defects/<id>`, `/parts/<id>`, `/contacts/<id>`, `/insurance/<id>`, `/appointments/<id>`, `/costs/<id>`, `/costs/recurring/<id>`, `/costs/budgets` for every budget).
  New searchable entities need their own triggers in a new migration and an arm in the URL `CASE` of
  `searchIndex` (`core/search.go`). Queries become quoted prefix terms (`ftsExpression`), so no FTS syntax reaches SQLite. A word with `ae`, `oe` or `ue` also matches its umlaut spelling (`kueche` finds `Küche`), as `("kueche"* OR "küche"*)`. The words are joined with an explicit `AND`: FTS5 takes no implicit one next to parentheses, so `kueche filter` was a syntax error. Several words
  with a digit among them (from 4 characters on) also match written together (`("sn"* AND "12"* AND "345"*) OR "sn12345"*`), so a number typed as it is printed (`2 098765 432109`) finds the one stored without separators.
- **From strict to loose** (`searchLoosely` in `core/search.go`, what counts as a match in pure `core/search_match.go`): first the words that begin with what was typed, then
  the words that have it inside (`reifen` finds `Winterreifen`; from 3 letters or 4 characters with a digit on), then, only while nothing was found and only for a word
  that is nowhere in the index, the words closest to it as a typo (one from 4 letters on, two from 9 on, a swap counts as one, inside a compound too, never in a number). The words
  come from `search_vocab`, an fts5vocab view of `search_fts` (migration `0043`) that stores nothing; they are added to the FTS5 expression as terms (at most 100 per
  word), so the index still finds the rows. The stages are searched one after the other and the hits of a stricter one stay in front. The list of pages (`GET /pages?q=`,
  `searchRefs`) gets the same. The apps repeat the rules of `search_match.go` for the copy on the device (`feature/search/SearchMatch.kt`): change both, with their tests
  (`search_test.go`, `SearchMatchTest.kt`).
- **Costs in the search** are sent only to a caller that asks for them (`costs=true`, or their `type`), as the web app, the MCP server and the apps after 1.3.0 do: released apps count a hit of
  a kind they do not know and show nothing for it, so **a new kind of hit always needs a parameter of its own**. A hit of a cost entry, a recurring cost or a budget carries `cost` (`amountMinor`, `currency`, `date`: the day of an entry, else null), because twenty entries
  "Einkauf" cannot be told apart by their title. Cost entries come the newest first, after the other hits and with the `limit` for themselves, as budgets and linked documents do: a household has far more
  of them than of anything else. **Budgets** are not in the index (their name is a category in the caller's language and a book): `searchBudgets` compares the names,
  as `searchLinkedDocuments` compares the titles of linked documents; both take a typo only when nothing else was found (`Search` in `core/search.go`).
- **Backup** (`core/backup.go`, job `backup`): on by default (`HAUSWART_BACKUP_DIR` default `./data/backups`, set it empty
  to turn off; `HAUSWART_BACKUP_KEEP` default 14). Hourly check: a `VACUUM INTO` copy
  (`hauswart-backup-<UTC>.db`) when the newest is a day old, then `mirrorFiles` copies the stored
  files missing in `<dir>/files` (one that is there with the same size is not touched, nothing is deleted). Every file of the files directory is copied, whatever owns it, so the 3D models are covered
  (their rows are in the `VACUUM INTO` copy).
- **The page editor** asks for the title and the text; section, device, room, "pinned" and "visible to guests" are in "Weitere Angaben" below the text on every width (`docMoreFilled` / `docMoreSummary` / `docMoreInvalid` in `lib/docs/form-more.ts`, `DocForm.moreFilled`, `DocEditState.moreSummary` / `moreHasError` in the apps). The editor keeps its own guard against losing input (it also knows the conflict reload).
