---
paths:
  - "internal/**"
  - "cmd/**"
  - "go.mod"
  - "scripts/golden/**"
  - "scripts/{gen-go,test-go}.ts"
---

# The Go server

`cmd/hauswart` is the server as one static binary. It takes over the TypeScript server (`src/lib/server`,
`src/routes/api`) and works on the same SQLite file; until the switch the TypeScript server is the one that is built into
the image. Behaviour is what the domain rule files say, whichever language it is written in.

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
| `internal/push`                                                                            | web push to browsers (`web-push.md`): the VAPID keys, the encrypted message, the notification channel, the endpoints of the devices                           |
| `internal/jobs`                                                                            | runs what recurs; `cmd/hauswart/jobs.go` lists it                                                                                                             |
| `internal/golden`                                                                          | replays recorded TypeScript calls in Go tests                                                                                                                 |
| `internal/web`                                                                             | everything outside `/api/v1`: headers, origin check, pages, static files                                                                                      |

`bun run go:gen` regenerates `*.gen.go` (`--check` says whether they are current). Never edit those.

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
- Errors: `app.NotFound("Task")`, `app.Conflict`, `app.InvalidField(field, message)`, … with the very texts of the TypeScript
  service. Every other error is returned as it is and becomes a 500, logged by kind. No error is dropped.
- A JSON column is read with `schema.Stored`. Times are `dates.Instant`, dates strings, money `int64` minor units. No float
  arithmetic on money; where TypeScript computes with floats, do the same operations in the same order.
- Sorting: SQLite's own order is what it was. Where TypeScript sorts with `localeCompare("de")`, use `collate.Compare`.
- Reactions between domains go through the events in `events.go` (listeners in an `init` of the domain that reacts).
  Connected systems register with the seams in `seams.go`; core never names one.
- Unexported helpers of a domain carry its name when the bare word could be another domain's too. General ones are in
  `core.go`; look there and in `db` first.
- Comments say why, in plain words, as in the TypeScript source; do not translate comments that say what the code says.

## Tests

- **API tests** (`src/routes/api/**`): `bun run test:go` runs them against the Go server, `bun run test:go <path> …` some
  of them. `LEFT_OUT` in `scripts/test-go.ts` names those that cannot run there. The list at the end says what the server
  complained about.
- **Recorded calls**: `bun scripts/golden/record.ts <out.json.gz> <module>[,<module>…] <test path>… [--max N]` writes down
  every call the unit tests make to the exported functions of a module; `golden.Replay` (pure functions) and
  `golden.ReplayDB` (services: with the rows before and after) run them in Go. A function that takes its arguments in another
  shape gets a small adapter in the test. A function without a counterpart is named in `skip`. Keep a file under about
  300 KB (`--max`).
- What neither covers (concurrency, files, child processes) gets a Go test.
- `go vet ./internal/... ./cmd/...`, `gofmt -l internal cmd`.
