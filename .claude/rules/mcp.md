---
paths:
  - "mcp/**"
  - "src/lib/server/api/handlers/mcp.ts"
  - "src/lib/api/schemas/mcp.ts"
  - "src/routes/api/v1/mcp/**"
---

# MCP server

`mcp/` holds the MCP server for Claude (Claude Code, Desktop) built on `@modelcontextprotocol/sdk` with
Zod 4 input shapes. hauswart serves it itself over HTTP (`POST /api/v1/mcp`, below); `bun run mcp` runs
the same tools over stdio from source for development (no compiled binaries). It is a REST client like
the others: `createApiClient(fetch, baseUrl, {token})` from `src/lib/api`, so endpoint and schema
changes break its build. It imports only client-safe modules (`src/lib/api/**`,
`src/lib/tasks/engine/types`, `src/lib/tasks/assignees`, `src/lib/dates`; a test bundles the stdio entry, which pulls in the whole
server, and fails on any `src/lib/server`, `src/routes` or `src/lib/testing` input). `#lib` aliases
inside those modules resolve through the root tsconfig (Bun and vite both honour it); the root
tsconfig also includes `mcp/**` so `bun run check` type-checks it. The app imports
`mcp/src/server.ts` (`buildHauswartServer`) from `handlers/mcp.ts`; never the other way round.

- **Over HTTP** (`handlers/mcp.ts`, registry entry `mcp`, `src/routes/api/v1/mcp/+server.ts` exports
  POST only): Streamable HTTP, **stateless** - per request a new `McpServer` and a
  `WebStandardStreamableHTTPServerTransport` with `sessionIdGenerator: undefined` and
  `enableJsonResponse: true`, answered with plain `application/json` (a notification gets an empty
  202). No session, no stream: GET and DELETE have no route, so SvelteKit answers 405 (the SDK's
  stateless transport would open an SSE stream on GET, which must not happen). It sits under `/api/v1`
  as a registry endpoint (`auth: "bearer"`, scope `read`, `responseType: "binary"` - allowed for POST
  too - with the JSON-RPC message as the body schema), so it gets everything `bind` does: bearer
  tokens only (the cookie is 403, a missing or bad token 401 with `WWW-Authenticate: Bearer` from the
  hook), the 300/min token limit (the tools' own API calls count too), the 512 KB body cap and the
  authz matrix. The handler passes the already parsed body to the transport (`parsedBody`), maps what
  the transport refuses (406 `Accept`, 400 protocol version, ...) to the API error envelope with the
  same status, and builds the server with `buildHauswartServer` from the principal (user, scopes,
  household), so there is no `authMe`/`householdGet` round trip. The tools' API client calls
  `event.fetch` with the caller's own bearer token (`credentials: "omit"`): SvelteKit answers it in
  process through the hook and `bind`, so scopes and attribution (kind `mcp` -> completions source
  `mcp`) are the token's. Any token kind works; only `read` is needed. **Origin**: `hasForeignOrigin`
  (`auth/origin.ts`) refuses a request whose `Origin` is present and not the app's own with 403
  `csrf_failed` (MCP spec, DNS rebinding); `origin.ts` leaves `/api/v1` alone, programs send no
  `Origin`, so none is required. The check sits in the handler, not in the hook, because the hook sees
  the raw path (`/api/v1/%6dcp`, a trailing slash) and SvelteKit routes the decoded one. The SDK
  1.32 implements protocol revisions up to 2025-11-25; a client that tries the stateless 2026-07-28
  revision first gets a 400 and falls back to `initialize`. OAuth (needed by the claude.ai web
  connectors) is not implemented.
- **Tags, budgets and recurring costs** (`tools/cost-tags.ts`, `cost-budgets.ts`, `cost-recurrences.ts`; the writers are the `save_*` tools below): `list_cost_tags`, `get_budget_status` (`year`, `month`; the
  most used budgets first, amounts as decimals) and `list_cost_recurrences` (`active`; the schedule in words, `problem` when a booking failed). A tag is given by name or id
  (`ctx.resolveTag`; an unknown one is an error listing the known ones, never a new tag): `create_cost`, `accept_finance_suggestion` take `tags`, `list_costs` and
  `cost_summary` take `tag`; cost rows carry `tags` and, unless manual, `source`. Link suggestions show as `kind: link` with the transaction and the entry.
- **Cost book tools** (`tools/cost-books.ts`): `list_cost_books` and `get_balances` (read; a book is given by name, slug
  or id, archived ones too - `ctx.resolveBook`), `record_settlement` (`costs:write`, `from` defaults to the token's
  user; sends a fresh idempotency key; answers with what is still open). **Who may**: the token's user records a payment only as its receiver (any member for
  somebody outside the household, an administrator any), so `to` is normally `me`; anybody else's payment is the API's 403 `forbidden`
  (`settlement_receiver_only`), which reaches the model as `Error [forbidden]: Only the person who receives a payment, or an administrator, may record, change
or delete it`, and the descriptions of `record_settlement` and `update_settlement` say so (an assistant is to tell the user that the receiver records it).
  `get_balances` rows (`transferRow`) carry `canRecord: false` and `list_settlements`/`update_settlement` rows `canEdit: false` where the token's user may not
  (left out when allowed, like every empty field). There is no delete tool. Tests: `settlement-receiver-tools.test.ts`; the harness token user (Anna) is an
  administrator, so the other cost tool tests are unaffected - `attach(ben)` is a member. `create_cost` takes `book` and `participants` (names, ids or `me`; they
  imply `equal`; an omitted `split` is the book's), `list_costs` and `cost_summary` take `book`, `accept_finance_suggestion`
  takes `book` and `participants`. `list_costs` rows carry `bookTaxRelevant` (only when true) and `get_balances` for one
  book says how many payments across all books it leaves out (`paymentsAcrossAllBooksLeftOut`).
  **People, payers and conversions** (`costs-people-currency.md`; `tools/cost-split.ts`, `tools/amounts.ts`): a person is given by name, id or
  `me` and resolved by `ctx.resolvePerson(ref, book)` (`context.ts`) to `{id, outside}`: in a group book among that book's people
  (archived ones too; one hit wins, several are `ambiguous`, none is `not_found` with `People: Anna, Carla (outside), ...`; names are
  compared by `nameKey` of `mcp/src/names.ts`: trimmed, NFC, lower case by German rules - a mirror of `src/lib/costs/names.ts`, which
  the boundary test keeps out of `mcp/`, held to it by `names.test.ts`), else
  among the household's members (`resolveUser`); without `book` a name is a member, except that `create_cost` and `update_cost` look at
  the default book (`ctx.defaultBook()`) when they name people but no book. `create_cost` and `update_cost` take `payers`
  (`{person: amount}`, positive decimals adding up to the amount, also for a refund; not with `paidBy`), `shares` (the same for what
  each bears: exact amounts, or parts with `byParts` split by largest remainder; they make the split `custom`, so not with `split` or
  `participants`; `byParts: true` without `shares` is `invalid_request`, not ignored - `payers` are always amounts), `participants`
  is `1..20` names on `create_cost` and `update_cost` alike (an empty list is refused, it would re-split among everybody), `exchangeRate` or `convertedAmount` (not both; only for another currency than the household's; `null` clears the
  rate on `update_cost` and `update_settlement`) and name people outside the household as `paidBy` or in `participants`
  (`paidByParticipantId`, `outsideParticipantIds`). The wire has one person-id space with `userId` or `participantId`, so the
  tools send `{userId}` or `{participantId}` by `Person.outside` (`named`, `paidByOf`, `narrowedTo`). A change of only the amount is
  the server's business (payers and exact shares scale in proportion). Rows (`list_costs`, `create_cost`, ...) show `payers` when
  there are several (`paidBy` otherwise), `exchangeRate` and `converted` once converted, `noRate: true` for an amount in another
  currency without a usable conversion (it counts in no balance or total, and the summary line says so), `outside` (the names of
  the people outside the household) and `shares` of every bearer; `whoami` lists `household.exchangeRates` (`GET /costs/exchange-rates`).
  `save_cost_book` takes `people` `{name: member|outside|archived|removed}`: on a new book it is `participants` of `POST /cost-books`,
  on a change the result is worked out from the book's current people and sent whole (`PUT /cost-books/{id}/participants`) before
  the `PATCH`; the 409 for removing somebody who is part of entries or payments is a readable error (`errors.ts` reads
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
- **Tools** are curated and task-oriented (`defineTool({name, title, description, mode, input,
handler})` returning `{summary, data}`; output is a summary line plus compact JSON with empty
  fields dropped). `mode` (`read|create|update|undo`) fixes the MCP annotations and the default
  scope. Only tools whose scopes the token holds are registered (stdio: after an `authMe` +
  `householdGet` handshake, HTTP: from the principal), so a read-only token sees no write tools.
- **Tasks shared by several people** (`tools/tasks.ts`, `tools/upcoming.ts`, `taskRow` in `format.ts`): `create_task` and `update_task`
  take `assignee` as one reference or a list (`me`, a name or an id, each resolved with `ctx.resolveUser`, repeats named once) and send
  `assignMode: "fixed"` with `assigneeUserIds`; `update_task` clears with `null` or `[]` (`assignMode: "none"`) and a given list
  replaces the whole assignment. Rows show `assignee` as the names in one text (`Anna, Ben`; one name as before), `list_upcoming mine`
  keeps a task for each of its people (`assigneesOfDashboardTask`, from `src/lib/tasks/assignees.ts`, the one client-safe import of
  the boundary test next to the engine and `dates`), and the `assignee` filter of `list_tasks` matches any of them.
- **Finance inbox tools** (`tools/finance.ts`): `list_finance_suggestions` (read), `accept_finance_suggestion`,
  `dismiss_finance_suggestion` (mode `undo`: destructive, idempotent) and `sync_finance`, the last three with the
  `costs:write` scope like their endpoints. Strictly the token user's own inbox; a sync that ends `ok: false` is a
  normal result, not a tool error.
- **Insurance and asset notes** (`tools/insurance.ts`, `tools/notes.ts`): `list_insurance_policies` and
  `get_insurance_policy` (read; a policy by id, title or policy number), `add_asset_note`, `list_asset_notes` and
  `resolve_asset_note` (the asset by id or name; resolving is idempotent). `add_service_log` takes `resolvedNoteIds`, task
  rows carry `openNotes`, and documents can be linked to a policy by its title. 106 tools when the token holds every scope (the appointment tools are `tools/appointments.ts`, see "Appointments"; `list_calendar_targets` in `tools/calendar-targets.ts` is read-only, see "Calendar sync"; the four receipt queue tools are `tools/ai-tasks.ts`, see "Receipt queue"; `set_task_steps` (`tools/task-steps.ts`), `get_attachment` and `attach_from_url` (`tools/attachments.ts`) are described in `task-steps.md`).
- **Context budget.** A client puts every description and input schema into the model's context in every
  conversation. `server.test.ts` (`CONTEXT_BUDGET`, 102,000 characters over all scopes) fails when they grow past it;
  raise it on purpose only. What keeps the list small: `date` from `mcp/src/input.ts` (checked like `z.iso.date()` but
  written as `{type: string, format: date}`; zod's own pattern is 290 characters per field, and the test refuses it),
  `int` from the same file for a whole number (zod's `.int()` adds `minimum` and `maximum` of ±9007199254740991, 112 characters per
  field; use `int`, never `z.number().int()`), `byName` for an object of names to values (`z.looseObject({})`, 74 characters; a
  `z.record(z.string(), z.string())` is 107; the tool checks the values),
  `oneOf(values)` for a long list of values that another tool's schema already spells out (checked here, a plain string
  in the schema; the error names the values: cost categories are in `list_costs`, task categories in `list_tasks`,
  insurance types in `list_insurance_policies`, contact kinds in `list_contacts`, each a read tool so a read-only token
  sees them too), the trigger types in `preview_trigger` only (`create_task` and `update_task` point there), no
  `.min()`/`.max()` on strings and no bounds on `limit` (the API answers a field error, the typed client refuses an
  empty path parameter, `searchText` a blank reference), and a tool that changes a record says "as in" the tool that
  creates it instead of describing the fields again.
- **`save_*` tools** create without a reference and change with one (`save_contact` `contact`, `save_part` `part`,
  `save_room` `room`, `save_insurance_policy` `policy`, `save_cost_book` `book`, `save_cost_tag` `tag`; `id` for
  `save_cost_budget`, `save_cost_recurrence`, `save_hint` and, with `task`, `save_preparation`). Mode `create` (not
  annotated idempotent). `need()` names the field a new record lacks, `changes()` refuses a change that names no field,
  `idOf()` resolves a reference and passes `null` (clear) and `undefined` (leave) through (`mcp/src/changes.ts`).
  `update_*` tools only change (`update_cost`: also `book` to move and `reviewed: true` for `POST /costs/{id}/review`;
  `update_settlement`, `update_fuel_log`, `update_tire_set`, `update_defect`, `update_service_log`, which takes
  `assetId` and `id` from `list_service_log`). An amount given without a currency is read in the record's own currency
  (one extra GET). `save_part` takes `stock` for a new part only and `orderedQty` (`POST /parts/{id}/ordered`);
  `link_part` (asset or task, `qty` for a task, calling again changes it) and `link_contact` (role, default `other`)
  are idempotent and take `remove: true`; `get_asset` lists `contacts` and `parts`, `get_task` `parts`.
  `save_preparation` makes a preparation an order with `part` (`kind` follows) and ticks it off with `done: true`;
  `leadValue` is not offered. `get_page` takes `history: true` (revisions, no text) and `revision: n` (its text),
  `restore_page_revision` needs `docs:write`. `get_budget_status` lists paused budgets as `inactive`.
  `remove_odometer_reading` (mode `undo`) deletes a manual reading; the API's 409 for one that belongs to a record
  reaches the model. `mark_notifications_read` takes `ids` or marks all. Not offered: the spreadsheet import and the
  CSV export (files), `GET /finance/matches` (the inbox tools show link suggestions), `run-now` of a recurring cost,
  defect correspondence events, stock movements.
- **New tool**: add the endpoint to the registry first, then a ~15-line `defineTool` in
  `mcp/src/tools/` and an entry in `tools/index.ts` (which lists the planned extension points).
  Triggers go through `parseTrigger` (engine schema, per-type docs in `trigger-docs.ts`, a `Record`
  over `TriggerType` so a new trigger type must be documented).
- **Errors** become MCP tool errors `Error [code]: message` (API code, or `unreachable`);
  `complete_task`/`skip_task` send a fresh idempotency key; completions are attributed `mcp` by the
  token kind.
- **References** (`searchText` in `mcp/src/search-text.ts`; used by `resolveAsset`, `resolveVehicle`, `resolveContact`,
  `resolvePart` and `resolvePolicy`): a record is named by id, name or similar and found with the list endpoint's
  `q`, which the API limits to 100 characters. A blank reference is refused (`invalid_request`, "Nothing to look
  for: give the ..."), never matched against everything; one longer than 100 characters is searched by its first
  100 and only a hit that matches the whole reference counts (else `not_found`), so a long title is found and a
  record that merely starts alike is not taken for it.
- **Documents** (`tools/documents.ts`): `search_documents`, `get_document`, `list_document_links`, `link_document`,
  `unlink_document` go through the token user's own document connection like every other caller (no connection or a
  document that account cannot see: `not_found` with a sentence saying which; linking to a page also needs
  `docs:write`). Owners are given as id, or name for asset, room, part and contact and slug for a page; tags and
  correspondents by name or id. The files are not transferred, sending a file is not offered. (Files attached in hauswart are read with `get_attachment` and a file found at a public address is attached with `attach_from_url`; a file of the client is never uploaded.)
- **Vehicle tools** (`tools/vehicles.ts`): `get_vehicle` (read: details, newest reading, open tasks),
  `record_odometer` (write: value, date, note, `force`; answers with the tasks that now need attention) and
  `set_vehicle_details` (write: plate, VIN, `registrationNumber`, `firstRegistration`, `fuel`, tire sizes, `location`,
  `odometerUnit`, notes; only the fields passed change and `null` clears one: it reads the details and sends them back
  whole, because `PUT /assets/{id}/vehicle` replaces, so the cost book of the fuel fills stays as it is; no field at all
  is `invalid_request`). A
  vehicle is given by id, name or plate (spaces, dashes and case do not matter; parts of a name or plate
  work when unambiguous); a device given by name is told apart from "no such vehicle".
  Every tool that takes an asset (`ctx.resolveAsset`) accepts a vehicle's plate as well (`lib/vehicles/plate.ts`).
  **Accessories**: `create_asset`, `update_asset` (`null` unlinks) and `list_assets` (the filter) take `vehicle`, a vehicle
  by id, name or plate (`resolveVehicle`, so a device given by name is "not a vehicle"; the API's 400 on `parentAssetId`
  for a vehicle that has one reaches the model as `body.parentAssetId: ...`); the rows of `list_assets`, `get_asset` and
  the writes carry `vehicle` (its name) and `vehicleId` for an accessory only, and `get_vehicle` lists `accessories` (at
  most 100, `accessoriesTruncated`; id, name, kind, manufacturer, model, purchase date, warranty dates; archived ones
  left out; the summary counts them). It also says whether the vehicle has a 3D model for the Garage (`model3d`: file name and size, left out when there is none); no tool
  uploads, changes or reads the file.
  Fuel, tires and numbers: `list_fuel_logs` and `add_fuel_log` (`tools/fuel.ts`; **`costs:write`**, because a fill books a
  cost entry, so it is offered with the cost tools, not with `write`; it takes `book` like `create_cost`), `get_vehicle_stats` (`tools/vehicle-stats.ts`),
  `list_tire_sets`, `add_tire_set`, `mount_tire_set` and `record_tire_tread` (`tools/tires.ts`). A tire set is given by
  its id or by words from its season, brand, model, size or DOT (`winter`; `findTireSets` searches the vehicle's own
  sets only, so another vehicle's set is never found; an id also finds a retired set, words only active ones; several
  hits are reported with their ids).
  `record_tire_tread` without a set measures the mounted one; mounting the set that already is mounted answers normally
  and changes nothing (the tool is `update`, annotated idempotent). Amounts are decimals in the currency (`toMinor`,
  `money` and `rate` in `tools/amounts.ts`, re-exported by `tools/costs.ts`; a price per litre or distance unit is a rate, `1.847 CHF/l`) and consumption
  is rounded to two decimals. `cost_summary` takes an `asset` (id, name or plate).
- **Tests** (`mcp/src/*.test.ts`, vitest) connect the real server to an in-process hauswart
  (`createInProcessFetch`) via the SDK's in-memory transport: `useMcp().connect({scopes})` returns
  `call`/`ok` helpers. Document tests also use the fake Paperless of `integrations/paperless/testing.ts`
  (`useFakePaperless()`, a test may import an adapter's harness; the core may not). The HTTP endpoint is tested through the real hook in
  `src/routes/api/v1/mcp/mcp.test.ts` (including the SDK's own HTTP client). `createInProcessFetch`
  and `createCaller` give test events an in-process `event.fetch` (`createTestEvent({fetch})`), which
  handlers that call the app need. `scripts/docker-smoke.sh` checks the endpoint on the built image.
- **Markdown fields**: every tool that writes a note or description says `Markdown` in that field's description (notes of policies, costs,
  recurring costs, contacts, rooms, parts, appointments, fuel logs, tire sets, assets and vehicle details, the text of an asset note,
  `descriptionMd` of defects and service log entries, `resolutionMd`, the `note` of `set_defect_status`, a task's `description`);
  `server.test.ts` checks the list, and the descriptions stay inside `CONTEXT_BUDGET`. Results carry the source text, never the HTML.
