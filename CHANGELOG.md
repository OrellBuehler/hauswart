# Changelog

## Unreleased

No database migrations.

### Changed

- **One form for costs in the browser.** Entering a cost and editing it is the same page now; the short form beside the full one is gone. The
  book, who paid, the split, the category and the currency are dropdowns instead of rows of tabs. Who paid and how it is split are always
  on screen when there is more than one person, and percent, amounts and parts (2 : 1) are in the same list as "by ownership" and "equally", with what each
  person bears next to the name. The title is optional: without one the payee counts, else the category. The form for recurring costs looks the same.
- **Handing in a receipt without typing anything has a page of its own**, linked from the cost form, the receipts and the dashboard. Shortcuts on the
  home screen and bookmarks to the old page lead to the new ones.

## 1.5.2

No database migrations. The apps from 1.5.1 and before work with it as they are.

### Fixed

- **A finished task can no longer be completed again.** A one-off task, a warranty, a bill or a condition that is done showed "Erledigt" as
  before, and every tap made another entry in its history and took the linked spare parts out of stock once more. The buttons are gone once
  nothing is left to do, and the server takes no second completion: it answers with the first one (`alreadySettled`), or with a 409 when a note
  or a service log entry would be lost. Recurring tasks can be completed early as before. Entries that are there twice can be undone in the
  history within 7 days. The apps hide the buttons from their next version on.

## 1.5.1

No database migrations. The iPhone app 1.5.1 comes with it; it works with every server that 1.5.0 worked with.

### Added

- **The apps say when the server or the app is too old.** The settings of both apps show the version of the app and of the connected server
  next to each other, and a hint on top when the server needs an update for everything the app can do, or when there is a newer version of
  the app. The iPhone app has it from 1.5.1; the hint about the app also needs this version of the server. For programs:
  `latestApps` in `GET /health`.
- **Privacy policy, help and licences in the apps.** The settings link the privacy policy and the support page, which the sign-in shows as
  well, and list the libraries in the app with their licences.
- **A contact address.** The support page and the privacy policy name an email address.

### Changed

- **How long old versions of the API stay.** At least three months after the app that no longer needs them is in the stores, so that everybody
  has time to update.

### Fixed

- The iPhone app asks for the contacts in German when the phone is in German, and says that the camera also scans receipts.

## 1.5.0

**Back up `/data` before you upgrade**; three new database migrations run at start: the iPhones that receive push, the activity log, and the
fields and decisions of the cost forecast.

### Added

- **Changes: who added, changed or deleted what.** A new page lists every change in the household with the value before and after, made in
  the browser, the apps, by an assistant or by hauswart itself. Filter it by person, area, action, way and date; what was deleted together stays
  together. Every task, device, cost entry, contact and so on links to its own history. Tokens, passwords, secret blocks and the texts of
  comments are not kept, and changes to somebody's own connections and calendars are visible only to them. The log begins with the upgrade;
  it is not pruned and cannot be cleared. The next version of the apps has the page as well. For programs: `GET /activity`, the MCP tool
  `list_activity`, `activity` in `features`.
- **Push in the iPhone app, for whoever publishes the app themselves.** The server can send to the native iPhone app through Apple when
  it has the Apple key of the developer account the app is published from (`HAUSWART_APNS_KEY`, `HAUSWART_APNS_KEY_ID`,
  `HAUSWART_APNS_TEAM_ID`; the README has the steps). Each person switches it on in the app; Apple can read the text of these
  notifications. Every other server keeps push in the web app. `GET /household` lists `appPush` in `features`; needs the next version of
  the app.
- **Cost forecast.** What the next 12 months will cost, under Costs in the menu: recurring costs, insurance premiums, open bills from the
  finance app, payments that repeat in the booked entries (such as those to the community of owners), maintenance, and devices that reach the
  end of their life. What is agreed and what is estimated are shown and added up apart, by month and by area. A payment that appears in
  several places counts once; the page says what it left out and why, and you can decide otherwise. Everyday spending is not part of it.
  The next version of the apps has the same screen, also without a connection.
- **Expected cost of a task, expected life and price of a device.** Three optional fields for the forecast. Without them it goes by what the
  task cost before, how long such devices usually last and what the device cost when it was bought.
- **`get_cost_forecast` and `decide_cost_forecast`** for assistants over MCP. `GET /household` lists `costForecast` in `features`.
- **Scan a receipt in the iPhone app.** A new cost entry takes the shop, the date and the amount from a scan, a photo or a PDF, and keeps
  the receipt as its attachment, also without a connection. The iPhone reads the receipt itself, with Apple's text recognition and, where
  Apple Intelligence is on, its language model; the receipt goes to your server only. Comes with the next version of the iPhone app.
- **Reminder buttons in both apps; widgets, controls and the share sheet on the iPhone.** "Erledigt" and "Morgen" complete or
  postpone a task from its reminder, also without a connection. Widgets show today's tasks, the next appointment and the balance; controls
  open a quick cost, a receipt photo or a scan (iOS 18). PDFs and pictures from other apps go to the receipts, a device or a defect. Comes
  with the next version of the apps.
- **Documents open beside the list.** On a computer or a wide tablet the Documents page shows the list on the left and the selected
  document on the right, with all its pages, without opening another tab. The details and what the document is linked to are a third column
  or, in a smaller window, a panel. The arrow keys go through the list, and the address leads back to the same document. On a phone the
  page stays a list.

### Changed

- The filters of the Documents page sit behind one button, as on the other lists.

## 1.4.1

Fixes for 1.4.0, without a new database migration.

### Fixed

- **Photos keep their colours.** Since 1.4.0 pictures with a wide colour range (Display P3, as iPhones take them) were stored paler
  than they are. Pictures that were uploaded with 1.4.0 stay as they are: upload them again if it matters.
- **Animated WebP pictures can be uploaded again**; the first picture is kept, as before 1.4.0.
- **Pictures whose file ends early can be uploaded again**, with what is there, and JPEGs with a damaged part up to that part. Some
  cameras and interrupted transfers leave such files; 1.4.0 refused them.
- **An upload that stands still for 30 seconds is ended.** With 1.4.0 such connections stayed open for ever, also without signing in.
  Stopping the server while one is open is no longer reported as an error.
- **A crafted picture can no longer stop the server.** One that stated two different sizes made 1.4.0 run out of memory. It took
  somebody who may upload files.

## 1.4.0

**Back up `/data` before you upgrade**; four new database migrations run at start: the devices that receive push, with the new kind of
notification switched on in saved notification settings, the cost entries and recurring costs in the search index, the floor plans, and
the tables for two-step sign-in and passkeys. Older apps keep working: they show the text of the new notification, and saving the
notification settings in one leaves it as it is. Switching it on or off needs the web app or the next version of the apps.

### Added

- **Push notifications without Home Assistant.** The web app on your phone or computer receives notifications while it is closed. Switch
  it on for each device under Settings, Notifications; on an iPhone or iPad add hauswart to the Home Screen first. Reminders for tasks
  have the buttons "Erledigt" and "Morgen" in Chrome, Edge and Firefox. The text is encrypted for your device. The server needs outgoing
  HTTPS access to the browsers' push services, and nothing has to be configured.
- **A notification when somebody else reports a defect**, also for a note that becomes one. `GET /household` lists `defectNotifications` in
  `features`. `PUT /me/notification-settings` takes `knownStages`, the kinds a client can show; the others stay as saved.
- **The search finds parts of words and forgives typos.** "reifen" finds "Winterreifen aufziehen" and "haftpflicht" finds
  "Privathaftpflicht"; hits at the start of a word come first. When nothing fits, words with one wrong letter are found
  too (two in long words), never in numbers.
- **Cost entries, recurring costs and budgets are in the search**, each with its amount, in the web app, the assistants' `search`
  tool and the next version of the apps. `GET /search` returns them with `costs=true` or their `type`, so the search in older
  apps stays as it is.
- **The search in the mobile apps works without a connection** and says what the copy on the device leaves out. It also
  offers the last searches made on the device. Both come with the next version of the Android and iOS apps.
- **A floor plan with your devices on it.** Rooms, "Grundriss" shows the home from above: tap a room to see which devices stand in it, and
  place or move them with a tap. A room's page shows the room on the plan and a device's page leads to the spot where it
  stands. Rooms can be moved, turned and assigned; a home with several levels has a plan for each.
- **Scan the rooms with an iPhone Pro.** The next version of the iOS app measures the rooms with the LiDAR scanner (iPhone 12 Pro
  and later Pro models), one after the other, and lays them beside each other as they are in the home. It recognises the
  fridge, stove, oven, dishwasher, washing machine, toilet and more, suggests which of your devices they are, and creates the
  missing ones when you say so. It measures on the phone and stores walls, doors, windows and outlines, no pictures. Without a
  connection the scan waits on the phone. The next version of the Android app and every other iPhone show the plan and place devices.
- **`/floor-plans` in the API**, and `floorPlans` in the `features` of `GET /household`.
- **Two-step sign-in.** Under Einstellungen, Konto each person can have hauswart ask for a code from an authenticator app after
  the password, with ten recovery codes for the day the phone is gone. The next version of the apps has a field for the code;
  in older ones type the six digits right behind the password. Devices that are signed in stay signed in.
- **Passkeys in the web app.** Sign in with a fingerprint, a face or the device's PIN, without a user name, password or code. They need an
  https address with a name (not an IP address).
- An administrator's password reset also switches the person's two-step sign-in off and removes their passkeys.
  `HAUSWART_TWO_FACTOR_RESET=<username>` does the first for the only administrator.
- **Sign an iPhone in with a QR code.** "iPhone anmelden" under Einstellungen, Geräte shows a code that works once and for five
  minutes. Scanning it in the app replaces typing the server address, the user name and the password. It comes with the next
  version of the iOS app; new in the API are `POST /auth/sign-in-code` and `POST /auth/token/code`.
- **An app lock on iOS.** Switched on in the app's settings, it asks for Face ID, Touch ID or the passcode when the app is opened and
  after more than a minute in the background, and covers the content in the app switcher. It comes with the next version of the iOS app.
- **One button on the dashboard** adds a cost, a receipt, a defect, a task or an odometer reading. Its counts open the tasks they count,
  and the next version of the iPhone app has a check on every task row.

### Changed

- **The server is now one program written in Go.** The Docker image is 15 MB to download instead of 148 MB, and the running container
  takes about 20 MB of memory instead of 110 to 190 MB. Nothing changes for you: start the new image with the same `/data` and the same
  variables. Accounts, open sessions, tokens, guest links, calendar feeds and connections stay as they are, and the API, the apps, the
  assistants' tools and the web app work as before.
- **It also runs without Docker.** Every release has the program for Linux (amd64, arm64) and macOS (Apple silicon), with the web app
  inside; see "Run without Docker" in the README.
- The image holds nothing but the program, not even a shell. If you wrote your own health check with `wget`, make it `hauswart health`.
  `BODY_SIZE_LIMIT` is no longer read: every upload has its own limit.
- **Shorter pages, the same words everywhere.** An empty section is one row with its add button, fields without a value are left out, the
  filters sit behind one button with the number in use, and the web app and both apps have the same five tabs and one word per task state.
- **The full cost form takes over everything typed in the quick entry**, and the costs page shows its entries sooner: filters behind one
  button, rare actions in one menu.
- **Settings, Notifications** starts with your devices; Home Assistant's services come after the choice of what to receive.
- **A postponed task reminds you again on the day it was postponed to**, also when the same reminder had come before.
- A comment on a task no longer replaces the task's reminder on the phone (Home Assistant).

## 1.3.0

**Back up `/data` before you upgrade**; one new database migration runs at start (the barcode of a device, and its search
index written again).

### Added

- **Devices have a barcode** next to their serial number: in the form's "Weitere Angaben", on the device's page, in the API
  (`barcode` of an asset), the assistant tools and the seed file. `GET /household` lists `assetBarcode` in `features`.
- **The search finds a device by its barcode, and by its serial number however it is written**: "SN 12-34" is found by "SN1234"
  too, "SN1234" by "SN 12-34", and a barcode by its digits in groups as they are printed ("2 098765 432109"). The device list's own
  search and `GET /assets?q=` do the same.
- **The barcode in the mobile apps, and a scanner on iOS.** The next version of the Android and iOS apps has the field too. On
  the iPhone a scanner fills in the serial number and the barcode, and searches for a device: it reads barcodes, QR codes and
  printed numbers, and finds devices without a connection as well.
- **Your devices in the iPhone's own camera search** (Visual Intelligence; iOS 26 on an iPhone with Apple Intelligence): point it
  at a type plate, a barcode or a label printed by hauswart and the device shows up among the results. The picture is read on
  the phone and compared with the app's copy of your devices; hauswart sends it nowhere.

### Fixed

- **The search failed on several words when one of them contained "ae", "oe" or "ue"** ("Michael Muster", "blue box",
  "kueche filter").
- **`sanitize-html` is updated** to 2.19.0, which fixes several vulnerabilities. It cleans the HTML that Markdown is turned into.

## 1.2.0

**Back up `/data` before you upgrade**; one new database migration runs at start (the fuel values of the receipt queue, and
the two new kinds of notification switched on in saved notification settings). Older apps keep working, but show the new
notifications by their internal name, and saving the notification settings in one switches the two new kinds off; the next
version of the apps fixes both.

### Added

- **Fuel receipts in the receipt queue.** Upload the receipt of a fill or a charge with what it does not print: the odometer
  reading, whether the tank was filled up and the day. In the web app that is "Tankbeleg" next to "Beleg" in the quick
  entry's receipt mode, or the action in a car's fuel log. The reading is checked at upload like a fill's, and an assistant
  books the fill with these values and what it reads off the receipt. `POST /ai-tasks` takes `kind=fuel_receipt`, and
  `GET /household` lists `fuelReceipts` in `features`.
- **Fuel receipts in the mobile apps.** The next version of the Android and iOS apps offers the same in the receipt form and
  in a car's fuel log, also without a connection (the receipt is kept on the phone and sent later), and shows fuel receipts in
  the queue. Its receipt and budget notifications open the cost entry, the receipts or the budgets. In front of an older server
  the receipt form stays as it was.
- **The uploader is told when a receipt was processed**, booked or dismissed with its reason, unless they closed it
  themselves in the app.
- **Budgets announce themselves** to every member at 80 % and at 100 %, once per budget and month or year. Budgets that are
  already there when you upgrade are announced once.

## 1.1.1

No database migration of its own. Coming from 1.0.x, read the notes of 1.1.0 first: back up `/data`, its migration runs at
start.

The server, the web app and the mobile apps work as in 1.1.0.

### Fixed

- **Packages with known vulnerabilities are updated**: `domutils` (two of high severity; it comes with the clean-up of
  Markdown, which does not use the affected functions), `hono`, `postcss-selector-parser` and `semver`.
- **Tests:** a check of the stock changes that wait on the phone no longer fails now and then on a busy machine.

## 1.1.0

**Back up `/data` before you upgrade**; one new database migration runs at start (a table for the keys of repeated requests).
Update the server before the apps: an app in front of an older server works as before, with a connection only.

### Added

- **The mobile apps work without a connection.** They keep a copy of the household on the device and bring it up to date
  while the server can be reached, also in the background. Every list and detail screen opens from that copy, also one that was
  never opened before, with a line that says from when it is: tasks and the home screen, appointments, notifications, devices,
  plants, vehicles and the garage, spare parts, defects, contacts, documentation pages, insurance policies, the emergency page,
  costs of this and last year with balances, budgets and recurring costs, and the finance inbox. Files and pictures are kept
  once they were opened (up to 200 MB). Search, older cost years and the files of the document system need a connection.
- **New things and quick actions are kept and sent later, once.** Without a connection the apps keep them on the device and
  send them when the server is back, also while the app is closed: completing, skipping and snoozing a task, a new appointment,
  a fuel entry, an odometer reading, a tread measurement, a service log entry, a note on a device, a stock change, a new spare
  part, device, plant or room, a new defect with photos, its status and correspondence, a comment, a photo or file added to
  something, a new contact, insurance policy or documentation page, a payment, marking a cost entry reviewed and dismissing a
  finance suggestion. What waits is marked where it belongs and listed under "Noch nicht gesendet"; what the server refuses
  later stays there with the reason. Changing and deleting existing things still need a connection.
- **A new defect can take photos right in its form** in the mobile apps.
- **API: `Idempotency-Key` header.** Every POST a signed-in client makes may carry it; a repeat with the same key and the
  same request gets the first answer again (`Idempotency-Replayed: true`) instead of a second entry. Another request under the
  same key is a 409.
- **API: `GET /sync/state`** gives one token per area that changes when something in it changed, and `GET /household` lists
  what the server can do in `features`.

## 1.0.2

No database migration.

### Changed

- **Forms show what is needed first.** The larger forms of the web app and the mobile apps start with their few essential
  fields, in the same order on all three: tasks, appointments, defects, contacts, documentation pages, hints, devices, plants and
  vehicles with their details, fuel log, tire sets and service log, spare parts, insurance policies, cost entries, quick entry,
  recurring costs, payments, cost books, accepted finance suggestions, guest links, calendar targets and the notification
  settings. Everything else sits in one closed section "Weitere Angaben", which says how many of its fields are filled and, where
  it changes the meaning, which default applies (such as who paid and how it is split). An error inside opens it. No field was
  removed, but a new plant or vehicle no longer asks for its kind: the button it was started from already says it.
- **Currencies are picked from one list.** Every currency field is a picker. The list is defined once, and the apps get it
  from `GET /household` (`currencies`). An entry keeps a code that is not on the list, and the API still takes every ISO 4217
  code.
- **Closing one of these forms after typing asks first** ("Eingaben verwerfen?"): on the web (the dialog's buttons, Escape, the
  back gesture, a link and leaving the page), in iOS sheets and pushed forms, and on Android (back arrow, back gesture and dialogs).
- **Notifications are listed newest first**, read or not, so the list no longer reorders after a tap. Page cursors from
  before still work.

### Fixed

- **Mobile apps: the daily digest opens the task list.** Tapping it in the notifications led back to the home screen.
- **Mobile apps: a new appointment no longer starts with a red line.** What is still missing is grey, as on the web; only
  an end before the start is red.
- **iOS app.** Dates in forms follow the app's language. Form titles are no longer cut off: cancel and save are icons now.
  Pull to refresh keeps its spinner until the data is there. Switching the language keeps the tab and the open screens. Number
  pads have a "Fertig" button. A notification address that cannot be added stays in its field. Coloured text is readable on
  white. VoiceOver announces the chosen chip and names icon buttons. Small icon buttons have a 44 pt target. The undo bar
  stays for its full time. Tapping a cost book in the settings opens its costs, as on the web; editing is in its menu. The rhythm
  chips of a task are no longer cut off.
- **Android app.** A second new room, or a second edit of the same room, no longer closes at once. Forms keep their input when
  the phone is rotated or the theme or font size changes. A cost book card opens the costs of that book. Back from a screen
  opened through a notification returns to the list. Date and time pickers follow the app's language. The keyboard no longer
  covers fields or the save bar. Checkbox labels toggle their box. Rows of chips and buttons wrap at 360 dp. A failed refresh says
  so, and the costs year no longer jumps. Skip and snooze name what they do while saving. The spinner in a filled button is
  visible. A notification address that cannot be added stays in its field.
- **Web app.** A contact's phone and e-mail are shown once. Contact search and the emergency filter survive Back. Search finds
  "kueche" as "Küche". Task titles on room and device pages are no longer cut off. A task's state has one name, one colour and
  one date format everywhere. Links inside a sentence keep the line spacing. Plants and appliances no longer use garage words.
  The defects PDF hint names the filter in use. The notification badge is readable in dark mode. Notification texts use the
  date format of the app. A car's page shows its cost buttons once.

## 1.0.1

No database migration.

### Fixed

- **Emergency page: a number is shown once.** When the assistance number of a policy is also the number of
  the insurer, the page and the mobile apps show only the large call button.
- **iOS app: tapping a notification opens it.** The tap only marked it as read; the daily digest now leads to the
  home screen.
- **iOS app: "Sync now" for the phone contacts says how it ended**: how many contacts are on the phone, or why
  nothing was written.
- **iOS app: buttons and chips.** Filled buttons show their icon and centre their text, and the chips of the cost
  forms are as wide as their text instead of cutting it off.
- **Mobile apps: quick cost entry.** Choosing a category, or who the entry is for, takes the error message away.

## 1.0.0

**Back up `/data` before you upgrade**; one new database migration runs at start (people already assigned
to a task are carried over).

### Added

- **Notes and descriptions in Markdown.** The free texts of insurance policies, cost entries and
  recurring costs, devices, plants and vehicles, vehicle details, tire sets, fuel logs, contacts (also on
  the emergency page), rooms, spare parts, appointments, tasks, defects (description, resolution and the notes of their timeline),
  service log entries and device notes show bold, lists, links, code and quotes like comments do, on the
  detail pages and in the lists that show the text. The server renders and sanitises them (raw HTML is
  shown as text) and the API returns the result next to the source as `notesHtml`, `descriptionHtml`,
  `resolutionHtml` or `bodyHtml`; a note that cannot be rendered stays readable as plain text. The forms
  say under each of these fields that Markdown is supported, and the MCP tools say so in the fields they
  write.
- **Mobile apps: Markdown in free text.** The apps show comments and the notes and descriptions of
  tasks, defects, costs, recurring costs, insurance policies, devices, rooms, parts, contacts,
  appointments, tire sets, the fuel log and the service log as formatted text: bold, lists,
  links, code, quotes and tables. Raw HTML stays text and images are not loaded. A link to a page of the
  app opens it in the app, a file of the app opens in the system viewer.
- **Tasks several people share.** A task with fixed people ("Feste Personen") can have more than one
  person. They are jointly responsible: whoever completes the task completes it for everyone, and each
  of them is notified. Everywhere that asks whose task it is - lists and the dashboard filtered to
  "mine", the iCal feed scope `mine`, calendar sync, notifications and digests, reactions to hints,
  the MCP tools - the task belongs to each of its people. The form takes several people, lists and the
  detail page show them all, and so do the mobile apps and the MCP tools (`assignee` takes a list).
  Rotation is unchanged: one person's turn at a time.
- **API.** Tasks carry `assigneeUserIds`, their state `currentAssigneeUserIds` and dashboard entries
  `assigneeUserIds` and `assigneeNames`; requests may send `assigneeUserIds`. The single fields stay
  and name the first person, so clients that know one person per task keep working. A request that
  names only `assigneeUserId` on a task that several people share and that is already its first person
  leaves the others in place. Seed files take `assign: {mode: "fixed", users: [...]}`.

### Changed

- **"Feste Person" is now "Feste Personen" ("Fixed people")**, and the notification setting "Assignee"
  reads "Assignees".
- **Only the person who receives a payment records it.** "Als bezahlt erfassen" on the balances page is
  offered to the one who gets the money; for everybody else the suggested payment says "Anna bestätigt
  den Eingang". The same holds for changing and deleting a recorded payment, in the web app, the mobile
  apps, the REST API (`POST`, `PATCH` and `DELETE /settlements` answer 403 `forbidden`, `details.code`
  `settlement_receiver_only`) and the MCP tools. A payment to a person outside the household (in a book
  with its own people) can be recorded by any member, and an administrator can record, change and
  delete every payment. Suggested payments carry `canRecord` and recorded payments `canEdit` so a client
  needs no guess; an older server leaves them out and the apps then offer everything as before. Payments
  that are already recorded stay as they are. The spreadsheet import follows the same rule: a payment row
  a member may not record is left out, in the preview as well as when booking (`payments_skipped`), and an
  administrator can still import every payment.
- Dependencies are updated.

### Fixed

- **Dates far outside the calendar.** A date in a request (REST and MCP) has to lie between 1900-01-01
  and 2200-12-31. A date like year 0001 stored by an older version no longer breaks a whole list: the
  appointments, the warranties, the iCal feed and the calendar sync leave that one entry out and log its
  id, and an insurance policy with such an end date has no cancellation deadline.
- **Mobile apps: signing out always clears the device.** When a downloaded 3D model could not be deleted,
  the app could crash on signing out and the costs kept for offline use stayed on the phone.

## 0.8.0

Still early development. **Back up `/data` before you upgrade**; three new database migrations run at
start, and one of them rebuilds the tables of the cost shares and the payments.

### Added

- **Cost books with their own people.** A cost book can list who takes part in it, including people
  without an account, by name. Such a book has its own balance and stays out of the household's; the
  household's totals count only its members' parts of the book's entries. It cannot be the default book.
- **Other currencies.** An entry or a payment in another currency carries a rate or the converted
  amount, frozen when it is booked, and counts in balances, summaries and budgets by the converted
  amount. The rate is typed in and prefilled with the one used last (`GET /costs/exchange-rates`).
- **Several payers and parts.** An entry can name several payers with their amounts, and a split can be
  typed as parts (2 : 1).
- **Mobile apps: costs without a connection.** New cost entries and receipts are saved on the phone
  first and sent when the server answers, each only once. The costs, books and balances loaded last stay
  readable. Unsent entries survive a session that ends by itself; signing out warns before it discards
  them. Sending needs the app open.
- All of it is in the web app, the mobile apps, the REST API and the MCP tools.

- **Comments in Markdown.** Comments show bold, lists, links, code, quotes and tables instead of the
  raw text, on every page with comments and in the defect timeline. The text is rendered and sanitised
  on the server; the API returns it as `bodyHtml` next to `bodyMd`. Comments written before render on
  first read.
- **Mobile apps: fresh data after the connection is back.** Screens that were open while the server
  could not be reached load again by themselves once it answers, without a pull to refresh.
- **iOS: all contacts into the phone at once.** The phone contacts screen has "Choose all" next to the
  switch per contact.

### Fixed

- **Importing a Splid export.** An entry Splid has no date for (a dash in the date column) takes the day
  it was created, and says so in the preview, instead of being refused. The column can be chosen in the
  mapping like any other. A dash is no longer listed as an unknown category.

### Changed

- Recurring costs, the fuel log, the finance inbox and the spreadsheet import take no book with its own
  people and no conversion.
- A mobile app older than this release that edits the split of an entry in a book with its own people
  replaces it with household members only.
- The mobile apps carry the server's version number from now on.
- Dependencies are updated.

## 0.7.0

Still early development. **Back up `/data` before you upgrade**; no database migration runs at start.

### Added

- **MCP: change what could only be read.** The MCP server has 26 new tools, 106 in all:
  - Costs: change an entry (move it to another book, mark it reviewed), list and correct payments,
    create and change books, tags, budgets and recurring costs.
  - Insurance: create and change a policy.
  - Contacts and parts: create and change them, link them to an asset (a part also to a task), mark a
    part as ordered.
  - Rooms and defects: create or rename a room, edit a defect.
  - Vehicles: set the vehicle details, correct a fuel fill, change or retire a tire set, list the
    odometer readings and remove one that was typed in wrongly.
  - Tasks and devices: the completion history, preparations, the service log (list and correct), hints.
  - Notifications and pages: mark notifications read, read a page's revisions and restore one.

### Changed

- The MCP tool list takes less room in an assistant's context than before, although it is longer. Dates
  no longer carry a pattern, the trigger types are described in `preview_trigger` only, and string
  lengths and page sizes are checked by the API instead of the tool schema. A test keeps the list under
  102,000 characters.

## 0.6.0

Still early development. **Back up `/data` before you upgrade**; three new database migrations run at
start.

### Added

- **Garage.** The household's cars have a section of their own. `/garage` lists them; a car's page shows
  it under a part menu (overview, tires, engine and service, tank or battery, body and papers,
  accessories) with the latest bills. Vehicles no longer appear in the inventory; an old address of a
  vehicle forwards to its garage page.
- **Accessories.** A device (roof box, carrier, child seat) can be linked to a car. It keeps its own page
  with receipts, warranty and costs, and the garage lists it under the car. The MCP tools for assets take
  the vehicle as well.
- **3D view of a car.** A vehicle can hold one uploaded binary glTF file (`.glb`, at most 25 MiB,
  self-contained, without Draco, meshopt or Basis compression). The part chosen or hovered in the menu
  moves out of the car while the rest dims. A dialog uploads, replaces and deletes the model and assigns
  its nodes to the parts, with a first guess from their names.
- **Steps for a task.** A task can carry the steps that say how to do it, with pictures. They are written
  through the API, a seed file or the MCP tools; the web app has no editor for them yet.
- **Attach a file from an address.** `POST /attachments/from-url` fetches a file from a public address
  (public addresses only, standard ports, checked again on every redirect).
- **Reading attachments over MCP.** `GET /attachments/{id}/preview` returns an image scaled for reading or
  a PDF, whole or as a range of pages, and the MCP server has tools for it.

### Changed

- A device token of the mobile apps ends 90 days after it was last used, no longer 90 days after sign-in.
  `GET /auth/me` tells a token caller when its token ends.
- PDF previews are read in a separate process with a limit on memory and time.
- Dependencies are updated, among them `cross-spawn` and `hono` for published advisories.

## 0.5.0

Still early development. **Back up `/data` before you upgrade**; one new database migration runs at start.

### Added

- **Import costs from a spreadsheet.** The costs page has an import next to the CSV export. It reads
  `.xlsx`, `.xls` and `.csv` files, proposes which column is what, shows every row as it would be booked
  and books entries and payments together or not at all. Columns per person (a share, what was paid and
  the share, or the change of the balance) become the split of the entry, so exports of other
  expense-splitting apps and hauswart's own CSV can be taken over. A file that is imported twice books
  nothing twice. A file holds at most 5 MB and 5,000 rows.
- **Split a cost by amounts.** A custom split takes either a percentage or an exact amount per person
  ("of 1000.00, 333.33 and 666.67"), in the web app and in the mobile apps, where the quick entry offers
  it too. The amounts are stored as given, so the parts no longer depend on rounding a percentage.

### Changed

- A repeated booking with the same idempotency key is refused when it names another split than the first
  one, like a repeated booking with another amount or title.
- A request with a field the server does not know names that field in the error
  (`details.<part>.unknownKeys`), so an app can tell an older server apart.
- The spreadsheet reader (SheetJS 0.20.3) ships with the repository under `vendor/`. Uploaded files are
  read in a separate process with a limit on memory and time.

### Fixed

- A form upload with a very large number of parts could keep the server busy for many seconds. Parts are
  grouped in linear time now and a request holds at most 32 of them.
- The percentages shown for a split and the cent that is left over when dividing no longer depend on the
  language settings of the server.

## 0.4.0

Still early development. **Back up `/data` before you upgrade**; sixteen new database migrations run at
start and cannot be undone. hauswart now writes a safety copy of a database that holds data before it
migrates it.

### Added

- **Vehicles.** A device of the kind vehicle gets its own page: plate and details, odometer readings, tire
  sets (with the offer to mount a set after a tire change), a fuel log with consumption measured full to
  full and a price trend, and cost statistics. Tasks can count on the odometer and still fall due by time,
  whichever comes first (`counter_delta.orEvery`); completing such a task asks for the reading. Task
  templates set up the usual vehicle tasks.
- **Insurance policies** with a cancellation deadline and a reminder task; they appear on the emergency
  page and sheet and can carry comments, attachments and linked documents.
- **Device notes** with photos: a note can become a defect and is resolved through the service log. Tasks
  of a device with open notes say so in their notifications.
- **Appointments**, timed or all-day, on tasks, devices and contacts. An appointment can complete the
  task's occurrence it was made for. They show on the dashboard and in the iCal feeds.
- **Calendar sync.** hauswart can push tasks and appointments into calendars of a connected system; the
  first provider is Home Assistant. Settings show per calendar what was written and when it is tried next.
- **Cost books, splits and balances.** Costs live in books, an entry is split between the people who share
  it, and the balance page suggests payments and records settlements. Entries can be moved between books,
  and a vehicle's fuel fills are booked into its book.
- **Quick entry and a receipt queue.** A page for booking an expense in a few taps or handing in a receipt
  (photo or PDF) to be booked later, by a person or through the MCP tools. Entries booked that way are
  marked "to review" until someone confirms them.
- **Tags, budgets and recurring costs.** Tag entries and filter, summarise and export by tag; set a budget
  for a book or category per month or year (the dashboard points out budgets that are close to or over
  their amount); let hauswart book rent and other recurring costs on their dates.
- **Bank matching.** A transaction from the connected finance app can be tied to an entry made by hand
  instead of being booked twice, and a cost book can be chosen per Kept category.
- **Phones.** A bottom navigation, dialogs and sheets that close with the back gesture, app shortcuts for
  expenses and receipts, and many fixes for narrow screens.
- **Native apps for Android and iOS** in `mobile/` (Kotlin Multiplatform, Jetpack Compose and SwiftUI).
  They sign in with a device token (Settings, Devices) and are released separately, see
  `mobile/RELEASING.md`. On iOS the app can copy chosen contacts into the phone's contacts and keep them
  current.
- MCP tools for vehicles, the fuel log, tire sets, insurance policies, device notes, appointments, cost
  books, balances, settlements, the receipt queue and calendar targets. A vehicle can be named by its plate.
- Booking a cost, queueing a receipt and recording a payment accept an idempotency key, so a retry never
  books twice.

### Changed

- A new logo: the letter h with an open door. Installed apps pick up the new icon.
- hauswart now runs on SvelteKit 3 with the official Bun adapter. Nothing changes for the container; the
  service worker is still served at `/sw.js` and must not be cached by a proxy.
- Migrations run with foreign keys off and are checked before they are committed. A database that already
  has dangling references upgrades; only a migration that adds to them is refused.
- The user directory needs the `read` scope.

### Fixed

- A counter task keeps its hard time limit as due date when the counter estimate comes first.
- Forms that hold a password or a token are posted, and browsers no longer fill a saved login into token
  fields.
- Going back keeps list filters; closing a dialog leaves no dead history entry.
- The light status colours reach a contrast of 4.5:1.

## 0.3.1

### Changed

- Settings, the forms for devices, costs and defects, and documentation pages now use the full width of the
  content area instead of a narrow column.

## 0.3.0

### Added

- Install hauswart as an app. Browsers over HTTPS (or on localhost) offer to install it, and iOS can add it
  to the home screen: it opens in its own window with the hauswart icon, and the title bar follows the light
  or dark colour mode. A new version is announced by a message with a "Reload" button instead of
  reloading by itself, so nothing you are typing is lost; only the tab where you press it reloads. The
  app does not keep your data on the device: pages and the API always come from the server, and only the
  static files (scripts, styles, fonts, icons) are stored for faster starts. Without a connection an app page
  shows a short notice with a "Try again" button; sign-in, the guest links, downloads and the API are never
  answered from the device. The manifest is served at `/manifest.webmanifest`, the service worker at `/sw.js`
  (revalidated on every check, so a proxy or CDN in front of hauswart must not cache it) and the offline page
  at `/offline`; all three are public and hold no user data. The Docker smoke test checks them.

## 0.2.0

Still early development. **Back up `/data` before you upgrade**; the new database migrations run at
start and cannot be undone. If you used the MCP binaries, switch to the HTTP endpoint (see Changed).

### Added

- Rooms from Home Assistant areas: on the rooms page, "Import from Home Assistant" (only with a working
  connection) lists the areas with their floor and lets you choose which ones to take over, with select
  all and none. A room is created for each (the name is the area's, editable later), or an unlinked room
  of the same name takes the area instead of a duplicate; areas that already have a room are shown as
  imported and are never changed, so repeating the import does nothing, and renaming an area in Home
  Assistant never renames your room. Editing a room now offers the areas of Home Assistant as a list
  (with "Not linked" to unlink one) instead of a field for the area id. In the API:
  `GET /api/v1/integrations/{kind}/areas` (name, floor, and the room that already stores the area) and
  `POST /api/v1/rooms/import-areas` (the chosen area ids, one transaction, per area `created`, `linked`,
  `unchanged` or `not_found`). Device suggestions now also match rooms by the area's id.
- Self-service password change: everybody can set a new password under Settings > Account, or with
  `POST /api/v1/me/password` (browser session only; the current password is required). The new password
  follows the rules of the first-run setup and must differ from the current one. A wrong current password
  counts against the same failed-attempt limit as signing in. Your other browsers and devices are signed
  out, the one you changed it in stays. API tokens stay valid, unlike after an administrator's reset: they
  are credentials you made on purpose, revoke them under Settings > API tokens if the password changed
  because of a leak. The change is recorded as the security event `password_changed`.
- Settings, Integrations: a Kept card to connect, test (missing token permissions are listed), choose
  the categories and what happens with them, switch bill tasks on (visible to the whole household), and
  sync now.
- Costs in the web interface (replacing the placeholder page): a year view with the expense total, equity,
  the settlement of who owes whom and a report by month, category, device and tax treatment, a list with
  search and filters, a CSV download, adding, editing and deleting entries (amount in minor units, refunds,
  split by ownership, equally, custom percentages or not at all, expense flag, tax treatment, links to a
  device, room, defect and service log entry), a detail page with the frozen shares, receipts and
  comments, and the finance inbox: accept a suggestion as it is or adjust it first, dismiss it, and sync
  now.
- Paperless-ngx in the web interface. Under Settings, Integrations, every person connects their own
  account (address and API token, a test, the status, disconnect) and chooses from the lists of their
  own Paperless: tags for household documents, receipts, manuals and for documents sent from hauswart,
  the two warranty date fields, the correspondent, storage path and groups for sent documents, and
  whether a note with the hauswart link is left in a linked document. Members who point the connection
  at a host the household has not allowed see which host and what to do about it.
- Archived documents on devices, rooms, documentation pages, tasks, defects, spare parts, contacts,
  service log entries and costs: link a document of the document system after searching it (title and text, with
  the type of document and an optional label), open its preview, download it or its original, or remove
  the link. A document that the caller's own account cannot see shows as "not shared with you", without a
  title. The section stays out of the way for people without a connection.
- Send a file to the document system: the attachment menu has "Send to document system" (not for care
  hints), which uploads the file with the configured tags, links it to the entry and shows the progress,
  also while leaving the page.
- Suggestions from the document system: inventory ("From receipts", receipts with a warranty date but no
  device yet, which are linked on creation) and contacts ("From documents", correspondents without a
  contact).

- A "Finance inbox" card on the dashboard while suggestions from your finance app wait for a decision
  (`pendingFinanceSuggestions` in `GET /api/v1/dashboard`, your own only).
- Bill tasks from the finance app: the task page links to the bill for the person whose finance app it is,
  the edit form says that title, description and due date are taken from the bill, and the delete dialog
  points to archiving (a deleted task of a still open bill is created again at the next sync).
- The Kept connection test says when the server does not know its own address (`ORIGIN`), because
  booked costs cannot be linked back in Kept then.
- MCP: four finance inbox tools, `list_finance_suggestions`, `accept_finance_suggestion` (with the same
  overrides as the web interface), `dismiss_finance_suggestion` and `sync_finance` (the last three need
  `costs:write`).
- A Documents page (sidebar, once you are connected to a document system): your synced documents, or a
  live search in the title and text of the whole document system, filtered by tag, correspondent and whether
  a document is linked yet. A document opens in a sheet with its details, preview, download, a link to it in
  the document system and every place it is used (devices, rooms, tasks, ...), where a link can be removed.
  The page also says when the connection to the document system is disturbed.
- Devices say when their warranty dates come from a linked receipt or warranty document, and the edit form
  explains that a date you enter yourself is kept.
- MCP tools for archived documents: `search_documents` (live search or the synced documents, filtered by tag
  and correspondent name, linked or not), `get_document`, `list_document_links` (the documents of a device,
  room, page, task, defect, part, contact or cost entry, or where one document is used), `link_document` and
  `unlink_document`. They work through the token owner's own document account; the `search` tool reports the
  `documentId` of linked-document hits. The documents of a list now carry the app address of each place they
  are used (`ownerUrl` in `linkedTo`). 48 tools when the token holds every scope.

### Changed

- The MCP server is part of hauswart now and is served over HTTP at `/api/v1/mcp` (Streamable HTTP,
  stateless, JSON responses): add it with `claude mcp add --transport http hauswart
https://hauswart.example.org/api/v1/mcp --header "Authorization: Bearer hw_..."`; nothing to install.
  It takes bearer tokens only (an unknown token is 401, the session cookie is refused), offers the
  tools the token's scopes allow, runs them through the REST API with that token, and refuses requests
  that carry a foreign `Origin` header (browsers). Claude Desktop connects through the `mcp-remote`
  bridge; the OAuth-only connectors of claude.ai are not supported yet.
- The compiled MCP binaries are gone: releases no longer carry `hauswart-mcp-<os>-<arch>` files and
  `bun run mcp:build` was removed. `bun run mcp` (stdio, from a checkout) remains for development.
- The sidebar entry for documents appears and disappears when a connection is saved or removed, without
  reloading the page.
- The error messages of a failing connection name the system they belong to (Paperless-ngx or Home
  Assistant).
- Dialogs no longer grow wider than a narrow screen when a list in them has long lines.

### Fixed

- The address of a bill in somebody's finance app was part of the bill task that the whole household sees;
  only the person whose finance app it is gets it now.
- A bill task that somebody had already ticked off got a second completion when the bill showed as paid, and
  a bill that opened again took such a completion back. The finance app's own completion is now only added
  and removed when nobody settled the bill's task by hand.
- A settled bill task said "Amount: 0.00"; it keeps the invoiced total.

- A file the document system could not process (for example a password-protected PDF) is now explained when
  sending it fails, instead of the general "connection failed" sentence.
- Guest pages are served with `Referrer-Policy: same-origin` instead of `no-referrer`, so browsers send
  the real `Origin` with the PIN form (the token in the address still never reaches another site).

- Uploads through the API with a bearer token no longer need an `Origin` header. SvelteKit's built-in form
  check rejected them (403) before the API could tell a token from a browser session; it is switched off
  and the server now refuses cross-site writes itself: for cookie-authenticated API requests as before,
  and for everything outside `/api/v1` (the guest PIN form and any other form) in the request hook,
  whatever the content type.
- The PIN form on guest pages was refused with 403 in browsers: guest pages send no referrer, so browsers
  post the form with `Origin: null`. It is accepted now when the browser reports the request as
  same-origin (`Sec-Fetch-Site`); posts from other sites are still refused.

## 0.1.0

First early release. hauswart is in early development: the core works and is well tested, but this
is not a stable release. Expect breaking changes (API, data model, configuration) between versions,
and read this file before every update. **Back up `/data` before you upgrade**; database migrations
run automatically at start and cannot be undone.

### Added

- Tasks and the due-date engine: recurring maintenance tasks with completion tracking and an audit of
  who did what. Triggers: fixed intervals (from completion or from a schedule, optionally by season),
  calendar rules (weekly, monthly, yearly, "last Friday of the month"), a minimum number of times per
  week, month, quarter or year, counters (for example operating hours since the last service), state
  conditions with a duration, collection dates from Home Assistant calendars, one-off dates, and
  system triggers for warranty ends and bills. Preparations (such as "order the filter" three weeks
  ahead, skipped while the part is in stock), rotation between people (alternating, or fair by effort),
  estimated dates from sensor readings, snooze, skip and undo within seven days.
- Dashboard and notifications: overdue, today, this week and later, with in-app notifications per stage
  (preparation, due soon, due, overdue, a daily digest), per-person preferences and quiet hours.
- Rooms, inventory, plants and QR codes: devices, plants and fixtures with photos, rooms, archive and
  restore, QR codes that open a device's page on a phone (print one, or an A4 sheet per room or for the whole
  inventory), where tasks can be completed on the spot.
- Care hints per device (tips, rules, warnings), pinned or ordered, with an optional reaction to a
  reading from Home Assistant.
- Contacts (with a role per device), spare parts with stock, orders and an "order now" list that
  accounts for lead time, and a service log per device. Completing a task books the used parts out of
  stock.
- Defects ("Mängel") with a status workflow, a deadline counted from the handover date with a reminder
  task, a timeline of status changes, correspondence and comments, and a PDF export.
- Warranty overview with valid, expiring (within 90 days) and expired states.
- Comments on tasks, devices, defects, rooms, parts, contacts, service log entries, hints, pages and
  costs, with notifications for the other members.
- Documentation wiki: Markdown pages with callouts, a table of contents, revisions (the last 50),
  backlinks (`[[page]]`) and "secret" blocks that guests, the search index and guest links never see.
  Attachments (JPEG, PNG, WebP and PDF; images are re-encoded without metadata and get a thumbnail)
  on pages, devices, rooms, tasks, defects, service log entries, parts, hints, contacts and costs.
  Full-text search over pages, devices, rooms, tasks, defects, contacts, parts and hints (Ctrl+K).
- iCal feeds: a secret subscription address per feed with due tasks, preparations, defect deadlines and
  warranty ends, estimated dates on request, and optional alarms.
- Emergency sheet and guest links: the "Notfall- & Vertretungsblatt" as a PDF, and guest links for
  visitors or a stand-in with a PIN, an expiry (at most 90 days), a start date and a choice of
  sections. Guest pages need no sign-in and no JavaScript.
- Home Assistant adapter (household-wide, administrators only): reads counters and states, collection
  dates from calendars and registry devices, completes tasks automatically when a counter resets or a
  state changes, reacts to state changes with a hint notification, and sends push notifications through
  `notify` services with a "Done" button that marks the task as done (a one-time token per
  notification; the Home Assistant package to receive the tap is shown in the settings).
- Paperless-ngx document provider, connected per person with their own account: link documents to
  devices, tasks, defects and other entities, previews and downloads, warranty dates read from custom
  fields, suggestions for receipts and correspondents, pushing an attachment to Paperless, and a note
  written back. Through the REST API only so far, see "Known limitations".
- Costs: expenses and refunds with categories, a split between the people by ownership share, equal or
  custom (shares are frozen per entry), a year summary, the settlement of who owes whom, a tax class for
  maintenance versus value-adding work, receipts and a CSV export. Through the REST API and MCP only so
  far.
- Kept finance provider, connected per person: transactions and paid invoices become cost suggestions in
  a private inbox, open bills become tasks, and booked costs link back to Kept. Through the REST API only
  so far.
- REST API under `/api/v1`, the same one the web interface uses, with scoped bearer tokens (`read`,
  `write`, `docs:write`, `costs:write`, `ha:action`, `admin`) and an OpenAPI 3.1 description at
  `/api/v1/openapi.json` (also `docs/openapi.json`).
- MCP server for Claude and other MCP clients (`mcp/`, 39 tools when the token holds every scope) that
  only offers the tools a token's scopes allow. Compiled binaries for Linux, macOS and Windows are
  attached to the release.
- Security: argon2id passwords, sessions and API tokens stored hashed, stored credentials encrypted with
  `HAUSWART_SECRET_KEY`, a content security policy with nonces and the usual security headers, `Origin`
  checks on cookie-authenticated requests, rate limits for sign-in, tokens and public endpoints, and a
  host policy for what the server may connect to (an allow-list of hosts for members' integrations; link-local
  and cloud metadata addresses are always refused).
- Interface in German and English (per person), light and dark mode, usable from 360 px wide.
- Backups: a daily consistent copy of the database (the newest 14 are kept) and a mirror of the uploaded
  files, written to `HAUSWART_BACKUP_DIR`.
- Docker image `ghcr.io/orellbuehler/hauswart` (Bun on Alpine, linux/amd64, runs as user 1001, data in
  `/data`, health check on `/api/health`), tagged with the version, `major.minor` and `latest`.

### Known limitations

- No two-factor sign-in or passkeys yet, no recovery codes and no self-service password change: an
  administrator resets passwords. There is no e-mail at all, so no password reset by mail.
- Push notifications go through Home Assistant only. Without it, notifications exist in the app, not
  outside it.
- Costs have no web interface yet (the page is a placeholder). Use the REST API, the MCP server or the
  CSV export. Paperless-ngx and Kept are connected and used through the REST API only: their settings
  cards in the web interface show a status, not a form.
- No native mobile app and no installable web app (PWA). The API is ready for one; the web interface
  works on a phone.
- One household per installation, and one instance only: the database is SQLite, and rate limits and a
  few caches are kept in memory. Running several instances against the same data is not supported.
- Uploads accept JPEG, PNG, WebP and PDF up to 25 MiB. HEIC (the iPhone default) is rejected, export a
  JPEG instead; so are SVG, GIF and HTML.
- Uploads through the API with a bearer token must send an `Origin` header equal to the server's own
  address (SvelteKit's form check); without it the server answers 403. Browsers always send it.
- Guest pages are light mode only and have no interactivity beyond the PIN form.
- The host check for integrations repeats before every request but does not pin the connection to the
  checked address, so a DNS rebinding attack between check and request is not closed. Run hauswart
  where members cannot reach internal services you care about, or leave the allow-list empty.
- The image is built for linux/amd64 only (no arm64 yet).
- Whole-database export and import do not exist apart from the backups, the costs CSV and the PDFs.
  There is no way to go back to an older version except restoring a backup.
- The MCP server cannot upload or download files and deletes nothing.
