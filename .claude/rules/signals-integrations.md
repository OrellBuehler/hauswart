---
paths:
  - "internal/core/signals*.go"
  - "internal/core/connections*.go"
  - "src/lib/connections/**"
  - "internal/netguard/**"
  - "src/lib/hosts.ts"
  - "internal/homeassistant/**"
  - "internal/core/notifications*.go"
  - "internal/core/rooms*.go"
  - "internal/core/hints*.go"
  - "src/lib/api/schemas/{integrations,notification-settings,rooms,hints}.ts"
  - "internal/api/{integrations,notifications,inventory,hints}.go"
  - "tests/api/v1/{integrations,ha,rooms,hints}/**"
  - "src/lib/components/connections/**"
  - "src/routes/*/settings/integrations/**"
  - "src/routes/*/settings/notifications/**"
  - "src/routes/*/rooms/**"
---

# Signals, integrations and delivery

- **Adapters only fetch; the core decides.** An adapter turns what it read into `SignalReading`s and
  calls `core.IngestSignals(ctx, c, readings, source)` (`signals_ingest.go`): `upsertSignals` stores them (a
  reading without a value is skipped, so the last known value stays and the evaluator marks it stale
  after 24 h; numeric samples are written on change and every 6 h, pruned after a year), then
  auto-complete rules, hint reactions, re-evaluation of the tasks that read a changed signal, due
  reactions and `generateNotifications` run. Calendar dates go through `ReplaceExternalDates` and
  `AfterCalendarSync`. The first sight of a signal is never a "change".
- **Watch list**: `core.WatchedEntities` (`signals_watch.go`) = entity ids of active tasks' counter /
  state / calendar triggers (+ `estimateFrom`), auto-complete rules, preparation `leadValue`s and hint
  reactions, plus the calendar subscriptions (`engine.ExternalKey`). Saving a task, preparation or hint
  reaction emits `OnSignalNeedsChanged` (`events.go`) so an adapter reads soon, not at the next tick.
- **Auto-complete** (`autoComplete` on every recurring trigger, plus `autoCompleteOnReset` on counters):
  `{type: "counter_reset", entityId, minDrop}` (drop detected with `engine.CounterReset`)
  or `{type: "state_change", entityId, to, from?}`. The task is completed by the system (source `ha`,
  no user, counter snapshot = new value) with `idempotencyKey` `auto:<taskId>:<entityId>:<changedAt>`,
  so replaying a change completes nothing twice. A completion of a counter task without an explicit
  `counterValue` snapshots the counter (`CompleteTask`), so the next period starts there.
- **Hint reactions**: a matching transition (`toState`, optional `fromState`) inserts a
  `pending_reactions` row (unique per hint and transition) due after `delayMinutes`; it is cancelled
  when the signal leaves `toState` first. `processDueReactions` (run by the job `signals.worker` every 30 s and
  after each ingest) creates a `hint` notification (`notification_hint`: asset, title) per recipient
  (`all`, `assignee` of the linked task - every one of its assignees - or a list) and hands it to the channels. Restart-safe: rows only.
- **Worker** (`cmd/hauswart/jobs.go`): `signals.worker` (due reactions, `retryDeliveries`) and `signals.purge`
  every 6 h (samples, unused calendar dates, delivery records older than 90 days).
- **Delivery** (`notifications_deliveries.go`): `NotificationChannel.Deliver(ctx, c, notification, recipient,
actions, targets)` returns one outcome per target (`sent|failed|skipped`). Before calling a channel
  the core applies the person's `notification_prefs` (push on/off, `pushStages`, quiet hours in the
  household zone; held-back deliveries are `deferred` rows and sent by `retryDeliveries` afterwards) and
  mints a one-time token (24 random bytes, base64url, sha256 stored, valid 7 days) for the task stages
  prep / due_soon / due / overdue, passed as `actions: [{id: token, kind: "complete"}]`. Every outcome but `skipped`
  is a `notification_deliveries` row (status, error code, attempts, token hash, occurrence key).
  Failed targets are retried twice (2, 4 min); stale ones (read, settled occurrence, older than a day)
  are dropped. In-app notifications never depend on any of this. Three channels exist: `ha_notify` (below), `web_push`
  (`web-push.md`) and `app_push` (`app-push.md`); a person who set up several on one phone gets several. Title, text, path and tag of a
  pushed notification are made in `notifications_text.go` for all of them.
  `pushStages` also names the kinds without a task: `hint`, `comment`, `defect`, `receipt` and `budget`, on by default like the task
  stages (only `digest` is not). Migration `0040` added `receipt` and `budget` to every saved choice that was not empty, `0042` did so for `defect`.
  **Saving in an older app switches nothing off it does not know**: `PUT /me/notification-settings` takes the optional `knownStages` (what the
  client can show), and a stage that is in neither list stays as saved. Without the field `FIRST_PUSH_STAGES` count as known (apps up to 1.3.0, all but
  `defect`; never add to it). The web page always sends it, the apps to a server that lists `defectNotifications` (the body is strict).
  `notifyPerson` (`notifications_deliveries.go`) is `createNotification` plus `deliverToChannels` for one person.
- **The "done" tap**: `POST /api/v1/ha/action {"action": "HW_DONE_<token>"}`, bearer token of kind `ha`
  with scope `ha:action` (another kind is 403). The token resolves to the notification's task
  occurrence and person; the completion is attributed to that person (source `notification`), not to
  the calling token. Unknown or malformed action 404; expired token, deleted/archived task, an occurrence
  settled otherwise, or an undone completion 410 `gone`. A repeated tap answers 200 with the first
  completion (`replayed: true`) - chosen over 410 so a retried request after a lost response is safe.
- **Per-person targets**: `GET/PUT /api/v1/me/notification-settings` (own only; replace-all of
  preferences and up to 10 targets; `ha_notify` target = notify service name `^[a-z0-9_]+$`).
- **Connections** (`connections` table, `internal/core/connections.go`): one household row per kind
  (`userId` null; partial unique index) or one per person (`INTEGRATION_LEVELS` in `enums.ts`).
  `GET /integrations` (never the token; the address of a household connection only for administrators),
  `PUT|DELETE /integrations/{kind}` and `POST .../test` (household kinds need an administrator; a
  changed address needs the token again), pickers `GET /integrations/{kind}/{entities,notify-services,
calendars,devices,areas}` (any member; 404 not connected, 502 `upstream_error` with `details.code`). An
  adapter registers a `core.Integration` (`Kind`, `Capabilities`, `Validate?`, `CheckReferences?`, `Test`, `Operations`) in
  `core.Integrations`; it fails with an `*IntegrationError{Code, Message}`. Health (`status`, `lastError` code,
  `consecutiveFailures`) is recorded by the adapter; `DueForAttempt`/`BackoffMS` give the 1, 2, 4 ... 15 minute backoff.
- **Where a connection may point** (`vetConnectionTarget` in `connections.go`; `internal/netguard`, `policy.go` and
  `client.go`): the server fetches what a person enters, and Paperless and Kept are per person, so this is an SSRF
  surface. The household setting `integrationHostAllowlist` (hosts as `host` or `host:port`, normalised by
  `normalizeHostEntry`: lower case, IDN as punycode; exact match, no wildcards; an entry without a port allows every
  port; max 50; `PATCH /household`, shown in `GET /household` only with the `admin` scope) applies when a **non-admin
  saves a user-level connection**: the host must be listed, else 403 `forbidden` with a message that names the host.
  Administrators may save any host and saving never adds to the list (keep it explicit); an empty list means members
  cannot connect. For everybody: link-local (169.254.0.0/16, fe80::/10), the metadata endpoints (100.100.100.200,
  fd00:ec2::254, `metadata.google.internal`) and IPv4-mapped / NAT64 spellings of them are refused after name resolution
  (every answered address is checked) at save time (400 field error on `baseUrl`) and before **every** request in
  `netguard.Client` and before the Home Assistant WebSocket (`blocked_host`, shown as the connection's `lastError`). Loopback
  (127.0.0.0/8, ::1, 0.0.0.0) only for administrators and household-wide connections: `ResolvedConnection.AllowLoopback`
  is computed from the owner's current role on every `ResolveConnection`, so a demotion applies at once (403 at save,
  `blocked_host` at request time). A name that does not resolve is left to the request. The client connects only to
  an address it has just checked, follows no redirect and uses no proxy, so a name that answers differently between check
  and connection (DNS rebinding) is of no use; a connection's responses only ever go to its owner. Tests run lenient
  (`netguard.SetTestPolicy`, from `hostPolicy` of `#lib/testing/adapters.ts`, set by the vitest setup: loopback
  allowed, names not resolved, metadata still blocked); tests of the policy switch it off and stub `hostPolicy.resolver`.
  Members saving in tests need `allowIntegrationHosts(host)` (`#lib/testing/integrations.ts`).
  **A second, strict mode** (`netguard.ResolvePublic`, `ClassifyPublicAddress`) is for an address somebody typed to be fetched once (`POST /attachments/from-url`): public
  addresses only, standard ports, http and https, no credentials, checked on every redirect; the table and the rules are in `task-steps.md`. It shares the
  resolver and the lenient test mode with this policy.
- **Home Assistant adapter** (`internal/homeassistant`, registered in `cmd/hauswart/jobs.go`): one job
  (`homeassistant.scheduler`) reads the watched entities every 60 s and the calendars (next 60 days, per
  subscription key, household zone) every 6 h and at once for a new calendar; saving a connection reads
  immediately. `ha_notify` channel: `notify/<target>` with title and text rendered in the recipient's
  language, a link built from `config.appUrl` (else `ORIGIN`, else the bare path), tag `hw-task-<id>`,
  button "Erledigt"/"Done" = `HW_DONE_<token>`. Entity ids that are not valid are never requested; an
  entity HA does not know is only counted. Assets can carry `externalSource`/`externalRef`; the devices
  picker lists registry devices matching no asset (reference, name, or model with overlapping name).
  Entity names in code and tests stay synthetic (`sensor.example_*`). Events hauswart wrote into a calendar itself
  (they carry the marker of "Calendar sync") are left out when a calendar is read for `ha_calendar` dates.
- **Areas as rooms** (`internal/core/rooms.go`; `lib/connections/areas.ts` for the web app): the adapter operation `areas` answers
  `{id, name, floor}` (floor names from `config/floor_registry/list`, which an older Home Assistant refuses: then no
  floors, logged by code; ordered by floor level, then name) and knows nothing about rooms; the core says "areas of
  a connected system" and stores the id in `rooms.haAreaId` (a name kept for the column, no provider is recorded).
  `GET /integrations/{kind}/areas` adds `roomId` (the room that stores that id, compared without case and punctuation).
  `POST /rooms/import-areas {kind, areaIds}` (scope `write`) re-reads the areas, so names come from the system and
  never from the caller, then in one transaction, per area in the order given: a room that stores the id is
  `unchanged`; else an unlinked room of the same name (case, accents and `ue`/`ü` spellings ignored) takes the id
  (`linked`; a stored id that no listed area has counts as unlinked, one that belongs to another listed area does not);
  else a room is `created` (name cut to 100 characters, sort order at the end, slug as for any room); an id the system
  does not list is `not_found`. Repeating changes nothing, and a later rename in Home Assistant never touches the room.
  There is no unique index on `haAreaId`: the room form's area picker (`components/connections/area-picker.svelte`,
  a plain field without a usable connection) disables areas another room already stores. The import dialog
  (`area-import-dialog.svelte`, "Aus Home Assistant übernehmen" on the rooms page) previews with `matchAreaToRoom`,
  which has to agree with `ImportAreas`. Device suggestions carry `areaId` so `roomForArea` matches by id first.
