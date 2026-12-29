---
paths:
  - "internal/**"
  - "cmd/**"
  - "go.mod"
  - "embed.go"
  - "scripts/{gen-go,pack-web}.ts"
  - "src/lib/testing/**"
---

# The Go server

`cmd/hauswart` is the server as one static binary: the API, the web app, the MCP server and the recurring jobs. `drizzle/`,
`messages/`, `docs/openapi.json` and the built web app are embedded in it. Behaviour is what the domain rule files say.

## Layout

| Package                                                                                    | What                                                                                                                                                          |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `internal/contract`                                                                        | generated from `src/lib/api` (the Zod schemas stay the source): request and answer types, schemas, `Op…` endpoints, enums, constants                          |
| `internal/schema`                                                                          | runs those schemas with Zod's messages; `Opt[T]` is a field that can be absent, null or set                                                                   |
| `internal/row`                                                                             | generated from the Drizzle schema: a type per table                                                                                                           |
| `internal/db`                                                                              | SQLite: `Query`, `QueryOne`, `Value`, `List`, `Get`, `Count`, `Insert`, `Update`, `UpdateOne`, `Delete`, `From`, `Filter`, `In`, `JSON`; migrations           |
| `internal/app`                                                                             | `Ctx` (database session, `Now`, `Today`, caller), API errors, cursors                                                                                         |
| `internal/api`                                                                             | HTTP: `bind` and the shapes in `shapes.go` (`list`, `create`, `get`, `update`, `remove`, `listOf`, `read`), one file per area                                 |
| `internal/core`                                                                            | the domains; file names start with the domain                                                                                                                 |
| `internal/engine`, `internal/dates`, `internal/js`, `internal/i18n`, `internal/collate`, … | what needs no database; `js` has what JavaScript does differently (number text, `Math.round`, `String.length`), `i18n.T(locale, key, args)` renders a message |
| `internal/homeassistant`, `internal/kept`, `internal/paperless`                            | the adapters: they register with the seams of `core` and export their `Jobs`; nothing else names them                                                         |
| `internal/mcp`                                                                             | the MCP server: `POST /api/v1/mcp` and `hauswart mcp` over stdio, a REST client either way                                                                    |
| `internal/sheet`                                                                           | reads an uploaded spreadsheet in a process of its own (`costs-import-parser.md`): own xlsx, xls and csv readers, no library                                   |
| `internal/push`                                                                            | web push to browsers (`web-push.md`): the VAPID keys, the encrypted message, the notification channel, the devices; push to the iPhone app (`app-push.md`)    |
| `internal/jobs`                                                                            | runs what recurs; `cmd/hauswart/jobs.go` lists it                                                                                                             |
| `internal/golden`                                                                          | replays recorded calls in Go tests                                                                                                                            |
| `internal/web`                                                                             | everything outside `/api/v1`: headers, origin check, pages, static files                                                                                      |

`bun run go:gen` regenerates `*.gen.go` (`--check` says whether they are current). Never edit those. A `refine` or `transform`
of a Zod schema has its Go counterpart in `internal/contract/custom.go`, named in `FUNCTIONS` of `scripts/gen-go.ts`; the shape
of a JSON column in `JSON_COLUMNS`. The generator stops at one it does not know.

## A domain

`internal/core/{rooms,contacts,assets,household}.go`, `internal/api/inventory.go` and `internal/core/rooms_test.go` are the
example. In short:

- A service is `func Name(c *app.Ctx, …) (contract.X, error)`; what waits for the network takes `ctx context.Context`
  before `c`. Exported is what `internal/api`, the MCP server or a job calls. Take the request types of the contract as they
  are and answer its types: no records in between that say the same.
- `wire[contract.X](row, "FieldTheRowLacks", …)` copies a row to its API type and panics for a field nobody thought of.
  `db.From(request, "skipped")` makes the columns of an insert or update from a request.
- Read-then-write is one `c.Tx`. Inside it a service calls others with the same `c`. Never wait for the network, a child
  process or a file upload in there. What must only happen once the change is committed goes into `c.DB.AfterCommit`.
- The activity log records what a transaction changed by itself (`activity.md`). A job that works for a person sets `c.DB.Origin`; a new
  table or column has to be decided about in `activity_tables.go`.
- Errors: `app.NotFound("Task")`, `app.Conflict`, `app.InvalidField(field, message)`, … with an English text for
  developers. Every other error is returned as it is and becomes a 500, logged by kind. No error is dropped.
- A JSON column is read with `schema.Stored`. Times are `dates.Instant`, dates strings, money `int64` minor units. No float
  arithmetic on money.
- Names are sorted with `collate.Compare` (German) and compared with `js.NameKey`.
- Reactions between domains go through the events in `events.go` (listeners in an `init` of the domain that reacts).
  Connected systems register with the seams in `seams.go`; core never names one.
- Unexported helpers of a domain carry its name when the bare word could be another domain's too. General ones are in
  `core.go`; look there and in `db` first.
- Comments say why, in plain words, never what the code says.

## Memory and size

A household's server is idle nearly always, on small machines. Measure before and after a change that could matter: the size of
`build/hauswart`, and `RssAnon` in `/proc/<pid>/status` after the start and after use. Large tables are built when they are first
asked for, and what needs a lot of memory for a moment runs in a process of its own (`internal/process`).

## Tests

- **API tests** (`tests/api`, `tests/mcp`): `bun run test <path>`. `scripts/vitest-global-setup.ts` builds `cmd/testserver`, every
  test file starts one; `useTestDB()` puts the database in a file both sides open. `go-server.ts` sends the requests and answers
  what only the test process can (the adapters and channels of `adapters.ts`, host names, the clock). A service without an endpoint
  is called through `cmd/testserver/core.go` and `src/lib/testing/core.ts`.
- **Recorded calls** (`testdata/*.json.gz`): calls of functions with their answers, and for services the rows before and after.
  `golden.Replay` (pure functions) and `golden.ReplayDB` (services) run them; a function that takes its arguments in another
  shape gets a small adapter in the test. The recorder is gone: when behaviour changes on purpose, take the calls it concerns out
  (`skip`) and write a Go or API test for the new behaviour.
- What neither covers (concurrency, files, child processes) gets a Go test.
- `bun run verify:server` runs the checks and tests of the Go side.
