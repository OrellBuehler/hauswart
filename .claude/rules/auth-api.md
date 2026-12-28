---
paths:
  - "internal/auth/**"
  - "internal/api/{bind,call,routes,auth,security,idempotency}.go"
  - "internal/web/{server,app,http}.go"
  - "internal/markdown/**"
  - "src/lib/api/{registry,client,errors,scopes,enums,openapi,browser}.ts"
  - "tests/{gate,csrf}.test.ts"
  - "tests/api/authz.test.ts"
  - "src/routes/{login,setup}/**"
  - "tests/api/v1/{auth,me,setup,tokens,users}/**"
  - "src/routes/*/settings/{account,tokens}/**"
  - "src/lib/{passkeys,second-factor}.ts"
---

# Authentication and the API spine

- **Principals.** `api.Identify` resolves the caller into an `app.Principal` (user, session or token, scopes): the
  `hauswart_session` cookie (sha256-hashed 32-byte token, 30 days, sliding refresh), or
  `Authorization: Bearer hw_…` — bearer tokens are honoured on versioned API paths (`API_VERSIONS`) only and never fall
  back to the cookie. Sessions hold every scope their role allows; a token holds its scopes capped by its owner's
  current role (`admin` only for administrators).
- **Device tokens renew themselves.** A `mobile` token (`POST /auth/token`) ends 90 days after it was last
  used: `auth.VerifyToken` moves `expires_at` to now + `MobileTokenLifetimeMS` when it is used, written at most
  once a day. One that has ended stays ended, and there is no latest end as
  sessions have (it is revoked under `/settings/tokens` or by an administrator's password reset). Every other
  kind keeps the end it was given. `GET /auth/me` carries `tokenExpiresAt` for a bearer caller (null when the
  token never ends, absent for a session); the apps read it at start to know the current end.
- **Sign-in by code** (`internal/auth/codes.go`): `POST /auth/sign-in-code` (session only) gives a one-time code for 5 minutes
  (`SIGN_IN_CODE_LIFETIME_MS`), `POST /auth/token/code` (public) exchanges it for the same `mobile` token as `POST /auth/token`.
  Codes are kept in memory by hash (a restart ends them), one per browser session, and a code is void once that session has
  ended (sign-out, password change elsewhere or reset) or an administrator revoked the user's tokens. Unknown, used and expired are the
  same 401 `invalid_credentials`. The QR code (`settings/devices/sign-in-code-dialog.svelte`) holds `appSignInLink`
  (`lib/auth/app-sign-in.ts`): `<origin of the browser>/login#app=<code>`, which `signInLinkOf` in the apps reads; released apps know this form, so
  it must not change. The code is in the fragment so that no server sees it, and the login page tells somebody who scanned it with the
  phone's own camera to use the app. The dialog looks every 3 s whether a new device is in the list and then closes.
- **Endpoint auth modes**: `session` (cookie only), `bearer` (token only), `both`, `public`.
  `scopes` lists what the caller needs (all of them; `[]` = any authenticated caller). In front of it
  `internal/web` only turns anonymous callers away (redirect to `/login?redirectTo=…`, `/setup` while there
  are no users, a 401 envelope for `/api/*`); `bind` is the real gate and enforces mode and scopes.
- **CSRF** (in `bind`): a state-changing request authenticated by cookie — and every endpoint with
  `setsSession` (login, setup) — needs `Origin` equal to the app origin and `Content-Type:
application/json` (`multipart/form-data` for multipart endpoints), else 403 `csrf_failed`. Bearer
  requests skip it (so a bearer upload needs no `Origin`). Set `ORIGIN` behind a reverse proxy.
  Outside the versioned API the server (`crossSiteWrite` in `internal/web/server.go`, before any session
  lookup) refuses every write (any method but GET/HEAD/OPTIONS, any content type) whose `Origin` is not the
  app origin with 403: the error envelope under `/api`, plain text elsewhere. That covers the guest PIN form
  and every other route outside the registry. One exception: `Origin: null` with
  `Sec-Fetch-Site: same-origin` passes, because browsers post a form from a page served with
  `Referrer-Policy: no-referrer` that way (the `/g` pages used to be; they are `same-origin` now) (`same-site` and `cross-site` do not). A
  new route outside `/api/v1` needs nothing: the check is path-based (`tests/csrf.test.ts`).
- **Errors** are always `{error: {code, message, details?}}` with the codes in
  `src/lib/api/errors.ts`; services return an `*app.Error` (`app.NotFound`, `app.InvalidField`, …). Any other
  error becomes a 500 `internal` and is logged by kind and number only. A failed
  validation is a 400 `invalid_request` whose `details` has one object per failing part (`params`,
  `query`, `body`): `{formErrors, fieldErrors}` (`app.InvalidField` builds the same shape
  for checks only a service can make) and, only when there are some, `unknownKeys`: the top-level keys
  a strict schema does not know, by name (`schema.Flatten`). A client that sends a field an older
  server lacks tells it from there, never from the English text in `formErrors`, which stays as it was;
  unknown keys inside a field remain that field's error. The description of `ErrorEnvelope.details` in
  OpenAPI says the same. A body over the endpoint's `maxBodyBytes` (declared or streamed) is a 413
  `invalid_request` without `details`, unless the registry entry names `tooLargeDetails` (only
  `POST /costs/import`: `{code: "too_large", limit: "request"}`, the import's own refusal shape).
- **Silent clients** (`internal/web/http.go`): the headers have 10 seconds; a request body may stand still for 30, also one that no
  handler reads, then the connection is closed. A slow upload goes on as long as something arrives. The limit ends with the
  body, because the server goes on reading to notice that the client is gone. A client that does not read its answer has no limit.
  Requests still open 7 seconds after a stop are cut off (`server.requests_cut_off`), which is an ordinary end.
- **Rate limits**: failed password attempts (login, device-token login and the self-service password
  change share one budget, per user + client address, per address, per user); 300 requests/min per
  bearer token; 30 state-changing requests/min per client address on public endpoints (whatever the
  caller sends as credentials). Client addresses are keyed as IPv4, or the /64 for IPv6 (IPv4-mapped IPv6 is
  IPv4). In-memory, so behind a proxy set `ADDRESS_HEADER`/`XFF_DEPTH`. 429 carries `Retry-After`.
- **Hardening**: every response carries `X-Frame-Options`, `X-Content-Type-Options`,
  `Referrer-Policy` and `Permissions-Policy`; pages of the app get a CSP that lets the inline scripts of
  the shell in by their hashes (`policy` in `internal/web/app.go`). A multipart body has at most 32 parts
  (`maxMultipartParts` in `bind.go`; the widest request, `POST /ai-tasks`, sends nine, each once), else a
  400 `invalid_request`. The body is read whole, within its size limit, before its parts are. Repeated keys
  (query or parts) are grouped in linear time. Unexpected errors on `/api/*` become the 500 envelope. Sessions
  end 180 days after login at the latest; the job `auth.purge` deletes sessions that expired over 7 days ago (one whose browser receives web push stays as a row that signs nobody in, see `web-push.md`) and tokens that were revoked or expired over 30 days ago. `HAUSWART_SETUP_TOKEN`,
  if set, guards first-run setup. An administrator's password reset revokes all of the user's API
  tokens (a self-service change does not); demoting an administrator revokes the tokens with the
  `admin` scope; `POST /users/{id}/revoke-tokens` does it on demand.
- **Markdown** (`internal/markdown`, goldmark and its own sanitiser): read in the server's own process, so
  bounded before it is parsed: 200 KB (`ErrTooLarge`), quotes and lists nested past 20 are plain text, and a
  text whose reading would take quadratic time is refused by an estimate of that work (`ErrTooComplex`,
  `too_complex`). Secret blocks fail closed for guests: any `:::secret…` line (any indentation, fence or html
  state) hides the rest of its block. `Options.Comment` (used by `core/docs_note.go` for comments and for the notes and descriptions of other records) is for short
  notes: the whole text is one segment (`:::` lines are plain text, no secrets or callouts), single line breaks are `<br>`,
  raw html is escaped text, a heading is a bold paragraph without level or id, an image is a link (reading a comment loads
  nothing from outside), and the sanitiser's tag list has no headings, images or details. Without it
  `markdown.Render` makes a page.
- **Response validation**: the server does not check its answers against the schemas; the API tests check
  every answer against its endpoint's (`callRoute`).
- **Public paths** (`publicPaths` and `isPublic` in `internal/web/server.go`): `/login`, `/setup`, `/api/health`,
  `/api/v1/health`, `/api/v1/openapi.json`, `/api/v1/setup`, `/api/v1/auth/login`,
  `/api/v1/auth/token`, `/api/v1/auth/token/code`, `/api/v1/auth/passkey`, `/api/v1/auth/passkey/options`, `/api/public/*`, `/g/*`. A new `public` endpoint must be added there (a
  test fails otherwise). The routes outside `/api/v1` (the calendar feed, the `/g` pages) are registered
  in `web.New` and `guestRoutes`.
- **Self-service password change** (`POST /api/v1/me/password`, session only, body `{currentPassword,
newPassword}`, 204; `auth.ChangePassword`, form in `settings/account`): the new password follows
  `passwordSchema` (the rules of setup and the administrator's reset, argon2id) and must differ from the
  current one (400 on `newPassword`). A wrong current password is a 400 field error on `currentPassword`
  (never 401: that reads as an expired session) and counts against the sign-in budget
  (`auth.LoginLimiter`, keyed by username + client address, so login, device-token login and this share it;
  a success refunds it; 429 once spent). The hash is replaced only if it is still the one the current
  password was checked against (a concurrent reset or change loses with the same field error). The second step and
  the passkeys stay. Every
  other session of the user ends, the calling one stays. **API tokens are kept**, unlike an
  administrator's reset: they are credentials the person made on purpose (MCP, Home Assistant, the
  mobile app) and can revoke under `/settings/tokens`; the reset revokes them because the account may be
  taken over. Records the auth event `password_changed` (actor = the user; `AUTH_EVENT_TYPES` is plain
  text in the database, so a new type needs no migration).
- **Retrying a POST**: an authenticated POST takes an optional `Idempotency-Key` header (8 to 128 characters), handled once in `bind` after
  authorisation, CSRF and validation; a repeat answers the first answer (200, `Idempotency-Replayed: true`), another request under the same key (other content, or a caller with other privileges) is a 409. The flag is `idempotencyKey` on the registry entry; the rules, the exclusions and the pruning are in `sync.md`. `GET /sync/state` and the
  `features` of `GET /household` are there too.
- **Two-step sign-in** (`internal/auth/{twofactor,totp}.go`; tables `two_factor`, `recovery_codes`): on for a user
  exactly when `two_factor.confirmed_at` is set. `POST /me/two-factor/setup` makes a secret (stored with `secrets.Encrypt`),
  `/enable` takes a code of it, switches on and answers the ten recovery codes, `/recovery-codes` replaces them, `/disable`
  deletes everything. The codes (80 bits, stored as sha256) are shown once and work once. Codes of the app are RFC 6238 (SHA-1, 6 digits,
  30 s, one step of tolerance either way) and work once: `last_used_step` only grows, in one conditional update.
  Sessions and tokens that exist when it is switched on stay valid.
- **The second step of a sign-in** is in `auth.VerifyCredentials`, so `POST /auth/login` and `POST /auth/token` have it alike. It keeps
  no state: the client sends name and password again, with `code` (of the app, or a recovery code). The right password without
  a code, or with a wrong one, is a **400 `invalid_request`** with `details.code` `second_factor_required` or
  `second_factor_invalid` (`SECOND_FACTOR_PROBLEMS`; `lib/second-factor.ts` on the web, `ConnectStore` in the apps). A wrong password is
  the same 401 with or without a code, so nobody learns that the account has a second step before knowing the password.
  Sign-in by code (`POST /auth/token/code`) has no second step: its code comes from a browser session that has passed it.
- **Released apps have no field for the code.** They show `formErrors[0]` of an `invalid_request` as it is, so that text (in the
  user's language) says to type the six digits right behind the password, and `codeBehind` takes them there. Both
  must stay for as long as such an app is in use. The second password check this needs runs for every wrong password that ends in six
  digits, whoever it is for, so its time says nothing about the account.
- **Wrong codes have a budget of their own** (`auth.SecondFactorLimiter`: 10 an hour per account from all addresses together),
  because the right password empties the sign-in budget. A right code refunds it.
- **Passkeys** (`internal/auth/passkeys.go` over `go-webauthn`; table `passkeys`; `lib/passkeys.ts` in the browser): discoverable and
  with user verification, so one passkey is a complete sign-in (`POST /auth/passkey/options`, then `/auth/passkey`: a new
  session) and never asks for a code. They belong to the host name the app is opened at (`relyingParty`, from the app origin: set `ORIGIN` behind a proxy):
  no IP addresses, https or `localhost`, and a new address needs new passkeys. Challenges are in memory,
  for five minutes, once, and one for adding a passkey belongs to the person who asked for it. At most 20 a person.
  Every refusal at sign-in is the same 401 `invalid_credentials`. The algorithms are fixed (EdDSA, ES256, RS256).
  **Web only:** an iOS or Android app may only use passkeys of domains that are built into it, and the domain here is whatever
  server a person runs. The apps have the second step.
- **Changing any of it** needs the current password (`confirmPassword`, the rules of the password change below; removing a passkey does
  not) and a browser session: `GET /me/security` and everything under `/me/two-factor` and `/me/passkeys` is session only.
- **Locked out:** an administrator's reset of somebody else's password also deletes that person's second step, recovery codes and
  passkeys (`clearSignInMethods`); resetting one's own does not. For the only administrator, `HAUSWART_TWO_FACTOR_RESET=<username>`
  switches the second step of that user off at every start until it is removed again.
