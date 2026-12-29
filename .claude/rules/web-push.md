---
paths:
  - "internal/push/**"
  - "internal/api/push.go"
  - "internal/core/notifications_text.go"
  - "src/lib/push/**"
  - "src/lib/pwa/push*.ts"
  - "src/lib/testing/push.ts"
  - "src/lib/api/schemas/push.ts"
  - "src/lib/components/notifications/push-*.svelte"
  - "tests/api/v1/me/push-devices/**"
  - "src/routes/*/settings/notifications/**"
---

# Web push: notifications on browsers and the installed web app

A second notification channel (`web_push`, `internal/push/channel.go`, registered in `cmd/hauswart/jobs.go`) next to Home
Assistant's. It is not an adapter: nothing has to be configured and no outside account is needed. Whether and when something is pushed is decided
before a channel is called (preferences, stages, quiet hours, retries: "Delivery" in `signals-integrations.md`). The iPhone app
has a channel of its own (`app-push.md`).

- **Keys.** The VAPID pair (RFC 8292) is derived from `HAUSWART_SECRET_KEY` (`vapidKey` in `internal/push/crypto.go`), so nothing is stored or
  set up. Another secret key is another pair: the push services then refuse the old subscriptions, and the app subscribes again at its
  next daily renewal because the key differs (`sameKey`). The payload is encrypted for the browser (RFC 8291, `aes128gcm`); the push
  service sees the address, the size and the time, never the text. A signed token is kept in memory
  per push service, 12 h long and renewed at 6 h, because Apple refuses one that is made anew all the time. Its `sub` is the app's own https
  address, or the project's page when the app runs on localhost.
- **`push_subscriptions`**: one row per browser, `endpoint` unique, at most 20 per person (the one renewed longest ago goes).
  `origin` is the app origin of the request (`ORIGIN`, else the address called), for the absolute link Safari needs. The keys are the browser's and only
  let somebody send to it, so they are not encrypted at rest; no answer of the API contains them or the endpoint.
- **Push ends with the session.** The row points at the session it was made or renewed in and goes with it (`ON DELETE CASCADE`), so
  signing out, a password change (the other sessions) and an administrator's reset end push on those devices. A session that merely **ran
  out** is not deleted while a subscription points at it (`receivesNoPush` in `internal/auth/sessions.go`, used by all three places that delete
  expired sessions): it signs nobody in, but reminders keep coming to somebody who has not opened the app for a month.
- **Endpoints** (`/me/push-devices`, session only, no scope: a token has no browser): `GET` (devices and `publicKey`), `POST` (switch on;
  a row with the same endpoint, also somebody else's, is replaced, because a browser has one address), `PUT /{id}` (renew; 404 once the
  row is gone, and it is not made again), `DELETE /{id}`, `POST /{id}/test` (sends at once, whatever the preferences say; answers
  `{status: "sent" | "failed" | "gone", error}`; no `Idempotency-Key`). `endpoint` must be https; keys that are not a point of P-256 are a 400.
- **Sending** (`netguard.Post` in `internal/netguard/fetch.go`): the address comes from a browser, so it is an SSRF surface and gets the strict
  policy of `task-steps.md` (public addresses only, connection pinned to the checked address, no redirect followed); the caller learns a
  status code and nothing of the answer. TTL 24 h, `Topic` from the tag, urgency `high` except for `digest` and `info`. 404 and 410 delete the
  row (outcome `skipped`, `gone`), unless the browser has renewed it with another address in the meantime; any other answer outside 2xx is `failed` and retried by the core. There is no setting for a push
  service on a private address.
- **The message** (`PushMessage` in `lib/pwa/push.ts`) is a declarative one (`web_push: 8030`): Safari 18.4 and later show it and open
  `navigate` without the worker. Every other browser hands it to the worker (`shownNotification`), which has to show something for every
  push, so an unreadable message becomes a bare one. A Safari that does call the worker gives it the notification it has read
  (`event.notification`) and no text; the worker leaves showing it to Safari (`shownByBrowser`). Title and text come from `core/notifications_text.go` (`PushText`, `PushPath`, `PushTag`), which the
  Home Assistant adapter uses too. A newer message with the same tag replaces the older one: `hw-task-<id>` for the stages of a task (`taskStages`), one of its own for
  everything else, so a comment on a task leaves the reminder standing.
- **Buttons "Erledigt" and "Morgen"** on a task's reminder, added by the worker from `data.task` (Chromium and Firefox; Safari shows no
  buttons). `buttonRequest` turns a tap into the ordinary `POST /tasks/{id}/complete` (source `notification`, `idempotencyKey`
  `push:<notificationId>`, the occurrence of the reminder) or `/snooze` until tomorrow in the household's time zone, with the browser's session
  cookie. They do not use the one-time token of the Home Assistant button. The API records whatever occurrence it is told (`tasks.md`), so
  `pressButton` reads the task first: at another occurrence, completed, skipped, or (for "Morgen") postponed already, it changes nothing.
  Then, and when a request fails (signed out, no connection), the task's page opens instead. After "Morgen" the reminder comes back the next day,
  because a snooze that has ended starts the stages anew (`dedupeKey` in `tasks.md`).
- **The page** (`lib/push/browser.ts`; decisions in `plan.ts`, pure and tested). `hauswart-push` in `localStorage` remembers `{userId, id,
endpoint, at}`. `PushKeeper` in the app layout runs `keepPush` once per load: renew once a day, after a login (`expirePushMarker`) and when the
  browser changed its address; unsubscribe when somebody else signed in or the permission was taken back; on a 404 unsubscribe and say so in a
  toast. Signing out unsubscribes after the session has ended. `switchPushOn` must be called straight from the tap (the browser asks for the
  permission only then) and lets a waiting worker take over first, because one of an older release does not know pushes (the update toast then only
  reloads). It ends a subscription that is still there and makes a new one: the old one may be the address the push service just refused.
- **Settings page** (`settings/notifications`): the card "Push auf deine Geräte" (`push-devices.svelte`) first, then what to receive, with Home
  Assistant's services below the stages; the card about Home Assistant's "Erledigt" button only shows while it is connected. On an iPhone or iPad
  outside the installed app the card says to install it (iOS has push only there), and `denied` / `unsupported` have a note each. There is no
  worker in `bun dev`, so switching on fails there: test with a build (`bun run build`, then `bun run start` on localhost).
- **Not built**: per-device preferences (they are per person); an action button in Safari.

## Tests

`internal/push/push_test.go` (encryption, VAPID), `internal/push/channel_test.go` (payload decrypted by a fake browser, headers, 410,
retries, expired sessions), `tests/api/v1/me/push-devices/push-devices.test.ts` (endpoints, isolation, sign-out, expired sessions),
`lib/pwa/push.test.ts`, `lib/push/plan.test.ts`.
In a browser: Chromium's new headless mode (Playwright `channel: "chromium"`; the headless shell always refuses notifications), the DevTools command
`ServiceWorker.deliverPushMessage` for the push, and `PushManager.prototype.subscribe` stubbed, because the real one needs the browser's push service.
