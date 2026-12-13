---
paths:
  - "src/lib/server/events.ts"
  - "src/lib/server/domain-events.ts"
  - "src/lib/server/{parts,defects,comments,service-log,contacts,warranties}/**"
  - "src/lib/api/schemas/{parts,defects,comments,service-log}.ts"
  - "src/routes/api/v1/{parts,defects,comments,service-log}/**"
---

# Parts, defects, comments and domain events

- **Events keep domains apart.** `completeTask`/`undoCompletion` emit `completionRecorded` /
  `completionRevoked` (`events.ts`) inside the same SQLite transaction as the change; the parts
  service subscribes (`parts/events.ts`) and the tasks service knows nothing about parts. A
  listener that throws rolls the completion back. Register new reactions in `domain-events.ts`.
- **Stock** only changes through movements (`part_movements`, with `completionId` for task usage).
  Completing a `done` task takes `task_parts.qty` out (never below zero, the movement records the
  actual amount); undo books the net back as a `correction`. Manual `used` needs a negative delta,
  `bought` a positive one and ends a pending order. `orderNow` = engine `orderNowItems` over
  active tasks with linked parts, counting what is on order as stock. An `order_part` preparation is
  `in_stock_skip` while the part's stock covers its qty.
- **Defects**: transitions in `DEFECT_TRANSITIONS` (active statuses reach any other; fixed/rejected
  only reopen); every status change writes a `defect_events` row; remarks are generic comments and
  `GET /defects/{id}/timeline` merges both. The deadline defaults to household handover date +
  `defectDeadlineMonths` (`deadlineSource` handover) and is recomputed when the household changes.
  A deadline keeps one `one_off` reminder task (`externalSource: "defect"`, category `defect`, system
  text in the base language) that is archived when the defect is fixed/rejected or has no deadline. A note on an
  asset can become a defect (`POST /asset-notes/{id}/to-defect`, see "Insurance policies and asset notes").
- **Comments** (`comments` table, `entityType` + `entityId`): a kind of entity is commentable once
  it is in `comments/registry.ts` (`exists`, `title`, `url`, optional `audience`; the urls are the UI
  routes, `/docs/<slug>` for pages). Deleting an entity removes its comments through
  `AFTER DELETE` triggers (migrations `0004` and `0007` for pages): add one per new commentable table. Delete is soft
  (empty body, `deleted: true`), edit is author-only (403 otherwise), delete is author or admin. A new
  comment notifies the other involved members (`notification_comment`; the audience of a task is every assignee of a fixed one or the people of its rotation). Tasks, assets, defects, hints,
  service log entries, pages, cost entries, insurance policies and appointments carry `commentCount`; cost entries (trigger in
  migration `0013`), insurance policies (`/insurance/<id>`, trigger in `0018`) and appointments (`/appointments/<id>`, trigger in `0023`) are commentable too.
- **Comment HTML** (`comments.body_html`, migration `0037`): `bodyMd` is the source, `bodyHtml` the sanitised rendering the
  clients show (comment DTO and timeline comment items; defect event notes, hints and descriptions stay source only).
  `comments/render.ts` renders with `profile: "comment"` of the markdown renderer (see `auth-api.md`), member audience,
  `[[slug]]` to `/docs/<slug>`. Create and edit render first (async, through the worker) and write body and HTML in one
  statement; create checks the entity again right before the insert, edit only lands while the comment is not deleted.
  A row without HTML (older than the column, or the renderer was unavailable) is rendered on read, one job after the
  other (`listComments`, `allCommentsOf` and `getTimeline` are async: about 0.5 ms a comment, 50 old ones ~30-80 ms) and
  stored by a write that only lands while the row is unchanged (still null, same `bodyMd`, not deleted; `updatedAt`
  stays). A text that cannot be rendered answers `plainCommentHtml` (escaped paragraphs, `<br />`), never an error: stored
  when `too_complex` (deterministic, or every read would spend the 2 s limit again), not stored when the renderer was
  unavailable or failed unexpectedly; `comments.render_fallback` logs the code only. Delete clears `bodyHtml`. A change to
  the comment profile or its sanitiser needs a migration that sets `body_html` to null. Plain text: no notification carries
  a snippet (`notification_comment` has author and title), comments are not in the search index or the iCal feed, guests
  never see them, the defect PDF strips the marks with its own `plainText`, MCP returns `bodyMd` only.
  The web shows `bodyHtml` through `components/comments/comment-html.svelte` (`prose-hw prose-hw-compact`); the composer
  and the edit box stay plain Markdown textareas. The mobile apps still show `bodyMd`. `bodyHtml` is optional in the
  schema (always sent) so the generated Kotlin model still reads comments from servers before 0.8.0.
- **Hint reactions** (`signalReactionSchema`, type `signal_change`) are stored with the hint
  (`GET /hints?reactive=true`) and executed by `signals/reactions.ts`, see `signals-integrations.md`.
