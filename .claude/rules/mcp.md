---
paths:
  - "internal/mcp/**"
  - "internal/api/mcp.go"
  - "src/lib/api/schemas/mcp.ts"
  - "mcp/**"
  - "tests/mcp/**"
  - "tests/api/v1/mcp/**"
---

# MCP server

`internal/mcp` is the MCP server for Claude (Claude Code, Desktop), written in Go without an SDK (`protocol.go`). hauswart
serves it itself over HTTP (`POST /api/v1/mcp`, below); `hauswart mcp` runs the same tools over stdio (`stdio.go`; from a
checkout `go run ./cmd/hauswart mcp`), configured by `HAUSWART_URL` and `HAUSWART_TOKEN`. It is a REST client like the
others: it reaches the household only through the operations of the contract (`internal/contract`, generated from
`src/lib/api`) with the token it was given, so endpoint and schema changes break its build. It is built on no package that
reads the database or serves a request, and only `cmd/` and `internal/api` import it (`boundary_test.go`).

- **Over HTTP** (`internal/api/mcp.go`, registry entry `mcp`, POST only): Streamable HTTP, **stateless** - per request a new
  server (`mcp.New`, then `Server.Post`), answered with plain `application/json` (a notification gets an empty 202). No
  session, no stream: GET and DELETE have no operation and are answered with 405. It sits under `/api/v1` as a registry
  endpoint (`auth: "bearer"`, scope `read`, `responseType: "binary"` - allowed for POST too - with a JSON-RPC message, or a
  batch of at most 100, as the body), so it gets everything `bind` does: bearer tokens only (the cookie is 403, a missing or
  bad token 401 with `WWW-Authenticate: Bearer` from `internal/web`), the 300/min token limit (the tools' own API calls
  count too), the 512 KB body cap and the authz matrix. What the transport refuses (406 `Accept`, 400 protocol version, ...)
  is the API error envelope with that status. The server is built from the principal (user, scopes, household), so there is
  no `authMe`/`householdGet` round trip. The tools' calls go into the API in process (`inProcess`) with the caller's own
  bearer token, from the same address and with the same forwarding headers, so scopes and attribution (kind `mcp` ->
  completions source `mcp`) are the token's. Any token kind works; only `read` is needed. **Origin**: the handler refuses a
  request whose `Origin` is present and not the app's own with 403 `csrf_failed` (MCP spec, DNS rebinding); programs send
  no `Origin`, so none is required. The protocol revisions go up to 2025-11-25 (`protocols`); a client that tries the
  stateless 2026-07-28 revision first gets a 400 and falls back to `initialize`. OAuth (needed by the claude.ai web
  connectors) is not implemented.
- **Cost forecast** (`tools_cost_forecast.go`): `get_cost_forecast` keeps `known` and `estimated` apart, `notCounted` names the reason and `overdueDevices` stand alone; `decide_cost_forecast`
  (`costs:write`) counts a line or leaves it out. See `costs-forecast.md`.
- **Tags, budgets and recurring costs** (`tools_cost_plans.go`; the writers are the `save_*` tools below): `list_cost_tags`, `get_budget_status` (`year`, `month`; the
  most used budgets first, amounts as decimals) and `list_cost_recurrences` (`active`; the schedule in words, `problem` when a booking failed). A tag is given by name or id
  (`resolveTag`; an unknown one is an error listing the known ones, never a new tag): `create_cost`, `accept_finance_suggestion` take `tags`, `list_costs` and
  `cost_summary` take `tag`; cost rows carry `tags` and, unless manual, `source`. Link suggestions show as `kind: link` with the transaction and the entry.
- **Cost book tools** (`tools_cost_books.go`): `list_cost_books` and `get_balances` (read; a book is given by name, slug
  or id, archived ones too - `resolveBook`), `record_settlement` (`costs:write`, `from` defaults to the token's
  user; sends a fresh idempotency key; answers with what is still open). **Who may**: the token's user records a payment only as its receiver (any member for
  somebody outside the household, an administrator any), so `to` is normally `me`; anybody else's payment is the API's 403 `forbidden`
  (`settlement_receiver_only`), which reaches the model as `Error [forbidden]: Only the person who receives a payment, or an administrator, may record, change
or delete it`, and the descriptions of `record_settlement` and `update_settlement` say so (an assistant is to tell the user that the receiver records it).
  `get_balances` rows (`transfer.row`) carry `canRecord: false` and `list_settlements`/`update_settlement` rows `canEdit: false` where the token's user may not
  (left out when allowed, like every empty field). There is no delete tool. Tests: `tests/mcp/settlement-receiver-tools.test.ts`; the harness token user (Anna) is an
  administrator, so the other cost tool tests are unaffected - `attach(ben)` is a member. `create_cost` takes `book` and `participants` (names, ids or `me`; they
  imply `equal`; an omitted `split` is the book's), `list_costs` and `cost_summary` take `book`, `accept_finance_suggestion`
  takes `book` and `participants`. `list_costs` rows carry `bookTaxRelevant` (only when true) and `get_balances` for one
  book says how many payments across all books it leaves out (`paymentsAcrossAllBooksLeftOut`).
  **People, payers and conversions** (`costs-people-currency.md`; `cost_split.go`, `amounts.go`): a person is given by name, id or
  `me` and resolved by `resolvePerson(ref, book)` (`context.go`) to `{id, outside}`: in a group book among that book's people
  (archived ones too; one hit wins, several are `ambiguous`, none is `not_found` with `People: Anna, Carla (outside), ...`; names are
  compared by `js.NameKey` in `internal/js`: trimmed, NFC, lower case by German rules, the same key the server compares the names
  of books and tags by), else
  among the household's members (`resolveUser`); without `book` a name is a member, except that when they name people but no book
  `create_cost` looks at the default book (`defaultBook()`) and `update_cost` at the entry's own. `create_cost` and `update_cost` take `payers`
  (`{person: amount}`, positive decimals adding up to the amount, also for a refund; not with `paidBy`), `shares` (the same for what
  each bears: exact amounts, or parts with `byParts` split by largest remainder; they make the split `custom`, so not with `split` or
  `participants`; `byParts: true` without `shares` is `invalid_request`, not ignored - `payers` are always amounts), `participants`
  is `1..20` names on `create_cost` and `update_cost` alike (an empty list is refused, it would re-split among everybody), `exchangeRate` or `convertedAmount` (not both; only for another currency than the household's; `null` clears the
  rate on `update_cost` and `update_settlement`) and name people outside the household as `paidBy` or in `participants`
  (`paidByParticipantId`, `outsideParticipantIds`). The wire has one person-id space with `userId` or `participantId`, so the
  tools send `{userId}` or `{participantId}` by `person.outside` (`named`, `paidByOf`, `narrowTo`). A change of only the amount is
  the server's business (payers and exact shares scale in proportion). Rows (`list_costs`, `create_cost`, ...) show `payers` when
  there are several (`paidBy` otherwise), `exchangeRate` and `converted` once converted, `noRate: true` for an amount in another
  currency without a usable conversion (it counts in no balance or total, and the summary line says so), `outside` (the names of
  the people outside the household) and `shares` of every bearer; `whoami` lists `household.exchangeRates` (`GET /costs/exchange-rates`).
  `save_cost_book` takes `people` `{name: member|outside|archived|removed}`: on a new book it is `participants` of `POST /cost-books`,
  on a change the result is worked out from the book's current people and sent whole (`PUT /cost-books/{id}/participants`) before
  the `PATCH`; the 409 for removing somebody who is part of entries or payments is a readable error (`errors.go` reads
  `details.people`). An empty `people` is not given (the list of everybody would make an ordinary book a group book; with nothing else
  passed it is "Nothing to change"). A name that fits a member and a person outside the household of the same book is `ambiguous`
  (the candidates with their ids) unless the role `member` or `outside` says which, or the id is given. `people` next to
  `isDefault: true` or `defaultSplit: 'ownership'` is `invalid_request` before anything is sent (a group book is neither); when
  the `PATCH` is still refused after the people were saved (a name taken), the error says the people were already changed. `list_cost_books` shows a group book's `people`, `outside` and `archivedPeople`. `get_balances` and
  `cost_summary` of a group book use the API's `parties` / `suggestedTransfers`; the answer over all books gets a `note` naming the
  group books only when there are any. `record_settlement`, `update_settlement` and `list_settlements` (sends
  `includeOutside=true`) take people outside the household with `book` and a conversion for a payment in another currency.
  Not offered: renaming an outside person, group books for finance, fuel and recurring costs (they stay members only), `byParts` for
  `payers`.
- **Tools** are curated and task-oriented (a `tool`: `name`, `title`, `description`, `mode`, `input` and `run`, which answers
  `result{summary, data}`; output is a summary line plus compact JSON with empty
  fields dropped). `mode` (`reading|creating|updating|undoing`) fixes the MCP annotations and the default
  scope. Only tools whose scopes the token holds are registered (stdio: after an `authMe` +
  `householdGet` handshake, HTTP: from the principal), so a read-only token sees no write tools.
- **Tasks shared by several people** (`tools_tasks.go`, `tools_overview.go`, `taskRow` in `rows.go`): `create_task` and `update_task`
  take `assignee` as one reference or a list (`me`, a name or an id, each resolved with `resolveUser`, repeats named once) and send
  `assignMode: "fixed"` with `assigneeUserIds`; `update_task` clears with `null` or `[]` (`assignMode: "none"`) and a given list
  replaces the whole assignment. Rows show `assignee` as the names in one text (`Anna, Ben`; one name as before), `list_upcoming mine`
  keeps a task for each of its people (`dashboardAssignees`), and the `assignee` filter of `list_tasks` matches any of them.
- **Finance inbox tools** (`tools_finance.go`): `list_finance_suggestions` (read), `accept_finance_suggestion`,
  `dismiss_finance_suggestion` (mode `undoing`: destructive, idempotent) and `sync_finance`, the last three with the
  `costs:write` scope like their endpoints. Strictly the token user's own inbox; a sync that ends `ok: false` is a
  normal result, not a tool error.
- **Insurance and asset notes** (`tools_insurance.go`, `tools_notes.go`): `list_insurance_policies` and
  `get_insurance_policy` (read; a policy by id, title or policy number), `add_asset_note`, `list_asset_notes` and
  `resolve_asset_note` (the asset by id or name; resolving is idempotent). `add_service_log` takes `resolvedNoteIds`, task
  rows carry `openNotes`, and documents can be linked to a policy by its title. 109 tools when the token holds every scope (the appointment tools are `tools_appointments.go`, see "Appointments"; `list_calendar_targets` in `tools_insights.go` is read-only, see "Calendar sync"; the four receipt queue tools are `tools_ai_tasks.go`, see "Receipt queue"; `set_task_steps` (`tools_task_steps.go`), `get_attachment` and `attach_from_url` (`tools_attachments.go`) are described in `task-steps.md`).
- **`list_activity`** (`tools_activity.go`): the activity log in words (amounts as decimals, people and records by name), `by`, `via` and `did` filter
  it, `action` lists all of one action, `id` one entry with its texts whole.
- **Context budget.** A client puts every description and input schema into the model's context in every
  conversation. `catalogue_test.go` (`contextBudget`) and `tests/mcp/server.test.ts` (`CONTEXT_BUDGET`), both 105,500
  characters over all scopes, fail when they grow past it; raise it on purpose only. What keeps the list small (`input.go`):
  `date()` (checked, but written as `{type: string, format: date}`; the pattern of a date is long and both tests refuse
  it), `integer()` for a whole number (`safeInt()` also writes `minimum` and `maximum` of ±9007199254740991, so only where
  bounds matter), `loose()` for an object of names to values (an open object in the schema; the tool checks the values),
  `oneOf(values...)` for a long list of values that another tool's schema already spells out (checked here, a plain string
  in the schema; the error names the values: cost categories are in `list_costs`, task categories in `list_tasks`,
  insurance types in `list_insurance_policies`, contact kinds in `list_contacts`, each a read tool so a read-only token
  sees them too), the trigger types in `preview_trigger` only (`create_task` and `update_task` point there), no
  `min`/`max` on strings the API checks anyway and no bounds on `limit` (the API answers a field error, the client
  refuses an empty path parameter, `searchText` a blank reference), and a tool that changes a record says "as in" the tool
  that creates it instead of describing the fields again.
- **`save_*` tools** create without a reference and change with one (`save_contact` `contact`, `save_part` `part`,
  `save_room` `room`, `save_insurance_policy` `policy`, `save_cost_book` `book`, `save_cost_tag` `tag`; `id` for
  `save_cost_budget`, `save_cost_recurrence`, `save_hint` and, with `task`, `save_preparation`). Mode `creating` (not
  annotated idempotent). `need()` names the field a new record lacks, `changes()` refuses a change that names no field,
  `idOf()` resolves a reference and passes `null` (clear) and absent (leave) through (`changes.go`).
  `update_*` tools only change (`update_cost`: also `book` to move and `reviewed: true` for `POST /costs/{id}/review`;
  `update_settlement`, `update_fuel_log`, `update_tire_set`, `update_defect`, `update_service_log`, which takes
  `assetId` and `id` from `list_service_log`). An amount given without a currency is read in the record's own currency
  (one extra GET). `save_part` takes `stock` for a new part only and `orderedQty` (`POST /parts/{id}/ordered`);
  `link_part` (asset or task, `qty` for a task, calling again changes it) and `link_contact` (role, default `other`)
  are idempotent and take `remove: true`; `get_asset` lists `contacts` and `parts`, `get_task` `parts`.
  `save_preparation` makes a preparation an order with `part` (`kind` follows) and ticks it off with `done: true`;
  `leadValue` is not offered. `get_page` takes `history: true` (revisions, no text) and `revision: n` (its text),
  `restore_page_revision` needs `docs:write`. `get_budget_status` lists paused budgets as `inactive`.
  `remove_odometer_reading` (mode `undoing`) deletes a manual reading; the API's 409 for one that belongs to a record
  reaches the model. `mark_notifications_read` takes `ids` or marks all. Not offered: the spreadsheet import and the
  CSV export (files), `GET /finance/matches` (the inbox tools show link suggestions), `run-now` of a recurring cost,
  defect correspondence events, stock movements.
- **New tool**: add the endpoint to the registry first (`bun run go:gen`), then a `tool` in `internal/mcp/tools_*.go` and
  an entry in `catalogue` (`catalogue.go`). Every argument it declares has to be read by its handler
  (`catalogue_test.go`). Triggers go through `parseTrigger` (`trigger.go`: the engine's schema and the per-type docs in
  `triggerDocs`, which a test holds against the schema, so a new trigger type must be documented).
- **Errors** become MCP tool errors `Error [code]: message` (API code, or `unreachable`; `errors.go`);
  `complete_task`/`skip_task` send a fresh idempotency key; completions are attributed `mcp` by the
  token kind.
- **References** (`searchText` in `context.go`; used by `resolveAsset`, `resolveVehicle` and, through `resolve`
  (`resolve.go`), by `resolveContact`, `resolvePart`, `resolvePolicy` and `resolveTask`): a record is named by id, name or
  similar and found with the list endpoint's `q`, which the API limits to 100 characters. A blank reference is refused
  (`invalid_request`, "Nothing to look for: give the ..."), never matched against everything; one longer than 100
  characters is searched by its first 100 and only a hit that matches the whole reference counts (else `not_found`), so a
  long title is found and a record that merely starts alike is not taken for it.
- **Documents** (`tools_documents.go`): `search_documents`, `get_document`, `list_document_links`, `link_document`,
  `unlink_document` go through the token user's own document connection like every other caller (no connection or a
  document that account cannot see: `not_found` with a sentence saying which; linking to a page also needs
  `docs:write`). Owners are given as id, or name for asset, room, part, contact and insurance policy and slug for a page; tags and
  correspondents by name or id. The files are not transferred, sending a file is not offered. (Files attached in hauswart are read with `get_attachment` and a file found at a public address is attached with `attach_from_url`; a file of the client is never uploaded.)
- **Vehicle tools** (`tools_vehicles.go`): `get_vehicle` (read: details, newest reading, open tasks),
  `record_odometer` (write: value, date, note, `force`; answers with the tasks that now need attention) and
  `set_vehicle_details` (write: plate, VIN, `registrationNumber`, `firstRegistration`, `fuel`, tire sizes, `location`,
  `odometerUnit`, notes; only the fields passed change and `null` clears one: it reads the details and sends them back
  whole, because `PUT /assets/{id}/vehicle` replaces, so the cost book of the fuel fills stays as it is; no field at all
  is `invalid_request`). A
  vehicle is given by id, name or plate (spaces, dashes and case do not matter; parts of a name or plate
  work when unambiguous); a device given by name is told apart from "no such vehicle".
  Every tool that takes an asset (`resolveAsset`) accepts a vehicle's plate as well (`plateKey` in `context.go`).
  **Accessories**: `create_asset`, `update_asset` (`null` unlinks) and `list_assets` (the filter) take `vehicle`, a vehicle
  by id, name or plate (`resolveVehicle`, so a device given by name is "not a vehicle"; the API's 400 on `parentAssetId`
  for a vehicle that has one reaches the model as `body.parentAssetId: ...`); the rows of `list_assets`, `get_asset` and
  the writes carry `vehicle` (its name) and `vehicleId` for an accessory only, and `get_vehicle` lists `accessories` (at
  most 100, `accessoriesTruncated`; id, name, kind, manufacturer, model, purchase date, warranty dates; archived ones
  left out; the summary counts them). It also says whether the vehicle has a 3D model for the Garage (`model3d`: file name and size, left out when there is none); no tool
  uploads, changes or reads the file.
  Fuel, tires and numbers: `list_fuel_logs` and `add_fuel_log` (`tools_fuel.go`; **`costs:write`**, because a fill books a
  cost entry, so it is offered with the cost tools, not with `write`; it takes `book` like `create_cost`), `get_vehicle_stats` (`tools_vehicle_stats.go`),
  `list_tire_sets`, `add_tire_set`, `mount_tire_set` and `record_tire_tread` (`tools_tires.go`). A tire set is given by
  its id or by words from its season, brand, model, size or DOT (`winter`; `findTireSets` searches the vehicle's own
  sets only, so another vehicle's set is never found; an id also finds a retired set, words only active ones; several
  hits are reported with their ids).
  `record_tire_tread` without a set measures the mounted one; mounting the set that already is mounted answers normally
  and changes nothing (the tool is `updating`, annotated idempotent). Amounts are decimals in the currency (`toMinor`,
  `money` and `rate` in `amounts.go`; a price per litre or distance unit is a rate, `1.847 CHF/l`) and consumption
  is rounded to two decimals. `cost_summary` takes an `asset` (id, name or plate).
- **Tests**: `tests/mcp/*.test.ts` (vitest) run the tools as a client does. `useMcp().connect({scopes})` (`tests/mcp/harness.ts`)
  starts the test server with `mcp` (`hauswart mcp` over stdio, built with the tag `mcptest`) against the server under test and
  returns `call`/`ok` helpers; `fetch` wraps what reaches the API, `newKey` chooses the idempotency keys. What needs no running
  server is tested in Go (`internal/mcp/*_test.go`), `boundary_test.go` keeping the MCP server a client of the API only. The HTTP
  endpoint is tested in `tests/api/v1/mcp/mcp.test.ts` (including the SDK's own HTTP client). `scripts/docker-smoke.sh` checks the
  endpoint on the built image.
- **Markdown fields**: every tool that writes a note or description says `Markdown` in that field's description (notes of policies, costs,
  recurring costs, contacts, rooms, parts, appointments, fuel logs, tire sets, assets and vehicle details, the text of an asset note,
  `descriptionMd` of defects and service log entries, `resolutionMd`, the `note` of `set_defect_status`, a task's `description`);
  `tests/mcp/server.test.ts` checks the list, and the descriptions stay inside `CONTEXT_BUDGET`. Results carry the source text, never the HTML.
