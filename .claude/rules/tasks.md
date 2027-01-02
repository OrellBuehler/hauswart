---
paths:
  - "src/lib/tasks/**"
  - "internal/engine/**"
  - "internal/core/tasks*.go"
  - "internal/core/notifications*.go"
  - "scripts/seed/**"
  - "src/lib/api/schemas/{tasks,notifications,seed,dashboard}.ts"
  - "internal/api/{tasks,notifications,dashboard}.go"
  - "tests/api/v1/{tasks,completions,notifications,dashboard}/**"
  - "src/lib/components/{tasks,dashboard}/**"
  - "src/routes/(app)/+page.*"
  - "src/routes/(app)/tasks/**"
  - "seed/**"
  - "scripts/seed.ts"
---

# Tasks, evaluation and notifications

- **The engine decides, the database remembers.** The engine (`internal/engine`) is pure. `task_state`
  holds its last verdict per task (status, due date, occurrence key, estimate, current assignees). It is a
  cache: `core.EvaluateAll` rebuilds it from `tasks` and the non-revoked `task_completions`. A task is
  re-evaluated when it is created, edited, completed, skipped, undone or snoozed (synchronously, before the
  response) and every five minutes by the job `tasks.evaluator` (`cmd/hauswart/jobs.go`, `core.SweepTasks`; it also runs
  `generateNotifications` and `notifyBudgets`). Lists, the dashboard and notifications read the cache.
- **Live readings come from the database.** The evaluator reads `signals`, `signal_samples` and
  `external_dates` (`loadSignals`, `internal/core/tasks_evaluator.go`). Without readings, signal-based
  triggers report `unknown`. The evaluator also keeps `task_state.counterBaseline` (the first
  fresh reading of a counter task, until a completion snapshots one) and `activeSince` (since when a
  state condition holds; forgotten when it stops holding). A reading with source `manual` (typed in
  by a person, e.g. an odometer) never goes stale (`Signal.Fresh`), is never pruned (neither the
  signal nor its samples), its samples are loaded 400 days back and its estimates look back up to a
  year (`sparseWindows`); every other reading is stale after 24 h as before.
- **`counter_delta.orEvery`** `{every, unit}` makes a counter task also fall due by time: when the
  counter threshold is reached or the interval since the last completion (the task's creation, the
  `startedOn` the evaluator passes, when there is none) has passed, whichever comes first. While the
  counter is short of its threshold the time limit sets the status and the date shown is the earlier
  of the limit and the counter estimate: `dueKind` `exact` for the limit, `estimated` while the
  estimate comes first. Once the counter has crossed its threshold the status follows the counter:
  `dueKind` `condition`, `dueDate` the day the evaluator first saw it there, `due` from then and
  `overdue` after the grace days counted from that day - unless the time limit had already fallen on
  an earlier day, which then stays the date and sets the status (`exact`). In the `estimated` case
  `dueDate` **stays the hard time limit** and
  `estimate` carries the earlier guess, so the status, the "due soon" notification and the iCal feed
  keep the limit; whoever shows a date takes `engine.ShownDate` / `engine.ShownIsEstimate`
  (`shownDate` / `shownDateIsEstimate` of `lib/tasks/engine/shown.ts` in the web app: the estimate for kind `estimated`,
  else the due date) instead of `dueDate ?? estimate`. Lists, the dashboard and preparations use the estimate, the detail page
  shows both ("~ date" and "at the latest ..."). A missing, stale or baseline-less counter no longer makes the task
  `unknown`: the time half decides, the reason (`signal_missing`, `signal_stale`, `baseline_missing`)
  is still reported. The occurrence key stays `c:<last completion id>`. `createTask` stores
  `createdAt` from the injected clock.
- **A completion settles the occurrence the task shows** (`occurrenceKey` defaults to the cached
  one; `dueDateAtCompletion` is stored with it). Sources: a session is `manual` (or `qr` /
  `notification` when it says so); a token is attributed by its kind (`mcp`, `ha`, otherwise
  `api`) and its own `source` field is ignored. `idempotencyKey` makes retries return the first
  completion (200 instead of 201). Undo is a soft revoke within 7 days of recording, by any member.
  **An occurrence that is done takes no second completion** while the task still shows it: a one-off, warranty or bill task and a state
  condition keep their occurrence when it is done (`state.reasons` has `completed` or `acknowledged`; a Home Assistant calendar without open
  events too), so a repeat (another person, an old page, an app that waited offline) answers 200 with the completion that settled it and
  `alreadySettled: true`, and nothing is written (`settlingCompletion`, `internal/core/tasks_completions.go`; recording and evaluating are one
  transaction, so two requests at once cannot both get through). With a note or a `serviceLog`, which would be lost, it is a 409 with
  `details.code` `already_settled`. Skipping is the same; what was only skipped can still be completed, and after an undo it is open again.
  The clients offer no "Erledigt" then and nothing to skip or put off (`isDone` / `isSettled`: `lib/tasks/settled.ts`, `TaskRows.kt`;
  `canComplete` / `canSkip` in the apps), and say "war schon abgeschlossen" without "Rückgängig", which would take back somebody else's completion.
  **Any other given `occurrenceKey` is stored as it is**: a recurring task has moved on, so an occurrence somebody settled already gets a second
  completion row, and the next one is not settled by it. `completedAt` is checked only against the future (more than 5 minutes ahead is a 400
  on the field); the idempotency key is looked up before that check and compared by task id only, so a repeat may carry other
  `completedAt`/`occurrenceKey` values than the first request. The apps queue completions and skips offline and send the
  occurrence they showed (`occurrenceKey` of the task's state; `DashboardTask.occurrenceKey` for a dashboard row) and, when the item
  waited more than 5 minutes, the time it was entered as `completedAt`.
- **Rotation** is computed in the evaluator (`engine.Rotation.Assignees`, `internal/engine/plan.go`); the "fair"
  strategy weighs minutes of work (task effort, 15 if unset) of the last 90 days.
- **Who a task belongs to.** A `fixed` task has one person or several who are **jointly responsible**: `tasks.assignee_user_ids`
  (JSON text array, order kept, the first is the first assignee) and the cache `task_state.current_assignee_user_ids`
  (`Rotation.Assignees`: all of them for `fixed`, the one whose turn it is for `rotate`, none otherwise). Joint means one completion per
  occurrence: whoever completes it completes it for everyone, nothing is split per person. The array is a JSON column, not a join table,
  like `rotation_order`: a row stays self-contained for every synchronous reader (wire, notifications, calendar entries, dashboard),
  "is it mine" is `assignedToSQL` (`internal/core/tasks.go`: `EXISTS (SELECT 1 FROM json_each(s.current_assignee_user_ids) ...)`)
  and users are never deleted. The old columns `assignee_user_id` / `current_assignee_user_id` stay as the **first** of the list and
  are written by the service only (the foreign keys remain). Everything that asks "is this task mine" treats the task as belonging to
  each assignee: the `assignee` filter of `GET /tasks` (`me` or an id), the dashboard, iCal scope `mine`, calendar sync scope `mine`,
  notifications (`notifyMode: "assignee"`: every assignee is a recipient, each with their own row, delivery and done token), the
  digest, hint reactions with `notify: "assignee"`, the comment audience, the clients' "mine" filters and MCP `list_upcoming mine`.
  Nothing in the statistics attributes by assignee.
- **Assignment on the wire (additive).** Responses carry `assigneeUserIds` (task), `currentAssigneeUserIds` (state) and
  `assigneeUserIds` + `assigneeNames` (dashboard entries) next to the old single fields, which hold the first person (null for
  nobody). The new fields are optional in the schemas (`stepCount` precedent) so new clients read old servers and fall back to the
  single field (`lib/tasks/assignees.ts`, `feature/tasks/TaskAssignees.kt`). Requests (`POST`/`PATCH /tasks`) take `assigneeUserIds`
  (at most `MAX_ASSIGNEES` = 20) or the old `assigneeUserId` (`requestedAssignees` in `internal/core/tasks.go`): **`assigneeUserIds` wins when
  both are sent**; `assigneeUserId` alone makes that one person the only assignee, **except** when the task is already `fixed` and the
  person is the first of its list - then the list is left unchanged, so an app that sends `assignMode` + `assigneeUserId` on every
  edit never removes the others. Validation (`assignmentColumns`): `fixed` needs at least one, no duplicates (400), every one
  must be a user; the error is on `assigneeUserIds` when the request used the list, else on `assigneeUserId`. Another mode clears
  both fields; `rotate` still keeps `rotationOrder`. Seed files: `assign: {mode: "fixed", user}` or `{mode: "fixed", users: [...]}`
  (exactly one of the two). Migration `0038` adds the two columns and backfills them from the single ones.
- **Notifications** are rows per person with a Paraglide `titleKey` plus `params` (rendered by the
  reader). `dedupeKey` = `<taskId>:<occurrence>[:after-<snoozedUntil>]:<stage>[:n]:<userId>`, so a stage that was
  announced before is announced once more on the day a snooze ends; stages are a preparation
  becoming relevant, due soon, due, overdue (when it becomes overdue, then weekly, four in all) and
  one digest per person per day after the household's digest time (skipped when empty). Snoozed and
  archived tasks are silent. `userId` null means household-wide (shared read state). Outward
  delivery is a `core.NotificationChannel` registered in `core.NotificationChannels` (`internal/core/seams.go`); the in-app
  list needs none and is newest first for every filter, read or not (keyset on `(createdAt, id)`), so a row keeps
  its place when it is marked read; a cursor of the earlier unread-first order (it carried `u` too) still works. A task whose asset has open notes announces due soon and due with the `*_notes` variants
  of the message (see "Insurance policies and asset notes"). Kinds without a task are made by their domains: `comment`, `hint`,
  `receipt` (to the uploader, when a receipt leaves the queue: `receipt-queue.md`), `budget` (to every member, by the same
  cycle as the task notifications: `costs-tags-budgets-recurring.md`) and `defect` (to everybody but the person who reported
  one: `parts-defects-comments.md`). `notifications.kind` and `title_key` are plain text
  columns, so a new one needs no migration; it needs `NOTIFICATION_KINDS` / `NOTIFICATION_TITLE_KEYS` (then `bun run go:gen`),
  the messages of both languages (a new kind also a `push_title_<kind>`), `interruption` in `internal/homeassistant/channel.go`,
  `notificationText` in `internal/mcp/tools_insights.go` and the icon and tone maps of the web list and the apps. One people can choose (`PUSH_STAGES`)
  also needs its labels, a migration that adds it to saved choices, and a name in `API_FEATURES`, so an app does not send it to an older server.
  **Released apps show a message key they do not know as it is.** So a new key also goes into `keysNewerThanApps` (`internal/core/notifications_text.go`):
  a token of the kind `mobile` gets it as `notification_info` with the finished text in the language of the person's account (`GET /notifications`,
  `POST …/read`; `kind` stays, sessions and other tokens get the key).
- **Seed files** (`seedSchema`, `seed/*.json`; real data in gitignored `seed/local/`) are imported
  by `scripts/seed.ts` (`scripts/seed/import.ts`) through the REST API and matched by `key`, so repeating it changes nothing:
  rooms and assets by slug, tasks by `externalSource: "seed"` + `externalRef`, preparations by title.
  Existing entries are left alone unless `--update`. Changing the household needs the admin scope.
  An asset of kind `vehicle` may carry a `vehicle` block (the body of `PUT /assets/{id}/vehicle`):
  saved when the vehicle has no saved details yet, overwritten (and what the file leaves out cleared)
  only with `--update`; the block cannot carry `costBookId` (a file knows no book ids) and an update keeps the book a
  person chose. An asset may carry `parentAsset`, the key of a vehicle in the same file (the schema refuses an unknown
  key, a key that is no vehicle and a vehicle with one): the importer creates the assets without one first, so file order
  does not matter, and `--update` sets the link again; a file without `parentAsset` never unlinks anything. Tire sets
  and fuel logs are not seeded: a set has no key to find it again by, and a fill books a cost entry (`costs:write`). A task may carry `steps: [{title, body?}]` (written when the task has none, replaced by place only with `--update`; see `task-steps.md`).
- **What doing it once costs**: `expectedCostMinor` / `expectedCostCurrency` (the household's when left out; both null without an amount) is only read by the cost forecast
  (`costs-forecast.md`). A bill's task gets what is still to pay from the finance sync.
- **Steps** (`task_steps`, `PUT /tasks/{id}/steps`, `stepCount` on every task DTO, `hasSteps`) say how to do a task, with pictures and a source; they never
  change the task row (`updatedAt` stays, no re-evaluation). Everything about them is in `task-steps.md`.
- **Description as Markdown**: `descriptionMd` is Markdown; `GET /tasks/{id}`, create and `PATCH` answer `descriptionHtml` (comment
  profile, cached in process, absent when blank); the lists, `complete`, `skip` and `snooze` do not. Step `body` stays plain text;
  see "Notes and descriptions as Markdown" in `parts-defects-comments.md`.
- **The task form** asks for the essentials first: title, rhythm (the type, whose picker comes first with `interval` and the presets first, and what it needs to be due at all), who is responsible and the device. Everything else is in one "Weitere Angaben" (`FormMore` / `MoreSections` / `MoreFields`): description, category, priority, effort, expected cost, room, "Rhythmus im Detail" (`triggerHasMore`: the first date and the anchor of an interval, seasons, a calendar rule's start, a warranty's extension and lead time, a counter's time limit `orEvery`, a state condition's estimate, a calendar entry's text filter, the auto-complete rules), reminders and preparations. `lib/tasks/form-more.ts` (`taskMoreFilled`, `taskMoreSummary`, `taskMoreInvalid`, `triggerMoreInvalid`) and `TaskForm.moreFilled` / `moreSummary`, `TaskEditState.moreHasError` and `isTriggerMoreError` in the apps decide count, summary ("Erster Termin 12.01.2027", "Ohne Zuständige gehen Erinnerungen an alle") and whether an error (also a server error such as `trigger.startDate`) opens it. The type order is interval, calendar, one-off, minimum per period, warranty, counter, state, Home Assistant calendar. Choosing "Feste Personen" with nobody ticked ticks the person using the client (`withAssignMode`). A full-page form asks before it drops input (`LeaveGuard`); the apps' sheet confirms through `formToolbar`. The task action dialog (complete, skip, snooze) asks as well, and its button names what happens ("Wird übersprungen ...").
- **The counts of the dashboard** (overdue, today, this week) lead to the task list with the same tasks: `GET /tasks?due=overdue|today|thisWeek` and
  the page's `?due=`. `engine.DuePeriod` (`internal/engine/plan.go`) is the one rule for both (by the date the task is shown with; a snoozed task and one without a
  date belong to none), so a count and its list cannot disagree. Coming from a count the filter panel stays closed and the filter shows as a chip that
  can be removed. The preparations have no list of their own: their count jumps to the section of the dashboard. The apps filter on the
  device (`duePeriodOf` in `TaskRows.kt`), so it works offline and with an older server.
- **Adding from the dashboard**: one button ("Hinzufügen") opens a menu with cost, receipt (both only with `costs:write`), defect, task and the
  odometer (one entry per car that is not archived, named after the car when there are several). It only opens the existing forms. Web
  `components/dashboard/add-menu.svelte`; the apps get the list from `DashboardState.addActions`.
