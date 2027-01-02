# Source map

Where things live, file by file. `CLAUDE.md` has the short version; the behaviour of each domain is in
`.claude/rules/`.

```
cmd/hauswart/                    the program: main.go (`serve`, `mcp`, `health`, `version`), jobs.go (registers the adapters and lists what recurs)
cmd/testserver/                  the server the API tests start; core.go, hooks.go, calendars.go: what only a test may call
embed.go                         embeds the migrations, messages/{de,en}.json and docs/openapi.json
internal/contract/               generated from src/lib/api by `bun run go:gen` (types, schemas, endpoints, enums, constants); custom.go: refinements and transforms
internal/schema/                 runs those schemas with Zod's messages; `Opt[T]`: absent, null or set
internal/row/                    generated from drizzle/schema.ts: a type per table
internal/db/                     SQLite (WAL, foreign keys): sessions, `Tx`, query helpers; migrate.go: the migration runner with its safety copy (see `migrations.md`);
                                 watch.go: what a transaction changed, row by row, and who for (`Origin`)
internal/app/                    `Ctx` (database session, `Now`, `Today`, caller), API errors
internal/api/                    HTTP side of /api/v1: bind.go (who may call, body and query, CSRF, errors), shapes.go, idempotency.go (the
                                 `Idempotency-Key` header), security.go, system.go, context.go, and one file of bindings per area
internal/web/                    everything outside /api/v1: http.go (the limits for silent clients), server.go (headers, origin check, gate), app.go (the embedded web app), manifest.go, feed.go
                                 (iCal), guest.go + templates/ (the /g pages)
internal/auth/                   users, passwords, sessions, API tokens, sign-in limits (limiter.go), two-factor (totp.go, codes.go), passkeys
internal/config/, clock/, logs/, secrets/   settings from the environment; the time the server works as of; one JSON object per log line;
                                 AES-256-GCM and signing with HAUSWART_SECRET_KEY
internal/core/                   the domain services, one package; a file's name starts with its domain
  core.go, wire.go, events.go, seams.go      general helpers; row -> API type; in-process domain events; registries the adapters fill
  activity*.go                   the activity log: activity_tables.go (what is kept of each table), activity_record.go (rows -> entries), activity.go (reading)
  household, rooms, assets, contacts, floorplans, assetnotes, servicelog, hints, warranties, sync, backup   one file each
  tasks*.go                      CRUD, evaluator, completions, preparations, steps, dashboard, scheduler
  notifications*.go              in-app notifications, generation, deliveries, preferences, one-time actions, texts
  signals*.go, connections.go    readings of connected systems, watch list, ingest, reactions, worker; connections to outside systems
  calendar*.go, calendarsync*.go  iCal feeds and entries; pushing items into a connected calendar (see "Calendar sync")
  appointments.go, comments.go, defects*.go, parts*.go, insurance.go, emergency.go, aitasks.go (the receipt queue)
  attachments*.go, docs_*.go, search*.go     attachments (and from a web address, previews); documentation pages and notes; the FTS5 search
  documents*.go                  the document provider seam, cache, links, uploads, suggestions, warranty
  guestaccess.go, guestlinks.go, guestview.go   guest links
  vehicles*.go                   details, odometer, tires, fuel log, statistics, the 3D model
  finance*.go                    the finance-provider seam, the inbox, bill tasks, matching entries with transactions
  costs*.go                      entries, split, people and payers, conversion, books, move, summary, balances, settlements, CSV, tags, budgets, recurrences, forecast
  costs_import*.go               the spreadsheet import: service, rows, cells, headers, persons, booking (see "Importing cost entries from a spreadsheet")
internal/engine/, dates/, money/, vehicles/   what needs no database: the due-date engine, dates, amounts and splits, fuel and tire figures
internal/forecast/               pure: how often payments repeat, how long devices last, which lines of the cost forecast mean the same payment
internal/js/, i18n/, collate/, ical/   what JavaScript does differently; the messages; German sorting; the iCalendar writer
internal/files/, pdf/, markdown/  file store, sniffing, images (colours.go: colour profiles, cutoff.go: files that end early), previews, PDF pages; the printed A4 sheets; Markdown -> sanitized HTML
internal/sheet/                  reads an uploaded xlsx, xls or CSV (see `costs-import-parser.md`)
internal/process/                runs a job on hostile input in the program started again, under kernel limits, a memory watch and a time limit
internal/netguard/               which addresses the server may connect to, and the strict download of a public file
internal/push/                   web push: keys and encryption, the devices of a person, the channel; the iPhone app: apple.go (Apple's key, the `app_push` channel), phones.go
internal/homeassistant/, paperless/, kept/   optional adapters: they register with the seams of core; core never names them
internal/mcp/                    the MCP server (`POST /api/v1/mcp` and `hauswart mcp`), a REST client: server.go, tool.go, resolve.go, one tools_*.go per domain;
                                 mcp/README.md is the setup guide
internal/jobs/                   runs what recurs
internal/golden/                 replays recorded calls in Go tests
drizzle/                         schema.ts (the Drizzle schema, one file, every table has created_at/updated_at) and the generated migrations
src/lib/api/enums.ts             roles, locales, token kinds — client-safe constants
src/lib/api/features.ts          `API_FEATURES`: what the server can do beyond the first API, sent as `features` by `GET /household` (see `sync.md`)
src/lib/api/scopes.ts            scope enum (read, write, docs:write, costs:write, ha:action, admin)
src/lib/api/errors.ts            stable error codes + ApiError
src/lib/api/schemas/             Zod request/response schemas per domain — the contract, client-safe
src/lib/api/registry.ts          defineEndpoint() + `endpoints`: method, path, schemas, auth, scopes
src/lib/api/client.ts            createApiClient(fetch, baseUrl?, {token?}) -> api.call(endpoint, input)
src/lib/api/browser.ts           `api`: the client for event handlers in the browser
src/lib/api/openapi.ts           registry -> OpenAPI 3.1; `bun run openapi` writes docs/openapi.json
src/lib/dates.ts                 YYYY-MM-DD date math + time-zone helpers (client-safe)
src/lib/money.ts                 minor-unit money type, parsing/formatting, ownership shares
src/lib/tasks/assignees.ts       the people a task is the responsibility of, read from the API (list, else the single assignee; client-safe)
src/lib/tasks/engine/            client-safe: types.ts (the trigger schema and the engine's types), shown.ts (the date a task is shown with); the
                                 due-date engine itself is internal/engine
src/lib/hosts.ts                 host allow-list entries: normalisation + exact matching (client-safe)
src/lib/insurance/policy.ts      premium per year and the cancellation deadline (pure, client-safe)
src/lib/appointments/when.ts     when an appointment takes place (timed instants or all-day dates), the 14-day limit, start/end instants (pure, client-safe)
src/lib/appointments/            client-safe UI logic next to it: format.ts (wording in the household zone), list.ts (views, filters, day groups),
                                 form.ts (draft -> request bodies), labels.ts; see "Appointments in the web app"
src/lib/activity/                the activity log in words: labels.ts, values.ts, choices.json (choice -> message prefix, also for the apps), filters.ts
src/lib/calendar-sync/           client-safe UI logic for calendar targets: form.ts (draft -> request bodies, PATCH diff), stats.ts, health.ts,
                                 labels.ts, errors.ts, providers.ts; see "Calendar sync in the web app"
src/lib/floor-plans/             client-safe plan geometry (toPlan / toShape, onFloor, area, label point); the web's drawing.ts (wall cuts, door swing, label
                                 and marker placing), view.ts (what the page's address shows), arrange.svelte.ts (saving moved shapes), links.ts, labels.ts, load.ts
src/lib/vehicles/                client-safe: odometer.ts (`odometer:<asset id>` key helpers), tires.ts (tread limits,
                                 DOT age, distance per set), templates.ts (task bodies), template-mark.ts (the mark on their tasks, the template ids)
src/lib/garage/                  client-safe logic of the Garage pages (see "Garage"): parts.ts (the `?part=` values, labels, icons), links.ts (`garageHref`, `newAccessoryHref`, ...),
                                 status.ts (the status line of each part, pure), accessories.ts (what the panel lists, what the link dialog offers, the form's vehicle choices),
                                 load.ts (`loadVehicleExtras` (the model's DTO included), `loadAssetExtras`, `loadLatestBills`, `loadAccessories`, `loadVehicles`),
                                 the 3D model, pure and table-tested without three: explode.ts (where a part moves to), model-parts.ts (menu part <-> model part, `guessParts`, the draft's helpers),
                                 model-errors.ts (every refusal worded), model-labels.ts, viewer-theme.ts (accent from `--brand`)
src/lib/garage/viewer/           the framework-free 3D viewer core (see "3D viewer" in the Garage rules): `createCarViewer(canvas, options)` in car-viewer.ts and what it is built from
                                 (load-model.ts, visuals.ts, dispose.ts, names.ts, camera.ts, motion.ts, pick.ts, types.ts, index.ts); the only code that imports three
mobile/viewer/                   the 3D view of the mobile apps' web view: page.ts (the page script), bridge.ts (the message protocol over the viewer core, no three, tested), template.html,
                                 build.ts (`buildViewerHtml`: one self-contained HTML file); `bun run mobile:viewer` (mobile/scripts/build-viewer.ts) writes it to the Android assets and the iOS bundle;
                                 viewer-bundle.test.ts fails when either copy is stale (see "The 3D view" in mobile/CLAUDE.md)
src/lib/costs/exchange.ts        client-safe: exact conversion of an amount into the household currency with a typed rate (BigInt), implied rate, `householdAmount`
src/lib/costs/                   client-safe: recurrence.ts (the rule of a recurring cost, pure), names.ts (`nameKey`, how names of tags and books are compared); client-safe UI logic of the costs pages: books.ts (book choice, icons), book-memory.ts, filters.ts, form.ts (draft ->
                                 request bodies), balances.ts (wording), settlements.ts (drafts, bodies, filters, `canSwapParties`), settlement-rights.ts (`mayRecordPayment`: who may record, change or delete a payment, the server's rule for the forms), load.ts, categories.ts (what was used most), split-choice.ts (the one
                                 list of ways to divide), save-errors.ts, receipt-form.ts (receipt draft -> body, its key), receipts.ts (queue page helpers), tags.ts (colours, choosing, names), budgets.ts
                                 (view, display, form), recurrences.ts (rule wording, preview, drafts, bodies), recurrence-controls.svelte.ts (pause, resume, book now),
                                 forecast.ts, forecast-values.ts (the forecast page: groups and words; the fields for years and prices),
                                 matches.ts (what the form asks the bank for), shares.ts (percent shares: parse, check, preview), custom-split.ts (the custom
                                 split typed in percent or as amounts: switching, rest, spread, view; the apps' CustomSplit.kt rules), import-form.ts (the
                                 import page's form -> `options`, echoed mapping + overrides, column edits, questions, refusals), people.ts (the one person-id space:
                                 members and people outside the household, `peopleOf`, `personRef`), payers.ts (several payers: inputs, status, requests, the PATCH echo rule),
                                 exchange-form.ts (rate / amount charged: view, requests, prefill), entry-display.ts (payers line, conversion line, no-rate), spend.ts (what the
                                 household spent: conversion and the members' part of a group book), book-people.ts (the people section of the book form: draft, checks, requests,
                                 the 409 of people who cannot be left out), book-change.ts (what a form keeps when its book changes), move.ts (move dialog wording), import-labels.ts (labels of
                                 every import enum and refusal), import-queue.ts (`LatestOnly`: one request at a time, latest answer only, the budget wait),
                                 import-page.ts (the import page's decisions: stale, why booking is off, which refusals clear, sheets offered, issue counts, done wording with the years); see "Costs in the web app", "Receipts and the review flag in the
                                 web app", "Tags, budgets, recurring costs and bank matching in the web app", "The custom split typed as amounts",
                                 "Payers, parts, other currencies and people outside the household in the web app" and
                                 "Importing a spreadsheet"
src/lib/attachments/             client-safe upload logic: files.ts, list.svelte.ts, upload.ts (XHR with progress), receipt-file.ts (checks and the HEIC
                                 decision), receipt-convert.ts (the canvas conversion, browser only)
src/lib/push/                    web push in the page: plan.ts (what this browser can do, when to renew; pure), browser.ts (subscribe, renew, end)
src/lib/pwa/                     client-safe PWA parts: colors.ts (theme colours, tested against app.css), worker.ts
                                 (the service worker's whole behaviour; see "Installable app"), skip.ts (the chunk of the 3D viewer, which the worker does not precache), push.ts (the push message, its notification and buttons);
                                 the worker itself is src/service-worker/index.ts, `virtual:precache-skip` comes from scripts/service-worker-precache-skip.ts
src/lib/components/costs/import/ the import page's parts: file, overview (sheet, header row), header picker, mapping, defaults, unmatched texts, summary,
                                 issues, rows (one `ImportRow` each), done; the page is src/routes/(app)/costs/import
src/lib/components/markdown/     note-text (`NoteText`: the server's sanitised HTML of a note, comment or description, else its plain text)
src/lib/components/floor-plans/  floor-plan-drawing (the SVG), plan-view (whole plan, arranging), room-view (devices, placing), the two dialogs, the room
                                 page's card and the device page's link; the page is src/routes/(app)/rooms/plan
src/lib/components/garage/       car-card, car-stage (the viewer or the photo), car-viewer (loads the core with a dynamic import), model-dialog (upload, assign, delete), model-parts-editor,
                                 part-menu, latest-bills-card, accessories-panel (the car's accessories), link-accessory-dialog
src/lib/testing/                 useTestDB, createTestUser/Token, callRoute (against the Go test server: go-server.ts, core.ts, adapters.ts), authenticator.ts (a passkey device in software), fake-web.ts (a web server on 127.0.0.1 for tests that fetch an address), fixtures/ (spreadsheets.ts: xlsx, xls and CSV
                                 built in code for the import tests; glb.ts: binary glTF files built in code, `sampleGlb`, `glbBytes`, `glbFromChunks`)
scripts/seed/import.ts           seed importer (through the REST API); CLI in scripts/seed.ts, data in seed/;
                                 scripts/demo.ts fills an empty server with a whole invented household
scripts/site-shots.ts            the website's screenshots and og.png (`bun run site:shots`); site/household.ts adds what only the website
                                 shows to the demo, site/car.ts draws the 3D model of its car
kit.config.ts                    SvelteKit options (paths, csp, serviceWorker, `adapter-static`); vite.config.ts spreads them into the plugin
src/hooks.server.ts              for `bun dev` and the build only: the language of the prerendered /offline pages
src/routes/{login,setup}         the only pages that exist outside the app shell; they call the API
src/routes/offline/              the installable app's offline page: public, no user data (see "Installable app")
src/routes/(app)/                pages; they read and write through the typed client
tests/api/, tests/mcp/           route and MCP tool tests, sent to the Go test server
docs/openapi.json                generated; commit it with every contract change
messages/{de,en}.json            Paraglide messages (ICU); src/lib/paraglide is generated, gitignored
```
