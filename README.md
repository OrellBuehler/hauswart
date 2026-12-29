<div align="center">

<img src="static/icons/icon-512.png" alt="hauswart app icon" width="112" height="112">

# hauswart

### Keep the apartment running, even when you are not home.

Self-hosted apartment management for **one household**: recurring maintenance with proof of who did
what, devices and warranties, defects, spare parts, costs, documentation, and a REST API and MCP
server on top. One container, one SQLite file, no cloud.

**[Website](https://orellbuehler.github.io/hauswart/) · [Run it with Docker](#run-with-docker) · [Changelog](CHANGELOG.md) · [REST API](docs/openapi.json) · [MCP server](mcp/README.md)**

[![Release](https://img.shields.io/github/v/release/OrellBuehler/hauswart?style=flat-square&color=0f9d8a)](https://github.com/OrellBuehler/hauswart/releases)
[![Quality](https://img.shields.io/github/actions/workflow/status/OrellBuehler/hauswart/quality.yml?branch=main&style=flat-square&label=quality)](https://github.com/OrellBuehler/hauswart/actions/workflows/quality.yml)
[![Security](https://img.shields.io/github/actions/workflow/status/OrellBuehler/hauswart/security.yml?branch=main&style=flat-square&label=security)](https://github.com/OrellBuehler/hauswart/actions/workflows/security.yml)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial-lightgrey?style=flat-square)](LICENSE)
[![Docker](https://img.shields.io/badge/docker-ghcr.io-2496ed?style=flat-square&logo=docker&logoColor=white)](https://github.com/OrellBuehler/hauswart/pkgs/container/hauswart)
[![Apps](<https://img.shields.io/badge/apps-Android%20%C2%B7%20iOS%20(testing)-3ddc84?style=flat-square>)](#mobile-apps)

<a href="https://orellbuehler.github.io/hauswart/">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/shots/dashboard-dark.webp">
    <img src="docs/assets/shots/dashboard-light.webp" alt="The hauswart dashboard with overdue and upcoming tasks" width="820">
  </picture>
</a>

<sub>Screenshots show the German interface with synthetic demo data.</sub>

</div>

---

## Status

**Early development (1.5.0).** The core works (tasks, devices, defects, documentation, spare parts,
costs, insurance, appointments, iCal feeds, guest links, Home Assistant, Paperless-ngx, Kept, REST API,
MCP server, mobile apps), but this is not a stable release: expect breaking changes between versions,
keep backups of `/data`, and read the [changelog](CHANGELOG.md) before every update. The interface is
in German (default) and English.

## Try it

|                       |                                                                                                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 🐳 **Docker**         | One `docker run` below, then open <http://localhost:3000>. The first start asks you to create the administrator account.                                                        |
| 🏠 **Demo household** | On an empty server, `bun scripts/demo.ts --url http://localhost:3000 --locale en` creates an invented household (two people, apartment, costs, defects) and prints its sign-in. |
| 🌐 **Website**        | [orellbuehler.github.io/hauswart](https://orellbuehler.github.io/hauswart/) shows the screens with demo data, in German and English.                                            |
| 📱 **Phone**          | Install the web app from your browser (PWA), or see [Mobile apps](#mobile-apps) for the native Android and iOS apps.                                                            |

## What makes it different

**One household, not a SaaS.** Everything lives on your server in a single container with a SQLite
file. All domain data is shared by the household's members, so everybody sees the same tasks and knows
who did what; only sessions, API tokens, integration connections and preferences belong to one person.

**Maintenance with proof.** A task has a rhythm that fits the apartment (fixed intervals, calendar
rules, seasons, counters such as operating hours, sensor states) and a completion is a record with
date, person and note. Preparations order the spare filter ahead of time, and cleaning duties rotate
fairly by effort.

**REST first, with OpenAPI.** All logic sits behind a versioned JSON API under `/api/v1`, described
in [`docs/openapi.json`](docs/openapi.json). The web app, the native apps, Home Assistant and the MCP
server are all clients of that same API, with scoped tokens.

**Your assistant can run it.** hauswart serves an MCP server at `/api/v1/mcp` (over 100 tools): ask
Claude or any MCP client what is due, have it book a receipt, log a fuel fill or write the steps of a
task from a device's manual.

**Handover-ready.** A documentation wiki, an emergency and stand-in sheet as PDF, and guest links with
PIN and expiry (no sign-in, no JavaScript) let somebody else take over for a week.

**Integrations are optional adapters.** Home Assistant, Paperless-ngx and Kept add readings, documents
and bank transactions. Nothing in the core depends on them.

**Native apps.** Android (Jetpack Compose) and iOS (SwiftUI) on a shared Kotlin core, with costs that
can be entered without a connection.

## Features

|                         |                                                                                                                                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tasks**               | Fixed intervals, calendar rules, minimum frequency, counters, state conditions, one-off dates, warranty and bill triggers; preparations, rotation between people, snooze, skip and undo within seven days                                     |
| **Dashboard**           | Overdue, today, this week, later; in-app notifications per stage, a daily digest, push to phone and computer, quiet hours                                                                                                                     |
| **Inventory**           | Devices, plants and fixtures with photos, rooms, a floor plan scanned with an iPhone Pro, QR codes that open a device on a phone (print one or a sheet per room), care hints, a service log, a warranty overview                              |
| **Garage and vehicles** | A section for the household's cars: odometer, fuel log and statistics, tire sets, accessories as linked devices, task templates, an uploaded 3D model                                                                                         |
| **Defects**             | Status workflow, a deadline counted from the handover with a reminder task, a timeline, comments and a PDF export                                                                                                                             |
| **Spare parts**         | Stock, orders and an "order now" list that accounts for lead time; completing a task books used parts out of stock                                                                                                                            |
| **Costs**               | Cost books, splits, balances and settle-up, other currencies, several payers, tags, budgets, recurring costs, a forecast for the next 12 months, a receipt queue, spreadsheet import (including Splid), CSV export, people without an account |
| **Insurance**           | Policies with a cancellation deadline and a reminder task; they appear on the emergency sheet                                                                                                                                                 |
| **Appointments**        | Timed or all-day, attached to tasks, devices and contacts; can complete a task; pushed into a connected calendar                                                                                                                              |
| **Documentation**       | Markdown wiki with revisions, backlinks and secret blocks, attachments on most entries, steps with pictures for tasks, full-text search (Ctrl+K)                                                                                              |
| **Contacts**            | People and companies with a role per device                                                                                                                                                                                                   |
| **Sharing**             | iCal feeds, an emergency sheet as PDF, guest links with PIN, expiry and a choice of sections                                                                                                                                                  |
| **Change history**      | Who added, changed or deleted what, with the values before and after, also by the apps and assistants                                                                                                                                         |
| **Integrations**        | Home Assistant (readings, auto-complete, push with a "Done" button, calendar), Paperless-ngx (documents per person), Kept (finance inbox and bank matching)                                                                                   |
| **Interfaces**          | REST API with OpenAPI, MCP server, installable PWA, native Android and iOS apps                                                                                                                                                               |
| **Signing in**          | Password, two-step sign-in with an authenticator app and recovery codes, passkeys in the web app                                                                                                                                              |
| **Languages**           | German (default) and English                                                                                                                                                                                                                  |

## How it fits together

```mermaid
flowchart LR
    API["hauswart server (one Go program)<br/>REST /api/v1 · OpenAPI · web app"]
    DB[("SQLite + files<br/>/data")]

    subgraph Clients
        direction TB
        W["Web app / PWA"]
        A["Android app"]
        I["iOS app"]
        C["Claude / any MCP client"]
    end

    subgraph Adapters["Optional adapters"]
        direction TB
        HA["Home Assistant"]
        PL["Paperless-ngx"]
        KP["Kept"]
    end

    G["Guests, iCal subscribers"]

    W -- "REST" --> API
    A -- "REST + device token" --> API
    I -- "REST + device token" --> API
    C -- "/api/v1/mcp" --> API
    G -- "/g, /api/public" --> API
    API --> DB
    API <--> HA
    API <--> PL
    API <--> KP
```

The Zod schemas of the API are the single source of truth: they produce the server's types and validation, the types of the
web app and `docs/openapi.json`, and from that file the Kotlin client of the mobile apps.

## Run with Docker

The image is `ghcr.io/orellbuehler/hauswart` (`1.5.0`, `1.5` and `latest`; linux/amd64). Pin a
version tag rather than `latest` while the project is in early development.

```bash
docker run -d --name hauswart --restart unless-stopped -p 3000:3000 \
  -v hauswart-data:/data \
  -e HAUSWART_SECRET_KEY="$(openssl rand -base64 32)" \
  -e ORIGIN=http://localhost:3000 \
  -e HAUSWART_COOKIE_SECURE=false \
  ghcr.io/orellbuehler/hauswart:1.5.0
curl http://localhost:3000/api/health   # {"status":"ok"}
```

That form is for trying it out on one machine: the generated key is not stored anywhere else and
`HAUSWART_COOKIE_SECURE=false` is for plain HTTP only. For a real installation use Compose with the
key in a file (below), put a reverse proxy with HTTPS in front, and drop `HAUSWART_COOKIE_SECURE`.

### Docker Compose

```yaml
services:
  hauswart:
    image: ghcr.io/orellbuehler/hauswart:1.5.0
    restart: unless-stopped
    ports:
      - "127.0.0.1:3000:3000"
    volumes:
      - hauswart-data:/data
    environment:
      HAUSWART_SECRET_KEY: ${HAUSWART_SECRET_KEY:?set it in .env}
      ORIGIN: https://hauswart.example.org
      ADDRESS_HEADER: X-Forwarded-For
      XFF_DEPTH: "1"
      # HAUSWART_SETUP_TOKEN: ${HAUSWART_SETUP_TOKEN}
      # HAUSWART_TZ: Europe/Zurich

volumes:
  hauswart-data:
```

```bash
echo "HAUSWART_SECRET_KEY=$(openssl rand -base64 32)" > .env   # keep a copy somewhere safe
docker compose up -d
```

What to know before the first start:

- **`HAUSWART_SECRET_KEY` is required** (32 random bytes, base64). It encrypts stored credentials such as
  the Home Assistant token. Keep it with your backups: without it those credentials are unreadable and
  must be entered again.
- **`ORIGIN` must be the public URL** the browser uses (`https://hauswart.example.org`, or
  `http://localhost:3000` on plain HTTP together with `HAUSWART_COOKIE_SECURE=false`). Signing in and
  every other cookie-authenticated request check the `Origin` header against it and fail with
  `403 csrf_failed` otherwise.
- **Behind a reverse proxy** (Caddy, nginx, Traefik) terminate TLS there and set `ADDRESS_HEADER` and
  `XFF_DEPTH` to the header your proxy sets and the number of proxies you trust, so the login rate limit
  sees the real client address. Without them every client looks like the proxy and they share one limit.
  A complete Caddy setup is `hauswart.example.org { reverse_proxy 127.0.0.1:3000 }` with
  `ADDRESS_HEADER=X-Forwarded-For` and `XFF_DEPTH=1`.
- **Installing as an app** works over HTTPS (or on `localhost`): the browser offers to install hauswart, iOS
  uses "Add to Home Screen". Nothing about your household is stored on the device, only static files; without
  a connection the app shows a notice. The service worker at `/sw.js` is sent with `Cache-Control: no-cache`:
  do not override that in a proxy or CDN, or new versions reach the installed apps late.
- **Data lives in `/data`** (`hauswart.db`, `files/`, `backups/`). The container runs as user and group
  `1001`. A named volume needs nothing; for a bind mount run `chown -R 1001:1001 ./data` first.
- **`HAUSWART_SETUP_TOKEN`** (optional): when set, first-run setup asks for it. Use it if the instance is
  reachable from the network before you have created the first account; anyone who opens `/setup` first
  would otherwise become the administrator. It has no effect once an administrator exists.
- **`HAUSWART_BACKUP_DIR`** defaults to `/data/backups`: a database copy per day (the newest 14 are kept,
  `HAUSWART_BACKUP_KEEP`) and a mirror of the uploaded files in `backups/files`. That is on the same volume,
  so copy it off the machine as well. Setting the variable empty turns the backups off.

### First run

Open the address in a browser. The setup page creates the administrator account (and asks for the setup
token if you set one). Then add rooms and devices under Inventory, create tasks, and create accounts for the
other household members under Users (administrators only). To look around with sample data first, create an API token under
Settings, API tokens (scopes `read`, `write`, `docs:write`) and import the example apartment from a
checkout of this repository:

```bash
bun scripts/seed.ts --file seed/example.de.json --token hw_... --url http://localhost:3000
```

The same apartment in English is `seed/example.en.json`. On a server that has no user yet,
`bun scripts/demo.ts --url http://localhost:3000 --locale en` creates a whole invented household
instead (two people, the example apartment, costs, defects, parts) and prints its sign-in.

### Signing in with a second step or a passkey

Everybody can switch on two-step sign-in under Settings, Account: after the password, hauswart asks for a code from
an authenticator app. Keep the ten recovery codes it shows; each one replaces a code once. In a version of
the mobile app that has no field for the code, type the six digits right behind your password.

Passkeys (fingerprint, face or the PIN of the device) sign you in to the web app without a password or a code. They need
an https address with a name, not an IP address, and belong to that address: after moving hauswart to another one, add
them again.

Somebody who lost both the authenticator app and the recovery codes gets a new password from an administrator (Users,
"Reset password"), which also switches the second step off and removes the passkeys. If you are the only administrator, start
the server once with `HAUSWART_TWO_FACTOR_RESET=<your username>`, sign in with your password, and remove the variable again.

### Updating and restoring

Back up first (stop the container and copy the volume, or take the newest file from `backups/`), then
pull the new tag and recreate the container: `docker compose pull && docker compose up -d`. Database
migrations run automatically at start and cannot be undone, so going back to an older version means
restoring the backup. Before it migrates a database that has data, hauswart also writes a copy next to it
(`hauswart.db.pre-migrate-<date>.db`, the newest three are kept; `HAUSWART_MIGRATION_BACKUP=false` turns this off);
restore it like a backup.

To restore, stop the container, replace `hauswart.db` with a `hauswart-backup-<date>.db`, delete
`hauswart.db-wal` and `hauswart.db-shm`, copy the contents of `backups/files/` into `files/` if files
are missing, and start the container again.

### Build the image yourself

```bash
git clone https://github.com/OrellBuehler/hauswart.git && cd hauswart
docker build -t hauswart --build-arg APP_VERSION=dev .
```

## Run without Docker

The server is a single program with the web app inside. Every [release](https://github.com/OrellBuehler/hauswart/releases) has it
for Linux (amd64, arm64) and macOS (Apple silicon):

```bash
tar xzf hauswart-<version>-linux-amd64.tar.gz
export HAUSWART_SECRET_KEY="$(openssl rand -base64 32)"   # keep it: the next start needs the same one
ORIGIN=http://localhost:3000 HAUSWART_COOKIE_SECURE=false ./hauswart
```

It keeps its database, files and backups in `./data` and listens on port 3000 (`HOST`, `PORT` and the variables below change
that). It reads nothing else on the machine, so updating means replacing the file; `/data` of the Docker image works as `./data` and
the other way round. `./hauswart help` lists the other commands. On macOS allow the downloaded program once with
`xattr -d com.apple.quarantine hauswart`.

## Configuration

| Variable                    | Default                 | Purpose                                                                                                     |
| --------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| `HAUSWART_SECRET_KEY`       | none (required in prod) | 32 random bytes, base64. Encrypts stored secrets.                                                           |
| `DATABASE_PATH`             | `./data/hauswart.db`    | SQLite database file.                                                                                       |
| `HAUSWART_FILES_DIR`        | `./data/files`          | Uploaded documents and photos.                                                                              |
| `HAUSWART_BACKUP_DIR`       | `./data/backups`        | Daily database backups plus a mirror of the uploaded files (`files/`). Set empty to turn off.               |
| `HAUSWART_BACKUP_KEEP`      | `14`                    | Number of backups to keep.                                                                                  |
| `HAUSWART_MIGRATION_BACKUP` | `true`                  | Copy of the database written next to it before an update migrates it (newest 3 kept). `false` turns it off. |
| `HAUSWART_TZ`               | `Europe/Zurich`         | Household time zone for calendar dates.                                                                     |
| `HAUSWART_COOKIE_SECURE`    | `true`                  | Set to `false` only when serving over plain HTTP.                                                           |
| `HAUSWART_SETUP_TOKEN`      | none                    | If set, first-run setup asks for this value (guards a new install).                                         |
| `HAUSWART_TWO_FACTOR_RESET` | none                    | A username: switches that person's two-step sign-in off at start. Remove it afterwards.                     |
| `HAUSWART_APNS_KEY`         | none                    | Content of the `.p8` file for push to the iPhone app ("Push in the iPhone app" below).                      |
| `HAUSWART_APNS_KEY_ID`      | none                    | Its Key ID (10 characters).                                                                                 |
| `HAUSWART_APNS_TEAM_ID`     | none                    | The Team ID of the developer account (10 characters).                                                       |
| `HOST`, `PORT`              | every address, `3000`   | Where the server listens.                                                                                   |
| `ORIGIN`                    | none                    | Public URL; required behind a proxy and on plain HTTP (CSRF check).                                         |
| `ADDRESS_HEADER`            | none                    | Header carrying the client address (for example `X-Forwarded-For`).                                         |
| `XFF_DEPTH`                 | none                    | Number of trusted proxies for `ADDRESS_HEADER`.                                                             |

See [.env.example](.env.example).

## Push notifications

hauswart sends notifications to the web app on your phone or computer, also while it is closed. Everybody switches it on for each
of their devices under Settings, Notifications, and picks there what to receive and the quiet hours. There is nothing to configure
on the server.

- The app must be open over HTTPS (or on `localhost`), and the server needs outgoing HTTPS access to the push service of the
  browser: Apple's for Safari, Google's for Chrome, Mozilla's for Firefox, Microsoft's for Edge. The text is encrypted for your device; the
  push service passes it on without being able to read it.
- **iPhone and iPad**: add hauswart to the Home Screen first and switch push on in the installed app (iOS 16.4 or later).
- Reminders for tasks have the buttons "Done" and "Tomorrow" in Chrome, Edge and Firefox. Safari shows none; a tap opens the task.
- Signing out or changing your password ends push on that device. Push also ends everywhere when `HAUSWART_SECRET_KEY` changes, and
  starts again on a device within a day of opening the app there.

Home Assistant can send notifications as well, see below. The native apps remind you of due tasks and appointments by themselves.

### Push in the iPhone app

The native iPhone app can receive comments, defects, receipts and everything else at once, but only from a server that has the
Apple key of the developer account the app is published from. The app from TestFlight therefore gets no push from your own server; use
the web app on the Home Screen for that. If you publish the app yourself:

1. In the [Apple Developer portal](https://developer.apple.com/account/resources/identifiers/list) open the app's identifier and tick
   "Push Notifications". Then create its App Store profile again and store it in the secret
   `IOS_PROFILE_APP_BASE64` ([`mobile/RELEASING.md`](mobile/RELEASING.md)): a profile made before does not contain it, and the release stops.
2. Under [Keys](https://developer.apple.com/account/resources/authkeys/list) add one with "Apple Push Notifications service (APNs)".
   Choose the environment "Production" and the type "Topic Specific" with the app's bundle id. Download the `.p8` file (Apple offers it
   once) and note the Key ID and your Team ID.
3. Set the three variables and restart the server. It refuses to start with an incomplete or unreadable key:

   ```bash
   echo "HAUSWART_APNS_KEY=$(grep -v -- ----- AuthKey_XXXXXXXXXX.p8 | tr -d '\n')" >> .env
   echo "HAUSWART_APNS_KEY_ID=XXXXXXXXXX" >> .env
   echo "HAUSWART_APNS_TEAM_ID=XXXXXXXXXX" >> .env
   ```

   With Compose, also pass them on under `environment`, like `HAUSWART_SECRET_KEY`.

4. In the app, open Settings, Notifications, switch push on and send a test.

The server needs outgoing HTTPS access to `api.push.apple.com` (HTTP/2, not through a proxy). Apple can read the title and text of these
notifications, unlike those of the web app. Signing out of the app ends push on that phone.

## Integrations

Home Assistant, Paperless-ngx and Kept are optional: hauswart works without them. Home Assistant is
connected once for the household (administrators only); Paperless-ngx and Kept are connected by every
person with their own account, so everybody sees exactly what their own account may.

### Home Assistant

1. In Home Assistant, create a long-lived access token (your profile, Security). The user should be an
   administrator if you want area names, device suggestions and the import of rooms; readings and push work
   without.
2. In hauswart open Settings, Integrations (as an administrator), enter the address of Home Assistant as
   hauswart reaches it (usually with port 8123) and the token, and save. Optionally set "Address of this
   app" (how phones reach hauswart; push notifications link to it).
3. Rooms: on the Rooms page, "Import from Home Assistant" lists your areas (with their floors) and creates
   a room for each one you choose, or links an existing room of the same name. Importing again changes
   nothing, and renaming an area in Home Assistant does not rename your room. A room can also be linked
   to or unlinked from an area when you edit it.
4. Tasks can then read counters and states, complete themselves when a counter resets or a state
   changes, and take collection dates from Home Assistant calendars (the trigger editor offers an entity
   picker).
5. Push: install the Home Assistant companion app on your phone, then add its notify service (for
   example `mobile_app_example_phone`) under Settings, Notifications. Quiet hours and the stages you
   want are set there too.
6. The "Done" button on a push notification calls hauswart back. Create an API token of kind "Home
   Assistant" with the scope `ha:action` (Settings, API tokens), store `Bearer hw_...` in Home Assistant's
   `secrets.yaml` as `hauswart_bearer`, and add this package (Settings, Notifications shows it with your
   address filled in):

```yaml
# packages/hauswart.yaml
rest_command:
  hauswart_action:
    url: "https://hauswart.example.org/api/v1/ha/action"
    method: post
    headers:
      authorization: !secret hauswart_bearer
      content-type: application/json
    payload: '{"action": "{{ action }}"}'

automation:
  - alias: hauswart done button
    triggers:
      - trigger: event
        event_type: mobile_app_notification_action
    conditions:
      - condition: template
        value_template: "{{ trigger.event.data.action.startswith('HW_DONE_') }}"
    actions:
      - action: rest_command.hauswart_action
        data:
          action: "{{ trigger.event.data.action }}"
```

The tap completes the task for the person the notification was sent to, once; tapping again does
nothing more.

### Paperless-ngx

Every person connects their own Paperless-ngx account, so a document is only ever shown to somebody whose
own account can see it. Create an API token in your Paperless profile, then connect it under Settings,
Integrations: the card tests the connection and picks tags, custom fields, groups and storage paths from
your Paperless. Members can only use a host that is on the allow-list (see below). Or connect through the
REST API with a token that has the `write` scope:

```bash
curl -X PUT https://hauswart.example.org/api/v1/integrations/paperless \
  -H "Authorization: Bearer hw_..." -H "Content-Type: application/json" \
  -d '{"baseUrl": "https://paperless.example.org", "token": "<paperless api token>"}'
curl -X POST https://hauswart.example.org/api/v1/integrations/paperless/test -H "Authorization: Bearer hw_..."
```

Which tags mark documents the household shares, the custom fields that hold "warranty until", and the
tags, storage path and groups for documents pushed from hauswart are set in the connection's `config`
(`sharedTagIds`, `warrantyFieldId`, `uploadTagIds`, ...; see the OpenAPI description). The pickers
`GET /api/v1/integrations/paperless/{tags,correspondents,custom-fields,groups,storage-paths}` list the ids.
Documents are linked to devices, tasks, defects and other entities with `POST /api/v1/document-links`, or
in the web app from the "Archived documents" section of each entry. The **Documents** page (in the sidebar
once you are connected) lists and searches your documents, opens them beside the list and shows where each
one is used. The MCP server can search, read, link and unlink documents too (`search_documents`,
`link_document`, ...).

### Kept

[Kept](https://github.com/OrellBuehler/kept) is the self-hosted finance app. In Kept, create an API token
under Settings, API tokens with the scopes `transactions:read`, `bills:read`, `links:write` and
`categories:read`, then connect it per person under Settings, Integrations (or through the API,
`PUT /api/v1/integrations/kept`, with the address of Kept and the token). Everything is opt-in: nothing
is read from a Kept category until you map it to a cost category (`config.categoryMap`), and open bills
only become tasks (visible to the whole household) with `"billTasks": true`. The card lists the scopes
the token misses (`POST /api/v1/integrations/kept/test`), picks the categories from your Kept, and syncs
on request (`POST /api/v1/finance/sync`); offered transactions and bills wait in a private inbox
(Costs, Inbox in the web interface, a card on the dashboard while something waits, or
`GET /api/v1/finance/suggestions`) until you accept them. Bills shown as tasks link back to the bill in
Kept for the person whose Kept it is. Booked costs are linked back in Kept when the server knows its own
address (`ORIGIN`); the connection test says when it does not. The MCP server can work through the inbox
too (`list_finance_suggestions`, `accept_finance_suggestion`, `dismiss_finance_suggestion`, `sync_finance`).

### Network access

The server fetches the address a person enters, so which hosts a connection may point at is restricted:

- **Allow-list.** Administrators may connect any host. Other members may only save a Paperless or
  Kept connection whose host is on the household's list, kept under Settings, Household
  (`integrationHostAllowlist` in `PATCH /api/v1/household`, visible to administrators only). Entries
  are host names or addresses, optionally with a port (`docs.example.org`, `nas.example.org:8000`),
  compared exactly and case-insensitively (internationalised names as punycode); an entry without a
  port allows every port of that host. The list starts empty, so until an administrator adds hosts
  members cannot connect their own accounts, and saving a connection never adds a host by itself.
- **Never reachable**, for anybody: link-local addresses (169.254.0.0/16, fe80::/10) and cloud
  metadata endpoints (100.100.100.200, `metadata.google.internal`). Host names are resolved and every
  address is checked when a connection is saved and again before every request.
- **Loopback** (127.0.0.0/8, ::1) is reserved for administrators' connections and the household-wide
  Home Assistant connection.

## MCP server

hauswart serves an MCP server itself, so Claude (Claude Code, Claude Desktop, any MCP client) can look
things up and operate hauswart through the REST API with a scoped token. Nothing to install: create a
token of kind "MCP server" under Settings > API tokens, then

```bash
claude mcp add --transport http hauswart https://hauswart.example.org/api/v1/mcp \
  --header "Authorization: Bearer hw_xxxxxxxx"
```

Claude Desktop and the OAuth-only connectors of claude.ai are covered in [mcp/README.md](mcp/README.md),
which also has the scopes and the tool list.

## Mobile apps

Native apps for Android and iOS live in [`mobile/`](mobile/) (Kotlin Multiplatform: shared logic,
Jetpack Compose and SwiftUI on top). They are in testing and not yet in the public stores: the iPhone app
is a public beta on TestFlight ([join the beta](https://testflight.apple.com/join/exR3BAu7)), the
Android app is in a closed test on Google Play that is not open yet. At first start the app asks for the address of your hauswart
server, then signs in with your user name and password (and the code, with two-step sign-in) and keeps a device token (listed under
Settings, Devices in the web app, where it can be revoked). The apps cover the same areas as the web
app and remind you of due tasks and appointments with local notifications, which pass through no
third-party service. Push in the iPhone app is optional and needs an Apple key ("Push in the iPhone app").

What stays in the browser, because the server allows it with a browser session only: changing the
password, two-step sign-in and passkeys, API tokens, user management, calendar feeds and guest links.

Building and releasing them is described in [`mobile/RELEASING.md`](mobile/RELEASING.md).

## Development

Requires [Bun](https://bun.sh) 1.4 or newer and [Go](https://go.dev) 1.27 or newer.

```bash
bun install
bun dev                  # http://localhost:5173
bun run verify           # format:check + lint + check + test + the checks of the Go side
bun run build && bun run start  # build/hauswart; HAUSWART_SECRET_KEY is required
bun run db:generate && bun run go:gen  # after editing drizzle/schema.ts
bun run openapi          # regenerate docs/openapi.json (the versioned /api/v1 contract)
bun run leak-guard --all # scan the tree for configured private terms
bun scripts/generate-pwa-icons.ts  # re-render static/icons from static/logo.svg
bun mobile/scripts/generate-app-icon.ts  # re-render the iOS app icon from static/logo.svg
```

Hooks run through [prek](https://github.com/j178/prek): `prek install` once per clone.
See [CLAUDE.md](CLAUDE.md) for architecture and conventions; how each domain behaves is written down in
[`.claude/rules/`](.claude/rules).

## License

[PolyForm Noncommercial 1.0.0](LICENSE) — free for personal and other noncommercial use.
