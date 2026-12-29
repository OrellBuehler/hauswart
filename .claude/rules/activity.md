---
paths:
  - "internal/core/activity*.go"
  - "internal/db/watch*.go"
  - "internal/api/activity.go"
  - "internal/mcp/tools_activity.go"
  - "src/lib/api/schemas/activity.ts"
  - "src/lib/activity/**"
  - "src/lib/components/activity/**"
  - "src/routes/?app?/activity/**"
  - "mobile/shared/src/commonMain/kotlin/ch/orellbuehler/hauswart/feature/activity/**"
  - "tests/api/v1/activity/**"
  - "drizzle/schema.ts"
---

# The activity log

Who added, changed or deleted what, with the values before and after: `activity_log`, `GET /activity`, the page `/activity`
("Änderungen") and the MCP tool `list_activity`. It is written, read and never changed: no undo, no clearing, no pruning.

## How a change gets in

- **SQLite says what changed** (`internal/db/watch.go`): on the writer connection a pre-update hook collects every row a
  transaction inserted, changed or deleted in a watched table, also by a cascade, a trigger or a hand-written statement. So
  **no service does anything for the log**, and none can forget to. A write outside of `c.Tx` gets a transaction of its own. What
  a savepoint or a failed statement took back is forgotten.
- Right before the commit `core.RecordActivity` turns the rows into entries **in the same transaction** (behind a savepoint). When
  that fails, `db.report_failed` is logged and the person's change is saved without an entry. In the tests it fails the request
  instead (`db.ReportsMustWork`), so the whole API suite checks the recorder.
- **Who** is `c.DB.Origin`: the user, the way (`source`), the token's name and the batch. `bind.go` sets it per request
  (`Call.origin`): session `web`, token `app` (mobile), `assistant` (mcp, or any token through the MCP endpoint), `ha`, else `api`.
  A tap on a notification is `notification` and the person it was sent to. A session without an origin (jobs) is `automation` with
  nobody; a job that works for a person sets one (`documents_uploads.go`).
- **A batch** is one request. The list shows it once, by the first row that fits the filters; `related` counts the others and
  `?batchId=` lists them. The order (`seq`): what was done, then what came of it (`late` tables), and what belongs to a record that was
  itself added or deleted last.

## What is kept (`activity_tables.go`)

- Every table is in `activityTables` or in `notInActivity` of the test, and **every column is a field, a state or `skipped`**:
  `TestActivityCoversEveryColumn` fails for a new one, so somebody decides. A new field also needs `activity_field_<snake case>` in
  the messages and, when it is a choice, its message prefix in `src/lib/activity/choices.json` (`TestActivityFieldsHaveNames`,
  `values.test.ts`); a new kind of record `activity_type_<kind>`. The web app and both phone apps read these.
- A table has entries of its own (`entity`), adds columns to another record (`extends`: `vehicle_details`) or is a list of one
  (`item`: tags, shares, payers, steps, ...). A list that is written anew counts only where it differs.
- **States** are actions: `archived_at` archives and restores, `revoked_at` of a completion undoes, `deleted_at` of a comment and
  `revoked_at` of a feed or guest link delete (`gone`: the later removal of the row is not told again).
- Names (`title`, `label`) are kept as they were; ids may point at what is gone, so there are no foreign keys. `url` is worked out when
  the log is read and null for what no longer exists.
- Values are text with a `type`. Texts are cut to 400 bytes around the change in lists (`cut`), whole in `GET /activity/{id}`.

## What is not kept

- **Secrets**: tokens, addresses, PINs and settings of connections are `noticed`: the field and "changed", no value
  (`TestActivityKeepsNoSecrets`). Page texts come from `plain_text`, which has no `:::secret` blocks; any other text with the word is cut
  off at the first `:::`. A changed secret block shows as a changed text without values.
- **Comment texts**: only that one was written, changed or deleted. A linked document has its role and label, never its title.
- Sign-in, roles, passwords and tokens (`auth_events` has them), what is worked out or synced (`task_state`, `external_*`), signals,
  notifications, the finance inbox.

## Who sees it

Everybody with `read` sees everything, except entries about something personal (`private_to_user_id`: a person's own connection,
connected calendar or calendar feed): those are left out of every query and count for others, `onlyYou` for the person. `tokenName` is
answered only to the person the token belongs to.

## Web app

`/activity` groups by day; filters are in the address (`filters.ts`), `entityType` and `entityId` give the history of one record.
Detail pages end with `ActivityLink`. An edit shows its first three changes, a new or deleted record its values on request. A field, kind or
choice this version has no word for gets a general one.

The phone apps have the same page and links (`mobile/CLAUDE.md`, "Activity log"). They read `choices.json` when they are built, so a changed
prefix or a removed message shows up in their builds as well.
