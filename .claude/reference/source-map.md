# Source map

Where things live, file by file. `CLAUDE.md` has the short version; the behaviour of each domain is in
`.claude/rules/`.

```
src/lib/api/enums.ts             roles, locales, token kinds — client-safe constants
src/lib/api/features.ts          `API_FEATURES`: what the server can do beyond the first API, sent as `features` by `GET /household` (see `sync.md`)
src/lib/api/scopes.ts            scope enum (read, write, docs:write, costs:write, ha:action, admin)
src/lib/api/errors.ts            stable error codes + ApiError
src/lib/api/schemas/             Zod request/response schemas per domain — the contract, client-safe
src/lib/api/registry.ts          defineEndpoint() + `endpoints`: method, path, schemas, auth, scopes
src/lib/api/client.ts            createApiClient(fetch, baseUrl?, {token?}) -> api.call(endpoint, input)
src/lib/api/browser.ts           `api`: the client for event handlers in the browser
src/lib/api/openapi.ts           registry -> OpenAPI 3.1; `bun run openapi` writes docs/openapi.json
src/lib/server/api/bind.ts       bind(endpoint, handler): authn/authz, scopes, CSRF, Zod, the `Idempotency-Key` header, errors
src/lib/server/api/handlers/     handlers: ({ ctx, params, query, body, event }) -> response body
src/lib/server/auth/             sessions, passwords (+ change-password.ts), login + rate limits, API tokens, guards, routing,
                                 two-factor.ts + totp.ts (codes of an authenticator app, recovery codes), passkeys.ts + passkey-challenges.ts,
                                 origin.ts (cross-site write check for everything outside /api/v1)
src/lib/server/users/            user service (create, first admin, update, profile)
src/lib/server/<domain>/         services: plain functions, no HTTP types
src/lib/server/docs/markdown*.ts markdown -> sanitized html; async variants run marked in a worker (see `auth-api.md`)
src/lib/server/docs/pages.ts     documentation pages: CRUD, rev concurrency, revisions, backlinks, cached renderings
src/lib/server/docs/render.ts    page rendering for members/guests, link resolution, `{token}` placeholder
src/lib/server/docs/note-html.ts the HTML of notes, descriptions and comments (comment profile): `renderNote`, the `plainNoteHtml` fallback, `noteHtml` with its in-process cache, `withNoteHtml`, `inTurn` (see `parts-defects-comments.md`)
src/lib/server/files/            content-addressed file store, image pipeline, sniffing, serving headers (see `docs-attachments-search-backup.md`); preview.ts: the smaller copy of an
                                 image an assistant reads (`previewSize`, `previewImage`); pdf-pages.ts: `readPdf`, the page count and page ranges of a PDF, read in a process of its own (pdf.child.ts over pdf-core.ts, the only code that uses pdf-lib);
                                 `putCheckedFile` (store.ts) stores bytes a feature checked itself: the 3D model of a vehicle
src/lib/server/attachments/      attachment rows, owner registry, orphan sweeper (see `docs-attachments-search-backup.md`); from-url.ts (download a file from a public address and attach it),
                                 preview.ts (an attachment as an assistant reads it: scaled image, PDF whole or a range of pages); see `task-steps.md`
src/lib/server/search/           GET /search over the FTS5 index (`search_fts`, kept by triggers); match.ts: words inside others and typos
src/lib/server/backup/           daily VACUUM INTO backup + incremental mirror of the files directory
src/lib/dates.ts                 YYYY-MM-DD date math + time-zone helpers (client-safe)
src/lib/tasks/assignees.ts       the people a task is the responsibility of, read from the API (list, else the single assignee; client-safe)
src/lib/tasks/engine/            pure due-date engine (client-safe): evaluateTask, estimates, rotation, upcoming
src/lib/server/service.ts        ServiceContext {db, now}, notFound/conflict/invalidField, isUniqueViolation
src/lib/server/pagination.ts     opaque cursors: paginateArray (offset) and pageOf (keyset)
src/lib/server/household/        the singleton household row: name, time zone (follows HAUSWART_TZ), settings
src/lib/server/idempotency/      the `Idempotency-Key` header of POSTs: keys.ts (`claimKey`, `completeKey` and `releaseKey` which take the claim, `pruneIdempotencyKeys`; table
                                 `idempotency_keys`), digest.ts (`requestDigest`: what makes two requests the same, the caller's privileges included; `privilegesOf`); pruned by `auth/purge.ts` (see `sync.md`)
src/lib/server/sync/             `GET /sync/state`: state.ts (`TOPIC_TABLES`: which tables stand behind which topic, `NOT_SYNCED`, `syncState`: one token per topic
                                 from row counts and newest change times); state.test.ts holds the guard that every table is placed (see `sync.md`)
src/lib/server/floor-plans/      floor plans: shapes of rooms, places of assets, storing a scan (see floor-plans.md)
src/lib/floor-plans/             client-safe plan geometry (toPlan / toShape, onFloor, area, label point); the web's drawing.ts (wall cuts, door swing, label
                                 and marker placing), view.ts (what the page's address shows), arrange.svelte.ts (saving moved shapes), links.ts, labels.ts, load.ts
src/lib/server/rooms/            rooms CRUD, slugs; areas.ts takes the areas of a connected system over as rooms (see "Signals,
                                 integrations and delivery")
src/lib/server/assets/           assets (devices, plants, fixtures), slugs, QR slugs, archive, the vehicle an accessory belongs to
src/lib/server/tasks/            tasks CRUD, previewTrigger, evaluator (task_state cache), signals (provider seam),
                                 completions (complete/skip/undo/snooze), preparations, dashboard, stats, scheduler;
                                 steps.ts (the steps of a task and their source, replace-all), step-counts.ts (`stepCountSql`); see `task-steps.md`;
                                 assignees.ts (`assignedToSql`: whether a person is one of the current assignees, over `task_state`)
src/lib/server/notifications/    in-app notifications, generateNotifications, channel registry, deliveries (preferences, quiet hours,
                                 one-time action tokens, retries), the "done" action, per-person targets and preferences
                                 (`notifyPerson`: one row and its delivery, for the kinds other domains make); text.ts (title, text, path and tag of a pushed notification)
src/lib/server/push/             web push: crypto.ts (VAPID keys and token, payload encryption), subscriptions.ts (the devices of a person), channel.ts (the `web_push` channel, test message)
src/lib/push/                    web push in the page: plan.ts (what this browser can do, when to renew; pure), browser.ts (subscribe, renew, end)
src/lib/server/signals/          readings the adapters store (`signals`, `signal_samples`, `external_dates`), watch list,
                                 ingest (auto-complete, hint reactions, re-evaluation), worker for the time-driven parts
src/lib/server/connections/      generic connections to outside systems (encrypted token, health), adapter registry
src/lib/server/process/          `createIsolatedRunner`: runs one job (a PDF) in a process of its own under kernel limits, a memory watchdog and a time limit; isolated-child.ts is the child side, protocol.ts the framing
src/lib/server/net/host-policy.ts  which addresses the server may connect to (link-local, metadata, loopback), DNS check; `resolvePublicUrl` is the strict mode (public addresses only, resolves once and returns the checked addresses)
src/lib/server/net/public-fetch.ts  `fetchPublicFile`: downloads a file under the strict mode (connects to the checked address, hand-followed redirects, one timeout, size cap); `postPublic` sends a body under the same rules (web push)
src/lib/hosts.ts                 host allow-list entries: normalisation + exact matching (client-safe)
src/lib/server/documents/        documents of an outside document system: provider seam (`provider.ts`), per-person cache, links,
                                 warranty from documents, suggestions, uploads, search (see "Documents and the document provider")
src/lib/server/events.ts         typed in-process domain events (completionRecorded/Revoked), emitted inside the writer's transaction
src/lib/server/domain-events.ts  registerDomainEventHandlers(): wires reactions (parts stock) and the domain attachment owners at startup and in useTestDB()
src/lib/server/contacts/         contacts CRUD + search, links to assets (role per link)
src/lib/server/parts/            spare parts: CRUD, stock movements, "ordered" state, links to assets/tasks, order-now, completion events
src/lib/server/service-log/      per-asset work log (also written with a task completion by the complete handler)
src/lib/insurance/policy.ts      premium per year and the cancellation deadline (pure, client-safe)
src/lib/server/insurance/        insurance policies: policies.ts (CRUD, filters, covered assets), reminder.ts (the cancellation
                                 reminder task); see "Insurance policies and asset notes"
src/lib/server/asset-notes/      asset notes: notes.ts (CRUD, to a defect), resolve.ts (service log resolution), events.ts (undo
                                 reopens), counts.ts (openNoteCount)
src/lib/server/costs/            cost entries: split.ts (frozen shares, exact amounts, `amountsFor` = a person's part), costs.ts (CRUD, list), move.ts (bulk move to a book), books.ts (cost books), summary.ts (year totals,
                                 settlement), ledger.ts (paid/share/payments per person, shared by summary and balances), balances.ts (running
                                 balances), settlements.ts (recorded payments), csv.ts, totals.ts (cost sums on defects and service log entries),
                                 tags.ts, budgets.ts, budget-notifications.ts (80 % and 100 %, run by the evaluation cycle), recurrences.ts +
                                 recurrence-scheduler.ts (recurring costs; see "Tags, budgets and recurring costs");
                                 import/ (the spreadsheet import, see "Importing cost entries from a spreadsheet"): container.ts (the zip, the
                                 rebuilt package) + ooxml.ts (each part read and written anew) + xml.ts (the strict linear XML reader) and cfb.ts
                                 (checks before SheetJS, its path builder replicated) + xls.ts (the one stream SheetJS reads, in a compound file of its own),
                                 workbook.ts, csv-text.ts, parse.ts, parser.child.ts + quiet.ts
                                 + runner.ts (the parser process: kernel limits, its own watchdog thread, the server's watchdog), cells.ts, headers.ts
                                 (layouts, proposal), categories.ts, persons.ts (split math), rows.ts, import.ts (the service), bulk.ts (booking many
                                 entries exactly as insertCost does)
                                 people.ts (person ids, rosters of ordinary and group books, `notInGroupBook`), payers.ts (several payers: stored rows, scaling,
                                 validation), conversion.ts (the frozen conversion of an entry or payment: resolve, carry), spend.ts (what counts in the household
                                 currency in SQL and JS, group books' member parts), parties.ts (`parties` and `suggestedTransfers` rows), participants.ts
                                 (`PUT /cost-books/{id}/participants`: apply, 409 with counts), exchange-rates.ts (`GET /costs/exchange-rates`); see "Several payers,
                                 other currencies and people outside the household"
third_party/                          vendored dependencies with their provenance (SheetJS; see third_party/README.md)
src/lib/server/ai-tasks/         the receipt queue: ai-tasks.ts (upload, list, count, complete, dismiss, claim, delete), booking.ts (booking for a task and the lease: a leaf
                                 module the cost service imports), notify.ts (telling the uploader when a task leaves the queue), preview.ts (the
                                 task's file sized for an assistant);
                                 see "Receipt queue"
src/lib/server/finance/          generic finance-provider seam: providers.ts (registry), suggestions.ts (the private inbox, accept,
                                 dismiss), bill-tasks.ts (tasks that follow bills), store.ts + links.ts (leaf modules: suggestion rows, ties between
                                 entries and transactions; the cost service imports them), events.ts (see "Matching with entries made by hand")
src/lib/server/hints/            per-asset care hints (tip/rule/warning), pinned, ordered, optional signal reaction (stored only)
src/lib/server/defects/          defects (Mängel): status machine, events, handover deadline, reminder task, timeline, PDF export
src/lib/server/warranties/       warranty overview + status (valid / expiring ≤ 90 days / expired); feeds the dashboard
src/lib/server/comments/         generic comments on any entity: commentable registry, soft delete, notifications, counts
src/lib/appointments/when.ts     when an appointment takes place (timed instants or all-day dates), the 14-day limit, start/end instants (pure, client-safe)
src/lib/appointments/            client-safe UI logic next to it: format.ts (wording in the household zone), list.ts (views, filters, day groups),
                                 form.ts (draft -> request bodies), labels.ts; see "Appointments in the web app"
src/lib/server/appointments/     appointments ("Termine"): appointments.ts (CRUD, filters, merge rules), complete.ts (done + the task's
                                 completion), next.ts (the next appointment of a task); see "Appointments"
src/lib/server/calendar/         ical.ts (pure RFC 5545 builder), feeds.ts (ical_feeds CRUD, token), entries.ts (what belongs in a calendar,
                                 read once for the feed and for calendar sync), feed.ts (entries -> events of a feed),
                                 public.ts (the public .ics response: limits, ETag/304)
src/lib/server/calendar-sync/    push of items into a calendar of a connected system: provider.ts (the seam), ref.ts (the marker), items.ts (what a
                                 target wants), reconcile.ts (pure engine), links.ts, store.ts, sync.ts (one run), targets.ts (service),
                                 scheduler.ts, schedule.ts (the 15-minute rhythm, `nextAttemptAt`), testing.ts (in-memory fake calendars); see "Calendar sync"
src/lib/calendar-sync/           client-safe UI logic for calendar targets: form.ts (draft -> request bodies, PATCH diff), stats.ts, health.ts,
                                 labels.ts, errors.ts, providers.ts; see "Calendar sync in the web app"
src/lib/server/share/            guest links: tokens.ts, guest-links.ts (CRUD, window, PIN counter), guest-access.ts (token ->
                                 state, PIN attempts, signed unlock cookie), guest-view.ts (what a link shows), guest-http.ts
                                 (gate + PIN action for the /g routes, response headers), purge.ts
src/lib/server/emergency/        emergency page data (members) and the "Notfall- & Vertretungsblatt" PDF
src/lib/server/vehicles/         vehicle details (`vehicle_details`), odometer readings and the signal they feed: odometer.ts
                                 (`writeOdometer` sync, `recordOdometer` async), signal.ts (readings -> signal + samples),
                                 summary.ts (plate + newest reading on assets), events.ts (completions), vehicles.ts, tires.ts, fuel-logs.ts, stats.ts (see "Vehicles"),
                                 model.ts (the 3D model of a vehicle: `vehicle_models`, part map, release of the file), model-file.ts (the pure check of an uploaded .glb)
src/lib/vehicles/                client-safe: odometer.ts (`odometer:<asset id>` key helpers), plate.ts (plate matching), tires.ts (tread limits,
                                 DOT age, distance per set), fuel.ts (full-to-full consumption), stats.ts (distance per month), templates.ts (task bodies), template-mark.ts (the mark on their tasks, the template ids)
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
src/lib/components/markdown/     note-text (`NoteText`: the server's sanitised HTML of a note, comment or description, else its plain text)
src/lib/components/floor-plans/  floor-plan-drawing (the SVG), plan-view (whole plan, arranging), room-view (devices, placing), the two dialogs, the room
                                 page's card and the device page's link; the page is src/routes/(app)/rooms/plan
src/lib/components/garage/       car-card, car-stage (the viewer or the photo), car-viewer (loads the core with a dynamic import), model-dialog (upload, assign, delete), model-parts-editor,
                                 part-menu, latest-bills-card, accessories-panel (the car's accessories), link-accessory-dialog
src/lib/server/pdf/render.ts     shared pdfmake wrapper (A4, Roboto from node_modules, no network or file access)
src/lib/pwa/                     client-safe PWA parts: colors.ts (theme colours, tested against app.css), manifest.ts, worker.ts
                                 (the service worker's whole behaviour; see "Installable app"), skip.ts (the chunk of the 3D viewer, which the worker does not precache), push.ts (the push message, its notification and buttons);
                                 the worker itself is src/service-worker/index.ts, `virtual:precache-skip` comes from scripts/service-worker-precache-skip.ts
src/lib/server/pwa/service-worker.ts  serves the built worker (build/server/sw.js) with Cache-Control: no-cache and an ETag
src/lib/server/public-origin.ts  `ORIGIN` for the production entry (scripts/start.ts -> build/start.js): the adapter has no such setting
kit.config.ts                    SvelteKit options (csrf, paths, csp, serviceWorker); vite.config.ts spreads them into the plugin
src/lib/server/seed/import.ts    seed importer (through the REST API); CLI in scripts/seed.ts, data in seed/;
                                 scripts/demo.ts fills an empty server with a whole invented household
mcp/src/                         MCP server (client-safe imports only): index.ts stdio entry, server.ts (buildHauswartServer =
                                 scope-based registration; createHauswartServer adds the whoami handshake), tool.ts (defineTool),
                                 context.ts (client + name resolvers), tools/ (registry in tools/index.ts, one file per domain);
                                 mcp/README.md is the setup guide
src/lib/server/api/handlers/mcp.ts  POST /api/v1/mcp: the MCP server over Streamable HTTP (stateless, see "MCP server")
src/lib/server/integrations/     optional adapters (homeassistant/, paperless/, kept/) — the core never imports these;
                                 homeassistant/ has client, ws, helpers, fake-server plus adapter (settings, pickers), channel
                                 (`ha_notify`), sync (polling, calendars) and scheduler, and the calendar provider (`calendar-provider.ts`,
                                 `calendar-events.ts`), wired by `registerHomeAssistant()`;
                                 paperless/ has client, fake-server plus adapter (settings, pickers), provider, sync, scheduler,
                                 wired by `registerPaperless()`; kept/ has client, mappers, fake-server plus config, adapter
                                 (settings, pickers), sync and scheduler, wired by `registerKept()` (see "Costs and finance providers")
src/lib/server/db.ts             SQLite connection (WAL, foreign keys); migrations run on startup
src/lib/server/migrator.ts       the migration runner: foreign keys off while migrations run, a differential `foreign_key_check` before commit,
                                 the pending list worked out under `BEGIN IMMEDIATE`, a safety copy first
src/lib/server/migration-copy.ts the `VACUUM INTO` copy written next to a database that has data before it is migrated (newest 3 kept)
src/lib/server/schema.ts         Drizzle schema — one file, every table has created_at/updated_at
src/lib/server/crypto.ts         AES-256-GCM for stored secrets (HAUSWART_SECRET_KEY)
src/lib/money.ts                 minor-unit money type, parsing/formatting, ownership shares
src/lib/costs/exchange.ts        client-safe: exact conversion of an amount into the household currency with a typed rate (BigInt), implied rate, `householdAmount`
src/lib/costs/                   client-safe: recurrence.ts (the rule of a recurring cost, pure), budget.ts (budget periods and usage, pure), match.ts (the
                                 matching rule of a transaction and an entry, pure), names.ts (`nameKey`, how names of tags and books are compared); client-safe UI logic of the costs pages: books.ts (book choice, icons), book-memory.ts, filters.ts, form.ts (draft ->
                                 request bodies), balances.ts (wording), settlements.ts (drafts, bodies, filters, `canSwapParties`), settlement-rights.ts (`mayRecordPayment`: who may record, change or delete a payment, shared by the server and the forms), load.ts, quick.ts (category ranking,
                                 chips -> split, quick draft -> bodies), receipts.ts (queue page helpers), tags.ts (colours, choosing, names), budgets.ts
                                 (view, display, form), recurrences.ts (rule wording, preview, drafts, bodies), recurrence-controls.svelte.ts (pause, resume, book now),
                                 matches.ts (what the form asks the bank for), shares.ts (percent shares: parse, check, preview), custom-split.ts (the custom
                                 split typed in percent or as amounts: switching, rest, spread, view; the apps' CustomSplit.kt rules), import-form.ts (the
                                 import page's form -> `options`, echoed mapping + overrides, column edits, questions, refusals), people.ts (the one person-id space:
                                 members and people outside the household, `peopleOf`, `personRef`), payers.ts (several payers: inputs, status, requests, the PATCH echo rule),
                                 exchange-form.ts (rate / amount charged: view, requests, prefill), entry-display.ts (payers line, conversion line, no-rate), spend.ts (what the
                                 household spent: conversion and the members' part of a group book), book-people.ts (the people section of the book form: draft, checks, requests,
                                 the 409 of people who cannot be left out), book-change.ts (what a form keeps when its book changes), move.ts (move dialog wording), import-labels.ts (labels of
                                 every import enum and refusal), import-queue.ts (`LatestOnly`: one request at a time, latest answer only, the budget wait),
                                 import-page.ts (the import page's decisions: stale, why booking is off, which refusals clear, sheets offered, issue counts, done wording with the years); see "Costs in the web app", "Quick entry, receipts and the review flag in the
                                 web app", "Tags, budgets, recurring costs and bank matching in the web app", "The custom split typed as amounts",
                                 "Payers, parts, other currencies and people outside the household in the web app" and
                                 "Importing a spreadsheet"
src/lib/components/costs/import/ the import page's parts: file, overview (sheet, header row), header picker, mapping, defaults, unmatched texts, summary,
                                 issues, rows (one `ImportRow` each), done; the page is src/routes/(app)/costs/import
src/lib/attachments/             client-safe upload logic: files.ts, list.svelte.ts, upload.ts (XHR with progress), receipt-file.ts (checks and the HEIC
                                 decision), receipt-convert.ts (the canvas conversion, browser only)
src/lib/testing/                 useTestDB, createTestUser/Token, createTestEvent, callRoute, authenticator.ts (a passkey device in software), fake-web.ts (a web server on 127.0.0.1 for tests that fetch an address), fixtures/ (spreadsheets.ts: xlsx, xls and CSV
                                 built in code for the import tests; glb.ts: binary glTF files built in code, `sampleGlb`, `glbBytes`, `glbFromChunks`)
src/hooks.server.ts              init (secret key, time zone, migrations) + auth gate + Paraglide locale
src/routes/api/v1/**             one-liner route files: export const GET = bind(endpoints.x, handler)
src/routes/api/health            liveness probe, no database
src/routes/{login,setup}         the only pages that exist outside the app shell; they call the API
src/routes/{manifest.webmanifest,sw.js,offline}  the installable app: public, no user data (see "Installable app")
src/routes/(app)/                pages; they read and write through the typed client
docs/openapi.json                generated; commit it with every contract change
messages/{de,en}.json            Paraglide messages (ICU); src/lib/paraglide is generated, gitignored
```
