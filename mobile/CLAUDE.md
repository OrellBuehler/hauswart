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
screenshots: `mobile-screenshots.yml` and `scripts/screenshots/` (see `RELEASING.md`); the offline check of the Android app on an
emulator: `mobile-offline.yml` and `scripts/offline/` (see "Checked on an emulator" below).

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
  offline/                    Outbox (entries, receipts and requests made without the server), sendOrQueue, OfflineCache + OfflineReads (last answers), CacheKeys (CacheKey, KeyGroup: every cache key), OfflineFiles, OfflineFileCache (thumbnails and opened files), DraftFiles (the photos of a form not saved yet), Replica + ReplicaSources (the copy of the household's data)
  HauswartApp.kt              the root object (api, session, household, changed()); one per process
  feature/<name>/             the stores of a feature, one package per feature (feature/outbox: the waiting rows, Lingering)
androidApp/src/androidMain/kotlin/ch/orellbuehler/hauswart/android/
  ui/<feature>/               screens of a feature and its <Feature>Nav.kt
  ui/components/              the UI kit every screen is built from
  ui/nav/Routes.kt            destinations other features link to
iosApp/Hauswart/
  Features/<Feature>/         screens of a feature
  Support/                    Observed (store glue), tr(), the UI kit, Route
  project.yml                 XcodeGen; the .xcodeproj and Info.plist are generated and gitignored
iosApp/Shared/                Swift that the app and its extensions both compile (the app group's folder, the widgets' data and intents, what the share sheet needs)
iosApp/Widgets/               the widget extension: widgets and controls, plain SwiftUI without the shared framework
iosApp/Share/                 the share extension: the sheet for a PDF or photo from another app, with the shared framework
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
  names) or `savedId`. Essentials first, the rest in "Weitere Angaben" (`.claude/rules/ui.md`, "Forms"): `MoreSections` on iOS,
  `MoreFields` on Android; which fields are inside, how many are filled (`countFilled`) and whether one has an error (`anyErrorIn`)
  is decided in the shared code (`core/Forms.kt`), so both apps agree. A currency is picked (`CurrencyEntry`, `CurrencyField`).
  Closing a changed form asks first: `draft` of `formToolbar` / `SheetForm` (iOS; a pushed form passes `pushed`, which swaps the back
  button for cancel once something was typed), `rememberFormLeave` / `dirty` of `FormDialog` (Android). The Android activity is not recreated on rotation or a theme change (`configChanges`), so `remember` keeps the input.
- **After a write call `app.changed("<topic>")`** and let stores that show the data reload with
  `onChange(app, "<topic>") { load() }`. Topics are the plural domain names (list in `HauswartApp`).
- **`onChange` also runs on the reserved topic `TOPIC_RECONNECTED`** (the server answered again after a request that got no answer,
  see "Offline"), so a block must be a reload that is safe at any time and keeps what the person typed. A block that is not a reload
  passes `reconnect = false` (`ContactDetailStore.showPhone`, `PhoneContactsStore.show`). Stores of forms register no `onChange`, so
  a reconnect never touches a form. One collector serves all blocks of a store; two blocks that both reload would load twice, so
  register one.
- **The generated client:** enums are strings (allowed values in the KDoc and in `X.FIELD_VALUES`), a
  newer server may send values this build does not know, so always have an `else`. A class name can
  be surprising when two schemas have the same shape; trust the function signature. Unions with a
  constant `type`/`kind` are sealed classes with an `Unknown` member; other unions are `JsonElement`.
  In PATCH/PUT bodies a nullable field is a `Patch<T>`: `Patch.Keep` (default, not sent),
  `Patch.of(value)`, `Patch.of(null)` to clear. Other optional fields are `null` = not sent.
  Endpoints a device token cannot call (session only: password, two-step sign-in and passkeys, API tokens, users, calendar feeds,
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

The tabs are Dashboard, tasks, costs, inventory and More on both platforms, as in the web app's bottom bar (`HauswartRoot.kt`, `tabRoutes`; `RootView.swift`,
`ScreenshotRun.swift`); the More list leaves out what is a tab.

Every area of the web app has its screens: home, tasks (with the trigger editor), appointments,
inventory (devices, plants, rooms, warranties), the garage (cars with their parts and accessories) and vehicles, defects, parts, contacts, costs (entries,
quick entry, balances, the forecast, budgets, recurring costs, inbox, receipts, books, tags), docs, documents,
emergency, insurance, the activity log, notifications, search, settings and local reminders (`feature/reminders`,
planned on the device from the server's data, see "Reminders and their buttons") and, on the iPhone, push from the household's server
(see "Push on the iPhone").

- Two-step sign-in (`ConnectStore`): when the server refuses a right password with the detail code `second_factor_required`, the step is
  "code" and `submitSecondFactor` sends name, password and code. The code is never sent unasked, because a server from before it
  refuses the unknown field. The screen keeps name and password, the store does not. There is no passkey sign-in in the apps: an app may
  only use passkeys of domains built into it, and every household has its own (`.claude/rules/auth-api.md`).
- Versions (`SettingsStore`, `feature/settings/Versions.kt`): the settings show the app's version (passed in by the platform) and the
  server's (`GET /health`), and `versionHint` on top. The server is too old when its first two numbers are behind the app's; the app is
  outdated when `latestApps` of the server names a newer one for this platform (`LATEST_APPS`, `.claude/rules/api-versions.md`), never
  because the server is newer. A build without a version number (`dev`) is not compared; a local iOS build is 0.1.0 and says it is outdated.
- About (`SettingsStore`, `feature/settings/Licenses.kt`): the settings link the privacy policy and the support page of the website (`aboutLinks`, also below the sign-in,
  because the stores want them reachable without an account) and open the licences. **A new library in an app goes into `licenseNotices` in the
  same commit**, with its licence text as the authors wrote it.
- Phone contacts (`feature/contactsync`, iOS only so far): the contacts a person switches on are written
  into the phone's address book and kept in a list "hauswart". One-way, hauswart is the source. The
  choice and the links to the phone's entries are stored on the device only (`PhoneContactPrefs`), never
  on the server. `PhoneContactSync` plans, `iosApp/.../ContactSync/PhoneContacts.swift` is the only code
  that touches the address book and reports back with `applied` or `failed`. A failed request plans
  nothing, so it never deletes; signing out leaves the entries (a session also ends when the device
  token runs out). The settings screen has "Alle auswählen" (`chooseAll`) next to the switch of each contact. "Jetzt abgleichen" reports through
  the store (`syncStarted`, then `syncEnded` with a `PHONE_SYNC_` value); a sync asked for while another runs reports when the next one ends. Notes are not written: iOS wants a special entitlement for that field. Android would
  need its own writer (an account with a sync adapter) for the same plan.
- Garage (`feature/garage`, Android `ui/garage/`, iOS `Features/Garage/`): vehicles are not in the inventory; the asset route forwards a
  vehicle to the car screen (Android navigates and pops, iOS swaps the view inside `AssetDetailScreen`). The car screen is the
  overview (no row of the menu) plus a part menu; tires and fuel log are the vehicle screens, service, papers and accessories are screens of the garage.
  The 3D view of the car is in the header (see "The 3D view" below).
- Receipt queue (`feature/receipts`, Android `ui/receipts/`, iOS `Features/Receipts/`, `.claude/rules/receipt-queue.md`):
  `ReceiptSubmitStore` puts a photo or PDF in the queue, `ReceiptsStore` lists the tasks. **A fuel receipt** ("Tankbeleg", "Ladebeleg"
  for an electric car) is offered when the server's `features` have `fuelReceipts` (`FEATURE_FUEL_RECEIPTS`; without a connection, those of
  the household kept on the device) and the household has a vehicle that is not archived. Otherwise the form is as it was and sends none of
  the new fields. It asks for the car (chosen already when it is the only one or the form was opened from it), the reading (never filled in;
  the last one is a hint), full tank and day; note and book are under "Weitere Angaben", there is no device. The screen keeps the form and
  `view(form)` says what to show (`ReceiptFormView`). `fuelDate` and `fullTank` are always sent, so a receipt that waits keeps the day it was
  entered on. The idempotency key stands for the file, the type, the car, the reading, the fill type and the day. A refused reading is said at
  the odometer field in the words of the web app (no "save anyway"). The fuel log of a car has "Tankbeleg einreichen"
  (`FuelLogState.receiptLabel`, null for an archived car), which opens the form as that car's fuel receipt. In the list such a task shows its
  car, reading, day and fill type (`ReceiptRowView.kindLabel`, `fuelCar`, `fuelFill`).
- Cost forecast (`feature/forecast`, Android `ui/forecast/`, iOS `Features/Forecast/`, `.claude/rules/costs-forecast.md`): in the menu of the costs
  tab when the server's `features` have `costForecast` (`FEATURE_COST_FORECAST`). `ForecastText.kt` holds the words and the grouping of the web app's
  `lib/costs/forecast.ts`, with the same cases in its test; the screens draw what `ForecastState` says (the heights of the columns are parts of
  the chart, 0 to 1). A column is narrower than a finger, so the chosen month also has a button on each side. **Agreed is filled, estimated is
  hatched** (`ForecastSwatch` on both platforms), always with the word next to it. `ForecastValuesStore` edits what a line is worked out from (the years and
  the price of a device, the cost of a task) without leaving the screen. The same fields are in the forms of tasks and devices; they are shown and sent only to a server
  that knows them (`asksCost`, `forecastSupported`), because an older one refuses an unknown field, and never for a bill or a plant.
- Notifications of the kinds `receipt` and `budget` open the cost entry, the receipt queue (`LINK_RECEIPTS`) or the budgets
  (`LINK_BUDGETS`). Their two push stages are listed in the settings by a server with `fuelReceipts` (an older one refuses to save them).
- Activity log (`feature/activity`, Android `ui/activity/`, iOS `Features/Activity/`, `.claude/rules/activity.md`): "Änderungen" under
  More, and `ActivityLink` at the end of a detail screen, which opens the same screen for one record. Both are there only when the
  server's `features` have `activity` (`FEATURE_ACTIVITY`). `ActivityStore` decides what a row shows (`ActivityRow`): the first changes of an
  edit, the others and the rest of the action on request; `ActivityText.kt` turns fields and values into words, with a general one for what a
  newer server sends. Which messages the choices of a field have comes from the web app's `src/lib/activity/choices.json`, which the build
  turns into `ACTIVITY_CHOICES`: a new choice needs nothing here. On the device is only the newest page; filters, "more" and the history of one
  record need the server.
- Sections other screens embed: comments, attachments, document links, appointments (Android
  `ui/sections/`, iOS `Features/Comments|Attachments|DocumentLinks|Sections`; usage notes at the top
  of each file). Links between screens go through `AppLink` (`feature/applink`).
- Store tests use `testing/TestApp.kt` (mock server, `store.await { ... }`). A store reloads after
  its own `app.changed(...)`, so a test sets the answers of the reload's GETs to the data after the
  write before it triggers the write; otherwise a state the test waits for holds only between the
  write's response and the reload's, and `await` can miss it. To check what a store sent, use
  `server.awaitRequest(...)`, not a state that is set before the request goes out. Two calls that must
  overlap need `server.latencyMillis`. One step of a store is one `update`: `await` reads on another thread and sees whatever is
  published in between (a `loading = false` before its data), on iOS far more often than on the JVM.
  In the tests the stores and the app's background work run on the test's own thread (`StandardTestDispatcher` as the main
  dispatcher), one at a time as on a phone: stores and their helpers hold plain fields without locks, so two threads in one store
  break it. What a call launches starts when the test waits (`await`) or calls `runCurrent()`, not before the call returns.
- `SwiftNamesTest` and `MessageKeysUsedTest` (in `shared:testDebugUnitTest`) check the Swift sources
  for what can be checked without a compiler: duplicate type names, names that shadow shared classes, a bare `Task`
  (with `import shared` that is the household's task; Swift's own is `_Concurrency.Task`),
  `FooKt.bar` references that do not exist, reserved Objective-C method families, unknown message keys.
- Known limit of the generated client: in a POST body an optional nullable field cannot be sent as an
  explicit `null` (it is left out, so the server's default applies). Where that matters a store builds
  the body by hand (`feature/defects/DefectRequests.kt`, `feature/inbox/SuggestionRequests.kt`,
  `feature/appointments/AppointmentRequests.kt`, `feature/vehicles/FuelRequests.kt`).
- Tasks several people share (`feature/tasks/TaskAssignees.kt`, `.claude/rules/tasks.md`): the form holds `assigneeUserIds` (ticked in
  order, `toggleAssignee`) and always sends the first person as `assigneeUserId`; it adds `assigneeUserIds` only when
  more than one person is chosen or the task came back from the server with the list (a server from before the list
  rejects the unknown key, so a title-only edit of one of its tasks must not carry it, and sharing a task there fails);
  readers use `assigneeIdsOf` / `currentAssigneeIdsOf`, which fall back to the single field when the list is
  missing, and "mine" means any of the current assignees. The rows show the names as one line (`assigneeLine`).
- iOS: pull to refresh is `.pullToRefresh { store.refresh() }`, never a bare `.refreshable` (the stores return at once, so its
  spinner would vanish at once). A tappable row is a `Button` or a `NavigationLink`, never `onTapGesture`. Coloured text uses
  `Tone.red` / `.orange` / `.green` (darker in light mode). The selected tab and the pushed screens live in `NavigationModel`
  above the view a language change rebuilds. `formToolbar` also gives the keyboard its "Fertig" bar.
- iOS task rows (list and dashboard) end with a check, `CompleteTaskButton`, next to the swipe that does the same: a swipe alone is not found. A
  button inside a `NavigationLink` row needs `.buttonStyle(.borderless)`, else its tap opens the link.
- The dashboard's counts open the task list with their due filter (`CountTile.due`, `TasksListStore(app, due)`: iOS `Route.tasksDue`, Android
  `Routes.tasksDue`), which filters on the device with `duePeriodOf` (`TaskRows.kt`, the server's rule). Its add button (iOS a menu in the toolbar, Android a floating
  button with a menu) shows `DashboardState.addActions` and only opens existing forms; the entries are made in `feature/dashboard/AddActions.kt`.
- iOS lists, two traps: a `TapGesture` on a `NavigationLink` takes the tap away from the link (use a `Button` that acts and then
  calls `pushRoute`, as the notifications do), and a `Label` on a filled button needs
  `.labelStyle(.filledButton)`, else its icon has the colour of the button.
- The daily digest in the notifications leads to the tasks (`NotificationsStore`), not to its `url` (the dashboard): the list is
  opened from the dashboard, so going there looks like being sent back.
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

## Reminders and their buttons

Code: `feature/reminders` (`ReminderPlanner` pure, `ReminderSync` reads the server and keeps the last plan, `ReminderActions` the buttons), iOS
`Features/Reminders/`, Android `reminders/`.

- **Buttons.** The reminder of one task has "Erledigt" (`REMINDER_DONE`; not when completing the task asks for an odometer reading) and "Morgen"
  (`REMINDER_TOMORROW`; not on the reminder of the day before). `PlannedReminder.actions` decides, both apps only draw them. A notification for several
  tasks, an appointment or a message of the server has none. They work without opening the app and on a locked phone.
- **What they do.** "Erledigt" completes the occurrence the reminder was planned for (`occurrenceKey` travels with the notification). "Morgen" is
  "Verschieben, Morgen" of the task: it postpones it for everybody. Both go through the outbox, so without the server they are kept and sent later.
  `HouseholdContext.recall()` takes the device's copy of the household first, because the time the system gives is short. A refusal of the server comes back
  as a notification that opens the task.
- **The kept plan follows at once** (`ReminderActionResult.plan`): the task's reminders go, and a postponed task gets its reminder for the next day although no
  plan may be made before then. The next plan from the server says the same: `ReminderSync` also asks for the postponed tasks
  (`GET /tasks?status=snoozed`), which the dashboard leaves out, and they remind on the day they were postponed to.
- **Settled reminders leave the screen.** After each plan from the server the notifications whose task is done, postponed or at another occurrence are taken
  away (`ReminderSync.isSettled`), because their button would record a second completion.
- iOS starts the app in the background for a button (`ReminderRunner.act`, a background task ends it); the titles are registered at launch and with every
  plan (`ReminderCenter.registerButtons`), so they follow the language. Android: `ReminderActionReceiver`, at most 8 seconds, then the outbox's worker goes on.

### To verify on a device (reminders)

- Both, app closed: "Erledigt" and "Morgen" on the lock screen, with and without a connection; the task on the web; the reminder of the next morning.
- Both: complete a task in the app while its reminder is on screen: the reminder goes away. A task with an odometer reading offers only "Morgen".

## Push on the iPhone

Code: `feature/push` (`PhonePush`), iOS `Features/Push/`. The server's half is `.claude/rules/app-push.md`. Android has none.

- **One per process.** `HauswartApp.push` holds the state, because Apple gives the phone's address to the app (`AppDelegate`) and not to a screen;
  `PhonePushStore` mirrors it for the settings. Swift (`PushRunner`) asks the system for permission and Apple for the address, everything else is shared and tested.
- **On and off.** Push starts off, is switched on per phone under Settings, Notifications, and ends with the sign-out. An app with push on sends its address again
  at every start and whenever it comes forward (`PUT /me/app-push`); a 404 means that the phone was removed in the web app, and push is off. The settings show the section
  only when the server has `appPush` in `features` and has answered once; without a key (`available` false) it says so and points to the web app. Signing out also
  tells iOS to take no more pushes (`PushRunner.signedOut`), because the server may not hear of it without a connection. A phone that is on for the server but off here is
  switched off there (`PhonePush.ask`).
- **Nothing comes twice.** While push is on and the server has a key (`PhonePush.active`), `ReminderSync` does not show the server's notifications by itself; they still
  count as seen. The other way round the app tells the server whether the phone's own reminders are on (`remindsItself`), and the server leaves out what they say.
- **A tap** opens the screen of `url` (`PushRunner.open`, `ReminderInbox`). A push has no buttons; the phone's own reminders have them.
- `aps-environment` in `Hauswart.entitlements`: Xcode replaces the value with the one of the profile. A debug build gets its address from Apple's test service
  (`sandbox`), every other build from the real one (`PushRunner.environment`).

### To verify on a device (push)

- Switch push on, "Test senden"; a comment from the other person with the app closed, in the background and open, and a tap on each; sign out: nothing comes any more; remove the
  phone in the web app, then open the app: the switch is off.
- The simulator takes a push file: `xcrun simctl push booted ch.orellbuehler.hauswart push.apns` with `{"aps":{"alert":{"title":"T","body":"B"}},"url":"/tasks"}`.

## Widgets and controls (iOS)

Code: `feature/widgets` (`WidgetFeed`, `widgetSnapshot` pure), iOS `Features/Widgets/WidgetRunner.swift`, `iosApp/Shared/`, `iosApp/Widgets/`.
Android has none yet; `WidgetFeed` is ready for them.

- **The app words everything, the widget only draws.** `WidgetFeed` makes one JSON text (`WidgetSnapshot`): labels in the app's language, the balance, and a list
  of moments (every midnight of the coming 6 days, and when an appointment starts or ends) with the tasks due then and the next appointment. `WidgetRunner`
  writes it to the app group's folder (`WidgetFile`) and has the widgets drawn again when it differs. The extension decodes it (`Shared/WidgetSnapshot.swift`;
  same names as `WidgetModels.kt`, a test holds the names; a change that an old widget cannot read raises `WIDGET_VERSION`) and turns the moments into its timeline.
  After the last moment the widget says to open the app. It never asks the server and does not link `shared` (about 30 MB of memory).
- **When it is written:** app start and coming forward, the background refresh, and through `WidgetFeed.watch` after a change of tasks, appointments or costs,
  when an action starts to wait in the outbox (its task leaves at once), after signing in or out (signed out holds nothing of the household) and a change of language.
- **What is due:** overdue and today's tasks, those due by a condition, a later one from its day on (not an estimated date), a postponed one from the day it
  was postponed to. An appointment that began on an earlier day only shows when no other follows.
- **The check button** is `CompleteTaskIntent`, a `LiveActivityIntent`: the system runs such an intent in the app's process, in the background, so it goes through
  `ReminderRunner.act` and the outbox like the button of a reminder. The extension only needs the type; `Widgets/AppOnly.swift` stands in for what the app has.
  A task that asks for an odometer reading has no button. iOS ignores the buttons of a widget while the phone is locked.
- **Controls** (iOS 18, Control Center, Lock Screen, Action button): quick cost, receipt photo, scan. `OpenQuickScreenIntent` opens the app and leaves the screen in
  `QuickInbox`, which `MainTabs` shows as a sheet. Shortcuts offers the same intent, which puts it on the Action button of iOS 17.
- **Links** are addresses of the web app behind `hauswart:` (`WidgetLink`), opened by `MainTabs.follow`. The scheme is not registered.
- **The app group** `group.ch.orellbuehler.hauswart` is an entitlement, so only a signed build has the folder. In the simulator build of CI the widgets say to open
  the app. Every extension needs its own App ID, profile and secret, see `RELEASING.md`.

### To verify on a device (widgets)

- All sizes on the Home and the Lock Screen, light, dark and tinted, with long titles; the balance hidden on a locked phone when the system is set to hide it.
- The check button with the app closed, with and without a connection; the task on the web; the circle fills at once.
- A new day and an appointment that starts, without opening the app. Signing out empties every widget.
- Each control from the Control Center and the Action button, app closed and open: the sheet, and that camera and scanner open by themselves.

## Sharing into the app (iOS)

Code: `feature/sharing` (`ShareSheetStore` the sheet, `ShareFeed` what the app leaves for it), `Outbox.handover`, iOS `Features/Sharing/ShareRunner.swift`,
`iosApp/Share/`, `iosApp/Shared/ShareFiles.swift`. Android has no share target yet; `ShareSheetStore` takes any `HauswartApp`.

- **A process of its own.** The share extension links `shared` and makes a small `HauswartApp` (`shareApp`): the session comes from the app, nothing is kept for
  offline use but an outbox. It sends at once, with the same code and the same idempotency keys as the app (`Outbox.submitReceipt`, `sendOrQueue`).
- **What the app leaves:** `ShareAccess` (server, device token, user, language, features) in the keychain, in the access group of the app group
  (`ShareKeychain`; the app's own token item stays private to the app), kept current by `ShareFeed.watchAccess` and deleted when the session ends; and `SharePlaces`
  (devices and vehicles without the archived, open defects) as a file, written when the app starts, goes to the background or was refreshed there. The sheet also
  asks the server for the lists when a device or defect is wanted, so a new one is there too. No access means "open hauswart and sign in".
- **What cannot be sent** stays in the app group's folder `sharing/outbox/<one folder per sheet>/` in the format of the outbox. `Outbox.runLocked` takes it over at every
  run (app start, coming forward, a connection, the background tasks): copied, stored under the same key, then deleted there. A sheet gets a folder of its own because
  the system may open the next one in the same process while the first still sends. Another person's is deleted unread, a sign-out that discards deletes all. The
  sheet itself never tries again; after a file without an answer the rest is kept without another try.
- **Against a server without `Idempotency-Key`** a file for a device or defect is sent or refused, never kept. Receipts have their own key and are.
- **Files:** up to ten, PDF or picture (`NSExtensionActivationRule` in `project.yml` and `SHARE_FILES_MAX`). `IncomingFiles` copies them one by one (an extension gets
  about 120 MB of memory) and turns HEIC into JPEG; the store reads each from its path when it is sent. Each file becomes a receipt of its own.
- The sheet shows names of devices and defects without asking for anything but the unlocked phone.

### To verify on a device (sharing)

- A PDF from Mail and Files, one and several photos (HEIC), a new screenshot from its editor: to the receipts, a device and a defect; the result in the app and on the web.
- Without a connection: the sheet says that it was saved, and opening the app later sends it once. The same with the app still running in the background.
- Signed out and never signed in: the sheet asks to sign in. After signing in as another person nothing of the first one is offered or sent.
- A PDF of nearly 25 MB: the extension is not ended by the system, or the app sends it.
- A text or a link from Safari does not offer hauswart.

## Finding a device with the camera

Code: `feature/inventory/AssetScan.kt` (what a reading stands for), `SearchStore.scanned`, iOS `Features/Scan/ScanScreen.swift` (the
scanner), `Features/DeviceSearch/` (the system's camera search and Shortcuts). Strings: `messages/{de,en}/scan.json`.

- **iOS only** (`ScanButton`, VisionKit's `DataScannerViewController`): the button next to the serial number and the barcode of the device form and in
  the search. Android has the barcode field and no scanner yet (it would need a library); the shared code is ready for one.
- **The barcode field** is offered, and `barcode` sent, only on a server whose `features` have `assetBarcode` (`AssetEditState.barcodeSupported`).
- **`matchAssets(assets, CameraReading(codes, texts, labels))`** is the one rule. First what is certain: the address of a printed label (`/d/<qrSlug>`,
  whatever the host), a serial number, a barcode (several devices of a model share one; 12, 13 and 14 digits with zeros in front are the
  same; inside a GS1 code too), a number plate, last a serial number with letters and digits a camera takes for each other (O/0, I/1, S/5, B/8, Z/2,
  G/6). A number counts inside a longer text only between separators or where letters and digits meet, and not when it is shorter than 5
  characters. Only when nothing is certain: model, brand, name, category and species, by points. Archived assets never.
- **In the app** a scan becomes the query (`scannedCode`, `scannedSerial`: the number after "S/N", "Serial No.", "Seriennummer"; the name of the device for a printed
  label) and the devices it fits are a group of their own above the hits (`SEARCH_GROUP_SCAN`), found in the device's copy, so without a server too.
- **The system's camera search** (Visual Intelligence, iOS 26, iPhones with Apple Intelligence): `DeviceCameraQuery`, the app's only
  `IntentValueQuery` for a `SemanticContentDescriptor` (the system allows one). It reads barcodes and text from the picture with Vision
  (`PictureReader`) and asks `AssetFinder`, which reads the copy on the device (the server only when there is none) and answers with nothing when nobody is signed
  in. A result opens through `OpenDeviceIntent` and `ReminderInbox` (the sheet of a tapped notification). The system's own words for what it sees are
  English, so they find little in a household that names its devices in German. `DeviceLookup` is the one place where Swift uses `async`: the protocols of App Intents
  ask for it. Texts of an intent are in `{de,en}.lproj/Localizable.strings`, because the system reads them without the app.
- **CI:** the simulator's SDK has no VisualIntelligence, so `mobile-ios.yml` builds the app a second time for a device; `CameraSearch.swift` compiles only there.

### To verify on a device (camera)

- The scanner in the form and in the search: the first use asks for the camera, a refusal shows the way to the settings; a barcode is taken by itself in the
  barcode field and by a tap elsewhere; a type plate with small print, with a glare and in the dark.
- A scan with flight mode on finds the device of the copy. A label printed by hauswart finds its device.
- iPhone with Apple Intelligence: hold the camera control at a type plate, a barcode and a brand, then "search"; hauswart's results show
  name, room, brand and model, and a tap opens the device, with the app closed and with a form open. The same with a screenshot. Signed out: no results.
- Shortcuts lists "Gerät öffnen" with the devices to choose from.

## Reading a receipt (iOS)

Code: shared `feature/receipts/ReceiptReading.kt` (what the text of a receipt means) and `feature/costs/CostReceipt.kt` (the receipt of a new entry),
iOS `Features/Costs/ReceiptSection.swift` (the section of both cost forms), `Features/Receipts/ReceiptReader.swift` (Vision),
`ReceiptModel.swift` (the language model) and `DocumentCamera.swift` (VisionKit). Strings: `m_cost_receipt_*`.

- **iOS only.** Android has no text recognition without a library; the shared code is ready for one, and nothing calls it there.
- **Where:** the quick entry and the full form of a **new** entry, on a server with `Idempotency-Key`. A scan with the document camera, a photo or a
  file (image, PDF) fills in shop, date and amount, and the file becomes an attachment of the booked entry (owner `cost`). It has nothing to do with the
  receipt queue: no assistant and no task are involved.
- **Everything runs on the phone.** 1. Vision reads the text with its places (of a PDF the first two pages and the last). 2. `readReceipt` puts it into rows
  (a tilted photo too) and picks the shop, the date and the total by rules: the row that names the total wins over the largest amount,
  what is taken off or handed back never counts, dates are read in German, French, Italian and English and a due date never counts. 3. Where Apple
  Intelligence is on (iOS 26, with the picture from iOS 27), the model answers within 8 seconds or not at all. `ReceiptReading.refined` lets
  it decide only between what the text says: a shop that stands on the receipt, a date that was found, an amount when no row named one. The model never
  brings in a number of its own.
- **Private Cloud Compute is not used.** Apple opened its server model to other apps with iOS 27, on request and for accounts of the Small Business
  Program with fewer than 2 million downloads (entitlement `com.apple.developer.private-cloud-compute`). It would replace the model in
  `ReceiptModel`; without the entitlement in the App Store profile the export does not sign.
- **The form** takes a value only into a field nobody typed in, gives it back when the receipt is removed (`CostReceipt.fill`), and says what was read and to check
  it; an amount that no row named is called uncertain. The quick form takes amounts in the household's currency only and points to the full form otherwise.
- **Saving:** the receipt goes to `Outbox.submitCost` with the entry, so it works offline (see "Offline"). An entry that is booked while its receipt is refused
  counts as saved: the outbox keeps the receipt and says why.
- Nothing of a receipt is logged, only the kind of an error.
- **Tests:** `RecordedReceipts` holds what the text recognition returned for eight invented receipts (till, long roll, restaurant, euros, French, Italian,
  faded, a bill as PDF). A receipt that is read wrongly belongs there with its words and numbers replaced, never a real one.

### To verify on a device (reading a receipt)

- A till receipt, a long one, a crumpled one, a restaurant bill and an invoice as PDF: scan, photo and file; shop, date and amount are right or
  said to be uncertain. One in euros in a household of francs, in both forms.
- An iPhone with Apple Intelligence (15 Pro or later) and one without: the second line of values arrives after a moment on the first and never blocks saving.
- A typed amount stays when the receipt is read afterwards; removing the receipt empties what it filled in and nothing else.
- The camera refused in the settings; several pages in one scan (they become one PDF); the preview of a photo and of a PDF.
- Flight mode: the entry waits "mit Beleg", arrives with it, and the receipt opens from the entry on the web.

## Floor plans and the room scan

What a plan is and what the server does with it: `.claude/rules/floor-plans.md`. Code: `feature/floorplan/`, Android `ui/floorplan/`, iOS
`Features/FloorPlan/`. Strings: `messages/{de,en}/floorplan.json`; the words the web has too are `floorplan_*` there.

- **Offered** when the server's `features` have `floorPlans` (`FEATURE_FLOOR_PLANS`, `RoomsState.showFloorPlan`: the entry above the rooms). A room's page shows
  the room on its plan and a device's page leads to where it stands (`FloorPlanSpotStore`), both only when they are on one. `LINK_FLOOR_PLAN` is
  the web's `/rooms/plan?room=<shape>`.
- **The picture is made in the shared code** (`PlanPicture.kt`): lines, door swings, windows, markers and where a name fits, in millimetres of the plan. The apps scale
  it (`fitPlan`, `PlanFit`) and paint it; what a tap or a drag hits is asked there too (`shapeAt`, `shapeToDrag`). A new kind of line is a field of
  `PlanShape`, not a rule in a canvas. `shapesOf` draws the rooms together: a door cuts the wall of the room beside it too and is drawn once. `painted` is the
  order on the canvas (small rooms on top), `shapes` the order of the lists.
- **Changes need the server** (placing, taking off, arranging, assigning, renaming, deleting); the plan itself is in the copy (`FLOOR_PLANS_SOURCE`). A move is shown at
  once and sent one after the other in `app.background` (leaving the screen loses none); an answer that arrives while moves are on their way is not shown. The
  picture's box holds still while the rooms are arranged (`heldStill`).
- **Without seeing the plan**: a screen reader has "in die Mitte des Raums stellen" on the button that places a device, and four steps of 20 cm (`planSteps`) on a placed
  device and on the chosen room while arranging.
- **The scan is iOS only** (Apple's RoomPlan, an iPhone Pro with LiDAR; `RoomScan.isSupported`). Any other phone says so and shows the plan. `RoomCapture.swift` is the one
  file that knows RoomPlan: it turns a `CapturedRoom` into a `RoomRecording` (metres, seen from above: RoomPlan's x and z) and decides
  nothing. `ScanLayout.kt` straightens the rooms and lays them beside each other, `ScanMatching.kt` guesses which room and which devices they are, `RoomScanStore` holds
  the review.
  - **Rooms scanned without a break share one system** (`stop(pauseARSession: false)`, then `run` again), so they lie as they do in the home; they carry the same `group`.
    After an error or with the app in the background the phone has lost its place: the next room is a new `group` and is laid to the right of the plan, unless
    a room of its group is on the plan already.
  - **A room scanned again** keeps its place, its turn and its devices: the new shape is turned and moved onto the old one. Of several such rooms scanned in one
    go the largest keeps its place and the others lie beside it as they were measured, also when somebody had arranged them by hand: the scan knows better.
  - **Nothing is made without being asked for**: a recognised device is matched with one of the same room (or of no room), else left out until the person picks or creates one.
  - **Saving goes through the outbox** (`floor-plans/scan`, one request for everything): without a connection the scan waits on the phone. Before that it is only in memory,
    so leaving asks.
- **CI:** RoomPlan is left out of the simulator build, so `RoomCapture.swift` compiles only in the device build of `mobile-ios.yml`.

### To verify on a device (room scan)

- iPhone Pro: scan two rooms in one go through an open door: they lie beside each other with the door in both walls, nothing is mirrored (a window left of the door is left of
  it on the plan, seen from above). "Raum wiederholen" keeps the first room; the camera permission refused leads to the settings.
- The fridge, the oven, the dishwasher, the washing machine and the toilet are recognised and suggested with the right devices; "Alle neu anlegen" makes the missing ones.
- Press the home button during a scan and come back: the text says so, the next room starts afresh and lies to the right of the plan; it can be moved and turned.
- Scan a room again whose devices are placed: its outline is new, the devices stay. In flight mode: the scan waits, the plan says so, and it is there after the connection is back.
- An iPhone without LiDAR: no scan button, the explanation, and the plan of somebody else.
- VoiceOver and TalkBack: place a device in the middle of the room, step it and a chosen room about.
- Both: arrange with the finger (drag, turn), place a device by a tap, take it off, dark mode, the largest text size.

## Signing in by QR code, and the app lock

Both are **iOS only** so far; the shared code is ready for Android, which has no scanner and no lock screen yet. Strings:
`messages/{de,en}/app.json` (`m_connect_scan…`, `m_connect_code_…`) and `lock.json`.

- **QR code** (`ConnectStore.signInWithCode`, `signInLinkOf`; `.claude/rules/auth-api.md`, "Sign-in by code"): both steps of `ConnectScreen` have "QR-Code
  scannen", which opens `ScanScreen` with its own `hint`. The code brings the server's address (as the browser sees it) and signs in at once.
  A failed one leaves the chosen server as it was. The app has no URL scheme on purpose: another app could claim it and take the code, so
  the code is only read by the app's own scanner.
- **App lock** (`feature/lock/AppLockStore`, iOS `Features/Lock/AppLock.swift`): a switch in the settings, kept on the device (`app_lock` in the plain
  preferences) and across sign-outs. The store decides: locked at the start and after more than 60 s in the background
  (`LOCK_AFTER_MILLIS`, wall clock, because a monotonic one may stand still while the phone sleeps), never while nobody is signed in. `AppLock` asks
  with `deviceOwnerAuthentication`, so the passcode always works too; without a passcode on the phone it stays locked and says why.
  While the lock is on, the app is covered whenever it is not in front.
- The cover is a `UIWindow` above everything: a SwiftUI overlay would lie below the sheets. It goes up on `willResignActive`, before the
  system takes its picture for the app switcher. The prompt itself makes the app inactive for a moment, so `asksByItself` asks only once per start or return.
- What the lock does not cover: local reminders and their buttons, the widgets and their check button, the share sheet (it lists the devices and
  open defects), and the devices in the system's camera search and in Shortcuts. A control waits for the unlocking before it opens its screen.

### To verify on a device (sign-in and lock)

The lock was tried in a simulator (December 2026): locked at the start, a face that is not recognised, unlocked, back after 10 and after
70 seconds, and the pictures the system keeps for the app switcher show only the cover. Not seen there: the passcode, and the scanner,
which a simulator has not.

- Scan the code of the web settings, once with the light and once with the dark theme, and an expired one; the web page closes the code by itself.
  A code shown at an address the phone cannot reach names that address.
- Switch the lock on: Face ID asks. Close and open the app; leave it for less and for more than a minute; cancel the prompt and tap "Entsperren";
  cover the camera so that the passcode is asked for. The app switcher shows only the name, also with a sheet, a photo picker or the keyboard open.
- Tap a reminder while the app is locked: the task shows after unlocking.

## Markdown text

The free-text fields of the household are Markdown. The apps render the **source** the API returns (`bodyMd`, `descriptionMd`,
`resolutionMd`, `notes`) with a native library each and never read the server's `...Html` fields (so an older server works, and
nothing depends on how the server renders). Documentation pages are the exception: they stay server HTML in `DocWebView`.

- **Where.** Comments (every `CommentsSection`, the defect timeline), the description, resolution and event bodies of a defect, the
  description of a task, the notes of costs, recurring costs, insurance policies, devices, vehicles, rooms, parts, contacts (also in
  the emergency view), appointments, tire sets and fuel-log entries, the body of asset notes, the description of service-log
  entries. Not Markdown: hint bodies (the web prints them as plain text), titles and other single lines, task steps, completion and odometer notes, receipt and finance-inbox notes,
  the reference of a defect letter (`event.reference` stays plain text with `linkify`).
- **Libraries.** Android: `com.mikepenz:multiplatform-markdown-renderer-m3` 0.46.0 (`markdown-renderer` in the version catalog; parser
  `org.jetbrains:markdown`, GFM; no image loader is a dependency). iOS: MarkdownUI (`gonzalezreal/swift-markdown-ui`) 2.4.1, an exact
  version in `iosApp/project.yml` together with the three packages it resolves (swift-cmark, NetworkImage, swift-snapshot-testing, never
  linked), so a build never picks up newer ones. Textual, the successor of MarkdownUI, needs iOS 18 and the apps start at iOS 17: when the
  minimum rises, move to it (MarkdownUI is in maintenance mode). Upgrade a version by hand and look at the screens named below.
- **One reading for both (shared).** `feature/markdown/Markdown.kt`: `markdownForDisplay(source)` gives the text the web's comment
  profile would show: raw HTML is text (`Filter <G4>` stays as typed, `<https://...>` and `<me@example.org>` stay links), an image is a
  link to its address with the alt text as label (nothing is loaded from outside), `[[slug]]` and `[[slug|label]]` link to
  `/docs/<slug>`, lines nested deeper than `MARKDOWN_MAX_NESTING` lose their first marker, a text with more than `MARKDOWN_MAX_EMPHASIS`
  emphasis characters (`*`, `_`, `~`) outside code shows them as typed (bounds the inline nesting), code (fenced, indented, spans, also
  in a quote) is untouched.
  A single line break is a line break and a heading is a bold line of body size (set in each app's theme). Android shows HTML entities (`&amp;`)
  literally while iOS and the web decode them. `slugOf` covers only the listed accented letters, so a `[[page]]` link with other
  diacritics may not resolve. A change to this file changes both apps; the cases are in `MarkdownTest`.
- **Links.** `classifyMarkdownLink` (a path of the app counts as a link of the documentation address) hands the address to
  `classifyDocLink`, so a tap does what it does in a documentation page: a screen of the app, an attachment (`MarkdownLinkStore`
  fetches it, the app shows it with the system viewer), an `http`, `https`, `mailto` or `tel` address in the system, anything else
  "cannot be opened". Every text has its own `MarkdownLinkStore`, which does nothing until a link is tapped.
- **The view.** Android `ui/components/Markdown.kt`: `MarkdownText(text, modifier, style, color)`; `LabeledValue(..., markdown = true)` and
  `ListRow(..., notes = ...)` use it. iOS `Support/MarkdownText.swift`: `MarkdownText(text, style:)` (the size follows the text style and
  Dynamic Type through `@ScaledMetric`; the colour is the surrounding foreground style); `ValueRow(..., markdown: true)` uses it. A link to
  a screen of the app is pushed through the `pushRoute` environment value that `RouteStack` provides (a view outside a `RouteStack` says
  "cannot be opened"; `ReminderLinkSheet` therefore is a `RouteStack` too). Nothing is selectable, as plain text was not.

### To verify on a device (Markdown)

- Both: a note with a list, a table, a quote, bold, a link to a page of the app (`[[boiler]]`), a link to `https://example.org`, a bare
  address, `<b>x</b>` and an image `![a](https://example.org/a.png)`: formatted, the HTML and the address of the image as text, no request
  to example.org for the image, links open as described above. Dark mode and the largest text size (iOS: Dynamic Type; Android: font scale).
- Both: a link to an attachment (`/api/v1/attachments/<id>/content`) opens the file; a missing one says it cannot be opened.
- iOS: links inside a `List` row, and a table wider than the screen. Android: the release build (R8) renders the same as the debug build.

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

## Costs: group books, several payers, converted currencies, parts

Web spec: `.claude/rules/costs-people-currency.md` (and `costs.md`). Code: `shared/.../feature/costs/` (`CostPeople.kt`, `Payers.kt`,
`Conversion.kt`, `Exchange.kt`), `feature/costsplit/CustomSplit.kt` (parts), `feature/costbooks/BookPeople.kt` (people section of the
book form). Strings: `messages/{de,en}/costpeople.json` (31 `m_` keys) plus web keys reused as they are (`costbook_people_*`,
`costbook_badge_group`, `costs_move_book_people`, `costs_move_book_split`, `settlement_outside_needs_book`; if the web renames one,
`MessageKeysUsedTest` fails).

- **Old servers.** The apps keep talking to servers from before these features. The one switch is `knowsBookPeople(books)`: a server that
  knows them sends `participants` on every book (`null` on all books of an older one). It sets `advanced` in `CostEditStore` and
  `SettlementEditStore` (no payers section, no conversion fields, no `GET /costs/exchange-rates`, no new request fields when off),
  `peopleSupported` in `BookEditStore` (a new book asks `GET /cost-books?limit=1` to find out; nothing to ask on a server without a
  single book), and the fallbacks of the readers: `payersOf(entry)` is `paidByUserId` when `payers` is missing, `bearersOf(entry)` is
  `shares`, `partiesOf` / `transfersOf` are `people` / `suggestedPayments` when `group` is not true. Parts need no switch: they are sent
  as `shareAmounts` and an older server's refusal shows the existing "does not know exact amounts" warning (`amountsUnsupported`).
- **Who records a payment.** Only the receiver does (any member when it is somebody outside the household, an administrator always; `costs.md`).
  The apps hold no role: they read the server's hints, `canRecord` on a suggested payment (`SuggestedPaymentView.canRecord`, `receiverNote`
  "Anna bestätigt den Eingang" instead of the button) and `canEdit` on a recorded one (`SettlementRowView.canEdit`: no menu, no swipe), both read as
  allowed when an older server leaves them out. A new payment starts with the person as the receiver (`SettlementEditStore`), and the server's 403
  `settlement_receiver_only` is worded by `uiErrorOf` (`UiError.detailCode`).
- **The costs tab** follows the web's page (`costs-ui.md`), except that the web has one form for a cost entry and no quick entry: one add button (`cost_new`: the quick entry, for a group book on screen the full form,
  `CostsListState.groupBook`), the filters behind one toolbar button (`filterChips` / `clearFilter` while they are closed), picking entries to move in
  `CostsMoreMenu`, the year with its total between the arrows and one line to the balances (`balanceLine`).
- **Quick entry to full form.** "Ausführliches Formular" hands the draft, its photo, the idempotency key and the bank transaction over
  (`QuickEntryStore.handover`, `CostEditStore(app, quick)`) and the full form opens **in place of** the quick entry (same nav entry, same sheet), so
  nothing is left open that could book the cost again. A new entry starts without a category (`category = ""`, required).
- **One person id.** A member's user id and an outside person's `participantId` live in one id space (`personIdOf`); `outside` says which
  request field to use (`userId` / `participantId`, `paidByUserId` / `paidByParticipantId`, `participantIds` / `outsideParticipantIds`).
  `Settlement.fromUserId` / `toUserId` always hold that person id, for outside people too. The people of a form are `peopleOfBook(book)`:
  the book's `participants` (archived ones only where the entry being edited has them), the household for a book without them.
  Choosing another book in the form re-resolves them (`withBook`) and names who was dropped (`m_book_people_dropped`).
- **Forms keep what was typed.** `CostForm` holds only the field typed last for a conversion (`conversionTypedIn`: `rate` or `amount`)
  and for a custom split (`sharesTypedIn`, `shareParts`); the other value is worked out in `view(form)` (the apps bind fields directly,
  so there is no derived state to keep in step). Money arithmetic for the conversion is on decimal strings (`Exchange.kt`: common Kotlin
  has no BigInteger), rounding half up on the magnitude as the server does; `ExchangeTest` carries the cases of the web's
  `exchange.test.ts`. Parts are whole numbers (at most 1 000 000 each) turned into amounts by the same largest-remainder `allocate`
  as the server and sent as `shareAmounts`; there is no "parts" on the wire.
- **Updates send little.** A PATCH sends `payers` only when the person changed them or the size of the amount changed in several-payer
  mode, one row `payers` when going back to one payer (an echoed `paidByUserId` means "no change" for an entry with several), the
  conversion only when the rate or amount differs from the stored one (`conversionPatch`), `null` to clear it. Group books accept no
  ownership split (`bookSplitOptions(group)`), recurring costs, receipts, the finance inbox, the fuel log and the quick entry never offer
  a group book (`openOrdinaryBooks`, `defaultOrdinaryBook`).
- **Not in the apps:** quick entry in another currency, conversions in the receipt queue, editing the rate of a whole
  book, a rates source other than what the household entered before (`GET /costs/exchange-rates`).

### To verify on a device (costs with people)

Not testable without a phone (and, for Swift, a Mac); the Swift of these screens is compiled only by CI.

- Both: the cost form on a group book: tick people outside the household, pay with two people (one outside), "take the rest", save,
  open the entry again (detail and list name both payers); change the amount of that entry and see the form ask for new payer amounts.
- Both: an entry in another currency: the prefilled rate, typing the converted amount (the rate follows), clearing it ("zählt nicht in
  den Salden" on the row), the keyboard type of the rate field (decimal separator on a German keyboard).
- Both: the book form: "Eigene Personen", add and rename an outside person, archive a member, remove one with entries (the 409 list and
  "archive instead"), the badge in the list, and a book switched back to the household.
- Both: balances of a group book (outside people marked), "Als bezahlt erfassen" from a transfer with an outside person, the household
  balance's one-line note about group books.
- Both: the balances of a member who owes: the suggested payment shows "<Name> bestätigt den Eingang" and no button, the payments they did not receive
  have no edit or delete (Android menu, iOS swipe and long press); as the receiver both are there; the "+" form opens with the person as the receiver.
  iOS: the Swift of `BalancesScreen.swift` (conditions inside `swipeActions` and `contextMenu`) is compiled only by CI.
- iOS only: the Swift of `CostPeopleViews.swift`, `BookPeopleSection.swift` and the edited cost, settlement and book screens (bindings
  of the new form fields, number pad for parts, the conflict section).
- Offline: with the connection off, a group-book entry with two payers and a conversion is saved on the device, shown as waiting, changed
  in the form (nothing lost), and sent once when the connection is back.

## Offline: the outbox, the read cache and the copy on the device

New cost entries (quick entry, the full form when creating), receipts with their photo, and (generic requests, see below) completing,
skipping and snoozing a task, a fuel entry, an odometer reading, a tread measurement, a service entry, a device note, a stock change and the order mark of a part, and a new
part, device, plant or room, and (defects, comments, files) a new defect with its photos, a status change, a correspondence entry, a comment on anything and a photo or file added to something that exists, can be made without a connection, and so can (last area step) a new contact, a new insurance policy, a new documentation page, a payment, marking a cost entry as reviewed and dismissing a finance suggestion. Everything the apps read has a copy on the device.
Code: `shared/.../offline/` (`Outbox`, `OutboxRequests`, `SendOrQueue`, `OfflineCache`, `OfflineReads`, `OfflineFiles`), `feature/costs/CostsOffline.kt` (the cache keys
and the calls that fetch them whole), `feature/outbox/` (`PendingRows.kt`: the rows of a waiting item, `PendingStore`: the screen "Noch nicht gesendet",
`pendingFor(target)`, `pendingCount`, `PendingTargets.kt`: waiting/refused texts and the rows of several targets for a screen), `feature/tasks/TaskOutbox.kt` (the task requests and what a screen says about them),
`feature/{inventory,vehicles,parts}/*Outbox.kt` and the stores of fuel, odometer and tires (the converted requests of those areas). Strings: `messages/{de,en}/outbox.json`.

- **Scope.** New cost entries (with the receipt that is attached to them) and receipts for the queue (their own kinds) and the generic kind `request` (below), which the task actions
  complete, skip and snooze use, and (target in brackets, topics as before the outbox) a **fuel entry** (`assets/<id>`), an **odometer reading without `force`** (`assets/<id>`), a **tread
  measurement** (`tire-sets/<id>`), a **service entry** and a **device note** (`assets/<id>`), a **stock change** and the **order mark** of a part (`parts/<id>`; the order mark is not offered while one waits), a **new part**
  (`parts/new`), a **new device or plant** (`assets/new/device|plant`) and a **new room** (`rooms/new`); a new row waits above its list as a row of its own, the others show "Wartet auf den Versand" on the thing
  (`withHints`, `waitingTextFor`, `PendingHints` on Android and iOS; several waiting items of one thing say "2 Änderungen warten auf den Versand", refused ones are counted likewise and shown next to the waiting line, never hidden by it; a refusal a form received is `handed` (in memory, `OutboxState.handed`) and not shown as a row or a hint, so nothing flashes between the refusal and the discard), and a form of them says it was kept (`QueuedNotice`) or closes with the notice. **Not converted, on purpose:** an odometer reading with
  `force` (the person decides after seeing a refusal, online), a tire mount, link and unlink, edits, deletes, vehicle details, the model upload, warranty edits, clearing an order. **A new plant with a watering plan and a new vehicle** are made in two requests (the new id is needed for the second), so they need the server: offline the
  form says so (`AssetEditState.planNeedsConnection`, or the error `needs_connection` for a vehicle) and offers "Ohne Giessplan speichern" (`saveWithoutPlan`), which queues the plant alone; the key of
  the failed first attempt is reused (`attempt`), so a create that did reach the server is never made twice. Half a create is never queued. A new room sends no `sortOrder` (the server appends). The defects, comments and files of "Defects, comments and files offline" below are queued too. What is not built offline needs the server and fails as before:
  **editing and deleting** existing things, every create and action of "Contacts, documentation, insurance, documents, search and the rest of the costs offline" below that is not listed there. **Dates are pinned:** where the request has an optional date that defaults to today on the server (fuel, odometer, tread, service entry) the store always sends the form's date, so a send on
  Wednesday still says Monday. A stock movement, a note and the order mark have no date in the request: the server stamps the time of the send (a change that needs a date there needs a server change). Converting the other stores is "one request each": build an `OutboxRequest` and call `sendOrQueue`.
  Against a server without the `idempotency` feature (`features` of `GET /household`, `app.household.idempotency` / `supports`) nothing new is ever
  queued: the stores behave as before. `supports` answers from what is known (the household of the session, or the device's copy while the server
  is known to be unreachable) without waiting for the network, so the first action offline is kept at once; an old device copy is asked
  again in the background. Sending while the app is closed: see "Background sending".
- **Generic requests** (`OutboxRequest`, kind `request`, `OutboxRequests.kt`): a `POST` with `path`, a raw JSON `body` (without the key), the `Idempotency-Key`
  header (`ApiHttp.IDEMPOTENCY_KEY`, a per-call `headers` argument of `json`, `jsonWithStatus` and `multipart`), `topics` (told through `app.changed` once it got
  through), `target` (`tasks/<id>`: `pendingFor(target)` lets a screen say that something waits and not offer the action again, see "Where it shows"), a `label` (message key and parameters, put into words when shown) and optional `uploads` (pictures: `POST /attachments` with the `id` of
  the answer, each under `<key>:f<n>`; the item remembers `createdId` and `uploaded`, so a restart goes on with the remaining files and never creates twice).
  `keyInBody = true` adds the key as the body field `idempotencyKey` too, for the endpoints that have one of their own (complete and skip a task, payments). A 409
  `idempotency_in_progress` is no answer (the item stays pending and the next timer waits at least the server's `Retry-After`; the hold belongs to that
  item and lapses when it is sent, refused or discarded, so it never stretches an unrelated wait). `idempotency_key_reused` refuses the item
  (`m_outbox_request_key_reused`) and **it can be discarded only, not sent again** (`canSendAgain`, `Outbox.retry` answers `Gone`): the server counts the same
  request under other privileges (a changed role or token) as another one, so an earlier attempt may have been carried out, and neither the same key (same 409) nor a new one (could do it twice) is safe; the text says it may have been carried out and to check. Other refused items can be sent again and discarded, not changed.
  **A task action is pinned to when and what it was entered for:** `occurrenceKey` is always sent (the state the screen showed: `TaskDetail.state`,
  the list's `Task.state`, `DashboardTask.occurrenceKey`, never the placeholder `none`), so a completion entered on Monday and sent on Wednesday settles
  that occurrence, and when somebody else did meanwhile the server records one more completion for it instead of settling the next one. A task that does not come
  again takes no second one: the answer is the first completion (`alreadySettled`, `finishedNotice`), and only one with a note or a service log
  entry is refused (`already_settled`, `task_already_settled`), see `.claude/rules/tasks.md`. `stampField = "completedAt"` (complete and skip, `keyInBody` only: the header's key compares
  the body, so the body must not change between attempts) makes the sender add the time the item was made as that field when the item is sent
  **more than five minutes** after it was made and the body has none; a prompt send is unchanged (a fast device clock does nothing), a date the person
  chose is never replaced, and when the server refuses the stamped time as a future one (a device clock far ahead) the request is sent once more without it.
  A request that makes something and carries `uploads` tells its `topics` as soon as the create got through, not only at the end; if a picture is then
  refused for good the item stays refused with "the entry exists, the photos could not be sent" (`m_outbox_photos_missing`) and discarding says that only
  the pictures are lost. **Downgrade:** a build older than this feature does not know the kind `request`: it keeps the item as refused (`unknown_kind`),
  but it decodes it without `path`, `body`, `files`, `createdId` and the rest and writes the index again, and it deletes the pictures no item names, so the
  payload of a `request` item is lost for good once an older build opens the outbox (the person is told to enter it again). **A `standalone` item** (files added to a thing that exists,
  `attachments/<type>/<id>`, `existingId`; it has no `path` and no `body`) is read by an older build like any `request` item without `path`: it is refused as `unknown_kind` ("not understood by this version") and the person can only
  discard it, so the files of a photo added to a thing while a newer build was installed are lost then; the files named by an item are not deleted by the older build, only the discard removes them. A queued status change or comment
  is understood by older builds as before (they are `request` items with a `path`); no item has a `method` (a queued `PATCH` was removed before it shipped).
- **One key, one code path** (`sendOrQueue(app, request, serializer) { online call }`): a store never tries online first and queues afterwards. With the
  feature it always goes through `Outbox.submit` (written to the device, sent under the key); the answer comes back as `Delivery.Sent(value)` (decoded with the
  serializer), `Delivery.Queued` (no answer: say so, with a `TaskNotice` or `QueuedNotice`) or a thrown `ApiException` (the server's refusal; the item is discarded, the
  person corrects it and tries again under the same key). Without the feature, or when nothing can be kept on the device (also a full outbox, as long as the
  server answers; only a full outbox and no answer is `outbox_full`), the store's own call (`online`) runs and `topics` are told after it. The key belongs to the draft (as for costs), not to the attempt. The topics are told by the outbox, so the store does not
  call `app.changed` for a request it sent this way.
- **Unreachable vs rejected.** `ApiException.fromServer` says whether the answer carried the server's own error envelope
  (`{"error":{"code":...}}`, set in `ApiHttp.failureOf`). `ApiException.isUnreachable` is the one test for "no answer": no response at
  all (`network`: no connection, timeout, DNS, TLS), or an answer **without** the envelope that is a redirect (3xx), 401, 407, 408, any 5xx
  (502 to 504, Cloudflare's 520 to 530, a captive portal's 511) or a 2xx that is no JSON (a hotel login page; JSON of another shape is
  `invalid_response` but the server's). Only then a create is put in the outbox and the person is told. Without the envelope any other 4xx
  (a firewall's 403, a proxy's 413) is a decision. The sender also reads as "no answer" (the item stays pending, the run stops): the server's 429
  and `unauthenticated`. **A 500 with the envelope** is the server's own error: the item is tried again, up to `MAX_ATTEMPTS` (3, counted in
  `attempts`, one try per run, the run goes on with the next item), then refused. Every other answer is the server's decision: the form shows
  it as before; an item already in the outbox is kept as `rejected` with the reason, never dropped, and does not hold up the items after it.
  An item that gets no answer `MISS_CAP` (3) times in a row (`misses`) goes behind the others (the order is kept otherwise), so one request
  a proxy never answers does not block the rest. **Order for one target:** a request whose `target` has another item still waiting is queued behind it, not sent directly (`Inserted.Added.behind`; the form gets `Submitted.Queued` and a run sends both in the order they were made), so an "ordered" mark made offline is never overtaken by a "bought" made when the connection is back. `armTimer(advance = false)` returns early only while the retry job is still active. **Only a 401 with the envelope ends the session** (`ApiHttp` calls `onUnauthenticated`
  for nothing else); a proxy's bare 401 is no answer.
- **Write ahead.** A form hands a new entry to `Outbox.submitCost` (a receipt to `submitReceipt`), which writes it to the device first (with
  its key) and sends it from `app.background`: leaving the screen, or the system ending the app mid-send, loses nothing. The result is
  `Sent` (the form behaves as without an outbox), `Queued` (no answer: the form shows the "saved on this device" notice; only this shows it),
  `Refused` (the server's decision or error: the form shows it and discards the item), `NotKept` (no folder, nobody signed in, the disk
  refused: the form sends directly as before) or `Full` (`MAX_ITEMS`, 200). `addCost` and `addReceipt` keep an item without sending it;
  `submit(OutboxRequest)` and `add(OutboxRequest)` do the same for a request.
- **Idempotency.** An item gets its `idempotencyKey` when the form starts the save (`CostEditStore`, `QuickEntryStore`, `ReceiptSubmitStore`
  each keep one per draft) and keeps it for as long as it exists: a send that is repeated returns the first result (200) and the item is
  removed. The key of the first attempt is the key of the queued item. A key stays through a rejection and an edit; only the server's
  `idempotency_key_reused` makes the edited item take a new one. An item that was edited **after an attempt** (`attempted`, then `edited`)
  may have been booked in its first version: when the repeat is answered with 200 the server compared amount, currency, category, title,
  book, date, payers, split and conversion and ignored the rest, so the sender sends `PATCH /costs/{id}` with the fields it ignored
  (`payee`, `notes`, `assetId`, `tagIds`, `countsAsExpense`, `deductible`; a cleared one as `null` or `[]`) and with what the request leaves
  out of conversion, payers and split (`replayFix`, `CostReplay.kt`: no conversion is `exchangeRate: null`, no payer `paidByUserId: null`, an equal
  split naming nobody `splitMode: equal` while the entry has fewer people than the book; an answer or a people list that cannot be read, or a bearer
  the book does not have, refuses the item with the "earlier version may be booked" text instead of guessing); if the patch fails the item is
  refused with "the change could not be applied". A 409 `idempotency_key_reused` of an edited item says "an earlier version may already be
  booked, check the list" (nothing smarter: guessing would risk a duplicate). A 201 needs no patch.
- **Sending.** `Outbox.sendNow()`: in the order the items were made, one at a time, in `app.background`, stopping at the first
  no-answer. Each item is read again under the lock that marks it as sending, so what is sent is what is stored. Triggers: app start and
  coming forward (Android `MainActivity.onStart`, iOS `RootView.syncNow`), the connection coming back (Android
  `registerDefaultNetworkCallback` in `HauswartApplication`, guarded against a device that refuses it; iOS `NWPathMonitor` in
  `OutboxRunner`), signing in (`HauswartApp`: the same person back after a session that ended by itself), a pull to refresh of the costs list,
  "send now", and a timer while the app lives (5 s after the first failed run, since a connection that was just reported often is not usable
  yet, then 30 s doubling to 5 minutes; keeping an item does not advance it; `Outbox.autoRetry` and `sendOnSignIn` are off in tests because their
  clock is virtual). A send that got through calls `app.changed("costs")` (a request: its own topics).
- **Background sending** (the app closed or in the background; the person never sees it, `Outbox.sendAndWait(onDone: (remaining) -> Unit)` for Swift,
  `sendAndCount()` for a coroutine; `remaining` counts the items still waiting, refused ones not). **Android**: `reminders/OutboxWork.kt`: a unique one-time
  `OutboxWorker` (network connected, exponential backoff from 30 s, policy KEEP). It is enqueued when `outbox.waitingForLater` is above 0 (items that are pending, not
  being sent right now, and either had no answer or already failed once: a send that is under way or has not been tried yet does not count, so a form that is
  sent at once makes no churn; `HauswartApplication` watches it, also `MainActivity.onStop`). **Nothing cancels the worker except signing out**: a running worker is never
  cancelled (a worker that finds nothing succeeds). The worker only awaits the send, which runs in `app.background` (`sendAndCount()`), so stopping the worker cannot cut a send in the
  middle; `settle` and `progress` run under `NonCancellable` so a cancelled caller never leaves an item as "sending". It returns `retry()` whenever items still wait
  (`remaining > 0`), else success.
  **iOS** (`Support/OutboxRunner.swift`): (a) the background refresh (`ReminderRunner.handle`) sends the outbox before it completes, (b) a scene going to the background with items
  waiting asks for background time (`beginBackgroundTask`) around `sendAndWait`; its expiration handler ends the task synchronously (guarded against a second end), and a foreground send that leaves nothing waiting cancels the pending `BGProcessingTaskRequest`, (c) a `BGProcessingTask` (`ch.orellbuehler.hauswart.outbox`, network required, `processing`
  in `UIBackgroundModes`, see `RELEASING.md`) is requested whenever the app goes to the background with items waiting and again when a run left some. **Limits**: iOS decides
  when (and whether) a background task runs; nothing runs after the person force-quits the app, or in low power mode; Android may delay work in Doze and battery savers.
  A foreground app still sends by itself as before.
- **Triggers are not lost.** `Outbox.run` loops while a trigger arrived during a run (`again`), so one that comes just as the run ends is not dropped; a run that is cancelled
  midway leaves the item settled. A form's send that fails with a 500 refuses the item at once (the person sees it and decides; no retry loop behind the form).
- **Where it shows.** A task that has an item waiting says "Wartet auf den Versand" on its list row, its detail and its dashboard row, and the quick action is hidden there
  (`TaskItem.waitingText`, `TaskRow.waitingText`, `DashboardStore` follows the outbox). A task whose item was **refused** does not look like waiting: a line "Konnte nicht
  gesendet werden" with the reason (list, detail, dashboard) in the error colour, the actions are offered again, and on the detail it opens the pending screen
  (`LINK_OUTBOX` / `Route.outbox`). Starting an action while one waits shows `actionError` ("outbox_waiting") instead of doing nothing. The More screen has a row "Noch nicht gesendet" with the number of items while any wait or were refused (`MoreItem.badge`); it opens
  `PendingScreen` (Android `ui/more/PendingScreen.kt`, iOS `Features/More/PendingScreen.swift`, store `PendingStore`) with everything, an empty state
  and a pull to send (Android `PullToRefresh` calling `PendingStore.sendNow`, iOS `.refreshable`; the screen is never empty for a frame while the items are read). The rows are the shared `pendingItems` (Android `ui/components/PendingSection.kt`) / `PendingRowsSection` (iOS `Support/PendingRows.swift`).
  An entry opens in the cost form from there too. The costs list shows its own part (entries and receipts) above the entries: one row per item with its state (waiting, on its way,
  refused and why), a menu (change, send again, discard after a confirmation) and "Jetzt senden". An entry opens in the full form
  (`CostEditStore(..., outboxId)`: it fills the form from the stored request and saving replaces the item and sends); a receipt cannot be
  changed, only discarded (take the photo again). A form that queued shows a notice with a close button (`QueuedNotice`).
- **A cost entry with a receipt** carries it as an upload (`submitCost(request, key, uploads)`, sent under `<key>:f0` once the entry exists, like the pictures of
  a request). From the moment the entry is booked the item is about the receipt only (`partial`): its row says so, it is no longer changed, and discarding it loses the
  receipt, not the entry. A build older than this books the entry and drops the receipt without a word.
- **On disk.** `<offlineDirectory>/outbox/outbox.json` (`version`, `owner`, `items`) and one `<item>.bin` per receipt photo; every write goes to
  a `.part` file and is moved into place. An item holds `id`, `kind` (`cost`, `receipt`, `request`), `key`, `createdAt`, `status`, `request` (the body of
  `POST /costs` as the generated client sends it, as raw JSON without the key) or `receipt` (file name, type, size, note, book, asset; a fuel receipt
  is one with `fuel`: reading, fill type, day and, for the texts, unit, car name and electric, and its asset is the car) or, for `request`,
  `path`, `body`, `keyInBody`, `topics`, `target`, `label`, `files` (one `<item>-<n>.bin` each), `createdId`, `uploaded`,
  `rejection` (`code`, `detailCode`, `message`: the text is worked out when shown, `rejectionTextOf`, so it follows the language), and the
  optional `attempts`, `misses`, `attempted`, `edited` (a file without them reads as before, `OUTBOX_VERSION` stays 1; it is bumped only for
  a change old items cannot be read under). **Reading is three-way** (`OfflineFiles.read`: absent, bytes, failed): a file that cannot be read
  is not an empty outbox. Nothing is deleted or overwritten on its account, the outbox stays unloaded (`OutboxWarning.ReadFailed`, a line above
  the pending list) and the next trigger reads it again. A file of another version or a damaged one is moved to `outbox.unreadable-<time>.json`
  (never over an earlier one, `OutboxWarning.SetAside` for the session), and while one exists no picture is deleted as unnamed. Items can be
  changed, retried and discarded only when the write to the device worked (`Change.WriteFailed` says so); a picture is deleted only after the
  index was written without its item. A `receipt` without `fuel` (also every one written before there were fuel receipts) is a plain one. An older
  build does not know `fuel`: it would send a waiting fuel receipt as a plain receipt of that car, without reading and day. A refused fuel receipt
  says why in the app's language and to submit it again (`m_outbox_receipt_again`, a receipt cannot be changed). The folder is `filesDir/offline` (Android: private, not backed up) and Application Support/`offline`
  (iOS: left out of the backup). Neither is a folder that a cleanup wipes (`deleteLeftoverFiles` and `CacheFiles.removeLeftovers` only
  touch `shared` and `captures`). Titles, payees and amounts are in these files in plain text, inside the app's private storage; they are never logged.
- **Who it belongs to.** The `owner` of every file is the server address and the user id (`HauswartApp.offlineOwner`). **A session that ends
  by itself** (a 401 with the envelope, "sign in again" in `SessionNoticeStore`) calls `signedOut()`, which `release()`s the outbox (memory only)
  and wipes the read cache, never the outbox files: the same person signing in to the same server finds the items again and they are sent;
  anyone else deletes them unread when the outbox loads. **Signing out in the settings** first sends what waits (`Outbox.flush`); when
  entries remain (or the outbox could not be read) the store asks "N entries are not sent yet. Signing out discards them"
  (`SettingsState.unsentWarning`, `signOutAnyway`, `keepSignedIn`; an alert on both platforms) and only then `clear()`s the files.
- **Reconnecting.** `ConnectionWatch` (`HauswartApp.connection`, fed by `ApiHttp`, the only place that sees every request) is set when
  a request gets no answer (`isUnreachable`, same test as above) and cleared by the next answer of the server itself: a 2xx that
  decoded, or an error with the server's envelope (a proxy's or firewall's page neither sets nor clears it). Clearing reports
  `TOPIC_RECONNECTED` once through `app.changes`, so tab roots and screens deeper in a stack, which only reload on topics, load
  again by themselves (and show no "Offline. Stand" hint). A send of the outbox clears it too. The network being up is no proof;
  the platforms call `app.connectionMayBeBack()` when the system reports a connection (Android `registerDefaultNetworkCallback`,
  iOS `NWPathMonitor` via `OutboxRunner.syncNow`) and when the app comes forward (`MainActivity.onStart`, `RootView.syncNow`): with the
  flag set it makes one read (`household.refresh()`), otherwise nothing. No timer: a probe that fails waits for the next report.
- **The read cache.** `OfflineReads` (one per load of a screen): each answer of the server is kept as `<offlineDirectory>/cache/<name>.json` (`version`,
  `owner`, `savedAt`, `data`); when the server is unreachable the last one is read instead, and once one read found no server the others of that load
  go straight to the device (no timeout each). The screen shows "Offline. Stand: ..." (`offlineText = reads.hint()`, an `OfflineNote` on both platforms).
  A key is kept as the file name when every character is `a-z`, digit, `-` or `.` and it is at most 100 long; any other key becomes the cleaned name
  plus `-` plus 12 hex characters of an FNV-1a hash of the whole key (so `a/b` and `a_b` no longer share a file, and upper case does not clash on a
  case-insensitive file system). Files written under the old rule are not found any more and are fetched again. `OfflineReads.readPart(key, serializer, fetch, part)`
  is for a part of a kept whole: online it asks the server for the part and keeps nothing, offline it derives the part from the whole. The files are
  JSON with `ApiHttp.JSON` (with the generated serializers module, so a sealed value such as a `Trigger` the app does not know yet still round-trips).
  **Keys are typed.** `OfflineReads.read` takes a `CacheKey<T>` (name and serializer), made only by a `KeyGroup` (`offline/CacheKeys.kt`): an `object` in the area's
  `<Feature>Offline.kt` (`TaskKeys`, `InventoryKeys`, `CostKeys`, `HouseholdKeys`, ...) with `key(name, serializer)` for one key and `family(prefix, serializer)` for keys
  that differ in an id (`.of(id)`). Make the serializer inside the group, never from a top-level value of the file (the file's sources read the group: a cycle). Every group is listed in
  `KEY_GROUPS` (`ReplicaSources.kt`).
  **How old an answer is:** the "Stand" is the later of the file's `savedAt` and when the replica last found the source that owns the key up to date (`Replica.verifiedAt`, kept per
  source in the index), because the replica rewrites a file only when its data moved; a key no source owns (costs) shows its file's own time.
  **Hygiene:** `usage.json` notes when each file was last read or written; at the end of a replica pass `OfflineCache.sweep` removes what nothing used for 90
  days (files it never saw count from the first sight), but never the whole-list files of a registered source nor the detail files the index names (a list that only a dialog reads,
  such as the contacts, is not unused). `usage.json` and `replica.json` (the replica's index) are reserved names.
  Every area has a source now (`NOT_YET_REPLICATED` is empty); a key whose list a source cannot keep whole (an older year of the entries, the budget status of another month) is still kept when the screen was open once online.

### The copy on the device (replica)

A copy of the household's data, kept current while online, so a converted screen opens offline even if it was never opened before. **Converted:**
tasks (list, archived list, each task's detail, history first page, linked parts, the vehicle and open device notes the action dialog needs), rooms, devices
(assets), contacts, appointments (upcoming, past, planned; a single appointment and the cards on a task, device or contact are derived from these), the
dashboard, notifications (the first page of all and of unread, and the count), the newest page of the activity log, the household and the people, **rooms, devices, plants and vehicles (one request for all with the archived), warranties, hints,
and per asset its open notes, first page of the service log, linked contacts and linked parts; per vehicle the details, the first page of odometer readings and of fuel entries, the statistics (all and of this year),
tire sets with their details, insurance policies; parts (list, order-now, per part the detail and the first page of movements); defects (the whole list, per defect the detail with its history, its discussion and its list of files), and the areas of "Contacts, documentation, insurance, documents, search and the rest of the costs offline" below**. Code: `offline/Replica.kt` (the engine, held as
`app.replica`), `offline/ReplicaSources.kt` (the one list of sources and of key groups), `feature/<area>/<Area>Offline.kt` (keys, fetchers and the area's `ReplicaSource`).

- **How a pass works.** `GET /sync/state` gives an opaque token per topic (only when `household.supports(FEATURE_SYNC)`; an older server gets no copy and the
  stores behave as before). Each source declares its `topics`; a source is fetched again only when one of its tokens differs from the stamp kept for it, when the
  files of its whole lists are gone (`isCurrent` checks that they exist), or (for a `daily` source such as appointments) when the day changed. The stamp is stored only when the whole
  source succeeded, so a failed source is tried again next time. **A topic without a token** (a server that does not send it, or sends `""`) is unknown: it is never stored (not even
  as an empty string, which would equal itself for ever) and its source is fetched once a day. One unchanged pass costs one request. `syncAll()` ("Jetzt abgleichen") ignores every stamp.
  **Nothing escapes a pass:** any exception of a source or of one item (a file that cannot be decoded, not only an `ApiException`) is counted in `ReplicaState.problems` (the kind of
  error only, never its text) and the pass goes on with the next source; the pass runs in `app.background` without a handler, so one that threw would end the app.
- **Triggers.** `replica.sync()` (fire and forget, single flight: requests during a pass ask for one more, run once) on app start, coming forward
  (Android `MainActivity.onStart`, iOS `RootView.syncNow` through `OutboxRunner.syncNow`), when the connection is back (Android network callback, iOS
  `NWPathMonitor`, and `TOPIC_RECONNECTED`), after the app's own writes (`app.changed(topics)` is debounced for 3 seconds and starts a pass limited to the
  sources of those topics), and in the background: Android `ReminderWork` (six hourly, `syncAndAwait(240)`; `OutboxWork` does **not** run it: that unique work is kept while it runs and
  a long run would hold up the retry of a failed send), iOS `OutboxRunner.sendInBackground(replicaSeconds:)` (the refresh task through `ReminderRunner`: 20 s, as iOS gives it about 30 in all;
  the processing task: 180 s) calls `syncAndWait(deadlineSeconds, onDone)`. Signing in starts a pass; signing out (`release()`) ends it (see "Time, threads and the session").
  **A background run may not finish a first or a daily copy** (a first copy at 100 tasks is about 220 requests, two minutes at the budget): it stops cleanly at its deadline with the index
  written and the next run, the foreground or the next background run, resumes where it was. The copy also runs on mobile data: a first copy is about 1 to 2 MB at 100 tasks (details are
  a few KB each), a pass that finds nothing moved one tiny request.
- **Budget and stops.** The replica's requests are paced to 120 a minute (a sliding window in a `RequestPacing` coroutine-context element checked in
  `ApiHttp.execute`; the fetchers do not know about it, and a request made outside the pass, such as a store's, is never paced), so the person's own use keeps its room
  under the device token's 300 a minute. "No answer" ends the pass quietly; a 429 stops it and the pass resumes after the `Retry-After` (header or `details.retryAfterSeconds`);
  any other error skips that item or source and shows in `ReplicaState.problems`. **Request counts with about 100 tasks (10 with preparations, 15 of them
  fetched by the rolling quota):** a first full pass is about 220 requests (sync state, household 2, the task list 1, **2 per task** (detail and parts; the history page is
  derived from the detail, one more request only for a task whose detail holds a full page of 20), the other lists about 12), an unchanged pass 1, after one own completion about
  5 (state, list, the task's 2, dashboard), a full pass after another person changed a task about 5 plus 30 for the quota, on a new day about 55 (list, the 10 tasks with preparations 20,
  the quota 30, appointments 3, dashboard); it was about 300 on a new day before.
- **Details by change (the detail rule).** A list is one request; the per-item details (tasks: the task, its history first page, its parts) follow the list row:
  `taskStamp` is a hash of the row with `evaluatedAt` blanked (the server moves that every five minutes). They are fetched when missing, when the stamp changed, when a file is gone,
  when the kept detail has **preparations** and was fetched on another day (preparation `state` is the only part of a detail that follows the date; checked against the server: `tasksGet`
  adds `preparations`, `recentCompletions`, `steps`, `stepsSource` and the description's HTML to the row, and only the preparations' state is computed from `today`), and by a **rolling quota**:
  a _full_ pass (not the pass of an own write) fetches again the 15 non-archived details whose last verification is oldest (`Replica.DETAIL_QUOTA`, `verifiedAt` per detail in the index).
  **The history page** is the detail's `recentCompletions` when those are fewer than 20 (`RECENT_COMPLETIONS_IN_DETAIL`, the same number as the history page, unchanged since the endpoint exists; both are the
  newest non-revoked completions of the task, newest first, in the same wire shape), with no cursor; a full list may have more behind it and the page is asked for. Details go in order of urgency
  (overdue first), the quota ones last, and the index is flushed every 5 details or every 5 seconds, so a killed process loses little.
  **Accepted staleness**, precisely: (1) the _text of the steps_ when their count stays and (2) the _stock of a linked part_ shown on a task (both change the topic token, steps of `tasks` and stock of `parts`, but
  not the task's row, so the stamp does not see them; the preparation of an order-part task follows the stock too) are at most (non-archived tasks / 15) full runs of the tasks source old (at most 7 at 100 tasks;
  the `tasks` token carries the date, so there is at least one run a day, and any edit of a task moves it too); "Jetzt abgleichen" refetches everything; archived tasks' details only when their row changes or on "Jetzt abgleichen";
  (3) a preparation's lead value that follows a live reading, as on the server (`.claude/rules/sync.md`). The person's own writes are seen at the next pass because every write of a task changes its row and invalidates `tasks/<id>`.
- **Time, threads and the session.** A pass runs on `Dispatchers.Default` (it writes 3 files per task and hashes every list row; the stores and the state flows it touches are safe
  from any thread: `OfflineCache` serialises on one lock, the index is only touched by the pass and published to readers as an immutable snapshot, `release()` only touches volatile fields and
  clears the main-thread-only sets on `app.background`). Waits and the 429's block use a monotonic clock (`useTimeSource`; a clock set back does not make it sleep for hours); the wall clock
  (`clock`) is only for what is shown. A call with a deadline (`syncAndAwait(seconds)`) bounds the pass: it stops cleanly (no further request or file) and writes the index; `stop()`
  does the same at once for the expiration handler of an iOS background task (a wait is cut into one-second pieces so that it notices). `release()` bumps a **generation**
  (like the outbox's); a pass that began in an earlier one writes nothing more and its index is not flushed, **checked under `OfflineCache`'s lock** (`save(..., valid)`, `remove(..., valid)`)
  which `clear()` takes too, so a person who signs out and in again during a pass (the same owner string) cannot get the old pass's files over the wiped cache. Files of another owner are deleted unread by `OfflineCache.load` (the owner is the server address and the user id, as for the outbox) and `signedOut()` empties the folder with `clear()`; the replica has no owner check of its own beyond the pass's ticket.
- **The household source** asks the server itself (`api.household`, `api.users`), keeps both answers and installs them in `HouseholdContext` (`install`), so a dropped connection fails the source
  (`HouseholdContext.refresh()` would fall back to the device's copy and stamp it current) and `HouseholdContext`'s lock is never held across the replica's paced requests.
- **The index** is `cache/replica.json`: per source the stamp (the tokens the server sent, the day, `verifiedAt`), per detail group and id its stamp, the day, `verifiedAt`, whether it is day dependent and the keys written
  (so a detail whose id left the list is removed), `firstCopyAt` and `lastPassAt`. A detail is stamped only when everything of it was kept (a failed write leaves it unstamped). `replica.state` (running, last success,
  first copy done, supported, problems) feeds the Settings row "Offline-Kopie" and its action "Jetzt abgleichen".
- **Reads stay concurrent.** A store that needs two or three lists loads them with `coroutineScope { async { reads.… } }`; `OfflineReads` is safe for that (`unreachable` and `staleSince` are volatile, `staleSince` is lowered under a lock). A `Pending` list screen that can be empty uses `showEmpty` (empty and no waiting row) so a queued create is never hidden by the empty state; on iOS the discard `.confirmationDialog` of a waiting group hangs on the list (`pendingDiscardDialog`), never on a `Section`.
- **Paged lists offline:** the copy holds the first page only (notifications, a task's history), so "more" is not offered while the screen shows the device's copy (`hasMore` / `moreHistory` need `offlineText == null`).
- **Reminders.** `ReminderSync` still reads the server directly and keeps its last plan when that fails; planning from the copy would only reproduce the old plan or
  revive reminders of tasks done elsewhere.
- **Adding an area.** (1) In `feature/<area>/<Area>Offline.kt` define a `KeyGroup` object (keys with their serializers) and the fetchers (the same function the store calls through `reads.read(Keys.X)`), then a
  `ReplicaSource(name, topics, keysOf(...), daily) { ... keep(key, value) / details(...) }`; (2) add the group to `KEY_GROUPS` and the source to `REPLICA_SOURCES` (after any source it reads from) and take
  its keys out of `NOT_YET_REPLICATED`; (3) make the area's stores read through `app.reads()` with `offlineText = reads.hint()` and put an `OfflineNote` on both platforms; (4) make
  sure the topics are in `SYNC_TOPICS`. `ReplicaSourcesTest` fails for a declared key that no source writes and `NOT_YET_REPLICATED` does not list (and for a source key that no group declares, and for a source that
  does not write what it declares); `ReplicaKeysTest` (android unit test) fails for a `KeyGroup` that is missing from `KEY_GROUPS` and for a `CacheKey(` made outside a group.
- **Inventory, vehicles and parts (detail rules).** `ASSETS_SOURCE` makes one request for every asset with the archived. `ASSET_DETAILS_SOURCE` fetches the hints once and, per asset, 4 requests (open notes, service
  log page, contacts, parts) when the asset's row changed (`assetStamp`: the row incl. `commentCount`, `updatedAt` and a vehicle's newest reading) and the rolling quota of 3 assets on a full pass. `VEHICLES_SOURCE`
  (topics `vehicles`, `assets`, `insurance`) keeps per vehicle the detail, the first odometer and fuel page (stamp: the asset row; quota 1), the statistics of all time and of the day's year and the tire sets (stamp: the `vehicles` token,
  which carries the date), a tire set's detail (stamp: its row without the age) and the policies (stamp: the `insurance` token). `PARTS_SOURCE` keeps the list and order-now on every run and per part the detail and the first
  page of movements (the detail's `recentMovements` while fewer than 20) when its row changed, plus a quota of 3.
  **Accepted staleness:** a note, service entry, contact or part link another person added without any change to the asset's row is seen after at most (assets / 3) full runs; a fill another person added without a change to the vehicle
  row after at most (vehicles / 1) runs; the links of a part to assets and tasks after at most (parts / 3) runs. **The person's own writes** are seen at the next pass, whatever the row says: a store that writes calls
  `app.changedAt("assets/<id>", topics...)` (`Outbox.settle` and `sendOrQueue`'s direct path do the same for the `target` of a sent request), which calls `Replica.invalidate(target)` (`assets/<id>`, `parts/<id>`,
  `tire-sets/<id>`, `tasks/<id>`); the next pass (`applyInvalidations`) clears the stamps of that target's details and of its owning source (`INVALIDATED_GROUPS`) and fetches them again, even when the topic token did not
  move. The open notes of an asset follow the `openNoteCount` of its tasks (part of the asset detail's stamp; the source also runs when `tasks` moved, one more request for the hints), and the parts and people of an asset offline are
  the current rows of the whole-list copies (`assetParts`, `assetContacts`), so a renamed part or person shows without a request. A fuel entry needs the cost books: `COST_BOOKS_SOURCE` keeps them (one request per `costs` token
  move) and the form omits `splitMode` when no book is known, so the server picks. Not copied (the screen shows its own error or empty state, never takes the screen down): the hints of an archived asset, other years of a vehicle's
  statistics (offline the all-time numbers show with a note, `allTimeNote`), the second page of readings, fuel entries, service entries and movements, resolved notes, a car's bills (the car screen says "Ohne Verbindung nicht
  verfügbar", `billsUnavailable`, never "no costs"). "More" is hidden offline. The 3D model file (`ModelCache`) is its own cache and is left as it is. **Request counts** for 60 assets (3 vehicles), 40 parts and 100 tasks, measured by
  `ReplicaAreasTest` (the whole world, `world.extend` keeps the big household when a token moves): a first pass about 520 requests (with 200 assets the details alone are about 800 requests, about 7 minutes at the 120 a minute
  budget, resumed across runs), an unchanged pass 1, a new day (every topic moved, with the rolling quotas: 15 tasks x 2, 3 assets x 4, 1 vehicle, 3 parts) about 70, one part change about 8, after an own write to one device 10
  (state, assets, warranties, hints, its 4 details, dashboard). A pass that runs for any moved token pays the rolling quotas, so they stay small (`ASSET_QUOTA` 3, `PART_QUOTA` 3, `VEHICLE_QUOTA` 1, `DETAIL_QUOTA` 15).
- **Not built:** offline edits and deletes (conflicts), a copy of older notification pages or older history pages, a copy of the files ahead of use (only thumbnails and files the person opened are kept, see "Defects, comments and files offline").

- **Changing the cost form.** The outbox stores the request, not the form: a new request field travels without a change, but add it to
  `formOfPending` (request to form) as well as to `createRequest` (form to request), or editing a waiting item loses it. A field the
  form does not edit but a request may carry goes in `Outbox.KEPT_FIELDS`. Anything that changes what the server counts as the same
  entry (payers, exchange rate, outside participants) must stay in the request body, so that a repeat with the same key is the same entry.
  The people fields are mapped both ways: `payers` and `paidByParticipantId` (`severalPayers`, `payerAmounts`, `paidByUserId` of the form
  holds the participant id), `exchangeRate` or `convertedAmountMinor` (`conversionTypedIn`), `outsideParticipantIds` and the
  `participantId` of `shares` and `shareAmounts` (`participants`, `shares`, `shareAmounts`); a split by parts goes out, and comes back,
  as amounts. `CostEditPeopleTest` sends a waiting entry through edit and resend and compares the two bodies. The read cache holds the
  books with their `participants`, the exchange rates and a group book's balances; an entry of a group book can be opened offline.

### Defects, comments and files offline

Code: `feature/defects/DefectsOffline.kt` (keys `defects.all`, `defects.detail.<id>`; `DEFECTS_SOURCE`, `DEFECT_DETAILS_SOURCE`), `DefectsOutbox.kt` (the requests), `feature/comments/CommentsOffline.kt` and
`feature/attachments/AttachmentsOffline.kt` (keys `comments.<type>.<id>`, `attachments.<type>.<id>`, the file helpers), `offline/OfflineFileCache.kt`, `offline/DraftFiles.kt`, `feature/outbox/Lingering.kt`.

- **Reads.** The list, detail, status sheet and the form's choices (rooms, devices, people, household) read through `app.reads()` and show `offlineText`. The list is kept whole (one request). **Detail rule (no server change):**
  the stamp of a defect is the hash of its whole list row (`defectStamp`: status, `updatedAt`, `commentCount`, ...), so a row that did not change costs nothing, whatever the `defects` token did (it moves for any change of a
  defect, its history, rooms, devices, contacts, comments or files of a defect, and for the changes of the other things it names). Per defect the detail, the list of files and, only when `commentCount > 0`, the
  discussion. What a row cannot show: a correspondence entry or a file another person added, an edited comment text, a changed caption. Those are bounded three ways: **the person's own writes** call `invalidate`
  (`comments/defect/<id>`, `attachments/defect/<id>` and `defects/<id>` all mean the defect), so the next pass fetches that defect again; "Jetzt abgleichen" fetches everything; and every defect is `rolling` with a quota
  of `DEFECT_QUOTA` 4 per full pass (app start, foreground, reconnect, a moved token, "Jetzt abgleichen"; open ones first, the one fetched longest ago first). **Accepted staleness:** another person's correspondence entry, file or
  comment edit that leaves the row as it is shows after at most `ceil(defects / 4)` full passes (20 defects: 5). **Request counts** for 20 defects (8 open, 4 with comments),
  `DefectsOfflineTest`: first pass 45 (list, 20 details, 20 file lists, 4 discussions), unchanged 1, a new day 0, a moved token with no changed row 13 (list + 4 defects with detail, files and comments for the first), the next
  move 9, a touched row 11 (the list, the row, 4 of the quota).
- **The note "Offline. Stand" of a section.** A defect page's comments and files are copied with the defect, so they show no note of their own (`offlineText` is null for the owners in `OWNERS_COPIED_WITH_HOST`: `defect`);
  the page says it once. The sections of any other thing (task, device, room, part, ...) show their own note (the later of their `savedAt` and, for the declared keys, the pass of the source): the source of the defect
  details declares only `comments.defect.*` and `attachments.defect.*`, so a task thread kept long ago shows its own age after a pass. They are kept when their section was shown online ("when seen"); a section never seen and without
  a connection says "Ohne Verbindung nicht verfügbar" as its own line (never "no comments", never an error that takes the screen down); so does the document-links section, which is never kept.
- **Composer and add button: one rule in the store.** `CommentsState.canCompose` and `AttachmentsState.canAdd` are true after a successful read, and when the read failed for want of a connection against a server that takes the
  `Idempotency-Key` (the comment or file waits); false for any other failure and against an older server. The apps only render them (the composer also under the "not available" line).
- **Waiting rows do not vanish.** A comment or file that the server took stays in the waiting list as "wird gesendet" (`Lingering`) until the reload that brings it into the list has landed. A new defect whose create got through and whose photos still
  wait shows only the real defect with the hint (target `defects/<createdId>`), never a second row (`madeSomething` is filtered out of the pending rows).
- **File cache** (`OfflineFileCache`, `<offlineDirectory>/files`, `index.json` with the owner and a use counter per file): thumbnails and files the person opened, cache first (an attachment never changes under its id). Cap 200 MB
  (`FILE_CACHE_MAX_BYTES`), the file used longest ago goes first, a file over the cap is not kept; wiped on sign-out with the read cache; files of another owner are deleted unread and never served. The index is held in memory and written on
  every `put` and at most every 20th `get` (the use order); bytes are read outside the lock; files are written through a `.part` and moved; `.part` files and files the index does not know are removed when the index is read; an index
  that cannot be read right now (the disk) touches nothing, only an absent or damaged one starts an empty cache. A file leaves the cache when the attachment is deleted or its id is no longer in a copied list (`forgetFiles`).
  Files are not copied ahead. Offline a file that was not kept shows `unavailableText` on its row, opening it says `m_attach_not_kept`. A thumbnail that failed is requested again when the server answers again (`TOPIC_RECONNECTED`).
  All thumbnails and the viewer go through the shared store (no Coil or platform loader bypass); the receipts, documentation pages and markdown links still fetch images directly and are not covered.
- **Queued actions** (`sendOrQueue`, the `Idempotency-Key`): new defect `defects/new` (`POST /defects`, photos as outbox `uploads` sent under `<key>:f<n>` to the new id), status change (`defects/<id>`, `POST /defects/{id}/status`),
  correspondence entry (`POST /defects/{id}/events`), comment (`comments/<type>/<id>`, `POST /comments`, bubble "wartet auf den Versand", the composer's key makes a repeat one comment) and a file added to something that exists
  (`attachments/<type>/<id>`, a `standalone` item with `existingId`: files only, no create). Every queued request is a `POST`; **there is no queued `PATCH`** (and no `method` on an item). Comments and files have targets of their
  own so that they do not hide the quick actions of the thing (`tasks/<id>`). While a status change waits no other one is offered (`statusWaiting`); the server checks a status change against the status the defect has when it arrives: another
  person's change in between that still allows it applies (history shows both), the same status or an invalid step is refused (409) and shows on the defect with the server's reason. A refusal after the defect was created (a photo) stays
  in the outbox saying the entry exists (`partial`, shown on the defect through its `defects/new` item).
- **Status "fixed" with a resolution text** is as on the web: the status is sent first, then `PATCH /defects/{id}` with the text when it changed (a failed `PATCH` is a notice, `defect_resolution_failed`, the status stands). With no
  answer from the server the status is queued alone with the note `m_defect_resolution_not_saved`; when the text changed, the dialog first says it needs a connection (`DefectStatusState.resolutionNeedsConnection`) and offers
  "Status trotzdem speichern" (`saveWithoutResolution`) or cancel (`dismissResolutionNotice`). An unchanged resolution queues the status as before.
- **Photos of a new defect** (`DefectEditStore`; a deliberate difference from the web form, which adds photos on the defect's page). Each photo is a **file in `<offlineDirectory>/drafts/`** (`DraftFiles`) from the moment it is chosen; the
  state holds only name, type, size and path (`DefectPhoto`), never bytes. The platform shrinks the picture to at most 4000 px on the longer side and re-encodes a JPEG (quality about 85; the server shrinks to 4000 px too) and writes it to
  `store.draftPhotoPath(name)`, then calls `adoptPhoto(path)` (checks the file, the count, the type/size of an attachment and the total). **Android:** the camera writes into the draft file itself through the FileProvider path `drafts`
  (`res/xml/file_paths.xml`) and the result is shrunk in place (`shrinkPhoto`); a library pick is decoded with `inSampleSize`, turned upright by its EXIF orientation and written (`writePhoto`); the draft paths are kept in
  `rememberSaveable` and handed to `adoptPhoto` again after the screen or the process was recreated (it works before the form has loaded and ignores a path it has), and so is the typed form
  (`savedTextOf` / `defectFormOf`), because Android may end the app while the camera is open. **iOS:** `PickedImages.downscaledJPEG` (ImageIO, no full decode) writes the file at
  `draftPhotoPath`, then `adoptPhoto(path:)`; no Base64 crosses into Kotlin. **Save** moves the files into the outbox folder (no copy, `OutboxUpload.sourcePath`); a refusal of the create gives them back to the form; cancel (`discardPhotos`) and
  removing a photo delete them; drafts older than a day are removed at app start and with a sign-out that discards unsent entries. **Size:** each addition checks the sum of the photos plus the bytes already waiting in the outbox
  against `MAX_BLOB_BYTES` (100 MB; `m_defect_photos_total`) and says so at once; the byte cap of the outbox applies only to items that add bytes. `photosEnabled` needs a server with `idempotency`, a drafts folder and an outbox that
  can keep things; when the outbox still cannot take the item while the server answers (`NotKept`, `Full`, `FullBytes`) the defect is created and the photos are uploaded directly (`sendDirectly`, same keys), and a repeat after a failed upload reuses the defect.
  Cap on the bytes of waiting photos and files: `Submitted.FullBytes`, message `m_outbox_full_bytes` (the cost forms and the quick entry say it too).
  **Dates:** `discoveredOn`, `reportedOn` and `fixedOn` are sent as typed. The server stamps the time of history entries (`at`), of a defect (`createdAt`) and of a comment (`createdAt`) when it receives them: a discussion written offline is
  ordered by sending, not by writing. No server change was made.
- **The defects list's error:** `DefectsListState.showError` (an error and neither a row nor a waiting new defect) is the one rule both apps use to put the error in place of the list.
- **Online only:** editing and deleting a defect, the resolution text (see above), the PDF export, note to defect, deleting or editing comments and files, pushing a file to the document system, attaching from a web address.
- **To verify on a device.** After a copy: flight mode, kill the app: the defects list, a defect never opened (history, comments, file list), its status sheet and the new-defect form open with the "Offline. Stand" line; a thumbnail seen
  before shows, one never seen shows "Ohne Verbindung nicht verfügbar". Offline: new defect with two photos (library and camera), a status change (also "fixed" with a changed resolution: the dialog), a correspondence entry, a comment on
  a task and a defect, a photo on a task: each waits visibly (row above the list, hint on the defect, bubble, tile) and goes once when the connection is back; a status the server refuses shows its reason on the defect. Kill the app between
  the create and the photos: no second defect. Android: take a photo with the camera, rotate the device, and kill the process while the camera is open (the photo is still there after the return); pick a large photo from the library, save.
  iOS: the same with the camera and the photo library.

### Contacts, documentation, insurance, documents, search and the rest of the costs offline

The last area step. **Copied** (sources in `REPLICA_SOURCES` order after `TASKS_SOURCE`: `EMERGENCY_SOURCE`; after the inventory: `CONTACTS_SOURCE`, `INSURANCE_SOURCE`, `DOCS_SOURCE`, `DOCUMENTS_SOURCE`; after
`COST_BOOKS_SOURCE`: `COST_LEDGER_SOURCE`, `COST_EXTRAS_SOURCE`, `FINANCE_SOURCE`). Code: `feature/{contacts,emergency,insurance,docs,documents,inbox,costs}/*Offline.kt` and the `*Outbox.kt` next to them.

- **Contacts:** the whole list and, per contact, the detail (ranked: emergency contacts first, rolling quota 3). **Phone contact sync never plans from the copy** (`PhoneContactSync.plan` calls the server; offline it plans nothing,
  so the address book is never touched from an old copy; `ReplicaRestTest`). **Emergency:** `GET /emergency` as one key, refreshed with docs, contacts, insurance, assets and rooms. **Insurance:** the active and the archived list
  (2 requests) and the detail from them. **Documentation:** the list of all pages with the archived (the search offline looks only into title, excerpt and slug, the screen says so), per page the detail (stamp: the summary's `updatedAt`, quota 3);
  **page pictures** go through the file cache (`DocImages.inline` uses `attachmentContent`): a picture seen once online shows offline, one never seen shows its alt text. **Documents (Paperless):** the connection, the first 25 documents
  unfiltered, the links of all things and the thumbnails (file cache, `doc-thumb.<provider>.<id>`); search, filters, "more", the detail, preview, download, linking and pushing are online-only. The keys sit under the signed-in person
  like every key, so **another person on the same device never reads the first one's documents, inbox or notifications** (a test per area). **Search** looks into the copy, see "Search" below.
- **The rest of the costs:** `COST_LEDGER_SOURCE` keeps per book and for the current and the previous year the entry list and the summary, per book the balances and all payments, and a derived "all books" list (0 extra requests; the
  union of the per-book lists). Stamps come from the book's row (`entryCount`, `settlementCount`, `updatedAt`), the rolling quota is 2 details, the own writes invalidate `costs/<book>` (that book's ledger and the union of all books) or `costs/all` (every book: a moved entry, a deleted book) through `app.changedAt`;
  a queued request says what it touches with `OutboxRequest.invalidates` (a payment and a review: their book, a fuel entry: its book, or `costs/all` when it books money into a book it does not name), and a target that names no book of the
  copy (`costs/none`, `costs/review/<id>`) drops no ledger. A dismissed suggestion (`finance/dismiss/<id>`, sync and a refused accept: `finance/inbox`) drops only the inbox source. The union `all.<year>` is not stamped as current in a pass
  in which one of its books could not be refreshed (`ReplicaRun.incomplete()`), so it is built again by the next pass. `COST_EXTRAS_SOURCE`: tags, rates, recent categories, the review list (paged), budgets, the budget status of the current month, recurring costs. `COST_FORECAST_SOURCE`: the forecast (one request; its topics are all it is worked out from, `FORECAST_TOPICS`, and it is another one every day). `FINANCE_SOURCE`: whether a finance app
  is connected and the suggestions. Stores: budgets, recurring (list, detail), cost books, report, balances, cost detail (read from the lists), inbox. **Online-only:** older years of the entries (kept only after the screen read them online), the budget
  status of another month, managing books, tags, budgets and recurring costs, moving entries, imports, completing a receipt, the receipts page and the tag screen (not converted), bank matching.
- **What the device holds in plain text.** Everything of these areas is kept as plain JSON in the app's private storage (not backed up, wiped on sign-out, never logged), like the outbox: documentation pages and the emergency page **including the
  secret blocks a member receives** (what the server sends the signed-in person is what is kept), and the finance suggestions with their payloads (titles, payees, amounts, owner-scoped: another person on the device never reads them).
- **Moving the budgets' month offline** (a month that was never read online is not on the device): the screen keeps the month it shows and says "no connection" (`actionError`); the next tap goes one month on, not two.
- **Staleness.** A person's own change is seen at the next pass; somebody else's change that leaves a book's counts and `updatedAt` as they were (an edit of an entry) is seen by the rolling quota (2 ledgers per pass, 1 or 2 passes a day:
  the edit of an old entry may take days); the screens show the "Stand" line.
- **Request counts** (`ReplicaAreasTest`, `bigWorld`: 60 assets, 3 vehicles, 40 parts, 100 tasks, 3 cost books of 600 entries in each of 2 years): the first full copy **576** requests (the cost part 46: books 1, 18 list pages, 8 summaries,
  8 balances and payment lists, 7 extras (the review list's page among them), the forecast, 2 for the inbox, 1 for the documents' connection), about 5 minutes at 120 a minute (less than 10, so only the emergency card sits right behind the tasks in the order); an unchanged pass 1;
  a new day 88 (19 cost requests: the books, the extras, the forecast, the review list and two ledgers of the rolling quota; no entry list otherwise); a part change 8; an own write to a device 11; one own cost entry 27 (books, extras, forecast, inbox,
  dashboard, the book's ledger: its summaries, lists, balances, payments, and the union; the costs token moved). Without a moved token the invalidation alone costs less: **after a payment** (`costs/<book>`) 15 (the state, that book's ledger 10, the
  union 4), **after a dismissal** 3 (the state and the two requests of the inbox, no ledger).
- **Queued (via `sendOrQueue`, target in brackets):** a **new contact** (`contacts/new`), a **new policy** (`insurance/new`), a **new page** (`docs/new`), a **payment** (`settlements/new`, `keyInBody`: the key is also the body's
  `idempotencyKey`; the date is the form's; a 403 `settlement_receiver_only` arrives as a refusal with its own text; the balances screen shows the waiting row and "1 Zahlung wartet auf den Versand; die Salden zeigen sie noch nicht"),
  **marking an entry reviewed** (`costs/review/<id>`; idempotent; the detail shows "wartet" instead of the card) and **dismissing a finance suggestion** (`finance/dismiss/<id>`; the suggestion leaves the inbox at once, a suggestion
  accepted elsewhere meanwhile answers 409 `suggestion_decided`: the item is refused with the text of the online path (`finance_conflict`), once, and the suggestion is in the inbox again; the refusal is listed under More > "Noch nicht gesendet"
  only, the inbox shows no row for it. A dismissed suggestion stays out of the list until the reload after its send has landed). **Accepting a suggestion stays online-only** (it books something and the person must see the result). **Notifications "mark read" and "mark all read" stay
  online-only:** the badge and the list come from the copy, an optimistic merge would need state of its own and the value is small. Against a server without `idempotency` none of this is queued.
  **Not converted:** edits and deletes, book / tag / budget / recurring management, moving entries, imports, completing a receipt, linking and pushing documents, restoring a revision, sharing.
- **iOS and Android** show the same: `OfflineNote`, `PendingGroupSection` / `pendingItems` above the lists (`showEmpty` hides the empty state while a row waits), `QueuedNotice` in the forms; iOS Swift is compiled only by CI.

### Search

Code: `feature/search/` (`SearchStore`, `SearchCopy`, `SearchMatch`, `RecentSearches`), Android `ui/search/`, iOS `Features/Search/`. Strings: `messages/{de,en}/search.json`.

- **The server searches; the copy does while it cannot be reached** (`SearchCopy.load` reads the whole lists of the replica through `OfflineReads.fromDevice`, no key of its own). When the connection is known to be away the
  copy answers at once and the server is asked all the same; a search that got no answer runs again by itself when the server is back. `offlineText` ("Offline. Stand: ..." and what the copy leaves out) stands above such hits;
  only a device without a copy shows "braucht eine Verbindung" (`needsConnection`).
- **Same rules as the server** (`internal/core/search_match.go`, "Search" in `.claude/rules/docs-attachments-search-backup.md`): start of a word, inside a word, then typos. `SearchMatch.kt` mirrors that file, with the same cases in
  `SearchMatchTest`; **change both together**. The kinds and fields are the server's index, so a phone number or an address is found in neither, and a text that mentions a secret ends at its first block (`withoutSecrets`).
- **What the copy leaves out:** documentation pages beyond title and excerpt, cost entries older than the previous year, archived things, the text of files.
- **Costs** show day, amount and the matching text (`detailOf`). The store asks for them (`costs = true`): a server sends these kinds to no app that does not, because the builds up to
  1.3.0 count a hit of a kind they do not know and show nothing for it. This build drops such hits, but a new kind still needs a parameter of its own for the older ones.
- **Recent searches** (`RecentSearches`): the last 8 on this device, in the plain settings storage, never sent to the server, gone when the session ends. A search is kept when it was used (`SearchStore.remember`: a hit opened, or the
  keyboard's search key), not while somebody types. They show while the field is empty.
- **To verify on a device:** iOS: a tap on a recent search fills the field and finds, "Löschen" empties the list, a hit opens on one tap and coming back shows the search as it was; the search key of the keyboard keeps the hits. Both: flight
  mode, a part of a word ("reifen"), a typo and a cost entry are found in the copy; without the copy (fresh sign-in in flight mode is not possible, so right after signing in) the screen says it needs a connection.

### Checked on an emulator (offline)

`.github/workflows/mobile-offline.yml` (pull requests that touch the apps or the server's API layer, or by hand) installs the debug build on an emulator and uses it through its screens, in four groups at the same time
(`scripts/offline/android.ts`; `device.ts` drives adb and uiautomator, `server.ts` starts the built server with the demo household and a proxy that drops requests, loses or holds back answers and plays a login page).
Every scenario ends with what the server holds. **screens**: after the copy, flight mode and a cold start, each list and a detail never opened show their data and the "Offline. Stand" line. **entries**: task actions, a quick entry,
a defect with two photos, a status, a comment, a stock change and a fill-up made in flight mode survive a kill and arrive once with the app open; an entry arrives with the app closed. **faults**: a lost answer, a kill while sending, a kill between a
defect and its photos, a login page, a bare 401 and a 502. **account**: a refused change, a camera photo over the end of the process, a revoked token, signing out with entries waiting.
The labels it taps come from the message files; a renamed key or a changed form has to be followed there. The artifact `offline-<group>` holds the picture, the elements and the log of a failure. iOS is not covered.

### To verify on a device (offline)

What the emulator check does not cover needs a phone (iOS all of it); check before a release that ships offline entries.

- Flight mode on, enter a quick entry, a full entry and a receipt: each says it is saved on the device; the costs list shows them as not sent yet.
  Kill the app, start it still offline: they are still there. Switch the connection on: they go (also with the app in the foreground, without a
  pull), and the server holds each exactly once.
- Kill the app while "wird gesendet" shows, start it again online: still exactly one entry on the server.
- A refused entry (its book was archived or deleted on the server meanwhile): it stays with the server's message, can be
  changed and sent again or discarded, and does not hold up the next one.
- A hotel or captive-portal network: items stay waiting, nothing is marked refused.
- Sign out in the settings with entries waiting and no connection: the question names the number, "Abbrechen" keeps the session and the
  entries, "Abmelden und verwerfen" signs out. With a connection the entries go first and there is no question.
- Let the token end (or revoke it on the server) while entries wait, then sign in again as the same person: the entries are back and are
  sent once; sign in as someone else (or on another server): the list shows none of the old items. Switch the language: the rows follow.
- Save an entry with the connection cut right after the request left (flight mode while "wird gesendet" shows), leave the form, kill the app:
  on the next start the entry is in the list under the same key and the server holds it once.
- A wrong proxy (a 401 or 502 without the server's JSON in front of the server): items stay waiting, the person is not signed out.
- Receipt form while saving: the camera, library and file buttons and "Entfernen" are disabled; the upload carries the picked file.
- Offline, open the costs list, balances and the entry form after they were open online once: they show the last data with the "Offline. Stand" line.
- Flight mode on, complete, skip and snooze a task (list, detail, dashboard, dialog): each says it is saved on the device, the row shows "Wartet auf den Versand" and no
  action; More shows "Noch nicht gesendet" with the count; switch the connection on with the app closed (Android: a few minutes at most; iOS: whenever iOS runs the task, force-quit
  stops it): the server holds each once, the badge goes. Against a server without `idempotency` nothing is queued and the actions fail offline as before.
- Fresh install or sign-in online, wait for Settings > "Offline-Kopie" to say it is current (the first pass takes minutes with many tasks), flight mode on,
  kill the app, start it: the dashboard, the tasks list, a task never opened before, its action dialog, appointments and notifications open with the "Offline. Stand" line.
  Complete a task offline: it is kept as above; switch the connection on: the list and dashboard follow without a pull. "Jetzt abgleichen" fetches everything again.
  A second person completes a task on the server: after the next pass (foreground, reconnect, or the six-hourly background run) the copy shows it.
- Offline, open the costs tab (it shows the error or the "Offline. Stand" line after it was open once), switch the connection back on, come back
  to the tab: fresh data, no hint, without a pull to refresh. Also with a screen further down the stack, and after the app was in the
  background while the connection changed. On a network that only reaches the server through a VPN: nothing reloads before the VPN is up.
- A refused task action (change the task on the server so the action is refused, then send): the row says "Konnte nicht gesendet werden" with the reason, not "waiting", the
  actions are back, the detail link opens the pending screen. Complete on Monday offline, send on Wednesday: the completion is dated Monday (older than 5 minutes) and
  settles the occurrence shown on Monday. A cost or task whose photos failed after the create: "photos missing" text, discard keeps the entry.
- Fresh sign-in, wait for the copy, flight mode on, kill the app, start it: the inventory (devices, plants, rooms, warranties), a device never opened with its notes, hints, service log, contacts and parts, the garage, a vehicle with
  readings, fuel entries, statistics and tire sets, and the parts list and a part open with the "Offline. Stand" line. Offline: add a fuel entry, an odometer reading (a lower one than the last is refused on sending, with the
  reading named), a tread measurement, a service entry, a note, a stock change, an order mark (a second one is not offered), a new part, device, plant and room: each says it is saved on the device, shows "Wartet auf den Versand" on its
  thing or as a row above its list, and goes once when the connection is back (also with the app closed). The server holds each once; a fill entered on Monday and sent on Wednesday is dated Monday.
- After a copy, flight mode, kill the app: contacts (list and a detail), the emergency page, insurance, documentation (list, a page with a picture seen before), the documents' first page, budgets,
  recurring costs, cost books, the report, balances and the inbox open with the "Offline. Stand" line; search finds devices, tasks, contacts and costs in the copy, says what it leaves out, and searches the server by itself when the connection is back; the phone address book is not touched. Offline: a new contact,
  a policy, a page, a payment, "reviewed" on an entry, dismiss a suggestion: each waits visibly and goes once when the connection is back (a payment shows on the balances only after it was sent).
- iOS only: the folder is excluded from the iCloud backup, `NWPathMonitor` reports a path after the connection returns, the sheet's notice
  closes the sheet. Swift for this feature is compiled only by CI.

### To verify on a device (fuel receipts)

Not testable without a phone (and, for Swift, a Mac). Check before a release that ships fuel receipts.

- Both: in the receipt form choose "Tankbeleg" with one car and with several; an electric car says "Ladebeleg" and "Voll geladen". The
  reading takes a comma, the number pad has one, and the day can be set to a past one. A household without a car, and a server without
  `fuelReceipts`, show the form without the choice.
- Both: the button in a car's fuel log opens the form with that car; after sending, "Rückgängig" works and "Zurück zum Tankbuch" leads
  back. No button for an archived car.
- Both: a reading lower than the last one with today's date names the neighbouring reading at the field; with an older date it goes through.
- Both: the queue row of a fuel receipt (car, reading, day, full or partial), also after the car was deleted; a free fill that was booked.
- Both, offline: a fuel receipt is kept, the list of unsent items names it with car, reading and day, and it arrives with the day it was
  entered on; a refused one says why and is discarded.
- Both: tap a `receipt` notification (one booked entry, a dismissed receipt) and a `budget` one, in the list and from the system.
- Android: take the photo with the camera, rotate, and end the process while the camera is open: the typed fields are still there.
- iOS only: the segmented choice, the car picker and the date row; the Swift is compiled only by CI.

## Android

Compose and Material 3. A screen is `@Composable fun XScreen(nav: NavController, ...)`; it gets its
store with `rememberStore { XStore(it) }` and its state with `store.collect()` (`ui/StoreGlue.kt`).
Build screens from `ui/components/` (scaffold with top bar, loading / error / empty states, rows,
form fields, confirm dialog) before writing new layout code. An empty section of a detail screen is a `SectionEmpty` line, its add button sits in the
title row (`AddSection`); the filters of a list open from `FilterAction` in the bar (see "Lists and detail pages" in `.claude/rules/ui.md`). Labels must hold up in German at 360 dp:
one line with ellipsis in rows and buttons, long choices in a dropdown instead of segmented buttons.
Chips and buttons side by side go in a `ChipRow` (it wraps), checkboxes are a `CheckboxRow` (the label toggles too), delete in a
menu is a `DeleteMenuItem`, platform date and time pickers sit in `WithAppLocale`, a dialog's store comes from `rememberDialogStore`.
`AppScaffold` applies `imePadding`, so a screen inside it must not.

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
