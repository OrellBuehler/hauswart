---
paths:
  - "src/lib/api/**"
  - "internal/api/**"
  - "internal/contract/custom.go"
  - "mobile/api-generator/**"
  - "mobile/released-apis/**"
  - "scripts/release-mobile-api.ts"
---

# API versions and released apps

An installed app is older than the server it talks to: people update the server first, and nobody can be made to update an app.
**A server update never breaks a released app.** So `/api/v1` only grows, and what cannot be added gets a new version of the
endpoint next to it.

## What v1 may do

- **Fine:** a new endpoint, a new optional request field or query parameter, a new field in an answer, a wider limit, one more
  value a request may have.
- **Breaks an app:** an endpoint, field or parameter that is gone or renamed; a field in an answer that can be missing or null
  now; another type or format; a request field that is required now, no longer takes null or a value, or has a tighter limit; a
  scope the app's token does not have (tokens keep the scopes of the day they were made).
- **A new value in an answer** (an enum, a variant of a union) reads fine but an old app has no text for it. In this order: send
  it only to a caller who asks for it (a new optional query parameter or request field that newer clients send), else make a new
  version of the endpoint, else accept it, when the code of the released apps shows something sensible (see "The check").

## A new version of an endpoint

Versions are per endpoint: only the one that changes gets `/api/v2/...`, all others stay on v1. Nothing is copied over.

1. `defineEndpoint({ id: "tasksListV2", path: "/api/v2/tasks", ... })`, `bun run go:gen`, and its `bind` in `internal/api`.
   Authentication, CSRF, the authz matrix, OpenAPI and the Kotlin generator treat it like any other. A changed named schema
   gets a new name (`.meta({ id: "TaskV2" })`), v1 keeps the old one.
2. One service for both. The v1 handler turns its result into the old shape; no domain logic is forked.
3. The web app, the MCP server and the next app call the new one. That app also meets older servers: add a name to `API_FEATURES`
   and fall back to v1 without it (`household.supports(...)`).
4. The v1 endpoint, its tests and its behaviour stay; its `description` names the newer one and is where it is called deprecated.
   Requests waiting in an app's outbox carry v1 paths too, also after the app was updated.
5. A version beyond v2 is added to `API_VERSIONS` (`src/lib/api/constants.ts`).

## The check

`mobile/released-apis/<version>.json` is the API each released build was made with (what a device token can call, without
texts; a second build of the same version has a suffix). `src/lib/api/released-apps.test.ts` compares every one with the registry
(`mobile/api-generator/compat.ts`) and fails with lines like `Task.title: is gone`. Do not edit or delete a file to get it green.

`accepted.json` holds the differences somebody looked at: the line of the test, and what the apps before it do with it. Read their
code first (`git show <commit of the build>:mobile/...`). It is for new values in answers and for endpoints no app calls, never for
a field or an endpoint that apps use.

**What the check cannot see**, so look yourself: rules outside the JSON schema (`superRefine`, checks in services), a smaller
`maxBodyBytes`, another meaning, unit or order of a value, `details.code` of errors, and the `params` of a notification's
`titleKey` (the app has its own copy of the message and fills in the old names).

## Releasing an app

`bun run mobile:release-api` writes the file for the version in `package.json` (or the one given); commit it before the release
workflow is started, which refuses to build otherwise. It also refuses to replace the file of an earlier build of the same version
that would no longer work.

`LATEST_APPS` (`src/lib/api/app-releases.ts`) names the newest version of each app that people can install; the server sends it as
`latestApps` of `GET /health`, and an app that is behind says in its settings that it is outdated. Set it in the commit that adds
the file (a test fails otherwise), only for the platforms that version is released on: a hint about an update nobody can install is
wrong. Apps in use learn of it with the next release of the server.

**How long an old API stays:** at least three months after the app that no longer needs it is in the store of every platform that
has it (not only in a test). Until then its file stays, and so does everything the file needs. Afterwards the owner of the project
says that a version is no longer supported and its file is removed. Then a v1 endpoint that no file needs may go, if nothing else
uses it: API tokens of other programs and the Home Assistant package call v1 as well. The changelog names an endpoint when it is
deprecated and again when it is removed.
