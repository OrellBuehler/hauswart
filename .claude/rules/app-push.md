---
paths:
  - "internal/push/{apple,phones}*.go"
  - "tests/api/v1/me/app-push/**"
  - "mobile/shared/src/commonMain/kotlin/ch/orellbuehler/hauswart/feature/push/**"
  - "mobile/iosApp/Hauswart/Features/Push/**"
---

# App push: notifications in the iPhone app

A third notification channel (`app_push`, `internal/push/apple.go`, registered with `web_push`) next to `ha_notify` and `web_push`. The server
talks to Apple's push service (APNs) itself, with the household's own key: there is no relay and no outside service of the project. The
key belongs to the developer account the app is published from, so it works for the household that publishes the app; every other server has
web push only, and the app says so. Whether and when something is pushed is decided before a channel is called ("Delivery" in
`signals-integrations.md`).

- **The key**: `HAUSWART_APNS_KEY` (content of the `.p8` file; line breaks may be `\n` or missing), `HAUSWART_APNS_KEY_ID`,
  `HAUSWART_APNS_TEAM_ID`. All three or none: anything else, or a key that is not P-256, stops the start (`push.CheckAppleKey`) with a sentence that names the
  variables and never the value. Without a key the channel returns no outcome at all.
- **Apple can read the text**, unlike with web push. The settings of the app and the README say so.
- **`push_app_devices`**: one row per device token of the app (`token_id` unique, `ON DELETE CASCADE`), Apple's address unique: a phone that
  changes hands is replaced. Push ends with the token: revoking one removes the row (`forgetSignedOutApps` in `internal/auth`, called wherever tokens are revoked), an
  expired one gets nothing (`phonesOf` joins the live tokens) and takes the row with it when it is deleted. `device_token` is null after Apple said the address has ended (410), until the app sends a new one.
  No answer of the API contains the address.
- **Endpoints** (`/me/app-push`, bearer only, always about the calling token): `GET` (`{available, enabled, remindsItself, lastSentAt}`;
  `available` is whether the server has a key), `POST` (switch on), `PUT` (renew at every start; 404 once the phone was removed elsewhere, so it is
  not switched on again), `DELETE` (204 also when it was off), `POST /test`. `/me/push-devices` lists the phones too (`kind: "app"`), removes and tests
  them. `appPush` in `features` of `GET /household` says that the endpoints exist.
- **`remindsItself`**: the app plans reminders for tasks on the phone (`ReminderPlanner`). While it does, the server leaves out `due` and `overdue`
  for that phone, so nothing comes twice, but only of tasks with a fixed date (`phoneRemindsOf`): the phone knows nothing of a task that is due by a
  reading or a guess. `due_soon` (days ahead; the phone's own is the day before, and off at first), `prep` and `digest` always go out.
- **Sending**: HTTP/2 only (a client of its own, without a proxy), 5 s, `production` or `sandbox` host by what the app said (`sandbox` for a build run
  from Xcode). The signed token is kept in memory and renewed after 40 minutes (Apple refuses one older than 60 and one made anew within 20). Topic
  is the app's bundle id, `apns-collapse-id` the tag of `web-push.md`, priority 10 except for `digest` and `info` (5), expiry 24 h. 410 is
  `skipped` (`gone`); everything else outside 2xx is `failed` with Apple's `reason` and retried by the core. Never log the address or the text.
- **The message**: `{aps: {alert: {title, body}, sound}, url, task?: {id, occurrenceKey}}`. `url` is a path of the web app, which the app turns
  into a screen (`routeForUrl`).
- **The app** (`feature/push`, iOS only): "Push on the iPhone" in `mobile/CLAUDE.md`.
- **Not built**: a relay for other households, push for the Android app, a number on the app's icon.

## Tests

`internal/push/apple_test.go` against `newFakeApple`, a real HTTP/2 server with a key made at run time, and
`tests/api/v1/me/app-push/app-push.test.ts` (the test server sends to a push service of its own that takes everything). Apple's own service can
only be tried with a real iPhone and a real key.
