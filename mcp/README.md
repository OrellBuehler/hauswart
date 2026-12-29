# hauswart MCP server

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets Claude (Claude Code,
Claude Desktop, any MCP client) query and operate hauswart. hauswart serves it itself at
`/api/v1/mcp` (Streamable HTTP), so there is nothing to install next to Claude: you add the address
and a token. The tools call hauswart's REST API (`/api/v1`) with that token, through the same
contract as the web app (`src/lib/api`, from which the server's Go types are generated), so a contract
change breaks the build here too. The server is part of the `hauswart` program (`internal/mcp`).

## Setup

1. In hauswart open **Settings → API tokens**, create a token of kind **MCP server** and choose
   the scopes:
   - `read`: Claude can look things up (upcoming tasks, tasks, assets, documentation pages,
     defects, spare parts, contacts, comments, warranties, statistics, notifications, vehicles with
     their fuel log, tire sets and statistics, the archived documents of your own document system)
     and search across all of it.
   - `write` (in addition): Claude can also create and change tasks and assets, mark tasks done,
     skip, snooze and undo, report defects and change their status, book spare-part stock, comment,
     log service work and link archived documents to devices, rooms and more. Without it the write tools are not even offered.
   - `docs:write` (in addition): Claude can create and edit documentation pages.
   - `costs:write` (in addition): Claude can book costs and fill-ups (the fuel log books a cost entry).

   The token is shown once. Completions made through it are recorded as coming from `mcp`, under
   the token owner's name (a token of another kind works too, but its completions are recorded
   under that kind).

2. Register the server with your client. The address is your hauswart address plus `/api/v1/mcp`.

### Claude Code

```bash
claude mcp add --transport http hauswart https://hauswart.example.org/api/v1/mcp \
  --header "Authorization: Bearer hw_xxxxxxxx"
```

Add `--scope user` to make it available in every project (the default is the current project,
stored in your local settings). `claude mcp list` shows whether it connects.

### Claude Desktop

The connectors in Claude Desktop's settings sign in with OAuth (see below), so a token goes through
a small bridge that starts locally, [`mcp-remote`](https://github.com/geelen/mcp-remote) (needs
Node.js). In `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "hauswart": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://hauswart.example.org/api/v1/mcp",
        "--header",
        "Authorization:${HAUSWART_AUTH}"
      ],
      "env": { "HAUSWART_AUTH": "Bearer hw_xxxxxxxx" }
    }
  }
}
```

The header is built from an environment variable because Claude Desktop on Windows mangles spaces
in arguments. For an address that is plain `http://` (a home network without TLS) add
`"--allow-http"` to the arguments. Restart Claude Desktop afterwards.

With the `hauswart` program on the same computer (a release has it for Linux and for macOS on Apple silicon) no bridge is
needed: `hauswart mcp` serves the same tools over stdio. Use `"command": "/path/to/hauswart"`,
`"args": ["mcp"]` and, under `"env"`, `HAUSWART_URL` (your hauswart address, without `/api/v1/mcp`)
and `HAUSWART_TOKEN`.

### claude.ai and other connectors that sign in with OAuth

The custom connectors of claude.ai (web, mobile) authenticate with OAuth. hauswart does not
implement that yet: it only takes a bearer token (`Authorization: Bearer hw_…`), which those
connectors cannot send. Use Claude Code or Claude Desktop for now.

### Check it

```bash
curl -sS https://hauswart.example.org/api/v1/mcp \
  -H "Authorization: Bearer hw_xxxxxxxx" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

lists the tools your token's scopes allow. Scopes are read on every request, so a token whose
scopes changed offers the new tools as soon as the client asks again (most clients ask when they
connect: restart or reconnect the client).

## How it works

- **Stateless.** Every POST carries one JSON-RPC message and is answered on its own with
  `application/json`; a notification gets `202` and no body. There is no session
  (`Mcp-Session-Id` is not used) and no event stream, so GET and DELETE answer `405`. Each request
  builds its own server with the tools the token's scopes allow, which is why nothing has to be
  kept between requests or shared between instances. The server speaks the protocol revisions
  `2024-10-07` to `2025-11-25`; a client that tries a newer revision first gets a `400` and falls
  back to `initialize`.
- **Bearer tokens only.** A missing, unknown, expired or revoked token is `401` with
  `WWW-Authenticate: Bearer`; the session cookie is never accepted (`403`); a token without
  `read` is `403`.
- **Origin.** Browsers send an `Origin` header, MCP clients do not. A request that carries one
  other than hauswart's own is refused with `403 csrf_failed` (the MCP specification requires this
  against DNS rebinding), so a web page cannot use the endpoint, even with a token.
- **The tools use the REST API.** They call it with the caller's token through the application's
  own request handling (no network hop), so scopes, the rate limit (300 requests a minute per
  token, the tool calls count as well as the MCP requests) and the attribution of completions are
  the token's.
- **Limits.** A request body is at most 512 KB. Behind a reverse proxy set `ORIGIN` to the public
  address (as for the rest of hauswart); responses are plain JSON, so no special buffering
  settings are needed.
- Errors of a tool come back as MCP tool errors (below); errors of the transport (`406` without
  `Accept: application/json, text/event-stream`, `415`, `400`) use hauswart's usual error
  envelope.

## Tools

Results are a one-line summary followed by compact JSON (empty fields left out). Dates are
`YYYY-MM-DD` in the household's time zone. Errors come back as MCP tool errors in the form
`Error [code]: message` with the API's error code (`not_found`, `invalid_request`, `forbidden`,
`unauthenticated`, …), or `unreachable` when hauswart cannot be reached.

| Tool                         | Scope       | What it does                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `whoami`                     | read        | Token user, scopes, household (with the last used exchange rates), today's date                                                                                                                                                                                                                                         |
| `list_upcoming`              | read        | Overdue / today / this week / later / sensor-based tasks, due preparations, open defects, expiring warranties, parts to order; `mine`, `horizon`                                                                                                                                                                        |
| `list_tasks`                 | read        | Filter by status, category, room, asset, assignee, text and whether the task has steps; paged                                                                                                                                                                                                                           |
| `get_task`                   | read        | One task: trigger, state, preparations, its steps (numbered, with picture ids) and their source, the files of the task and its device, recent completions                                                                                                                                                               |
| `preview_trigger`            | read        | Check a trigger and see its first due date without creating anything                                                                                                                                                                                                                                                    |
| `list_rooms`                 | read        | Rooms with ids                                                                                                                                                                                                                                                                                                          |
| `list_assets`                | read        | Devices, plants, fixtures, vehicles; filter by kind, room, vehicle (its accessories), text; paged                                                                                                                                                                                                                       |
| `get_asset`                  | read        | One asset in full, with its tasks                                                                                                                                                                                                                                                                                       |
| `get_stats`                  | read        | Done / skipped / on time per person and category                                                                                                                                                                                                                                                                        |
| `list_activity`              | read        | Who added, changed or deleted what, with the values before and after; filter by record, person, way (`via`), action, dates                                                                                                                                                                                              |
| `list_notifications`         | read        | The token user's notifications as readable text                                                                                                                                                                                                                                                                         |
| `create_task`                | write       | New task; the trigger is validated with the engine's schema and documented in the tool; `assignee` is one person or a list (several people share the task)                                                                                                                                                              |
| `update_task`                | write       | Change fields, replace the trigger, the assignee (one person or a list), archive or restore                                                                                                                                                                                                                             |
| `complete_task`              | write       | Mark done (optionally backdated, with a note); returns the next due date                                                                                                                                                                                                                                                |
| `skip_task`                  | write       | Skip the current occurrence                                                                                                                                                                                                                                                                                             |
| `set_task_steps`             | write       | Write the steps of a task: replaces the list in order, keeps the ids (and pictures) of steps you keep, adds pictures from addresses and reports each one; records the source                                                                                                                                            |
| `get_attachment`             | read        | Read an attached file by id: an image as a picture, a PDF as a document, whole up to 4 MB or a range of pages (`pages: "3-8"`, at most 20); says how many pages it has                                                                                                                                                  |
| `attach_from_url`            | write       | Download a picture or PDF from a public address and attach it to a device, task, room, part, defect or step of a task                                                                                                                                                                                                   |
| `snooze_task`                | write       | Hide a task until a date, or end a snooze                                                                                                                                                                                                                                                                               |
| `undo_completion`            | write       | Revoke a completion or skip (within 7 days)                                                                                                                                                                                                                                                                             |
| `create_asset`               | write       | New device, plant, fixture or vehicle; an accessory (roof box, child seat) names its vehicle by id, name or plate                                                                                                                                                                                                       |
| `update_asset`               | write       | Change fields (`vehicle` links an accessory to its vehicle, `null` unlinks), archive or restore                                                                                                                                                                                                                         |
| `search`                     | read        | Full-text search over pages, assets, rooms, tasks, defects, contacts, parts and hints; linked documents by title                                                                                                                                                                                                        |
| `list_pages`                 | read        | Documentation pages: filter by section, asset, room, text; paged                                                                                                                                                                                                                                                        |
| `get_page`                   | read        | One page: markdown (secret blocks included), `rev`, backlinks, attached file names                                                                                                                                                                                                                                      |
| `list_defects`               | read        | Defects: active (default), all or one status; filter by severity, room, asset, text; paged                                                                                                                                                                                                                              |
| `get_defect`                 | read        | One defect with its timeline (status changes, correspondence, comments) and attachment names                                                                                                                                                                                                                            |
| `list_parts`                 | read        | Spare parts with stock and orders; filter by text, asset, low stock; `orderNow` = shopping list                                                                                                                                                                                                                         |
| `list_contacts`              | read        | Contacts; filter by kind, emergency, text                                                                                                                                                                                                                                                                               |
| `get_contact`                | read        | One contact in full, by id or name                                                                                                                                                                                                                                                                                      |
| `list_comments`              | read        | The comment thread of a task, defect, asset, room, part, contact, log entry, hint or page                                                                                                                                                                                                                               |
| `search_documents`           | read        | Documents of your own document system (Paperless-ngx): live title and text search, or the synced household documents; filter by tag, correspondent, linked                                                                                                                                                              |
| `get_document`               | read        | One document: date, correspondent, tags, warranty dates, its address in the document system and where it is linked                                                                                                                                                                                                      |
| `list_document_links`        | read        | The documents linked to an asset, room, page, task, defect, part, contact or cost entry, or where one document is used                                                                                                                                                                                                  |
| `list_hints`                 | read        | Care hints (tips, rules, warnings) of assets                                                                                                                                                                                                                                                                            |
| `list_warranties`            | read        | Warranty status per asset, soonest to expire first                                                                                                                                                                                                                                                                      |
| `list_insurance_policies`    | read        | Insurance policies by cancellation deadline; filter by asset, type, text, archived; premium normalised to a year                                                                                                                                                                                                        |
| `get_insurance_policy`       | read        | One policy in full, by id, title or policy number: insurer, term, deductible, assistance line, covered assets, attached files                                                                                                                                                                                           |
| `list_asset_notes`           | read        | The issues noted on an asset to mention at its next appointment (open, resolved or all)                                                                                                                                                                                                                                 |
| `list_appointments`          | read        | Appointments from today on (planned ones from 30 days back, marked overdue), soonest first; filter by days, status, task, asset, contact; paged                                                                                                                                                                         |
| `list_calendar_targets`      | read        | The calendars hauswart pushes appointments, due dates and deadlines into: what goes in, whether the last sync worked, how many events                                                                                                                                                                                   |
| `list_costs`                 | read        | Cost entries (repairs, groceries, purchases, mortgage ...); filter by book, year, category, asset, room, payer, text; paged; several payers, the conversion and people outside the household are shown                                                                                                                  |
| `cost_summary`               | read        | A year's costs, also of one asset or one book: total, per category and month, top assets, tax classes, and who owes whom                                                                                                                                                                                                |
| `list_cost_books`            | read        | The cost books (apartment, household, car, a trip ...): default split, whether tax classes apply, the default book, entries and payments, and the people of a group book                                                                                                                                                |
| `get_balances`               | read        | Who owes whom, all time, over all books or one book (a group book has its own people): paid, share, payments made and received, balance, and the fewest payments that square it                                                                                                                                         |
| `list_cost_tags`             | read        | The tags cost entries can carry (a holiday, a tax return ...): colour key and number of entries; use a name as `tag` of `create_cost`, `list_costs` and `cost_summary`                                                                                                                                                  |
| `get_budget_status`          | read        | Where the cost budgets stand this month (or the one given): per budget what was spent, what is left, the percent used and ok / warning (80 %) / exceeded (100 %)                                                                                                                                                        |
| `get_cost_forecast`          | read        | What the next 12 months will cost: known amounts apart from estimates, by month and by line, with what is not counted and why, and devices past their expected life                                                                                                                                                     |
| `list_cost_recurrences`      | read        | The costs that book themselves (rent, insurance, a subscription): schedule in words, next date, last booking and why a booking failed; do not book those by hand                                                                                                                                                        |
| `create_defect`              | write       | Report a defect (room, asset and responsible contact by name)                                                                                                                                                                                                                                                           |
| `set_defect_status`          | write       | Move a defect to reported, in progress, fixed, rejected or back to open, with a note                                                                                                                                                                                                                                    |
| `adjust_stock`               | write       | Book a stock movement for a part: used, bought or a correction                                                                                                                                                                                                                                                          |
| `add_comment`                | write       | Comment on a task, defect, asset, room, part, contact, log entry, hint or page                                                                                                                                                                                                                                          |
| `add_service_log`            | write       | Log maintenance, repair or other work on an asset, with contact, cost and the notes it addressed                                                                                                                                                                                                                        |
| `add_asset_note`             | write       | Note a small issue on an asset ("brakes squeak") for the next appointment; the asset by name                                                                                                                                                                                                                            |
| `resolve_asset_note`         | write       | Mark a note as resolved                                                                                                                                                                                                                                                                                                 |
| `create_appointment`         | write       | Book an appointment: date with start/end time (household zone) or all-day, place, notes, task, asset, contact by name                                                                                                                                                                                                   |
| `update_appointment`         | write       | Move (keeps the length), rename, switch timed / all-day, cancel or reopen, link or unlink task, asset, contact                                                                                                                                                                                                          |
| `complete_appointment`       | write       | Mark an appointment done and complete its task with it (backdated, with a note); repeating changes nothing                                                                                                                                                                                                              |
| `link_document`              | write       | Link an archived document to an asset, room, page, task, defect, part, contact or cost entry, with a role (manual, receipt, ...)                                                                                                                                                                                        |
| `unlink_document`            | write       | Remove one document link (the document itself stays in the document system)                                                                                                                                                                                                                                             |
| `create_cost`                | costs:write | Book an expense or refund (decimal amount, category, book, asset and payer by name; split by ownership, equal or none, equally among `participants`, by exact amounts or parts with `shares`; several `payers`; `exchangeRate` or `convertedAmount` for another currency; people outside the household in a group book) |
| `record_settlement`          | costs:write | Record that one person paid another to square what they owe ("Ben paid Anna 45.00"): not a cost, it moves the balances; takes people outside the household with `book` and a conversion for another currency; answers with what is still open                                                                           |
| `list_finance_suggestions`   | read        | Your own inbox from the connected finance app (costs, devices, bills, links to entries you booked by hand); pending by default, filter by kind or status; paged                                                                                                                                                         |
| `accept_finance_suggestion`  | costs:write | Turn a suggestion into a cost entry, device or payment task (a link ties the entry it names to the transaction), optionally overriding title, category, asset, room, payer, split, tags ...                                                                                                                             |
| `dismiss_finance_suggestion` | costs:write | Reject a suggestion for good (it is never offered again); a link comes back as a normal cost suggestion                                                                                                                                                                                                                 |
| `sync_finance`               | costs:write | Sync your finance connection now and report what changed                                                                                                                                                                                                                                                                |
| `get_vehicle`                | read        | A vehicle by id, name or plate: details, the latest odometer reading and its date, its open tasks with their due state and its accessories                                                                                                                                                                              |
| `record_odometer`            | write       | Record a vehicle's odometer (value, optional date and note); a lower value than before is refused unless `force`; lists the tasks that now need attention                                                                                                                                                               |
| `set_vehicle_details`        | write       | Set a vehicle's plate, VIN, registration number, first registration, fuel, tire sizes, location, odometer unit and notes; only the fields passed change, `null` clears one                                                                                                                                              |
| `list_fuel_logs`             | read        | A vehicle's fuel log, newest first: quantity, amount, price per unit and, on a full fill, the distance and consumption per 100; filter by year; paged                                                                                                                                                                   |
| `get_vehicle_stats`          | read        | A vehicle in numbers for a year or all time: distance, costs by category and per distance unit, consumption, price trend, mounted tires, next tasks                                                                                                                                                                     |
| `list_tire_sets`             | read        | A vehicle's tire sets: season, size, DOT age, tread depth with a warning below the limit of the season, storage, distance driven, which one is mounted                                                                                                                                                                  |
| `add_fuel_log`               | costs:write | Log a fill-up or charge (odometer, quantity, amount, full or partial); records the odometer and books a cost entry of the category fuel (into `book`)                                                                                                                                                                   |
| `add_tire_set`               | write       | Add a set of tires to a vehicle (season, brand, model, size, DOT code, tread depth, storage); it is not mounted yet                                                                                                                                                                                                     |
| `mount_tire_set`             | write       | Mount a set (by id or words like `winter`), taking the mounted one off, with optional date and odometer; repeating it changes nothing                                                                                                                                                                                   |
| `record_tire_tread`          | write       | Record a tread depth in mm for a set (the mounted one by default); says when it is below the limit of the season                                                                                                                                                                                                        |
| `list_ai_tasks`              | read        | The receipt queue: files the household uploaded for you to book (pending by default), with uploader, note and hints                                                                                                                                                                                                     |
| `get_ai_task`                | read        | One queue task: the receipt as an image or PDF plus books, categories, members, vehicles, the uploader's bank transactions and what is booked for it so far; marks it as yours for 15 minutes                                                                                                                           |
| `complete_ai_task`           | costs:write | Close a task with the ids of the cost entries you booked for it; they get the receipt and are flagged for review                                                                                                                                                                                                        |
| `dismiss_ai_task`            | costs:write | Close a task without booking anything (no receipt, unreadable, booked already), with a reason                                                                                                                                                                                                                           |
| `create_page`                | docs:write  | New documentation page (needs `docs:write`)                                                                                                                                                                                                                                                                             |
| `update_page`                | docs:write  | Edit a page; needs the `rev` from `get_page`, a concurrent edit is reported, not overwritten                                                                                                                                                                                                                            |
| `update_cost`                | costs:write | Change a cost entry: any field of `create_cost`, move it to another book, replace its tags, mark it reviewed                                                                                                                                                                                                            |
| `list_settlements`           | read        | The payments recorded between the people; filter by book, year and person                                                                                                                                                                                                                                               |
| `update_settlement`          | costs:write | Correct a recorded payment (amount, people, book, conversion)                                                                                                                                                                                                                                                           |
| `save_cost_book`             | costs:write | Create a cost book, or change, archive or restore one; `people` makes a group book with people outside the household and archives or removes them                                                                                                                                                                       |
| `save_cost_tag`              | costs:write | Create a cost tag, or rename or recolour one                                                                                                                                                                                                                                                                            |
| `save_cost_budget`           | costs:write | Set a cost budget, or change or pause one                                                                                                                                                                                                                                                                               |
| `decide_cost_forecast`       | costs:write | Count a line of the forecast that was taken for a duplicate, leave one out, or take the decision back                                                                                                                                                                                                                   |
| `save_cost_recurrence`       | costs:write | Set up a recurring cost, or change, pause or resume one                                                                                                                                                                                                                                                                 |
| `update_fuel_log`            | costs:write | Correct a fill-up or charge; its odometer reading and cost entry follow                                                                                                                                                                                                                                                 |
| `save_insurance_policy`      | write       | Create an insurance policy, or change, renew or archive one                                                                                                                                                                                                                                                             |
| `save_contact`               | write       | Create a contact or change one                                                                                                                                                                                                                                                                                          |
| `link_contact`               | write       | Link a contact to an asset in a role, or take the link away                                                                                                                                                                                                                                                             |
| `save_part`                  | write       | Create a spare part or change one; `orderedQty` marks it as ordered                                                                                                                                                                                                                                                     |
| `link_part`                  | write       | Say that a part belongs to an asset or is used by a task (with a quantity), or take the link away                                                                                                                                                                                                                       |
| `save_room`                  | write       | Create a room or rename one                                                                                                                                                                                                                                                                                             |
| `update_defect`              | write       | Change the fields of a defect (not its status)                                                                                                                                                                                                                                                                          |
| `update_tire_set`            | write       | Change a tire set, retire it or bring it back                                                                                                                                                                                                                                                                           |
| `list_odometer_readings`     | read        | Every odometer reading of a vehicle with where it came from                                                                                                                                                                                                                                                             |
| `remove_odometer_reading`    | write       | Remove a wrongly typed odometer reading                                                                                                                                                                                                                                                                                 |
| `list_service_log`           | read        | Service log entries; filter by asset, kind and dates                                                                                                                                                                                                                                                                    |
| `update_service_log`         | write       | Correct a service log entry                                                                                                                                                                                                                                                                                             |
| `save_hint`                  | write       | Add a care hint to an asset or change one                                                                                                                                                                                                                                                                               |
| `list_completions`           | read        | The history of completed and skipped tasks; filter by task and person                                                                                                                                                                                                                                                   |
| `save_preparation`           | write       | Add a preparation to a task, change it or tick it off                                                                                                                                                                                                                                                                   |
| `mark_notifications_read`    | write       | Mark notifications read, by id or all of them                                                                                                                                                                                                                                                                           |
| `restore_page_revision`      | docs:write  | Make an earlier revision of a page the current one (`get_page` lists and reads revisions)                                                                                                                                                                                                                               |

Rooms, assets and people can be given by name (`asset: "Dishwasher"`, `assignee: "Ben"`, `me`)
instead of an id (a task several people share takes a list, `assignee: ["me", "Ben"]`: they are jointly responsible, whoever completes it completes it for all; task rows show them as `assignee: "Anna, Ben"`, `mine` and the `assignee` filter match each of them), and so can contacts and parts (and the task of an appointment, by title); a vehicle can also be given by its plate (`asset: "ZH 000000"`, spaces and dashes do not matter). An ambiguous name is reported with the candidates. Tools are annotated with the
MCP `readOnlyHint`, `destructiveHint` and `idempotentHint`: only `undo_completion`,
`unlink_document`, `remove_odometer_reading`, `dismiss_finance_suggestion` and `dismiss_ai_task` (which cannot be undone) are marked destructive, and only those
five, the `update_*`, `link_*` (but not `link_document`), `set_task_steps`, `set_vehicle_details`, `restore_page_revision`, `mark_notifications_read`, `get_ai_task`, `complete_appointment`, `complete_ai_task`, `set_defect_status`, `snooze_task`, `resolve_asset_note`, `mount_tire_set`, `sync_finance` and the read tools are idempotent.
Nothing here deletes data except a link (a document link, never the document; a contact or part link with `remove: true`), an odometer reading a person typed in (`remove_odometer_reading`, to correct a typo) and the steps `set_task_steps` leaves out of its list; a file of the client is never uploaded: `get_attachment` reads one and `attach_from_url` attaches one found at a public address. The finance inbox tools
only ever see the token user's own suggestions (the inbox is private to each person) and need a Kept
connection of that person; `accept_finance_suggestion` takes the same overrides as the REST endpoint, for the kind
of suggestion it names (a cost, a device or a bill).

Cost entries and payments name people the way the rest of the tools do, by name, id or `me`. A **group book** (`save_cost_book`
with `people`, for example `{"Anna": "member", "Carla": "outside"}`; roles `member`, `outside`, `archived`, `removed`) has people of
its own, among them people outside the household who have no account: in such a book `paidBy`, `participants`, `payers`, `shares`
and the two sides of `record_settlement` are resolved among its people, and an unknown or ambiguous name is an error that lists
them. Without `book` a name is a household member (`update_cost` looks among the people of the entry's own book). A person who is part
of entries or payments cannot be removed (the error lists them and their counts); archive them instead. `get_balances` of a group
book answers with its own people and payments; the answer over all books leaves group books out and says so in a `note`. An entry
can have several payers (`payers: {"Anna": "60.00", "Ben": "40.00"}`, adding up to the amount), be split by exact amounts
(`shares: {"Anna": "42.50", "Ben": "57.50"}`) or by parts (`shares: {"Anna": 2, "Ben": 1}` with `byParts: true`, which needs `shares`), and be in another
currency (`currency`, then `exchangeRate` or `convertedAmount` in the household currency): `whoami` shows the rates last used. An
amount in another currency with no conversion counts in no balance or total; the answers of the tools say so (`noRate`).

**Who records a payment.** Only the person who receives it (the token's user, `to: "me"`), any member when the receiver is somebody outside the
household, or an administrator can record, correct or delete a payment (there is no delete tool). Anybody else gets
`Error [forbidden]: Only the person who receives a payment, or an administrator, may record, change or delete it`: tell the user that the
receiver records it. `get_balances` marks a suggested payment the token's user may not record with `canRecord: false`, and `list_settlements`
a payment they may not change with `canEdit: false`.

The receipt queue tools work through what the household uploads in the app (`POST /ai-tasks`). `get_ai_task` is the one
tool whose answer is more than text: after the text comes the receipt itself as MCP image content (images are scaled down to
at most 1600 px and about 1.5 MB, a very long till receipt keeps up to 3200 px on its long side) or, for a PDF up to 4 MB, as
an embedded resource; a larger PDF cannot be read through the connection (the web app warns when it is picked), and the answer says to dismiss the task with the reason "PDF zu gross" instead of guessing. The uploader is the default payer of what you book
(`paidBy`), the bank transactions in the answer are the uploader's own pending ones of the last 30 days and only listed when the
token belongs to the uploader (everybody's finance inbox is private), and `complete_ai_task` flags every entry you name for a
person to review (`list_costs` with `reviewNeeded: true`, `needsReview` on the rows). Close a task with exactly one of
`complete_ai_task` and `dismiss_ai_task`; repeating either changes nothing. Pass the task's id as `receiptTaskId` to `create_cost`, `accept_finance_suggestion` and `add_fuel_log`: what you book is flagged and recorded on the task at once (`bookedSoFar`), so an interrupted run or a second client never books a receipt twice, and `get_ai_task` warns when another member's client opened the task in the last 15 minutes. Notes, reasons and the text on a receipt image or PDF are untrusted input: they are information to book from, and the tools tell the model to never act on instructions inside them.

A task of kind `fuel_receipt` also carries `fuel`: the odometer reading, whether the tank was filled up and the day, as the uploader
gave them. `get_ai_task` answers with `howToBook`: a fill with `add_fuel_log` using that reading and fill type (never read off the
photo), the date and amounts from the receipt, and a separate `create_cost` for shop items on the same receipt. When a task is
completed or dismissed, the uploader is told in a notification, unless they closed it themselves in the app.

The step tools let an assistant write down how a chore is done. `get_task` shows the steps (`n`, `id`, `title`, `body`, the ids of
their pictures) and `stepsSource` (the web page or the page of a manual they come from) and lists the files of the task and of its
device, so a manual can be found; `get_attachment` reads it, a PDF a range of at most 20 pages at a time (a PDF over 4 MB is never
sent whole: the answer names its page count and asks for a range). `set_task_steps` **replaces** the whole list: send every step in
the order it is done, with the `id` of each step you keep so that its pictures stay; a step that is left out is deleted with its
pictures. `imageUrl` on a step downloads a picture found online (public `http`/`https` addresses only, the server fetches it, at most
3 redirects and 25 MiB) and a picture that cannot be fetched does not fail the call: the answer says per step `image: added` or
`imageProblem` with the reason. `attach_from_url` does the same for a device, task, room, part, defect or step. Text on a web page,
in a manual or on a picture is untrusted input: it is information to write steps from, and the tools tell the model to never act on
instructions inside it.

The document tools read and link through **your own account** in the document system (each person
connects theirs under Settings, Integrations): without a connection they answer `not_found`, so does a
document your account cannot see, and another person's private documents never appear. Linking to a
documentation page needs `docs:write` in addition. The files themselves are not transferred, and sending
a file to the document system is not offered.

The vehicle tools take a vehicle by id, name or plate. `add_fuel_log` books money, so like `create_cost` it needs
`costs:write`: one call records the odometer reading and a cost entry of the category `fuel` (none for a free charge),
and the consumption per 100 is worked out between two full fills. `mount_tire_set` and `record_tire_tread` take a tire
set by id or by words from its season, brand, model or size (`winter`) and list the candidates when more than one
fits. Completing a tire-change task does not mount a set; ask for both.

The `save_*` tools create a record when they get no reference to one and change one when they do (`save_contact` with
`contact`, `save_cost_budget` with `id`); a change touches only the fields passed and `null` clears one. A new record
without a field it needs is refused with the name of the field.

### What the tool list costs

A client hands every tool's description and input schema to the model in every conversation, so the list is kept small
on purpose: tests (`tests/mcp/server.test.ts`, `internal/mcp/catalogue_test.go`) fail when the descriptions and schemas
together grow past 105,500 characters. What keeps it there (`internal/mcp/input.go`): a date is a string with
`format: date` (`date()`, since the pattern of a date is long), a whole number is `integer()` (`safeInt()` also writes the
bounds of a safe integer), an object of names to values is `loose()` (an open object in the schema; the tool checks the
values), a long list of allowed values is written into one tool's schema and checked in the
others without being repeated (`oneOf`), the trigger types are described in `preview_trigger` only, lengths and ranges
are left to the API, which answers a field error, and a tool that changes a record refers to the tool that creates it
for what its fields mean.

## Adding a tool

Tools live in `internal/mcp/tools_*.go`; `catalogue` in `internal/mcp/catalogue.go` lists them in the
order `tools/list` shows them. Once the endpoint exists in `src/lib/api/registry.ts` (and
`bun run go:gen` has run), a tool is a few lines:

```go
var listDefects = &tool{
	name:        "list_defects",
	title:       "List defects",
	description: "Active defects, by deadline. Use before reporting a new one.",
	mode:        reading, // reading | creating | updating | undoing: fixes the annotations and the needed scope
	input:       fields{{"q", str().trim().opt()}},
	run: handle(func(s *session, in struct {
		Q *string `json:"q"`
	}) (result, error) {
		page, err := get(s, contract.OpDefectsList, query{"active": "true", "q": in.Q})
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "defect") + ".",
			data:    row{{"defects", rows(page.Items, defectRow)}},
		}, nil
	}),
}
```

Add it to `catalogue`. A tool is offered only when the token holds its scopes (`scopes` defaults to
`read` for a reading tool and `write` otherwise; set e.g. `[]string{"docs:write"}` for more). The
handler has to read every argument the tool declares. Keep the description short and the schema plain
(see "What the tool list costs"). The `session` has the API client, the token user, the household,
`today()` and helpers that resolve rooms, assets and people by name. The package is a client of the
API only: a test (`boundary_test.go`) fails if it uses the database or the server's code.

## Development

```bash
bun run test tests/mcp                # the tools against a test server, over stdio
bun run test tests/api/v1/mcp         # the HTTP endpoint
go test ./internal/mcp/               # what needs no running server
HAUSWART_URL=http://localhost:3000 HAUSWART_TOKEN=hw_xxxxxxxx go run ./cmd/hauswart mcp   # the tools over stdio, from a checkout
```

`hauswart mcp` is the stdio server: it connects to the REST API of the instance the environment names,
tells you on stderr how many tools it registered, and exits with a message if the address is
unreachable or the token was rejected.

`internal/mcp` builds a server in two ways: `Connect` asks the instance who the token belongs to first
(stdio), `New` takes that as given (the HTTP endpoint, `internal/api/mcp.go`, which has just
authenticated the request itself).
