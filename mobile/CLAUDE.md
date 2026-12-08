# Mobile apps (Kotlin Multiplatform)

`mobile/` holds the native apps: an Android app (Jetpack Compose) and an iOS app (SwiftUI) on top of
one shared Kotlin module. They are clients of the REST API like the web app, and they talk to
whatever server the person enters at first start (the server is self-hosted).

## Commands

```bash
source ~/.sdkman/bin/sdkman-init.sh && export ANDROID_HOME=~/android-sdk && cd mobile

./gradlew androidApp:assembleDebug
./gradlew shared:testDebugUnitTest androidApp:testDebugUnitTest   # shared:allTests adds the iOS targets on a Mac
./gradlew shared:ktlintCheck androidApp:ktlintCheck               # fix with shared:ktlintFormat androidApp:ktlintFormat
./gradlew androidApp:lintDebug
./gradlew shared:compileCommonMainKotlinMetadata                    # common code against the common stdlib: catches JVM-only API (toSortedSet, String.format, java.*) that the iOS build would reject
bun run mobile:api                                                # from the repo root, after docs/openapi.json changed
bun run mobile:viewer                                             # from the repo root, after src/lib/garage/viewer/ or mobile/viewer/ changed
```

CI: `mobile-android.yml`, `mobile-ios.yml`; releases: `mobile-release.yml` and `RELEASING.md`; store
screenshots: `mobile-screenshots.yml` and `scripts/screenshots/` (see `RELEASING.md`).

## Layout

```
api-generator/generate.ts     OpenAPI -> Kotlin client (run by `bun run mobile:api`; a vitest test fails when stale)
messages/{de,en}/*.json       mobile-only strings (keys start with m_); the web's messages/{de,en}.json are used too
shared/src/commonMain/kotlin/ch/orellbuehler/hauswart/
  api/generated/              generated: one <Tag>Api class per OpenAPI tag, Models.kt, HauswartApi. Never edit.
  api/                        ApiHttp (the only HTTP code), ApiException, Patch
  core/                       Store (base of every screen's logic), UiError, Money, Dates, fetchAll
  i18n/                       I18n / tr(): the message files compiled into the module
  session/, platform/         who is signed in to which server; secure and plain storage per platform
  offline/                    Outbox (entries and receipts made without the server), OfflineCache + OfflineReads (last answers), OfflineFiles
  HauswartApp.kt              the root object (api, session, household, changed()); one per process
  feature/<name>/             the stores of a feature, one package per feature
androidApp/src/androidMain/kotlin/ch/orellbuehler/hauswart/android/
  ui/<feature>/               screens of a feature and its <Feature>Nav.kt
  ui/components/              the UI kit every screen is built from
  ui/nav/Routes.kt            destinations other features link to
iosApp/Hauswart/
  Features/<Feature>/         screens of a feature
  Support/                    Observed (store glue), tr(), the UI kit, Route
  project.yml                 XcodeGen; the .xcodeproj and Info.plist are generated and gitignored
```

## Rules

- **All logic is in `shared`.** A screen has a store (`class XStore(app: HauswartApp, ...) : Store<XState>`).
  The apps render `state` and call the store's plain functions; they contain no API calls, no
  validation, no formatting rules and no business decisions. If both apps would need the same `if`,
  it belongs in the store or in a function next to it.
- **State is one immutable data class per store** with plain fields: `loading`, `error: UiError?`, the
  data, and for one-shot outcomes a field the screen reacts to (`savedId`, `deleted`). No generic
  wrapper types, no sealed state hierarchies, no callbacks into the UI: Swift has to read it.
- **Store functions never suspend and never throw.** They start work with `launch({ e -> ... }) { ... }`
  and report failures through the state. Swift never calls a suspend function.
- **Forms:** the store offers `initial: XForm?` (a data class of strings and booleans as typed) and
  `save(form)`. The screen keeps its own copy of the form while the person types and hands it back.
  The store validates, builds the request and sets `fieldErrors` (keyed by the request's field
  names) or `savedId`.
- **After a write call `app.changed("<topic>")`** and let stores that show the data reload with
  `onChange(app, "<topic>") { load() }`. Topics are the plural domain names (list in `HauswartApp`).
- **The generated client:** enums are strings (allowed values in the KDoc and in `X.FIELD_VALUES`), a
  newer server may send values this build does not know, so always have an `else`. A class name can
  be surprising when two schemas have the same shape; trust the function signature. Unions with a
  constant `type`/`kind` are sealed classes with an `Unknown` member; other unions are `JsonElement`.
  In PATCH/PUT bodies a nullable field is a `Patch<T>`: `Patch.Keep` (default, not sent),
  `Patch.of(value)`, `Patch.of(null)` to clear. Other optional fields are `null` = not sent.
  Endpoints a device token cannot call (session only: password, API tokens, users, calendar feeds,
  guest links) are not generated; those stay in the web app.
- **Dates and money as on the server:** dates are `YYYY-MM-DD` strings in the household's time zone
  (`app.household.today()`, never the device's zone), instants are UTC ISO strings, money is integer
  minor units plus currency. Show them with `Dates` and `Money` from `core/`.
- **Strings:** every text on screen is `tr("key")` / `tr("key", "name" to value)` (Kotlin) or
  `tr("key")` / `tr("key", ["name": value])` (Swift). Use the web's key when one says the same thing
  (`messages/de.json`, 4000 keys: `common_save`, `nav_tasks`, `contact_name`, ...); add a mobile key
  only for what the web has no text for, to `messages/de/<feature>.json` and `messages/en/<feature>.json`
  together, prefixed `m_`. German uses Swiss spelling (ss, never eszett). A test fails on a literal
  key that does not exist, in Kotlin and in Swift. No hardcoded UI text (Android lint fails on it).
- **Both platforms.** Every feature ships on Android and iOS, with the same screens and the same
  behaviour. Say in the commit message when one is deferred.
- **The web app is the specification.** A mobile screen does what the page under `src/routes/(app)`
  does; read the page, its components and the domain's rule file in `.claude/rules/` first.
- Tests: stores are tested in `shared/src/commonTest` against Ktor's `MockEngine` (see
  `feature/contacts/ContactsStoresTest.kt` for the pattern). Bug fixes start with a failing test.

## What exists

Every area of the web app has its screens: home, tasks (with the trigger editor), appointments,
inventory (devices, plants, rooms, warranties), the garage (cars with their parts and accessories) and vehicles, defects, parts, contacts, costs (entries,
quick entry, balances, budgets, recurring costs, inbox, receipts, books, tags), docs, documents,
emergency, insurance, notifications, search, settings and local reminders (`feature/reminders`,
planned on the device from the server's data; there is no push service).

- Phone contacts (`feature/contactsync`, iOS only so far): the contacts a person switches on are written
  into the phone's address book and kept in a list "hauswart". One-way, hauswart is the source. The
  choice and the links to the phone's entries are stored on the device only (`PhoneContactPrefs`), never
  on the server. `PhoneContactSync` plans, `iosApp/.../ContactSync/PhoneContacts.swift` is the only code
  that touches the address book and reports back with `applied` or `failed`. A failed request plans
  nothing, so it never deletes; signing out leaves the entries (a session also ends when the device
  token runs out). Notes are not written: iOS wants a special entitlement for that field. Android would
  need its own writer (an account with a sync adapter) for the same plan.
- Garage (`feature/garage`, Android `ui/garage/`, iOS `Features/Garage/`): vehicles are not in the inventory; the asset route forwards a
  vehicle to the car screen (Android navigates and pops, iOS swaps the view inside `AssetDetailScreen`). The car screen is the
  overview plus a part menu; tires and fuel log are the vehicle screens, service, papers and accessories are screens of the garage.
  The 3D view of the car is in the header (see "The 3D view" below).
- Sections other screens embed: comments, attachments, document links, appointments (Android
  `ui/sections/`, iOS `Features/Comments|Attachments|DocumentLinks|Sections`; usage notes at the top
  of each file). Links between screens go through `AppLink` (`feature/applink`).
- Store tests use `testing/TestApp.kt` (mock server, `store.await { ... }`). A store reloads after
  its own `app.changed(...)`, so a test sets the answers of the reload's GETs to the data after the
  write before it triggers the write; otherwise a state the test waits for holds only between the
  write's response and the reload's, and `await` can miss it. To check what a store sent, use
  `server.awaitRequest(...)`, not a state that is set before the request goes out. Two calls that must
  overlap need `server.latencyMillis`.
- `SwiftNamesTest` and `MessageKeysUsedTest` (in `shared:testDebugUnitTest`) check the Swift sources
  for what can be checked without a compiler: duplicate type names, names that shadow shared classes,
  `FooKt.bar` references that do not exist, reserved Objective-C method families, unknown message keys.
- Known limit of the generated client: in a POST body an optional nullable field cannot be sent as an
  explicit `null` (it is left out, so the server's default applies). Where that matters a store builds
  the body by hand (`feature/defects/DefectRequests.kt`, `feature/inbox/SuggestionRequests.kt`,
  `feature/appointments/AppointmentRequests.kt`, `feature/vehicles/FuelRequests.kt`).
- Work that must outlive its screen (uploads) runs in `app.background` through `Store.launchIn`; the store is
  updated when it ends, whether or not it is still open, and other screens learn through `app.changed(...)`.
- Android: `tr()` reads the language as UI state (`LocaleTracker`, hooked into `I18n.onRead`), so a language change
  draws the screens again and `rememberStore` makes their stores again; the navigation stays. On sign-out
  `StoreRegistry.closeAll()` closes every store.
- Store screenshots: a debug build that is started with `screenshot_*` launch arguments (iOS,
  `Support/ScreenshotRun.swift`) or intent extras (Android, `MainActivity`) signs in by itself
  (`startScreenshotSession`) and opens the address of the web app it is given, through `routeForUrl`.
  A screen the stores should show is a line in `scripts/screenshots/screens.txt` and, when it needs an
  entry, a link in the repository's `scripts/demo.ts`. Release builds ignore all of it.

## The 3D view

The car screen shows the web app's 3D viewer (the framework-free core of `src/lib/garage/viewer/`, three.js) in a web view. It is
the **only web view with JavaScript** (`DocWebView` keeps it off); everything below exists to keep that page harmless.

- **The page** is one self-contained HTML file with the script and style inline, minified, no external request:
  `mobile/viewer/` (`page.ts` the page script, `bridge.ts` the protocol over the viewer core, `lockdown.ts`, `template.html`, `build.ts`). **Regenerate
  it with `bun run mobile:viewer`** whenever the core or `mobile/viewer/` changes. It is committed twice, byte for byte, because
  each app ships it as its own resource: `androidApp/src/androidMain/assets/car-viewer.html` and
  `iosApp/Hauswart/Resources/car-viewer.html`. `mobile/viewer/viewer-bundle.test.ts` (in `bun run test`, so in the server CI, which has
  bun; the mobile workflows need no bun) fails when either copy differs from a fresh build or the policy's hashes do not match the file.
  The output is byte-stable (build twice, any directory) as long as the bun version is the one in `.bun-version`. The staleness test
  builds with `Bun.build`, so it needs bun's runtime: `bun run test` (`bun --bun vitest`) has it, plain `vitest` under Node does not
  (`build.test.ts` and `lockdown.test.ts` run under both). `build.ts` escapes `</script` in any case and `<!--` inside the inlined bundle.
- **The policy** (a meta tag): `default-src 'none'`, the script and the style allowed by sha256 only, `img-src blob:` (embedded
  textures are decoded through blob URLs), `connect-src` only the page's own origin (`https://viewer.hauswart.invalid` on Android,
  the scheme `hauswart-viewer:` on iOS), no `unsafe-inline`, no `unsafe-eval`. The host does not resolve: the app answers every request
  of the page itself. The policy does not cover WebRTC, beacons, workers, camera and microphone or windows, so the first thing the page
  script does (`lockdown.ts`, before the viewer exists) is to define `RTCPeerConnection`, `webkitRTCPeerConnection`, `RTCDataChannel`,
  `WebSocket`, `EventSource`, `Worker`, `SharedWorker`, `open` and `navigator.mediaDevices|sendBeacon|serviceWorker` as undefined,
  non-writable and non-configurable (defence in depth: the page's only script is hash-pinned; a name that is absent or cannot be redefined is skipped).
- **How the page and the model get there.** Android: `WebViewClient.shouldInterceptRequest` answers `https://viewer.hauswart.invalid`:
  `/car-viewer.html` from the assets, `/model.glb` from the cache file, 404 with an empty body for anything else (other hosts, other
  methods). iOS: a `WKURLSchemeHandler` for the scheme `hauswart-viewer` (page and model on the same scheme and host, so the fetch is
  same-origin) answers the same two paths. The page `fetch`es `/model.glb?v=<sha256>`; **the device token never enters the web view**
  and the bytes are not passed through `evaluateJavascript`. Every navigation is cancelled (Android `shouldOverrideUrlLoading` returns
  true, iOS `decidePolicyFor` allows only the first load), no windows, no file or content access, no persistent web storage.
  **What stops what.** Android: every request of the page goes through `shouldInterceptRequest`, which answers the page and the
  model for the one origin and a 404 with an empty body for everything else, so no request leaves through the web view's own
  network stack; the CSP and the lockdown cover what is not a request. iOS: the scheme handler sees **only its own scheme**
  (`hauswart-viewer`); a request for any other scheme (https, ws, ...) never reaches it, and is stopped by the CSP (`default-src 'none'`,
  `connect-src` of the two origins) and the navigation delegate, not by the handler. The camera and microphone are denied
  (`requestMediaCapturePermissionFor`); there is no content rule list and no `blockNetworkLoads` (see "To verify on a device").
  The only door out is one `@JavascriptInterface` method that takes a string
  (Android, name `hauswartHost`, `ModelPageDoor`) or one script message handler of the same name (iOS). The door drops, before the main
  thread sees it: a message over `MODEL_MAX_PAGE_MESSAGE`, one that is no message of the protocol, a second `ready` of a page load,
  and (Android) a `pick` while the one before is unhandled; the iOS handler also ignores messages that are not from the main frame
  (it runs on the main thread and handles each at once, so a `pick` cannot queue). A dead render process or a missing page
  reports `onViewerFailed` and the header shows the error state (not after the view was released).
- **The bridge** (`feature/garage/ModelBridge.kt`, mirrored by `mobile/viewer/bridge.ts`, tested on both sides). App to page: JSON
  objects with a `type`, each sent as one JavaScript string literal (`window.hauswartReceive("...")`, so a node name can never become
  code): `load {url}`, `setParts {parts}` (the five keys, node names), `setActive {part|null}`, `setTheme {background|null, accent}`
  (`#rrggbb`), `setReducedMotion {reduced}`, `setTouchMode {mode: "scroll"|"free"}`. Page to app: `ready`, `loaded {nodes, triangles}`
  (counts), `pick {node|null}`, `error {code}` (`no_webgl`, `parse_failed`, `no_meshes`, `too_heavy`, `degenerate`, `load_failed`),
  `contextLost`. The page validates everything it receives (unknown types ignored, names capped at 200 code points and 5000 names,
  colours as `#rrggbb`, the model address a path of its own origin); the app decodes everything the page says strictly
  (`decodePageMessage`: 4096 characters at most, node names 800, unknown types ignored, unknown error codes read as `parse_failed`).
  Change both sides together.
- **The store** (`CarModelStore`, one per car screen next to `GarageCarStore`): the screen hands it the car's `model` summary
  (`setModel`); it reads `vehicleModelGet` and the file (404 on either: no model), keeps the file, and holds the part map,
  the selection and the page's errors. **The download is bounded and checked**: a model whose details say more than `MODEL_MAX_BYTES`
  (25 MiB, the upload cap, `MAX_UPLOAD_BYTES`) is refused before the file is asked for; the file is read with
  `ApiHttp.binary(..., maxBytes = <size of the details>)` (refused on a larger `Content-Length`, read no further than the limit + 1) and
  stored only when `bytes.size == size`; a mismatch (the file changed between the two reads, a short body) is the failed state with a
  retry and nothing is cached. The store calls `app.http.binary` itself for this (as other stores build requests by hand) because the
  generated `vehicleModelFile` has no limit parameter. The bytes never enter the state: it carries the cache file's path, the apps serve the page from
  that file. `onPageMessage` returns true on `ready`; the apps then send the theme and reduced motion (platform knowledge) followed by
  `startMessages()`, and afterwards only what changed.
- **The cache** (`ModelCache`, `HauswartApp.modelCache`, folder passed by the platform: Android `cacheDir/car-models`, iOS `Caches/car-models`;
  both private to the app): one file per car, `<car>_<sha256>.glb`, written to a `.part` file and moved into place, reused while the
  server's sha256 and size match, replaced when the car gets another model, deleted when the car has none (`forget`), and cut to 6 files
  (6 x 25 MiB at most): the **least recently used** car goes first, never the file just stored. Use is kept in `usage.idx` in the folder
  (car, a counter that only grows; kotlinx-io has no modification time), written next to itself and moved into place; a missing or
  damaged index only makes the choice arbitrary (the car just stored still stays). Every call is a suspend function on
  `Dispatchers.IO`, one at a time (a mutex), so the main thread, where stores run, never waits for a 25 MiB write. `clear()` empties the
  folder and runs in `HauswartApp.signedOut()`. It is not one of the folders `deleteLeftoverFiles` and `CacheFiles.removeLeftovers` wipe
  (`shared`, `captures`). The system may empty a cache folder: `setModel` with an unchanged summary and `viewerResumed()` check that the
  file of a ready model still exists and download it again when not.
- **Interaction.** The page runs with `touchMode: "scroll"`: a swipe that starts on the car turns it sideways, a vertical swipe is left to
  the screen (Android relies on the web view's nested scrolling into the Compose `verticalScroll`, iOS on `touch-action: pan-y` with the
  web view's own scroll view off inside the SwiftUI `ScrollView`). Because this cannot be tested without a device on iOS, the header has
  a "Frei drehen" / "Fertig" button (`setFree`) that switches to `"free"`, where the model takes every gesture; leaving the screen ends it.
  A tap picks a part: `CarModelStore.onPageMessage` maps node -> model part -> menu row, the row is emphasised and scrolled into view.
- The web view is destroyed when its composable or view leaves the screen, and paused with the activity on Android (iOS suspends it with
  the app). A new load (`attempt`) makes a new web view.
- **A lost drawing context is recoverable** (phones take it away from a web view in the background). The page reports `contextLost`;
  the state shows the problem "Die 3D-Ansicht wurde vom System beendet." with a retry button, and `CarModelStore.viewerResumed()`
  (Android `ON_RESUME` of the lifecycle, iOS `scenePhase == .active`, both in `CarModelView`, also while the problem is shown) or the
  retry builds the viewer again with a new `attempt`, keeping the file. `no_webgl` is the quiet fallback: no retry, the header as it is
  without a model. Both apps call `viewerAttached()` when a new web view starts (iOS: when the first load is allowed) and load a failed
  model again on screen start only when the car's model summary changed (iOS applies it once per screen, like the Android effect).
  While "Frei drehen" is on, the outer scroll view does not pan (iOS `.scrollDisabled(free)`). Android reads the reduced-motion setting
  through a `ContentObserver` on `ANIMATOR_DURATION_SCALE` for as long as the view is composed.

### To verify on a device

Nothing below can be tested without a phone (or, for Swift, without a Mac). Check each before a release that ships the 3D view; if one
breaks the page, the fix is in the native code named here, not in the page.

- Gestures and scrolling, both platforms: a sideways swipe on the car turns it, a vertical swipe scrolls the screen (Android: nested
  scrolling of the web view into the Compose `verticalScroll`; iOS: `touch-action: pan-y` with the web view's scroll view off), pinch
  zooms, a tap picks, "Frei drehen" takes every gesture and (iOS) stops the outer scroll view from panning.
- iOS: `fetch` of `hauswart-viewer://viewer.hauswart.invalid/model.glb` from the page of the same custom scheme under the CSP
  (`connect-src hauswart-viewer:`), including the byte length that arrives.
- Both: WebGL works on the custom-scheme page (iOS) and on the fake https origin (Android), and a context lost in the background comes
  back through the resume or the retry button.
- Android: `WebSettings.blockNetworkLoads` together with request interception (it may also block the intercepted requests, so it is not
  set); today the interception answering 404 for everything else is the block.
- iOS: a `WKContentRuleList` blocking everything but the scheme (not added: an error in the list would silently stop the page loading);
  today the CSP and the navigation delegate are the block, and the scheme handler never sees other schemes.
- iOS: the camera and microphone refusal (`requestMediaCapturePermissionFor`) is only compiled by CI; the page has no code that asks.
- Both: the lockdown (`lockdown.ts`) does not break a real model (textures, a model with many nodes): the page still loads, explodes a part and reports a pick.

- No new dependency: the file access uses kotlinx-io, which Ktor already brings (not declared in the version catalog; it compiles as a
  transitive API of `ktor-client-core`).

## Offline: the outbox and the read cache

New cost entries (quick entry, the full form when creating) and receipts with their photo can be made without a connection.
Code: `shared/.../offline/` (`Outbox`, `OfflineCache`, `OfflineReads`, `OfflineFiles`), `feature/costs/CostsOffline.kt` (the cache keys
and the calls that fetch them whole), `feature/costs/PendingEntries.kt` (the rows above the list). Strings: `messages/{de,en}/outbox.json`.

- **Scope.** Creating only. Changing or deleting an existing entry, payments, other domains and background sync while the app is
  closed do not exist: those need the server and fail as before, and sending happens while the app runs.
- **Unreachable vs rejected.** `ApiException.isUnreachable` is the one test: no response at all (`network`: no connection, timeout,
  DNS, TLS) or a 502, 503 or 504 that carries no error envelope of the server (a proxy in front of it). Only then a create is put in the
  outbox and the person is told. The sender also reads as "no answer" (the item stays pending, the run stops): a body that is no JSON
  (`invalid_response`, a hotel login page), 429 and 401. Every other answer is the server's decision (400, 403, 404, 409, 500, ...): the
  form shows it as before; an item that is already in the outbox is kept as `rejected` with the server's message, never dropped, and does
  not hold up the items after it. A 401 also signs the person out, which wipes the outbox (tokens last 90 days and renew when used).
- **Idempotency.** An item gets its `idempotencyKey` when the form starts the save (`CostEditStore`, `QuickEntryStore`, `ReceiptSubmitStore`
  each keep one per draft) and keeps it for as long as it exists: a send that is repeated returns the first result (200) and the item is
  removed. A key stays through a rejection and an edit; only the server's `idempotency_key_reused` makes the edited item take a new one.
- **Sending.** `Outbox.sendNow()`: in the order the items were made, one at a time, in `app.background`, stopping at the first
  no-answer. Triggers: app start and coming forward (Android `MainActivity.onStart`, iOS `RootView.syncNow`), the connection coming
  back (Android `registerDefaultNetworkCallback` in `HauswartApplication`, iOS `NWPathMonitor` in `OutboxRunner`), a pull to refresh of the costs list,
  "send now", and a timer while the app lives (30 s, doubling to 5 minutes; `Outbox.autoRetry` is off in tests because their clock is virtual).
  A send that got through calls `app.changed("costs")`.
- **Where it shows.** The costs list shows "Noch nicht gesendet" above the entries: one row per item with its state (waiting, on its way,
  refused and why), a menu (change, send again, discard after a confirmation) and "Jetzt senden". An entry opens in the full form
  (`CostEditStore(..., outboxId)`: it fills the form from the stored request and saving replaces the item and sends); a receipt cannot be
  changed, only discarded (take the photo again). A form that queued shows a notice with a close button (`QueuedNotice`).
- **On disk.** `<offlineDirectory>/outbox/outbox.json` (`version`, `owner`, `items`) and one `<item>.bin` per receipt photo; every write goes to
  a `.part` file and is moved into place. An item holds `id`, `kind` (`cost`, `receipt`), `key`, `createdAt`, `status`, `request` (the body of
  `POST /costs` as the generated client sends it, as raw JSON without the key) or `receipt` (file name, type, size, note, book, asset), `rejection`.
  `OUTBOX_VERSION` is bumped only for a change old items cannot be read under; a file of another version or a damaged one is moved to
  `outbox.unreadable.json` and never overwritten. The folder is `filesDir/offline` (Android: private, not backed up) and Application Support/`offline`
  (iOS: left out of the backup). Neither is a folder that a cleanup wipes (`deleteLeftoverFiles` and `CacheFiles.removeLeftovers` only
  touch `shared` and `captures`). Titles, payees and amounts are in these files in plain text, inside the app's private storage; they are never logged.
- **Who it belongs to.** The `owner` of every file is the server address and the user id (`HauswartApp.offlineOwner`). `signedOut()` (sign-out and a refused token) wipes the
  outbox and the cache; a file whose owner is not the person signed in is deleted unread, so another server or account never sends or sees it.
- **The read cache.** `OfflineReads` (one per load of a screen): each answer of the server is kept as `<offlineDirectory>/cache/<key>.json` (`version`,
  `owner`, `savedAt`, `data`); when the server is unreachable the last one is read instead, and once one read found no server the others of that load
  go straight to the device (no timeout each). The screen shows "Offline. Stand: ..." (`offlineText`). Kept: the household and members, cost books, entries per
  book and year, the summary, balances, settlements, tags, devices, the review list. It is read only after the screen was open once online.
- **Changing the cost form.** The outbox stores the request, not the form: a new request field travels without a change, but add it to
  `formOfPending` (request to form) as well as to `createRequest` (form to request), or editing a waiting item loses it. A field the
  form does not edit but a request may carry goes in `Outbox.KEPT_FIELDS`. Anything that changes what the server counts as the same
  entry (payers, exchange rate, outside participants) must stay in the request body, so that a repeat with the same key is the same entry.

### To verify on a device (offline)

Not testable without a phone; check before a release that ships offline entries.

- Flight mode on, enter a quick entry, a full entry and a receipt: each says it is saved on the device; the costs list shows them as not sent yet.
  Kill the app, start it still offline: they are still there. Switch the connection on: they go (also with the app in the foreground, without a
  pull), and the server holds each exactly once.
- Kill the app while "wird gesendet" shows, start it again online: still exactly one entry on the server.
- A refused entry (its book was archived or deleted on the server meanwhile): it stays with the server's message, can be
  changed and sent again or discarded, and does not hold up the next one.
- A hotel or captive-portal network: items stay waiting, nothing is marked refused.
- Sign out and sign in as someone else (or on another server): the list shows none of the old items. Switch the language: the rows follow.
- Offline, open the costs list, balances and the entry form after they were open online once: they show the last data with the "Offline. Stand" line.
- iOS only: the folder is excluded from the iCloud backup, `NWPathMonitor` reports a path after the connection returns, the sheet's notice
  closes the sheet. Swift for this feature is compiled only by CI.

## Android

Compose and Material 3. A screen is `@Composable fun XScreen(nav: NavController, ...)`; it gets its
store with `rememberStore { XStore(it) }` and its state with `store.collect()` (`ui/StoreGlue.kt`).
Build screens from `ui/components/` (scaffold with top bar, loading / error / empty states, rows,
form fields, confirm dialog) before writing new layout code. Labels must hold up in German at 360 dp:
one line with ellipsis in rows and buttons, long choices in a dropdown instead of segmented buttons.

## iOS

SwiftUI, iOS 17 and later, project generated by XcodeGen. **Swift is not compiled on Linux: CI is the only
compiler** (`mobile-ios.yml`; read its failed log with `gh run view <id> --log-failed`). Write Swift
conservatively and copy the patterns of existing screens exactly:

- A screen is a `struct XScreen: View` holding `@StateObject private var model = Observed(XStore(app: AppEnv.app))`
  (`Support/Observed.swift`); read `model.state`, call `model.store.function()`.
- Kotlin types in Swift: `String?` is `String?`, `Long` is `Int64`, `Long?` is `KotlinLong?`
  (`.int64Value`), `Boolean?` is `KotlinBoolean?` (`.boolValue`), `List<T>` is `[T]`,
  `Map<String, String>` is `[String: String]`. A Kotlin property named `description` is
  `description_` in Swift. Data classes have no `copy` in Swift: build a new one with every argument.
  Kotlin default arguments do not exist in Swift: pass every argument.
- Top-level Kotlin functions of file `Foo.kt` are `FooKt.function(...)`; `object X` is `X.shared`.
- The generated models `Task` and `Notification` share their names with Swift's `Task` and
  Foundation's `Notification`: write `shared.Task` / `shared.Notification` for the models, and do not
  start Swift concurrency tasks at all (stores do the asynchronous work).
- A Kotlin function Swift calls must not be named `new...`, `init...`, `alloc...` or `copy...`:
  Objective-C reserves those families and the function is exported under another name. Name it
  `blankForm`, `startForm`, `duplicate` and the like.
- Kotlin `Int` is `Int32` in Swift (`String(value)` and comparisons work; convert with `Int(value)`
  where a Swift `Int` is needed).
- Sealed classes are switched with `onEnum(of: value)` (SKIE).
- The language mode is Swift 5 with minimal concurrency checking; views and models are `@MainActor`.
- Every new Swift file is picked up automatically (XcodeGen globs `Hauswart/`).
