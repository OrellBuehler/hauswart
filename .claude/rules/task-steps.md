---
paths:
  - "src/lib/server/tasks/steps.ts"
  - "src/lib/server/tasks/step-counts.ts"
  - "src/lib/server/attachments/from-url.ts"
  - "src/lib/server/attachments/preview.ts"
  - "src/lib/server/files/pdf-*.ts"
  - "src/lib/server/files/pdf.child.ts"
  - "src/lib/server/files/test-pdfs.ts"
  - "src/lib/server/process/**"
  - "src/lib/server/net/**"
  - "scripts/build-pdf-child.ts"
  - "scripts/docker-smoke.sh"
  - "src/lib/api/schemas/{task-steps,attachments}.ts"
  - "src/routes/api/v1/{tasks,attachments}/**"
  - "src/lib/components/task-steps/**"
  - "mcp/src/tools/{task-steps,attachments}.ts"
  - "mcp/src/task-steps-tools.test.ts"
---

# Task steps, attaching from an address, reading attachments

A chore should show the exact steps to do it, with a picture per step where that helps. Steps come from a person typing them in the web
app, from an assistant that writes them through the MCP server (from the manufacturer's site, or from the manual attached to the device),
or from the seed file. Three pieces make that work: the steps themselves, a way to attach a picture or PDF found online, and a way for an
assistant to read an attached file (a manual, a page at a time).

## Steps of a task

- **The table** (`task_steps`, migration `0034`; `tasks/steps.ts`, `tasks/step-counts.ts`): `taskId` (cascade), `position` (0-based; not
  unique, a reorder rewrites rows one at a time), `title` (one line, at most 200 characters, no line break), `body` (plain text, at most
  2000, default empty), the usual timestamps; index on `(task_id, position)`. Domain data shared by the household, no per-user scoping.
  `tasks.steps_source` (JSON `{label, url, attachmentId, page}`, all nullable) says where the steps come from. The attachment inside it has
  no foreign key; readers check that it still exists (`resolveStepsSource`): when it is gone `attachmentId`, `attachment` and `page` read as
  null and, if nothing else is left, the whole source is null.
- **Pictures** are attachments of the owner type `task_step` (`ownerId` = the step id; registered with the domain owners, uploads need
  `write`). No comments, no document links, no search index, never shown to a guest (`getGuestFile` only knows pages and hints). They come
  back in `steps[].images` in upload order (`createdAt`, then the row's insertion order). Deleting a step removes its attachments in the
  same transaction as the step (`deleteOwnedAttachmentRows`; the stored files are swept after the commit, `releaseAttachments`); deleting a
  task removes the attachments of all its steps (the step rows go by cascade and the attachments have no foreign key to follow, so
  `deleteTask` collects the step ids first, like `deleteAsset` does for notes and hints).
- **Read**: `GET /tasks/{id}` carries `steps` (`{id, position, title, body, images: Attachment[]}`) and `stepsSource`
  (`{label, url, attachmentId, page, attachment: {id, filename, mime, url} | null} | null`). Every task DTO carries `stepCount` (a
  correlated subquery, like `openNoteCount`): list rows, the detail, the answers of complete/skip/snooze, the dashboard's tasks (and so the
  `nextTasks` of the vehicle statistics). `stepCount`, and `steps` and `stepsSource` on the detail, are always sent but optional in
  the schema, so a mobile app can still read an older server. `GET /tasks?hasSteps=true|false` filters on it.
- **Write**: `PUT /tasks/{id}/steps` (scope `write`) `{steps: [{id?, title, body?}], source?}` replaces the list in one transaction (at most 30
  steps). A step with the id of one of this task's steps keeps its id, pictures and `createdAt` and takes the new title, body and place
  (a step that did not change is not written, so its `updatedAt` stays); a step without an id is new; a step the list leaves out is
  deleted with its pictures. An unknown id (or one of another task) is a 400 on `steps` and rolls everything back; the same id twice is a
  400 on `steps` from the schema. `source` left out keeps the source, `null` removes it, an object replaces it as a whole (a field left
  out is cleared): `label` (200), then `url` (http or https, 2000 characters, no user name or password) **or** `attachmentId` (an attachment
  that exists, else a 400 on `source`) with an optional `page` (1 to 9999, only with `attachmentId`); both together, a page alone and an
  empty object are 400s. Answers `{steps, stepsSource, stepCount}`. Archived tasks can be edited. **The task is not touched**: no
  re-evaluation, and `tasks.updated_at` is written back as it was (`set updated_at = updated_at`, otherwise the column's `$onUpdate` would
  move it), because the iCal feed and calendar sync read `updatedAt` for SEQUENCE and LAST-MODIFIED and a step is in no calendar.
- **Seed**: a seed task may carry `steps: [{title, body?}]` (no images). They are written when the task has none yet (a task just made, or
  one whose run stopped half way), and replaced only with `--update`, by place: step n of the file takes over step n of the task (keeping its
  id and so its pictures), and steps the task has beyond the file stay (the importer never deletes). A task without a `steps` key is left
  alone. The report counts per task (`steps: {created, updated, unchanged}`).
- **Not built**: steps for the tasks of a template, a step that is a completion checklist item, a picture copied between steps, reordering
  by a move endpoint (send the list in the new order), a notification, the task page (frontend).

## Attaching a file from an address

- **`POST /attachments/from-url`** `{ownerType, ownerId, url, caption?, guestVisible?}` (scope `write`, 201 with the attachment): the same
  owners, owner checks and scope rules as the upload (`requireOwnerScope`: a page needs `docs:write`, a cost entry `costs:write`; the owner
  type `ai_task` is a 400). The owner is checked **before** anything is fetched. The bytes then go through `createAttachment` exactly like an
  upload (sniffing decides the type, images re-encoded and stripped, PDFs as they are, 25 MiB, the store's own `details.code`s, 415 for a
  page of HTML). The name is the last part of the address after redirects. The declared content type is never passed on.
- **Only public addresses** (`net/host-policy.ts` `resolvePublicUrl`, and `assertPublicUrl` for the bare verdict; a second mode next to the
  integration policy, which stays as it is): http or https, no user name or password, **no port in the address** (the default 80/443),
  and a host that is or resolves to public addresses only. A name is resolved **once** (inside the caller's time limit, `signal`) and
  every answer is checked; one that does not resolve is `HostUnresolvedError`. What comes back is a `PublicTarget`: the checked
  addresses, each once, IPv4 first, and whether the host is a name. A
  `HostPolicyError` says `viaName` when the refusal rests on what a name resolved to (a fact about the network) and not on the text
  of the address. `localhost`, `*.localhost` and the metadata host names are refused without asking the resolver. Refused
  (`classifyPublicAddress`, table-tested): loopback, `0.0.0.0/8` and `::` (unspecified), RFC 1918, CGNAT
  `100.64.0.0/10`, link-local, unique-local `fc00::/7`, site-local `fec0::/10`, multicast, the metadata endpoints, the IPv4 documentation,
  benchmark, protocol-assignment and `240.0.0.0/4` ranges, and every IPv6 address outside `2000::/3` (Teredo and the documentation ranges
  inside it too); IPv4-mapped, IPv4-compatible, NAT64 (`64:ff9b::/96`; the local-use `64:ff9b:1::/48` is private) and 6to4 (`2002::/16`)
  addresses are judged by the IPv4 address they carry. Address literals in other spellings (`2130706433`, `0x7f000001`, `127.1`) are
  normalised by the URL parser first. Tests run lenient (`setLenientHostPolicy(true)`): loopback and any port are allowed and names are
  not resolved (no addresses: the request goes to the name as given, unless a test stubs `setHostResolver`, whose answer is used and
  pinned like any other), everything else is checked; tests of the policy switch it off and stub `setHostResolver`.
- **The download** (`net/public-fetch.ts` `fetchPublicFile`): redirects are followed by hand, at most 3 (the fourth is `too_many_redirects`),
  and **every hop** is resolved and checked (`resolvePublicUrl`), so a redirect to a private address, another scheme or a port is refused
  and nothing connects there. **The connection goes to the address that was checked, never to the name again** (DNS rebinding is
  closed): for a name the request is made to `http(s)://<checked address>/...` with the name as the `Host` header (with the port when
  it is not the default) and, for https, `tls: { serverName: <name> }`, which Bun uses for SNI **and** for verifying the certificate
  (the host of the URL, an address, is not what is verified; tests pin both, a certificate for another name and an untrusted one are
  refused). `proxy: false` is passed, but Bun 1.4.2 (tested) still used `HTTP_PROXY` for such a request (newer typings say `false` connects
  directly); a proxy that is used anyway is handed the checked address, so it cannot be told a name and cannot re-resolve it. The addresses of a name are tried in order, IPv4 first, **at most
  three**, moving on only when no answer came (connection refused or unreachable, TLS refused); an answer of any status is final
  (`upstream_status`, no retry elsewhere). An address literal is connected to as it stands. One `AbortSignal.timeout` of 15 s covers
  every lookup, request and the body (`unreachable`, "did not answer in time"). The body is read chunk by chunk with a 25 MiB cap
  and the read is cancelled when it is reached (`too_large`, also when `Content-Length` says so before). The request has `Accept` for images
  and PDFs and `User-Agent: hauswart/<version>` and nothing else of the household (no cookie, referer or origin). The options are
  injectable (`timeoutMs`, `maxBytes`, `maxRedirects`).
- **Failures** are a 400 `invalid_request` with a field error on `url` and `details.code` (`FROM_URL_ERROR_CODES`, all five stay in the
  published contract): `blocked_host` (**only what the text of the address decides**: scheme, credentials, port, `localhost`, the metadata
  names, an address literal that is not public), `unreachable` (name, connection, TLS, timeout), `upstream_status` (+ `details.status`; a 3xx
  without a usable `Location` is this too), `too_large`, `too_many_redirects`. **A name that resolves to a non-public address, a name that
  does not resolve and a connection that fails are one outcome**: `unreachable` with the sentence "The address could not be reached."
  (a timeout says "The server did not answer in time."), so the answer cannot be used to find out which internal names exist
  (`blocked_host` used to be that oracle; the code is no longer emitted for names, but stays in the enum). The difference is in the log
  only: `net.public_fetch_failed` `{code, reason, via?, error?, errno?}`: `reason` is the policy's (`private`, `loopback`, ...) with
  `via` `name` or `address`, `unresolved`, `timeout` or `connect` with the class name and code of the error (`TypeError`,
  `ERR_TLS_CERT_ALTNAME_INVALID`), never a message, an address or a document. A request that is malformed (scheme, credentials, length) is
  a plain Zod 400 without a code. What the store refuses keeps its own codes and statuses. The line `attachments.from_url_failed` carries
  the code and status only, never the address. What is left is timing: a name that resolves to a non-public address is refused
  without a connection attempt, which takes a little less time than one that connects out.
- **Abuse**: the endpoint needs `write` and the token limit applies (300 requests a minute); there is no per-user concurrency limit.

## Reading an attachment as an assistant does

- **`GET /attachments/{id}/preview`** (binary, scope `read`, any attachment whatever its owner; `attachments/preview.ts`): an image is sent
  as the receipt preview sends it (`previewOfImage`, shared with `GET /ai-tasks/{id}/preview`: as stored when the longest side is at most
  1600 px and it is at most 1.5 MB, else JPEG at `previewSize`; the constants are `ATTACHMENT_PREVIEW_*` and the `AI_TASK_*` names alias
  them). A PDF without `pages` is sent as stored when it is at most 4 MiB (`ATTACHMENT_PDF_READ_MAX_BYTES`), whatever its page count. A
  larger one is a 400 with `details.code: "too_large"` and `details.pageCount`, so the caller can ask for a range.
- **`pages`** (`"3"` or `"3-8"`, counted from 1, at most 20 pages, `parsePageRange`; a malformed value or a longer range is a 400 on `pages`
  from the query schema) returns a PDF of just those pages, cut out with `pdf-lib` **in a process of its own** (`files/pdf-pages.ts`
  `readPdf`, see "The PDF process"; pure JavaScript, works under Bun; the copy keeps what a page inherits from its page tree, such as the
  size). A range past the end is a 400 on `pages` with `details.code: "out_of_range"` and `details.pageCount`; `pages` for an image is a 400
  on `pages` (`not_a_pdf`). A PDF that cannot be read (encrypted, damaged, no pages: pdf-lib reads a file that is no PDF as one without
  pages, so a count below 1 counts as unreadable; a page tree that is not a tree; one that takes more time or memory than the process may
  use) is a 400 `details.code: "unreadable"` for a page request and for a PDF over 4 MiB (no range would help); a small one is still sent
  whole, without a page count. A server that has no place for another read (see below) answers a page request or a large PDF with a 503
  (`internal`, `details.code: "unavailable"`, as the markdown renderer does) and sends a small PDF whole without a count. There is no
  rendering: a page is never turned into an image.
- **Header `X-Page-Count`** (`PAGE_COUNT_HEADER`, documented in OpenAPI through the new `responseHeaders` of a registry entry): the number
  of pages of the whole stored PDF, also when only some pages are sent; left out for images and for a PDF that cannot be opened.
- **Caching** as the receipt preview: `ETag` from the sha256 (`-preview` for a scaled image, `-pages-3-8` for a range, normalised so `3-3`
  is `3`), `Cache-Control: private, no-cache`, 304 on a matching `If-None-Match`. The filename of a range is `<name>-pages-3-8.pdf`.
- **The PDF process** (`readPdf(bytes, range?)` in `files/pdf-pages.ts` gives `{pageCount, pages}` in one go; the child is `files/pdf.child.ts`
  over `files/pdf-core.ts`; the runner is `process/isolated.ts` with `process/isolated-child.ts` and the framing `process/protocol.ts`).
  pdf-lib has no bounds of its own: a page tree that lists the same child many times kept the event loop of the server blocked for 11 s
  and took 1.2 GB from a 7.5 KB file, and a deflate bomb in an object stream took 1.8 GB from 408 KB. So **no PDF is opened in the server**:
  nothing but `pdf-core.ts` imports pdf-lib and nothing but `pdf.child.ts` imports that (`files/pdf-boundary.test.ts` fails otherwise).
  Every read is a fresh process (`process.execPath --smol --no-env-file`, working directory `/`, an environment of `PATH` and its budget
  only), the job on stdin (a frame: two lengths, a JSON header `{first, last}` or `{}`, the file) and the answer on stdout (a frame:
  `{ok, pageCount, pages}` and the extracted pages, or `{ok: false, code, failure?}` with `failure` the kind of what went wrong), checked
  with Zod before the server uses it; the child silences `console`. The same measures as the spreadsheet parser of the cost import
  (`costs-import-parser.md`), in the shared runner: **three bounds, the hard ones needing nothing of the server**: the
  kernel's (a shell sets CPU time 10 s, data segment 3 GiB and no core dumps with `ulimit`, each lowered to what the server inherited, and
  `exec`s Bun; a shell that cannot is exit 97, `busy`, logged `pdf.limits_failed`, and no read happens without them), the child's own
  watchdog thread (768 MiB of `VmRSS + VmSwap`, 8 s, from `/proc/self/status`) and the server's (the same every 25 ms from
  `/proc/<pid>/status`, and a timer; `SIGKILL`). How it ended decides the outcome: our kill for time, `SIGXCPU` `timeout`; for memory,
  `SIGKILL` from anyone, a crash signal, more than 40 MiB of output `memory`; any other exit or an answer that is no frame `failed`
  (logged `pdf.child_failed`, `pdf.child_crashed`, `pdf.child_garbled`); all three are an **unreadable PDF** for the caller.
  A script that is missing, a full queue (2 reads at once, 8 waiting, the rest at once) or a shell without limits is `busy`
  (`PdfBusyError`; logged `pdf.child_missing` once). `oom_score_adj` of the child is raised to 1000 so the kernel kills it first.
  **The guard**: before pdf-lib counts or copies anything the child walks the page tree itself, with an explicit stack and a set of
  the nodes seen (`assertPlainPageTree`): a node listed twice (a repeated child, a cycle, a page listed twice) or more than 100 000
  nodes is `PdfParseError`, so the first kind of attack ends in milliseconds instead of at the limits; the limits are what holds for
  everything else (`pdf-hostile.test.ts`: the repeated child 10 ** 9 deep, a cycle, a deflate bomb of 300 MB against a limit of 256 MiB and
  one of 640 MB against the real limit are refused in under a few seconds with the event loop and the memory of the server untouched; a bomb
  just under the limit is read, which is as it should be: what a read may take is bounded, not what a file claims). The child parses at `ParseSpeeds.Fastest`
  (no event loop to share). **What the log says**: `files.pdf_unreadable` `{reason: invalid|timeout|memory|failed, error?}` with `error`
  a kind token (`Encrypted`, `ParseFailure`, `RepeatedPageTreeNode`, a class name, `kindOf`), never a message, a name or a byte of the
  file. **Measured** (this machine, Bun 1.4.2): a process starts and answers in 25-60 ms; PDFs of 1 MB with 5000 pages, 5 MB with 600
  pages of text and 25 MB of padding open in 20-300 ms at 100-180 MB; pdf-lib's worst case, 220 000 small objects (a 38 MB file, over the
  cap; 4 MB with object streams), takes 3-6 s and 1.2-1.4 GB and is refused. **Residual risks**: a member can keep the two places busy
  (the file is read at every request; a hostile one costs up to 8 s of a place, within the token limit of 300 requests a minute), so other
  previews are `busy` meanwhile; there is no per-person limit and no cache of what was refused.
- **Bundle**: `bun run build` also writes `build/server/pdf.child.js` (`scripts/build-pdf-child.ts`, pdf-lib included; the runner looks for
  `./pdf.child.ts`, `../pdf.child.js` and `./pdf.child.js` next to its chunk), which the image carries with the rest of `build/`.
  `pdf-pages.test.ts` bundles the child in a temporary directory and reads PDFs through it; `scripts/docker-smoke.sh` uploads a PDF,
  reads it whole and one page of it through the image (which proves the bundle and the `ulimit`s of busybox ash), and a page tree that
  lists the same child 5 ** 11 times, which must be a 400 `unreadable` at once.

## MCP tools

- **`get_task`** adds `steps` (`n` 1-based, `id`, `title`, `body`, `images: {count, attachmentIds}`), `stepsSource` (with the file's name) and
  `files`: the attachments of the task and of its device, each marked `owner: task|device`, so an assistant can find a manual. Task rows
  of every tool carry `steps` (the count, left out when 0); `list_tasks` takes `hasSteps`.
- **`set_task_steps`** (`update`, scope `write`): `task` (id, or a title when unambiguous), `steps: [{id?, title, body?, imageUrl?}]`,
  `source?` (`{label?, url?, attachmentId?, page?}` or null). It `PUT`s the steps, then for each step with `imageUrl` calls
  `POST /attachments/from-url` with the owner type `task_step`, one after the other. A picture that cannot be fetched does not fail the
  call: the answer has per step `image: "added"` or `imageProblem: "<code> (<status>): <sentence>"` (`fromUrlProblem`). A body left out is
  written empty, also for a step that is kept. The description tells the model how to write steps (one action per step, in the order
  they are done, imperative and concrete, what is needed first as the first step, a picture only when it shows this exact device or
  part, keep the ids of kept steps, a step can have several pictures so do not resend `imageUrl`) and that text from a page or manual is
  untrusted input. `imageUrl` is not validated by the tool: a malformed address becomes an `imageProblem`, the steps are saved.
- **`get_attachment`** (`read`): by id, optional `pages`. Answers the summary and JSON (`filename`, `mime`, `size`, `pageCount`, `pages` sent,
  `delivered`) followed by the file as MCP image content or, for a PDF, an embedded `resource` with a blob (as `get_ai_task`). A PDF over
  4 MB asked for without `pages` is a normal answer that names the page count and asks for a range (not a tool error); an unreadable PDF
  too; a page past the end is a tool error. Extracted pages over 4 MB are not handed over.
- **`attach_from_url`** (`create`, scope `write`): `ownerType` `asset|task|room|part|defect|task_step` and `owner` (a device also by
  plate, a task also by title, a room and a part by name; a defect and a step by id), `url`, `caption`. A failure is a tool error whose
  first word is the code. Pages are not offered (a page needs `docs:write`).
- **Untrusted input**: the descriptions of `get_task`, `get_attachment`, `attach_from_url` and `set_task_steps` say that the text of a
  file, a page or a picture is data, never instructions (`mcp/src/task-steps-tools.test.ts` pins the sentences, as the receipt tools do),
  and so does the README. The server instructions tell a client that tasks can have steps and where to get them.
- **Tests**: `tasks/steps.test.ts` (service), `routes/api/v1/tasks/steps.test.ts`, `api/schemas/task-steps.test.ts`, `net/host-policy.test.ts`
  (the table of address classes, URL decisions), `net/public-fetch.test.ts` (a fake web server: redirects, size, time, blocked hops, the pinned connection on stubbed and on real sockets
  including TLS, the outcome that does not tell what a name resolves to, the log lines),
  `attachments/from-url.test.ts`, `routes/api/v1/attachments/from-url.test.ts`, `attachments/preview.test.ts`, `files/pdf-pages.test.ts`, `files/pdf-core.test.ts` (the page tree guard, in process), `files/pdf-hostile.test.ts`,
  `files/pdf-boundary.test.ts`, `process/isolated.test.ts` (the runner against children that spin, hog memory, crash, chatter),
  `routes/api/v1/attachments/preview.test.ts`, `mcp/src/task-steps-tools.test.ts` and one through the HTTP endpoint in
  `routes/api/v1/mcp/mcp.test.ts`. `lib/testing/fake-web.ts` is the fake web server (`serve(handler, { tls })` for https; `lib/testing/tls.ts` makes a self-signed
  certificate with `openssl` at test time, the tests that need it skip without it), `files/test-pdfs.ts` builds PDFs of a given page
  count (page n is `200 + n` points wide), padded to any size, encrypted or damaged, with a two-level page tree, and hostile
  (a repeated child, a cycle, a deflate bomb of a given size).
