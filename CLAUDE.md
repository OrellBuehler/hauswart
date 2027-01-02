# CLAUDE.md — hauswart

hauswart is a self-hosted apartment-management app for a single household with a few users:
recurring maintenance tasks with completion tracking, documentation, device inventory, vehicles,
defects, spare parts, contacts, floor plans, costs (books, splits, balances, budgets, recurring costs, a forecast, a
receipt queue), insurance policies, appointments, notifications, iCal feeds, guest links, an installable web
app (PWA) and an MCP server served at `/api/v1/mcp`. Home Assistant, Paperless-ngx and Kept (finance)
are optional adapters, never requirements. Status: early development, all of the above exists.

There is one household, not many: all domain data is shared by every user. Only sessions, API
tokens, integration connections and preferences belong to a single user.

## This repository is public

- **Never commit real data.** No real names, addresses, phone numbers, Home Assistant entity ids,
  Paperless document ids, hostnames, device serial numbers or amounts from real documents in code,
  fixtures, seeds, comments or commits. Use synthetic data and `example.org` hostnames. Real data
  lives only in gitignored `seed/local/` or is entered in the UI.
- The `leak-guard` hook blocks locally configured private terms (`.private-terms`, gitignored).
  If it fires, remove the data — never weaken the hook, the gitleaks config or add a term to a
  tracked file.
- Commit messages and PR texts follow the same rules. Never mention AI tools in them.

## Commands

```bash
bun dev                  # the web app with hot reload on port 5173 and the Go server behind it on port 3000
bun run verify           # format:check + lint + check + test + verify:server — run before every commit
bun run verify:server    # the Go side alone: go:gen --check, gofmt, go vet, go test
bun run format           # prettier --write
bun run lint:fix         # eslint --fix
bun run check            # paraglide compile + svelte-kit sync + svelte-check
bun run test             # vitest: the web app's unit tests and the API tests in tests/ against the Go server
bun run go:gen           # regenerate the Go types and schemas after editing src/lib/api or drizzle/schema.ts
bun run test:coverage
bun run build && bun run start  # one program: build/hauswart
bun run db:generate      # after editing drizzle/schema.ts
bun run openapi          # regenerate docs/openapi.json from the registry (a test fails if stale)
bun run mobile:api       # regenerate the mobile apps' Kotlin client from docs/openapi.json (a test fails if stale)
bun run mobile:release-api # keep the API of an app release in mobile/released-apis (before the release workflow; every later change is checked against it)
bun run mobile:viewer    # rebuild the 3D view page of the mobile apps (mobile/viewer + src/lib/garage/viewer -> one HTML file in both apps; a test fails if stale)
bun run i18n             # recompile Paraglide messages (also runs on install and in check)
bun run leak-guard --all # scan the whole tree for private terms
bun scripts/seed.ts --file seed/example.de.json --token hw_… [--url http://localhost:3000] [--update]
bun scripts/demo.ts --url http://localhost:3000 [--locale de|en]  # fill an empty server with an invented household (seed/example.<locale>.json and more)
bun run site:shots       # retake the website's screenshots (docs/assets/shots) from an invented household, after bun run build
bun scripts/generate-pwa-icons.ts  # re-render static/icons from static/logo.svg (commit the PNGs)
bun mobile/scripts/generate-app-icon.ts  # re-render the iOS app icon from static/logo.svg (commit the PNG)
go run ./cmd/hauswart mcp  # the MCP tools over stdio (HAUSWART_URL, HAUSWART_TOKEN); the server has them at /api/v1/mcp
bun run security         # semgrep, bun audit, trivy
```

Bun only — never npm, pnpm or yarn (`bunx` for one-off tools). Hooks run via prek:
`prek install` once per clone.

After `bun run check` or `bun run i18n` restart a running `bun dev`: regenerated route nodes and
message modules leave the dev client with a stale manifest.

## Stack

**Server**: Go (version in `go.mod`), SQLite without cgo (`modernc.org/sqlite`), one static binary with the web app embedded.
**Web app**: Svelte 5 runes · SvelteKit 3 as a single page app (`@sveltejs/adapter-static`, options in `kit.config.ts`) ·
TypeScript strict · Tailwind CSS v4 · shadcn-svelte (`#lib/components/ui/`, add with `bunx shadcn-svelte@latest add <name>`) ·
`@lucide/svelte` · Paraglide JS (de base locale, en). **Between them**: Zod schemas, which the Go types and the OpenAPI
document are generated from. **Tools**: Bun, Vitest, Drizzle Kit for the migrations.

## Architecture

REST-first: all domain logic sits behind a versioned JSON API under `/api/v1` (a changed endpoint gets a
`/api/v2` path next to it, see `api-versions.md`). The Svelte frontend
consumes that API through a typed client — the same API the native mobile app, Home Assistant and
the MCP server use.

```
src/lib/api/                  the contract: enums.ts, scopes.ts, errors.ts, schemas/ (Zod per domain),
                              registry.ts (defineEndpoint + `endpoints`), client.ts (createApiClient -> api.call),
                              browser.ts (`api` for event handlers), openapi.ts (-> docs/openapi.json)
drizzle/                      schema.ts (one file, every table has created_at/updated_at) and the migrations made from it
cmd/hauswart/                 the program: serve (default), mcp, health, version; jobs.go lists what recurs
internal/contract, row        generated from src/lib/api and drizzle/schema.ts (`bun run go:gen`), never edited
internal/api/                 HTTP: bind.go (authn/authz, scopes, CSRF, validation, errors), one file per area with its endpoints
internal/core/                the domains: plain functions of a *app.Ctx, no HTTP; file names start with the domain
internal/auth/                sessions, passwords, two-step sign-in, passkeys, sign-in and its limits, API tokens
internal/engine/              the task engine: pure, no clock, no database
internal/{homeassistant,paperless,kept}/  optional adapters; nothing but cmd/ imports them
internal/mcp/                 the MCP server, a REST client like the others; mcp/README.md
internal/web/                 everything outside the API: the app shell, static files, headers, guest pages, the iCal feed
internal/db/                  SQLite (WAL, foreign keys), queries, the migrator that runs at start
internal/process/             hostile files (PDF, spreadsheets) are read by the program started again, with limits
src/lib/<domain>/             pure logic and UI helpers of a domain (tasks, costs, vehicles, ...)
src/lib/dates.ts, money.ts    date math and minor-unit money of the web app; internal/dates and internal/money are the server's
src/lib/components/           ui/ (shadcn-svelte), app/ (shell), one folder per domain
src/routes/(app)/             pages; they load (+page.ts) and write through the typed client
src/routes/{login,setup}      the only pages outside the app shell besides /offline
src/lib/testing/              useTestDB, createTestUser/Token, callRoute, fixtures/
tests/                        API and MCP tests against the Go server (cmd/testserver)
docs/openapi.json             generated; commit it with every contract change
docs/*.html, docs/assets      the website on GitHub Pages
messages/{de,en}.json         Paraglide messages (ICU), which the server reads as well; src/lib/paraglide is generated, gitignored
```

The file-by-file map is `.claude/reference/source-map.md`.

## Domain rules (`.claude/rules/`)

How each domain behaves (tables, endpoints, status codes, edge cases, what is deliberately not built)
is written down per domain. The files are path-scoped: Claude Code loads one by itself when a file it
covers is read or edited. Read the file yourself before planning work in a domain, when a question
is about its behaviour, or when your tool does not load rules. Where a rule file says `see "Vehicles"`,
it means the file about that subject.

- `tasks.md`: the due-date engine and `task_state`, `counter_delta.orEvery`, completions, rotation, notifications, seed files
- `signals-integrations.md`: signal ingest, watch list, auto-complete, hint reactions, delivery and the "done" tap, connections, the SSRF host policy, the Home Assistant adapter, areas as rooms
- `costs.md`: cost entries, split math, cost books, currency, summary, settlements and balances, CSV, the finance inbox, the provider seam, back-links, bill tasks
- `costs-people-currency.md`: several payers on an entry, amounts in other currencies with a frozen conversion (`GET /costs/exchange-rates`), people outside the household in a cost book (group books, `PUT /cost-books/{id}/participants`, their own balances), what stays out of the household's balances
- `costs-tags-budgets-recurring.md`: cost tags, budgets and their status, recurring costs and their booking
- `costs-forecast.md`: what the next 12 months will cost (`GET /costs/forecast`): sources, known and estimated, how the same payment is counted once, the household's decisions, `engine.Project`, the page
- `costs-import.md`: the spreadsheet import (`POST /costs/import`): cells, layouts and mapping, per-person columns, payments, duplicates and idempotency, booking
- `costs-import-parser.md`: reading an uploaded spreadsheet: the parser process and its limits, the xlsx, xls and csv readers, the caps, residual risks
- `finance-matching.md`: matching bank transactions with entries made by hand (`link` suggestions, `GET /finance/matches`)
- `kept.md`: the Kept adapter: connection settings, sync, books, back-links
- `costs-ui.md`: the costs pages: books in the address, balances, moving entries, the cost form, receipts page, review flag, tags, budgets, recurring costs, bank matching, several payers, parts, other currencies and group books in the forms and on the balances page
- `receipt-queue.md`: `ai_tasks`: upload, booking for a task, complete, dismiss, idempotency, the lease, the preview, its MCP tools
- `documents.md`: the per-person document provider (Paperless-ngx): seam, cache and sync, links, files, warranty dates, suggestions, pushing, note write-back
- `docs-attachments-search-backup.md`: documentation pages and renderings, attachments and the file store, binary and multipart endpoints, the FTS5 search index, backup
- `task-steps.md`: the steps that say how to do a task (`PUT /tasks/{id}/steps`, their pictures, the source), attaching a file from a web address (`POST /attachments/from-url`, the strict host policy), reading an attachment as an assistant does (`GET /attachments/{id}/preview`, PDF pages), and the MCP tools for them
- `parts-defects-comments.md`: domain events, stock movements, the defect status machine, the comments registry
- `vehicles.md`: vehicle details, the vehicle-only rule, odometer readings and their signal, tire sets, fuel log, statistics, task templates, and the vehicle UI
- `garage.md`: the Garage pages (`/garage`, `/garage/<id>`): parts in the address, the part menu and its status lines, the stage, the forward from `/assets/<id>`, vehicles leaving the inventory
- `floor-plans.md`: plans of the home from a room scan: shapes, places of devices, `POST /floor-plans/scan`, units, and their UI
- `insurance-asset-notes.md`: insurance policies and the cancellation reminder, asset notes (to a defect, resolved through the service log), and their UI
- `appointments.md`: appointments (timed and all-day), completing with a task's occurrence, `nextAppointment`, the iCal part, and their UI
- `sharing.md`: share tokens, iCal feeds, the emergency page and PDF, guest links and the public `/g` pages
- `calendar-sync.md`: pushing items into a connected calendar: provider seam, reconcile engine, runs, scheduler, the Home Assistant calendar provider, and the settings UI
- `go-server.md`: the Go server (`internal/`, `cmd/`, `bun run go:gen`): layout, how a domain is written, its tests
- `mcp.md`: the MCP server: the stateless HTTP endpoint, tool conventions, name resolution, tool groups, tests
- `web-push.md`: web push to browsers and the installed web app: VAPID keys, `push_subscriptions` and the session they end with, sending, the message and its buttons, the settings card
- `app-push.md`: push to the iPhone app through Apple with the household's own key: the three variables, `push_app_devices`, `/me/app-push`, what the phone reminds of itself
- `pwa.md`: the service worker and its caching rule, serving `/sw.js`, the update flow, the manifest
- `auth-api.md`: principals, endpoint auth modes, CSRF and the origin check, errors, rate limits, hardening, the limits of Markdown, public paths, password change
- `activity.md`: the activity log (who changed what, before and after): how SQLite reports every change, who is named, the tables and columns it keeps or leaves out, privacy, `GET /activity`, its page
- `sync.md`: the `Idempotency-Key` header of POSTs (replay, 409 codes, pending takeover, pruning, which endpoints opt out), `GET /sync/state` (tokens per topic, the table-to-topic mapping and its guard test, the `updated_at` audit), the `features` flag of `GET /household`, what is not built (tombstones, `updatedSince`)
- `api-versions.md`: what may change in `/api/v1`, a new version of an endpoint, the check against the API of every released app
- `migrations.md`: how the migrator runs migrations: foreign keys off, integrity check, groups, safety copy
- `website.md`: the GitHub Pages site (`docs/`): when it changes, its texts, screenshots, privacy page and the test that keeps it current
- `ui.md`: phones and the installed app: shell and bottom bar, touch sizes, overflow, dialogs and the back gesture, refreshing after a dialog

Keep them current: a change in behaviour updates the rule file of its domain in the same commit, and
a new domain gets its own file with `paths`. This file stays for what every session needs. A rule
file over 40,000 characters is cut off when it loads, so split one that grows past that.

## Invariants

- **REST-first.** Domain logic lives in services and is reachable only through the versioned API. Pages
  call the typed client. An endpoint is defined in the registry and bound in `internal/api`; the server does not start
  when one of them lacks the other.
- **A server update never breaks a released app** (`.claude/rules/api-versions.md`).
- **The schemas of the contract at every boundary**: request bodies, query strings, integration payloads, imported
  files. Inside a boundary trust the types. One Zod schema serves validation on both sides, types and OpenAPI.
- **Dates are `YYYY-MM-DD` strings in the household time zone** (`HAUSWART_TZ`); instants are
  `timestamp_ms` integers in the database and UTC ISO strings on the wire (`dates.Instant`). Never derive a
  calendar date from `toISOString()` or the server zone; services have `c.Today`.
- **Money is integer minor units** (`int64`, `Minor`) plus an ISO 4217 code. Never floats. Cost splits are
  largest-remainder (`money.Allocate`, parts add up exactly) over frozen shares taken from `ownership_bps`.
- **One household, several users.** Domain data is shared by all users and needs no per-user
  scoping. Per-user resources (sessions, API tokens, integration connections - Paperless and Kept included, with their
  document cache and finance suggestions - preferences) are
  filtered by the caller's id in the service and invisible to other users (404, never 403). Every
  endpoint is covered by the authz matrix (`tests/api/authz.test.ts`, generated from the registry):
  anonymous, wrong credential kind, missing scope, member vs administrator, cross-origin cookie
  request. No endpoint returns data the caller may not see.
- **Integrations are adapters.** Nothing outside `internal/<name>/` knows Home Assistant, Paperless or Kept (the core says
  "finance provider"); entities reference external ids opaquely and work without them. The adapters register with the seams
  of `internal/core/seams.go`, only `cmd/` imports them, and they are tested against fake servers.
- **No swallowed errors.** No empty `catch`, no ignored `err`, no `catch { return null }` without logging and a
  user-visible outcome.
- **The website keeps up.** A feature people can see or use is on the GitHub Pages site (`docs/index.html`, German and English,
  with new screenshots) in the same pull request (`.claude/rules/website.md`, `src/lib/site.test.ts`).
- **Never log PII**: names, addresses, contact details, document contents, tokens.
- **Every UI string goes through Paraglide**; add the key to `messages/de.json` and
  `messages/en.json` together (a test enforces identical key sets). German is the base locale.
- **Migrations**: edit `drizzle/schema.ts`, run `bun run db:generate` and `bun run go:gen`, commit the generated file. Never
  edit an existing migration, never use `drizzle-kit push`. How the migrator runs them (foreign keys
  off, integrity check, groups, safety copy) is in `.claude/rules/migrations.md`.

## Svelte 5 and UI

Runes only: `$state`, `$derived`, `$effect`, `$props`, `{@render children()}`. No `export let`,
no `$:`, no `<slot />`, no stores for component state. Tailwind classes with `cn()` from
`#lib/utils.ts`; no component CSS. Use shadcn-svelte components. Pages must work at 360 px width and
in dark mode. Every list has an empty state, every async action a pending and an error state.

Imports of `src/lib` are written `#lib/<path>` with the file extension (`#lib/money.ts`,
`#lib/paraglide/messages.js`); `$lib` no longer exists.

The rules for phones (bottom bar and `--bottom-nav`, touch sizes from the `ui/*` primitives, overflow,
dialogs and the back gesture, `invalidateAfterOverlay` / `gotoFromOverlay`) are in
`.claude/rules/ui.md`; what each domain's pages do is in that domain's rule file.

## Testing

- Unit tests sit next to the code (`foo.ts` → `foo.test.ts`, `foo.go` → `foo_test.go`).
- API tests are in `tests/api`, one folder per path: `useTestDB()`, then `callRoute(endpoints.x, { session | bearer, json,
origin, … })` or `createCaller(…)` from `#lib/testing/`. They send requests to `cmd/testserver`, which `bun run test` builds
  and starts; an answer has to match the schema of its endpoint. Users and tokens come from `createTestUser`, `loginTestUser`
  and `createTestToken`; what has no endpoint is set up through `#lib/testing/core.ts` or the database.
- Engine tests are table-driven with an injected `today`/`now` — never read the clock inside the
  engine.
- `testdata/*.json.gz` next to the Go code are recorded calls with their answers (`internal/golden`).
- Bug fixes start with a failing test.
- Fixtures are synthetic and live in `src/lib/testing/fixtures/`.

## Subagents (`.claude/agents/`)

| Agent         | Scope                                                                                 |
| ------------- | ------------------------------------------------------------------------------------- |
| `backend`     | schema, migrations, contract, Go services and endpoints, task engine, authz tests     |
| `frontend`    | Svelte pages and components on top of the typed client, i18n strings, responsive UI   |
| `integration` | Home Assistant / Paperless / Kept adapters with fake servers; keeps the boundary rule |
| `reviewer`    | read-only review of a change against these invariants, leak, i18n and authz checks    |
| `researcher`  | read-only research on external systems and libraries, cited report                    |

Workflow: backend first (with tests and the API contract), then frontend against that contract,
integration work in parallel where it is independent, then `reviewer`. Skills in
`.claude/skills/`: `new-endpoint`, `new-table`, `new-trigger`, `verify`.

## Mobile apps (`mobile/`)

Native Android and iOS apps (Kotlin Multiplatform: shared logic, Compose and SwiftUI on top). Their
rules, layout and commands are in `mobile/CLAUDE.md`; read it before touching `mobile/`. What the rest
of the repository has to know:

- They are REST clients with a device token (`POST /api/v1/auth/token`, scopes `MOBILE_TOKEN_SCOPES`)
  against a server whose address the person enters. Session-only endpoints are out of their reach.
- Their typed client is generated from `docs/openapi.json`: after a contract change run
  `bun run openapi`, then `bun run mobile:api`, and commit both (`src/lib/api/mobile-client.test.ts`
  fails otherwise).
- Released apps keep talking to newer servers, so `/api/v1` changes additively: new endpoints and new
  optional fields, never a removed or renamed field, a narrowed type or a new required request field. What
  cannot be added becomes a `/api/v2` endpoint next to it. `src/lib/api/released-apps.test.ts` checks every
  change against each released app (`.claude/rules/api-versions.md`).
- They render `messages/{de,en}.json` (notifications arrive as a message key plus params). Removing
  or renaming a key the apps use fails their `MessageKeysUsedTest`.
- CI: `mobile-android.yml` and `mobile-ios.yml` (the only place Swift is compiled). `mobile-screenshots.yml`
  takes the store screenshots from the demo household of `scripts/demo.ts`; a changed seed or demo runs it. Releases are
  separate from the server's: tag `mobile-v<version>`, see `mobile/RELEASING.md`.

## Releasing

Version numbers follow `package.json` (the build puts it into the binary). To release: bump `version` in `package.json`, add a
`## <version>` section to `CHANGELOG.md`, bring the website and `README.md` up to that version (a test fails otherwise, see `website.md`), merge, then publish a GitHub release for the tag `v<version>`. `docker.yml` refuses a tag
that differs from `package.json`, runs the checks, builds the image, runs `scripts/docker-smoke.sh` against
it (setup, a Markdown page, image upload, PDFs, MCP over HTTP, iCal, guest page), pushes
`ghcr.io/<owner>/<repo>` with `<version>`, `<major>.<minor>` and `latest`, and attaches the server for Linux and macOS to the
release. Run the same smoke test locally: start the image with `ORIGIN` and `HAUSWART_COOKIE_SECURE=false` and an empty
volume, then `scripts/docker-smoke.sh <url> <version>`.

## Git

Conventional commits, lowercase (`feat: add task engine`, `fix: …`, `refactor:`, `chore:`,
`docs:`, `test:`, `ci:`). Run `bun run verify` before committing. Never commit `.private-terms`,
`.env`, `data/` or `seed/local/`.
