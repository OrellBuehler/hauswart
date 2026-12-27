---
name: new-endpoint
description: Add a REST endpoint to hauswart's versioned API (/api/v1) end to end — Zod schema, registry entry, code generation, Go service and binding, tests, OpenAPI regeneration, typed client usage. Use whenever a feature needs a new or changed API operation.
---

hauswart is REST-first: every domain operation is an `/api/v1` endpoint that the Svelte frontend,
the mobile app, Home Assistant and the MCP server consume identically. Changing an existing one: released apps
must keep working, so read `.claude/rules/api-versions.md` first. Do the steps in this order.

1. **Schema** in `src/lib/api/schemas/<domain>.ts`: Zod schemas for the request (`params`, `query`,
   `body`) and the response. Client-safe: relative imports only. Request bodies
   are `z.strictObject` (unknown fields are a 400); query values arrive as strings, so use
   `z.coerce`. Dates are `YYYY-MM-DD` (`dateSchema`), instants UTC ISO strings
   (`isoTimestampSchema`, `toIso`), money integer minor units. Lists respond with
   `paginated(item)` = `{items, nextCursor}` and take `paginationQuerySchema`. Name a reused
   response object with `.meta({ id: "Name" })` so it becomes `components/schemas` in OpenAPI (use a
   named schema on the response side only). Export inferred types.
2. **Registry entry** in `src/lib/api/registry.ts` with `defineEndpoint({...})`, added to
   `endpoints` under a camelCase key equal to its `id`:
   - `method`, `path` (`/api/v1/tokens/{id}`; every `{name}` must be in `params`), `summary`,
     `tags`, `response`, optional `body`/`query`/`params`.
   - `auth`: `session` (browser cookie only), `bearer` (API token only), `both`, or `public`.
     Choose `both` for read/write domain endpoints; keep self-management (tokens, profile) on
     `session`. `public` endpoints must also be added to `publicPaths` in `internal/web/server.go`.
   - `scopes`: what the caller needs, all of them. `read` for GETs, `write` for general changes,
     `docs:write`, `costs:write`, `ha:action`, `admin` as appropriate; `[]` = any authenticated
     caller. Sessions hold all scopes their role allows; `admin` only for administrators.
   - `status` (200, 201 or 204 — 204 uses `emptySchema` and answers no body), `errors` for extra
     codes the handler raises (`not_found`, `conflict`, …), `setsSession` only for endpoints that
     start a cookie session, `bodyType: "multipart"` for uploads, `maxBodyBytes` if the default
     256 KiB is wrong.
3. **Generate**: `bun run go:gen` writes the request and answer types, schemas and `contract.Op…` into
   `internal/contract` (never edit `*.gen.go`). A `refine` or `transform` has its Go counterpart in
   `internal/contract/custom.go`, named in `FUNCTIONS` of `scripts/gen-go.ts`.
4. **Service function** in `internal/core/<domain>.go`: `func Name(c *app.Ctx, …) (contract.X, error)`,
   with no HTTP types. Return `app.NotFound`, `app.Conflict`, `app.InvalidField`, …; `bind` maps them
   to the envelope. Read-then-write is one `c.Tx`. Add the migration first if it needs one (see
   `new-table`). One household: domain data is shared by all users; per-user resources filter by
   the caller's id and answer 404 for other users' rows. Map rows to the wire shape with
   `wire[contract.X]` so nothing leaks by accident.
5. **Binding** in the `init` of `internal/api/<area>.go`, one call per endpoint: `list`, `create`,
   `get`, `update`, `remove`, `listOf` or `read` (`shapes.go`) with the service, else
   `bind(contract.OpX, func(r *Req[P, Q, B]) (R, error) {…})`. `r.Params`, `r.Query`, `r.Body` are
   parsed; `r.Ctx` has `User`, `Principal`, `Now` and `Today` (`YYYY-MM-DD` in `HAUSWART_TZ`; `User`
   and `Principal` are nil for an anonymous caller of a `public` endpoint). `r.Status` sets a one-off
   status; `r.Call` is for cookies and the client address only. The server panics at start when a
   registry entry is not bound, or bound twice.
6. **Tests**: Go tests next to the service (happy path, validation, edge cases); API tests in
   `tests/api/v1/<resource>/` with `useTestDB()` and `callRoute` from `#lib/testing/route.ts`
   (success, validation 400, not found, per-user invisibility for user-owned resources). The authz
   matrix (`tests/api/authz.test.ts`) is generated from the registry — no entry to add, but it must
   pass: it checks 401 anonymous, 403 for the wrong credential kind, a token missing a scope, a
   member on `admin` endpoints and cross-origin cookie requests (`csrf_failed`). Bug fixes start
   with a failing test.
7. **OpenAPI**: run `bun run openapi` and commit `docs/openapi.json` with the change (a test fails
   when it is stale).
8. **Client usage**: pages call `createApiClient(fetch).call(endpoints.x, { params, query, body })`
   in the `load` of `+page.ts` (with the load's own `fetch`) or `api.call(...)` from `#lib/api/browser.ts` in
   event handlers. It returns the parsed response or throws `ApiError` (`code`, `status`, `details`);
   render `apiErrorMessage(err)`. Handle pending, error and empty
   states; every string through Paraglide with keys in both `messages/de.json` and
   `messages/en.json`.
9. Run the `verify` skill.
