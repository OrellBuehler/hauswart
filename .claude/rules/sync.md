---
paths:
  - "src/lib/server/sync/**"
  - "src/lib/server/idempotency/**"
  - "src/lib/server/api/bind*.ts"
  - "src/lib/server/api/handlers/sync.ts"
  - "src/lib/api/features.ts"
  - "src/lib/api/schemas/sync.ts"
  - "src/routes/api/v1/sync/**"
  - "src/routes/api/v1/idempotency-header.test.ts"
  - "drizzle/0039_idempotency_keys.sql"
---

# Sync support: the Idempotency-Key header, the sync state, the capability flag

The server half of offline use in the apps: a client that kept a copy of the data asks which parts changed
(`GET /sync/state`) and one that kept writes while it had no connection can send them again without booking twice
(`Idempotency-Key`). Everything is additive: a client that knows neither keeps working, and so does a server without them
(`features` on `GET /household` says which one it talks to). Nothing here is a change feed: see "Not built".

## `Idempotency-Key`

- **Which endpoints.** Every registry entry with `idempotencyKey: true`, which is the default of a POST that an authenticated
  caller (session or token) makes and that answers JSON, multipart request bodies included (`defineEndpoint` in `registry.ts`;
  `bind.ts` knows no endpoint by name). `idempotencyKey: false` opts out; `true` on anything but such a POST throws when the
  registry loads. **The rule for opting out, in one sentence: no key where the answer holds a secret, where a repeat must run
  again, or where nothing is written.** **Opted out**: nothing is written, `tasksPreview` and `pagesPreview` (a repeat is as good
  as the first); the answer holds a secret that is shown once and must not be stored again for 90 days (or the request holds a
  password), `authLogout` (ends the credential the key would be checked against), `authChangePassword`, `twoFactorSetup`, `twoFactorEnable`,
  `twoFactorDisable`, `twoFactorRecoveryCodes`, `passkeysOptions`, `tokensCreate`,
  `usersCreate`, `calendarFeedsCreate`, `calendarFeedsRotate`, `guestLinksCreate`, `guestLinksRotate`; a repeat must run again,
  because the point is what happens now: `integrationsTest` (a connection test), `pushDevicesTest` (a test message), `financeSync` and `calendarTargetsSync` (a sync),
  `costRecurrencesRun` (books the next occurrence that is due), `usersRevokeTokens` (revokes the tokens that exist now); and
  `costsImport` (a stateless preview whose answer is large, and whose commit has a key per row of its own). Public endpoints
  (`setup`, `authLogin`, `authToken`, `authPasskeyOptions`, `authPasskey`) and binary ones (`mcp`) never take it. `registry.test.ts` pins the list, so a new POST takes
  the header unless somebody opts it out on purpose. The OpenAPI document gets the optional header parameter, a `409` and, next to
  the success response, a `200` (or `204`) with the `Idempotency-Replayed` header, all generated from the flag; the semantics are
  written once, in the API description (`IDEMPOTENCY_API_DOC` in `openapi.ts`). The generated Kotlin client ignores header
  parameters and takes the first success status of an endpoint, which is why the replay `200` repeats the `201`'s schema.
- **The flow** (`bind.ts`, `idempotency/keys.ts`): after authentication, authorisation, the CSRF check and the validation of
  params, query and body (so a request that is refused for any of these spends no key, and a cross-site request or an anonymous
  one can never be answered from a stored answer), `claimKey` decides in one synchronous step:
  - **no row**: a `pending` row is inserted (unique `(user_id, key)`; a unique violation, i.e. a race, is read again and handled
    as below), the handler runs, and its JSON status and body are stored (`completeKey`, state `done`);
  - **`done`, same operation and digest**: the stored body is answered with status **200** (**204** for an answer without a
    body) and `Idempotency-Replayed: true`; the handler does not run and nothing is written;
  - **another operation or digest** (the digest also covers the caller's privileges, see below): 409 `conflict`, `details.code`
    `idempotency_key_reused` (also while the first request is still `pending`);
  - **`pending` for less than 60 s** (`PENDING_TAKEOVER_MS`; `updated_at` of the row): 409 `conflict`, `details.code`
    `idempotency_in_progress` with **`Retry-After`** and `details.retryAfterSeconds`: the seconds left until a takeover, rounded
    up, at least 1 (`errorResponse` in `bind.ts` sends the header for any error whose `details.retryAfterSeconds` is a number,
    which is what `rateLimitedError` does too). **Older**: taken over with a compare-and-set on `updated_at` and run again (the
    first request died or hangs; two retries that arrive together cannot both take it; the one that loses the race is
    `idempotency_in_progress` with the full minute);
  - **the handler throws, or any error answer comes out**: the `pending` row is deleted (`releaseKey`), so a refused request spends
    no key and a corrected retry under the same key works. A row that is already `done` is never released.
  - **The claim is the proof of ownership.** `claimKey` returns the row's id and the `updatedAt` it wrote (`RunClaim`);
    `completeKey` and `releaseKey` act only on a row that is still `pending` **and** still has that `updatedAt`. So when request A
    is taken over by B after a minute, A failing does not delete B's row, and A finishing does not overwrite B's answer or store
    its own while B runs: `completeKey` answers false and `bind` logs `idempotency.claim_lost` (endpoint only). Both A and B ran the
    handler then, which is the accepted limit below.
- **A key** is 8 to 128 characters (`idempotencyKeySchema`, the same bounds as the body keys), unique per person whatever
  credential they use (session, mobile token and API token share keys), else 400 `invalid_request` with the field error under
  `details.header` (`invalidField(..., "header")`). A key is chosen by the client, one per attempt to carry out an action; it is
  never logged and the stored answer never is either.
- **What counts as the same request** (`idempotency/digest.ts`, `requestDigest`): the SHA-256 of the registry id, the path with its
  parameters, the query (entries sorted), the body as the client sent it (parsed JSON with its keys sorted at every depth, so
  a client that writes them in another order sends the same request; a multipart body by its fields and, per file, name, size and
  SHA-256 of the bytes, since its boundary differs from one encoding to the next; the declared content type of a file does not
  count, the server sniffs it anyway) and **the caller's privileges**. Taken before the schema parsed the body, so a default that a
  schema fills in does not make two requests equal. Only the hash is stored.
  - **Privileges** (`privilegesOf`): the user's role and the scopes the caller really holds (`principal.scopes`: a session's are
    everything its role allows, a token's are its own capped by the owner's current role), sorted, folded into the digest as one
    string (`member:costs:write docs:write ...`). A replay needs the same privileges as the first request, because a handler can
    check more than the registry's scopes (`requireOwnerScope` in `handlers/attachments.ts` and `documents.ts`: `docs:write` for a
    page, `costs:write` for a cost entry; the administrator check of a household calendar target or connection; `canDelete` in the
    answer to a comment, which follows the role): a demoted administrator, or a token with fewer scopes, that sends the first request's key gets **409
    `idempotency_key_reused`**, never the stored answer. The kind of credential is not part of it: a browser session and a device
    token of the same person with equal scopes are one caller and share keys (a mobile token holds fewer scopes than a session,
    so it is not that caller). It is in the digest, not a column of its own, so no migration and one comparison.
  - **Depth**: a body (as sent, before the schema stripped anything) nested more than `MAX_DIGEST_DEPTH` (64) levels deep is a 400
    `invalid_request` with the field error under `details.header` (`Idempotency-Key`), instead of the stack overflow (a 500) the
    recursion hit at some thousand levels. Only a request that carries the header can meet it; without one the body is not
    walked. No endpoint's body is anywhere near that deep.
- **The body keys stay as they are.** `POST /costs`, `/settlements`, `/ai-tasks`, `/tasks/{id}/complete` and `/skip` have an
  `idempotencyKey` field with their own rules (200 on a repeat without a replay header, their own 409 text, the key free again
  once the entry is deleted). **If the parsed body carries `idempotencyKey` the header is ignored** (not even validated): decided
  by the parsed body in `bodyCarriesKey`, never by a list of endpoints, so a future body key gets this for free. Without a body
  key, the same endpoints honour the header like any other. The two kinds of key never meet: a body key is a column of the
  entry, a header key a row of `idempotency_keys`.
- **The table** (`idempotency_keys`, migration `0039`): `user_id` (cascade), `key`, `operation`, `request_digest`, `state`
  (`pending|done`), `status`, `response` (the JSON text), the usual timestamps; unique on `(user_id, key)`, index on `created_at`.
  The stored answer is the response body of the first request, so it is domain data and lives as long as the row.
- **Pruning**: rows whose `created_at` is older than 90 days (`KEY_RETENTION_MS`) are deleted by `startCredentialPurge`
  (`auth/purge.ts`, every 6 hours, logged as `idempotency.purge` with the count). No scheduler of its own. A key is therefore
  good for 90 days from its first use; a takeover does not extend that.
- **Accepted limits.** (1) The handler commits before its answer is stored, and the two cannot share a transaction (the handler is
  async): a crash between them, or a failure to store (logged `idempotency.store_failed` with endpoint and error name, the
  success is still answered), leaves a `pending` row. A retry within a minute is `idempotency_in_progress`; one after it runs the
  request again, so in that window the request can be carried out twice. Failing to free a key after a failed request
  (`idempotency.release_failed`, the failure of the request is still the answer) leaves the same row. (2) **A failed request frees
  the key only as far as the handler's writes rolled back.** A handler that throws after it committed (a service that commits and
  then fails on a later step, or an answer that does not pass response validation outside production) leaves its effects, and
  the freed key lets a header-only retry run again, so such a request can be carried out twice too. The endpoints that have a
  body key of their own are not affected: their key is a column of what was written. (3) A request that is taken over after a minute
  and then finishes is carried out twice (A and B both ran the handler); only B's answer is stored. (4) A response is stored whole,
  whatever its size. Almost every answer is small; the preview of `POST /costs/import` is not, which is one reason that endpoint takes no key.

## `GET /api/v1/sync/state`

- **Contract** (`schemas/sync.ts`, handler `handlers/sync.ts`, service `sync/state.ts`): auth `both`, scope `read` (in
  `MOBILE_TOKEN_SCOPES`), answers `{today, topics: {<topic>: "<token>"}}`. `topics` is a record of string to string in the schema, so
  a newer server may add a topic and an older client keeps reading; the names are `SYNC_TOPICS` in `enums.ts`: `household`,
  `tasks`, `appointments`, `assets`, `rooms`, `contacts`, `defects`, `parts`, `costs`, `docs`, `documents`, `insurance`,
  `vehicles`, `notifications`, `floorPlans`. A client compares a token with the one it saved, never parses it (16 hex characters today).
- **The token** of a topic is a SHA-256 over the topic's name and, per source of the topic, `count(*)` and `max(updated_at)`
  (`max(created_at)` for a table without `updated_at`), plus `today` for a date-dependent topic. Aggregate queries only, no row
  is loaded; a source that several topics share is read once per request. About 35 ms for 50,000 rows in each of three big
  tables (measured), a few ms for a household's real size.
- **The mapping** is one plain structure, `TOPIC_TABLES` in `sync/state.ts`: per topic its sources (a table, or a part of one:
  `commentsOf(entity types)`, `attachmentsOf(owner types)`, `ownRows(table, userColumn)`) and whether it depends on the day. A
  topic lists **every table whose rows its screens show**, not only its own: a task shows its device's and room's names, the
  names of its assignees, the stock of its parts, the next appointment; an asset shows its room, vehicle summary, hints, notes,
  insurance, the cost figures of its service log; counts such as `commentCount`, `stepCount` and `openNoteCount` are why the
  comments, attachments and notes of a topic are listed with it. Over-listing costs a read that was not needed, under-listing
  leaves a screen stale, so a doubtful table goes in. **Derived endpoints have no topic of their own**: the dashboard is
  `tasks` + `defects` + `assets` (warranties) + `parts` (order list) + `costs`; `GET /warranties` `assets`; `GET /parts/order-now`
  `parts`; cost summary, balances, budgets and the receipt queue `costs`; vehicle statistics `vehicles`; `search` and
  `emergency` read from several (the client re-asks them when any of them moves); the calendar feeds and guest pages are not
  synced. The receipt queue and the finance inbox are in `costs` (with `vehicle_details`, whose unit a fuel receipt shows), the hints, notes, service log and warranties in `assets`.
- **Date-dependent topics** (`today: true`): `tasks` (statuses, preparations), `assets` (warranty status and days left),
  `parts` (the order list), `costs` (default year, budget status), `vehicles` (tire age, statistics). The others are not:
  appointments, notifications, insurance (the cancellation deadline comes from the end date), defects, docs, documents, contacts,
  rooms and the household show nothing relative to the day. Add `today` to a topic when a screen of it starts to.
- **Per person**: `notifications` (the person's rows and the household-wide ones, `user_id` null; their preferences and targets)
  and `documents` (the household's links, the cache rows of the caller's own connections, the caller's uploads) use `perUser`
  sources with a `where` on the caller's id (`ownRows`); `finance_suggestions` (the inbox) is filtered the same way inside
  `costs`. A token of another member is never influenced by those rows (tested with two users). `connections` is in no topic:
  its `updated_at` moves with every health check. **Which tables are per person is derived from the schema, not listed**: a
  table is tied to a person when it has a foreign key to `users` or `connections` that **cascades** (the row goes with the
  person). A key that is set to null or restricts when the person goes (`created_by`, `paid_by_user_id`, `user_id` of a comment,
  a completion, a defect event, a stock movement; `from_user_id` of a payment) only records who did something to household data,
  which every member sees, and is no ownership. `state.test.ts` therefore requires of every table in a topic that has a cascading
  key: a `perUser` source with a `where` (and then in every topic that shows it), or an entry in `SHARED_DESPITE_OWNER_COLUMN`
  (`sync/state.ts`) with the reason: today `cost_book_participants`, `cost_entry_shares` and `cost_entry_payers`, the members'
  parts of shared cost data, which cascade only because a part without its person means nothing. A new table of someone's own
  data cannot join a topic without a filter, and a new cascading key on shared data needs a stated reason.
- **The guard** (`sync/state.test.ts`): every table of `schema.ts` is in a topic or in `NOT_SYNCED` with a reason (sessions,
  tokens, idempotency keys, connections, calendar bookkeeping, signals and their samples, delivery bookkeeping, feed and guest
  addresses, the finance sync's own tables); never in both; every kind of comment (`COMMENT_ENTITY_TYPES`) and attachment owner
  (`ATTACHMENT_OWNER_TYPES`) is in a topic; a table without a timestamp must be on `COUNT_ONLY_TABLES` (`cost_entry_payers`,
  `cost_entry_shares`, `cost_entry_tags`, `insurance_policy_assets`: only their count is read, their parent row is written with
  them); and the per-person rule of the bullet above. **A new table must be placed or the build fails**; a new comment or
  attachment owner too. The route test `routes/api/v1/sync/state/sync-state.test.ts` pins, per write through the API, which topics
  move and which must not.
- **Hard deletes** change the count, so deleting a row that was not the newest moves the token (count plus max is the whole
  mechanism; there is no tombstone). **Count plus max is accepted as good enough**: a change that leaves both as they were is not
  seen, i.e. a second edit of the same row within the same millisecond as the first (the client would have to have read between
  them), a row set back to an older time on purpose, and a delete and an insert in one millisecond into a topic that is not
  otherwise touched. A client that must be sure reads the topic.
- **The `updated_at` audit** (every write to a topic table was read for a stale `updated_at`). `.update().set()` moves
  `updated_at` itself (`$onUpdate`, also in `onConflictDoUpdate`: tested); a write that names it explicitly was checked.
  - **Fixed, too much movement** (a topic that moved every few minutes without a change): `task_state` was rewritten by every
    evaluator round (`updated_at` now moves only when the verdict does; `evaluated_at` alone does not, so the `tasks` token is
    quiet between changes: `evaluator.ts` `sameVerdict`); the documents cache rewrote every document a link points at at each sync
    (`documents/cache.ts` `store`: `syncedAt` only when nothing else changed); a pending finance suggestion took the provider's
    payload at every sync (`finance/suggestions.ts`: written only when the payload or the bill references differ).
  - **Checked, correct**: the cost entry is written on a change of its tags, shares or payers alone (`updateCost`: "a change of the
    tags alone still counts"); the finance back-link (`provider_link_id`, `link_synced_at`) keeps `updated_at` on purpose and is
    not on the wire (`financeLinked` and `providerUrl` come from the tie, which moves it); `notification_prefs` upserts move it;
    the warranty from documents writes only on a change; the odometer, stock, defect and cost children are written with their
    parent.
  - **Left stale on purpose, and so not seen** (written back as it was, because something else reads it): `tasks.updated_at`
    when only `steps_source` changes (the iCal feed and calendar sync read it; a change of the steps themselves moves
    `task_steps`, a change of the source label or link alone is not seen by the `tasks` token); `ai_tasks` when somebody
    claims a receipt (`takeLease`; the claim shows only on the receipts page, a client that shows it should poll); the
    rendered `body_html` of a comment and the re-rendered pages (a cache, never a change of the text); `task_state.evaluated_at`
    (when the evaluator last looked) on the wire as `evaluatedAt` of a task: it moves every five minutes whether or not the
    verdict did, so it keeps `updated_at` (see "too much movement" above) and the `tasks` token does not see it change. **No client
    reads `evaluatedAt`** (not the web app, the apps' screens or the MCP server; it is only in the generated models and fixtures),
    so a screen can never be stale because of it; one that starts to would have to read the task.
  - **Not synced, no timestamp to fix**: `finance_sync_state`, `signals` upserts and the other tables of `NOT_SYNCED`.
- **Live readings are not a source.** A task whose verdict follows a reading (a counter, a state, a calendar of another
  system) changes its row in `task_state` when the evaluator sees the change, at most five minutes later; the readings
  themselves (`signals`, `signal_samples`, `external_dates`) change too often and are not synced. The same goes for the
  preparation lead of a live signal.

## `features` on `GET /household`

`features: string[]` (`API_FEATURES` in `lib/api/features.ts`, `["idempotency", "sync", "fuelReceipts", "assetBarcode", "floorPlans"]`; optional in the schema, always sent,
so a client reads an older server's answer without it): what this server can do beyond the first API, so an app can ask before
it sends a header or calls an endpoint, instead of guessing from a 400 or a 404. Names are only ever added; never remove one.
Add a name to the constant when a feature that needs the server's help ships.

## Not built (deliberately)

- **Tombstones, `updatedSince`, a change feed or a push channel.** A client that sees a moved token reads the topic again with the
  list endpoints it has; there is no way to ask "what changed since". Deleted rows are noticed because the list shrinks.
- **Per-row versions or conflict detection** beyond what the API already has (`rev` of documentation pages, the
  `idempotencyKey` bodies). Deciding what to do when two people changed the same thing is the client's.
- **Per-endpoint ETags or `If-None-Match` on lists**, per-topic detail (which rows changed), and a topic for the calendar feeds
  or guest pages.
- **Replaying binary answers.** The endpoints that answer files take no key.

## Tests

`idempotency/keys.test.ts` (claim, replay, takeover at 60 s, `retryAfterSeconds`, the ownership of a claim in both orders of a
takeover, release, prune at 90 days, per person), `idempotency/digest.test.ts` (key order, files, privileges, the depth limit),
`routes/api/v1/idempotency-header.test.ts` (through the real hook: `POST /defects`, `POST /parts/{id}/stock`, the multipart
`POST /attachments`, body keys with a header, opted-out endpoints, CSRF, anonymous callers; the privileges of the caller (a
demoted administrator on `POST /calendar-targets`, a token without `docs:write` on a page upload, a session and a token with equal
scopes); two requests at once through a slow handler (`bind` with a gate), `Retry-After`, `idempotency.store_failed` and
`idempotency.release_failed` (a SQLite trigger that aborts the write), `idempotency.claim_lost`, a body nested 20,000 deep),
`auth/purge.test.ts` (the prune on the scheduler), `sync/state.test.ts` (the guard, insert, update, hard delete, day, per-person
isolation, comments and attachments), `routes/api/v1/sync/state/sync-state.test.ts` (the endpoint, credentials, topics per write),
`tasks/evaluator.test.ts`, `documents/cache.test.ts` and `finance/suggestions.test.ts` (the noise guards), `api/registry.test.ts`
and `api/openapi.test.ts` (the flag, the pinned list of opt-outs and the documented header), `server/migrations.test.ts` (the only
table `0039` adds), `routes/api/v1/household/household.test.ts` (`features`).
