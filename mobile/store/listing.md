# App Store listing

The texts of the listing in App Store Connect, English (`en-US`) and German (`de-DE`, Swiss spelling), and the notes for the review. Change
them here first, then in App Store Connect. Limits: name and subtitle 30 characters, promotional text 170, keywords 100, description and
review notes 4000. The support, marketing and privacy pages are the same for both languages (`docs/support.html`, `docs/index.html`,
`docs/privacy.html`). The images are the artifact `store-assets`, see `RELEASING.md`.

Say only what the app in the store does. Push is left out: it needs a server with the key of the developer account the app is published from.

## English

Name: Hauswart

Subtitle: Self-hosted home management

Keywords:

```
home,household,maintenance,apartment,self-hosted,tasks,warranty,defects,devices,costs,reminders
```

Promotional text:

```
Who changed the filter last? hauswart remembers: maintenance with a record, devices, defects and documentation for your household, on your own server.
```

Description:

```
hauswart is the companion app for a self-hosted hauswart server: apartment management for your own household.

THE APP NEEDS A SERVER
You or someone in your household runs hauswart at home or on a rented server (one Docker container). Without one there is nothing to sign in to. The app talks only to that server. The developer receives no data, and there are no ads and no tracking.

WHAT YOU GET
• Recurring maintenance tasks with their history: filters, descaling, plants, payments. By interval, calendar rule, season or counter.
• Devices with warranty, manuals, receipts and everything that was done to them.
• Defects with status, deadlines, comments and photos.
• Spare parts with stock levels.
• Vehicles with odometer, fuel log, tire sets and service.
• Costs shared within the household: cost books, splits, balances, budgets and a forecast of the next 12 months.
• Appointments, insurance policies and contacts, optionally kept in your phone's contacts too.
• Documentation pages, so someone else can take over.
• A floor plan of your home with your devices in it. An iPhone Pro measures the rooms with its LiDAR scanner.

ON YOUR IPHONE
• Works without a connection: read what your household keeps, and what you enter is sent later.
• Reminders, planned on the phone.
• Widgets for what is due, the next appointment and your balance.
• Photograph a receipt, and the phone itself reads the shop, the date and the amount.
• Scan barcodes and serial numbers of your devices.
• Share a PDF or a photo from another app to hauswart.
• App lock with Face ID, Touch ID or your passcode.

Home Assistant, Paperless-ngx and the finance app Kept can be connected on the server, but are never required.

hauswart is free for private use, and its source code is public: github.com/OrellBuehler/hauswart
```

## Deutsch

Name: Hauswart: Wartung & Kosten

"Hauswart" alone is taken by another developer in German.

Untertitel: Haushalt, selbst gehostet

Keywords:

```
haushalt,wohnung,wartung,unterhalt,aufgaben,geräte,garantie,mängel,kosten,erinnerung,selfhosted
```

Werbetext:

```
Wer hat den Filter zuletzt gewechselt? hauswart weiss es: Wartung mit Verlauf, Geräte, Mängel und Dokumentation für deinen Haushalt, auf deinem eigenen Server.
```

Beschreibung:

```
hauswart ist die App zu einem selbst gehosteten hauswart-Server: Wohnungsverwaltung für den eigenen Haushalt.

DIE APP BRAUCHT EINEN SERVER
Du oder jemand in deinem Haushalt betreibt hauswart zu Hause oder auf einem gemieteten Server (ein Docker-Container). Ohne Server gibt es nichts, woran du dich anmelden könntest. Die App spricht nur mit diesem Server. Der Entwickler erhält keine Daten, es gibt keine Werbung und kein Tracking.

WAS DU BEKOMMST
• Wiederkehrende Aufgaben mit Verlauf: Filter, Entkalken, Pflanzen, Zahlungen. Nach Intervall, Kalenderregel, Jahreszeit oder Zähler.
• Geräte mit Garantie, Anleitungen, Belegen und allem, was daran gemacht wurde.
• Mängel mit Status, Fristen, Kommentaren und Fotos.
• Ersatzteile mit Bestand.
• Fahrzeuge mit Kilometerstand, Tankbuch, Reifensätzen und Service.
• Gemeinsame Kosten: Kostenbücher, Aufteilung, Salden, Budgets und eine Prognose für die nächsten 12 Monate.
• Termine, Versicherungen und Kontakte, auf Wunsch auch in den Kontakten deines Telefons.
• Dokumentationsseiten, damit jemand anderes übernehmen kann.
• Ein Grundriss deiner Wohnung mit deinen Geräten darin. Ein iPhone Pro misst die Räume mit dem LiDAR-Scanner aus.

AUF DEINEM IPHONE
• Funktioniert ohne Verbindung: Du liest, was dein Haushalt festhält, und was du einträgst, wird später gesendet.
• Erinnerungen, die auf dem Telefon geplant werden.
• Widgets für Fälliges, den nächsten Termin und deinen Saldo.
• Beleg fotografieren, und das Telefon liest Geschäft, Datum und Betrag selbst.
• Strichcodes und Seriennummern deiner Geräte scannen.
• Ein PDF oder ein Foto aus einer anderen App an hauswart teilen.
• App-Sperre mit Face ID, Touch ID oder Code.

Home Assistant, Paperless-ngx und die Finanz-App Kept lassen sich auf dem Server verbinden, sind aber nie nötig.

hauswart ist für den privaten Gebrauch kostenlos, und der Quellcode ist öffentlich: github.com/OrellBuehler/hauswart
```

## Notes for the review

For App Store Connect and TestFlight. The address of the demo server is not in this repository: put it in for `<server>`. User name and
password are fields of their own (Sign-In Information).

```
hauswart is the app for hauswart, a household management server that people run themselves (source code: github.com/OrellBuehler/hauswart). There is no hauswart cloud service and no sign-up: the app signs in to the server whose address the person enters.

FOR REVIEW we run a server with an invented household (synthetic data, two people, Anna and Ben):
1. Open the app. "Server address": <server>, then "Continue".
2. User name and password: as in the Sign-In Information, then "Sign in".
The login is Anna, an ADMINISTRATOR, so every part of the app is open to it. It also works in a browser at https://<server>.

NOTHING IS HIDDEN OR SWITCHED OFF FOR REVIEW. No in-app purchases, ads, feature flags or remote configuration.

WHAT TO TRY
- Dashboard: what is due, defects, warranties, costs. Search and notifications at the top right.
- Tasks: open one, mark it done, see its history; create one with a schedule.
- Costs: entries, balances, settle up. Menu (top right): forecast, report, budgets, recurring costs, finance inbox, receipts, books, tags.
- More: appointments, inventory, garage, rooms and floor plan, documentation, defects, spare parts, contacts, insurance, changes.
- Widgets (Home and Lock Screen), and sharing a PDF or photo from another app to hauswart.

WHAT DEPENDS ON THE DEVICE OR ON THE PERSON'S OWN SERVERS
- Push (Settings > Notifications): a server needs an Apple push key to send. The review server has none, and the app says so there. Reminders on this device (Settings) are local and work without it.
- Scanning rooms for the floor plan: needs an iPhone Pro with LiDAR; other models say so. The demo household has a finished plan.
- Finance inbox: transactions from Kept, a self-hosted finance app; the review login is connected to a demo of it.
- Documents (More): appears after connecting one's own Paperless-ngx server. There is none for the review.
- Home Assistant: needs the household's own; Settings > Integrations shows "Not connected".
- 3D view of a car: shown when a model was uploaded in the web app. The demo car has none.

BY DESIGN IN THE WEB APP
People and roles, passwords, API tokens and guest links are managed in the web app; Settings > "Only in the browser" opens it. Accounts are created by the household's administrator on their own server, never in the app, so the app has no sign-up and no account deletion. "Sign out" ends the session and removes the data from the device.

PERMISSIONS (asked only when used)
- Camera, photos: pictures and receipts, barcodes, the QR code that signs in, scanning rooms.
- Contacts: only after switching on a contact in Settings > Phone contacts, to copy it to the phone.
- Notifications: only after turning on reminders or push.
- Face ID: only for the app lock (Settings).
- Local network, and HTTP: many people run the server at home without a certificate, at an address like http://192.168.1.10.
- Background: fetch plans the local reminders; processing sends what was entered without a connection.

English and German; follows the device, or Settings > Language.
```
