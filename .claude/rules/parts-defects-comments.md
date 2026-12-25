---
paths:
  - "src/lib/server/events.ts"
  - "src/lib/server/domain-events.ts"
  - "src/lib/server/{parts,defects,comments,service-log,contacts,warranties}/**"
  - "src/lib/api/schemas/{parts,defects,comments,service-log}.ts"
  - "src/routes/api/v1/{parts,defects,comments,service-log}/**"
  - "src/lib/server/docs/note-html*"
  - "src/routes/api/v1/notes-html.test.ts"
  - "src/lib/components/markdown/**"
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
  asset can become a defect (`POST /asset-notes/{id}/to-defect`, see "Insurance policies and asset notes"). **A new defect tells the others**
  (`defects/notify.ts`, called by the handlers of both endpoints, not by the services): everybody but the person who reported it (for a token its
  owner) gets one notification of kind `defect` (`notification_defect`: `author`, `title`; link `/defects/<id>`). A failure is logged
  (`defects.notification_failed`) and the defect stays. Status changes notify nobody.
- **Comments** (`comments` table, `entityType` + `entityId`): a kind of entity is commentable once
  it is in `comments/registry.ts` (`exists`, `title`, `url`, optional `audience`; the urls are the UI
  routes, `/docs/<slug>` for pages). Deleting an entity removes its comments through
  `AFTER DELETE` triggers (migrations `0004` and `0007` for pages): add one per new commentable table. Delete is soft
  (empty body, `deleted: true`), edit is author-only (403 otherwise), delete is author or admin. A new
  comment notifies the other involved members (`notification_comment`; the audience of a task is every assignee of a fixed one or the people of its rotation). Tasks, assets, defects, hints,
  service log entries, pages, cost entries, insurance policies and appointments carry `commentCount`; cost entries (trigger in
  migration `0013`), insurance policies (`/insurance/<id>`, trigger in `0018`) and appointments (`/appointments/<id>`, trigger in `0023`) are commentable too.
- **Comment HTML** (`comments.body_html`, migration `0037`): `bodyMd` is the source, `bodyHtml` the sanitised rendering the
  clients show (comment DTO and timeline comment items; the notes and descriptions of other records have `<field>Html` siblings
  without a column, see the next item; hints stay source only).
  `renderNote` of `docs/note-html.ts` (the module comments and notes share) renders with `profile: "comment"` of the markdown renderer (see `auth-api.md`), member audience,
  `[[slug]]` to `/docs/<slug>`. Create and edit render first (async, through the worker) and write body and HTML in one
  statement; create checks the entity again right before the insert, edit only lands while the comment is not deleted.
  A row without HTML (older than the column, or the renderer was unavailable) is rendered on read, one job after the
  other (`listComments`, `allCommentsOf` and `getTimeline` are async: about 0.5 ms a comment, 50 old ones ~30-80 ms) and
  stored by a write that only lands while the row is unchanged (still null, same `bodyMd`, not deleted; `updatedAt`
  stays). A text that cannot be rendered answers `plainNoteHtml` (escaped paragraphs, `<br />`), never an error: stored
  when `too_complex` (deterministic, or every read would spend the 2 s limit again), not stored when the renderer was
  unavailable or failed unexpectedly; `markdown.render_fallback` logs the code only. Delete clears `bodyHtml`. A change to
  the comment profile or its sanitiser needs a migration that sets `body_html` to null. Plain text: no notification carries
  a snippet (`notification_comment` has author and title), comments are not in the search index or the iCal feed, guests
  never see them, the defect PDF strips the marks with its own `plainText`, MCP returns `bodyMd` only.
  The web shows `bodyHtml` through `components/markdown/note-text.svelte` (`NoteText`: `prose-hw prose-hw-compact`, the plain text when there is no HTML); the composer
  and the edit box stay plain Markdown textareas. The mobile apps render `bodyMd` natively and ignore `bodyHtml` (`mobile/CLAUDE.md`, "Markdown text"). `bodyHtml` is optional in the
  schema (always sent) so the generated Kotlin model still reads comments from servers before 0.8.0.
- **Notes and descriptions as Markdown** (`docs/note-html.ts`, `components/markdown/note-text.svelte`; no column, no migration):
  the free texts below are Markdown, rendered like comments (`profile: "comment"`, member audience, see `auth-api.md`: raw HTML is
  escaped text, headings become bold paragraphs, images links, `[[slug]]` a page link). The source stays the only stored text (the
  search index, MCP and the mobile apps read it). A response carries an optional sibling `<field>Html`, left out when the text is
  blank: `notesHtml` on insurance policies, cost entries, recurring costs, assets, vehicle details, tire sets, fuel logs, contacts,
  rooms, parts and appointments; `descriptionHtml` on tasks and service log entries; `descriptionHtml` and `resolutionHtml` on defects
  and `bodyHtml` on defect timeline events (kind `event`: the status and correspondence notes); `bodyHtml` on asset notes. The single
  record (`GET`, create, `PATCH`, and what answers the record: cost `review`, tire set `mount` / `tread`, appointment `complete`)
  carries it; a list only where the page shows the text (asset notes, an asset's service log, fuel logs, tire sets, the defect timeline).
  The wire functions stay synchronous; a handler adds the HTML with `withNoteHtml(wire(record), {notesHtml: record.notes})` and a list
  renders one note after the other (`inTurn`), so a cold list does not fill the markdown queue (32 jobs).
  **Cache**: `noteHtml(md)` keeps a rendering in a bounded in-process LRU (`NOTE_CACHE_MAX_ENTRIES` 2000, `NOTE_CACHE_MAX_BYTES` 8 MiB)
  keyed by the sha256 of the source text. A rendering is a function of the text alone, so an edited text has a new key and nothing
  can be stale; a change to the profile or sanitiser needs no migration (a restart empties the cache); only a final rendering is kept
  (a success, `too_complex`, `too_large` or too long, never the stand-in of an unavailable renderer). A cold note costs one worker job.
  **Limits that protect the worker**: a text over `NOTE_RENDER_MAX_CHARS` (20,000 characters; the fields allow up to 50,000) is not
  given to the renderer, it is answered as `plainNoteHtml` (logged once as `markdown.render_fallback` `too_long`, kept like any final
  answer). The notes of one request share a verdict (`AsyncLocalStorage`, opened by `inTurn` and by `withNoteHtml`): once one ends
  `too_complex` (the 2 s limit), every text of that request that is not in the cache yet is answered as the stand-in without a worker
  job and is not kept, so a pathological note costs one slot and the next request tries the others again; a cached text is still
  answered with its rendering. `unavailable` does not stop a request.
  Rendering never fails a request: any failure answers `plainNoteHtml` (logged by code as `markdown.render_fallback`). The web
  falls back to the plain text (`whitespace-pre-line`) when a server sent no HTML. **Left plain on purpose**: hint bodies (guests see
  them, other renderers), the emergency PDF and the guest pages (the member emergency page shows the contacts' `notesHtml`), completion, odometer, stock and settlement notes, receipt queue
  notes, an asset's `waterNotes`, `light` and `species`, task step `body` (`task-steps.md`), the global `GET /service-log`, and the
  `events` of `GET /defects/{id}` (the timeline has the HTML). Notes never reach the iCal feed or a synced calendar. **Forms**: every
  textarea of these fields says `common_markdown_hint` under it (no preview).
  **MCP**: the writing tools say "Markdown" in the field description (`server.test.ts` checks them). The mobile apps render the
  source natively and ignore the HTML (`mobile/CLAUDE.md`, "Markdown text"); their generated models carry the optional fields. Tests: `docs/note-html.test.ts`, `routes/api/v1/notes-html.test.ts`.
- **Hint reactions** (`signalReactionSchema`, type `signal_change`) are stored with the hint
  (`GET /hints?reactive=true`) and executed by `signals/reactions.ts`, see `signals-integrations.md`.
- **The defect form** (`DefectForm`, the apps' `DefectEditScreen`) asks for the essentials first: title, description, severity, room, device. "Weitere Angaben" holds the exact place, the discovery date, the responsible contact and the deadline (`defectMoreFilled` / `defectMoreSummary` / `defectMoreInvalid` in `lib/defects/form-more.ts`, `DefectEditState.moreFilled` / `moreSummary` / `moreHasError` in the apps, the same rules); the closed section names the deadline when it is not "none" ("Frist 12.03.2027, aus dem Übergabedatum") because that decides the reminder. Status and correspondence dialogs ask before they drop typed text (`FormDialog` `dirty`; a note is 10000 characters, a resolution 50000). **Photos:** the apps' new-defect form has a photos block (kept on the device and sent after the create, see `mobile/CLAUDE.md`); this is a deliberate difference from the web form, which adds photos on the defect's page.
