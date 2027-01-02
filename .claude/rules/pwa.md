---
paths:
  - "src/lib/pwa/**"
  - "internal/web/{app,manifest}*.go"
  - "src/service-worker/**"
  - "src/routes/offline/**"
  - "tests/manifest.test.ts"
  - "src/lib/components/app/{pwa-update,theme-color}*.svelte"
  - "scripts/*service-worker*.ts"
  - "scripts/generate-pwa-icons.ts"
  - "scripts/docker-smoke.sh"
  - "vite.config.ts"
  - "kit.config.ts"
  - "scripts/pack-web.ts"
---

# Installable app (PWA)

- **Parts.** All ours, no PWA plugin: the service worker `src/service-worker/index.ts` (SvelteKit builds it; its own
  `tsconfig.json`, type-checked by `bun run check`), the manifest `GET /manifest.webmanifest` (`internal/web/manifest.go`:
  standalone, `start_url`/`scope` `/`, light palette, icons from `static/icons`, `description` in the browser's language),
  registration plus update toast (`components/app/pwa-update.svelte`; `serviceWorker.register` is off in `kit.config.ts`),
  `ThemeColor` (the `theme-color` tags follow the colour mode) and `GET /offline` (a page the build prerenders per language,
  `csr = false`, light only like the guest pages, see `src/hooks.server.ts`). Manifest, worker and offline page are public
  paths (`publicPaths` in `internal/web/server.go`, `tests/gate.test.ts`). Registration
  needs HTTPS or localhost and does nothing in `bun dev`.
- **Caching rule: the worker never holds user data.** `lib/pwa/worker.ts` (pure, tested) is its whole behaviour; the
  worker file only wires it to the events. It precaches built static client files (`_app/immutable/**` js/css/woff2,
  `icons/*.png`, favicon, from `$app/manifest`) and the `/offline` page, nothing else, in a cache named after the build
  (`$app/env` `version`; every other cache, the old workbox ones included, is dropped on activate). Precached files come
  from the cache; navigations to app pages go to the network and get `/offline` only when it fails (`planFetch`). `/api`,
  `/g`, `/login`, `/setup`, `/offline`, `/sw.js`, the manifest, downloads, non-GET requests and every `fetch()` are not
  intercepted at all (`isAppNavigation`). No runtime cache.
- **Push.** The worker also shows push messages and handles taps on them (`lib/pwa/push.ts`, `web-push.md`). It keeps nothing of them:
  what a button needs travels in the notification itself.
- **One chunk stays out of the precache: the 3D viewer's** (`lib/garage/viewer/`, three.js: 659 kB minified, 166 kB gzip, against
  330 kB for the next largest chunk), which loads on demand through a dynamic `import()` in `components/garage/car-viewer.svelte`, so a
  household that never opens a model does not download it with the first install and each release. SvelteKit names every client chunk
  by its hash (`chunks/<hash>.js`, not configurable), so the path says nothing; `lib/pwa/skip.ts` (`skippedChunks`, pure, tested)
  reads the client build's manifest (`.svelte-kit/output/client/.vite/manifest.json`), takes the dynamic entries whose source is under
  `src/lib/garage/viewer/` and the chunks only they load, and `scripts/service-worker-precache-skip.ts` (a Vite plugin in
  `vite.config.ts`) hands the list to the worker as `virtual:precache-skip` (`src/service-worker/virtual.d.ts`), which passes it to
  `precacheUrls(immutable, assets, skip)`. A production build **fails** when the manifest has no such chunk (the viewer was renamed or
  imported statically), so the rule cannot rot unnoticed; `bun dev` has no build files and the list is empty. Offline, the Garage's stage
  then cannot fetch the chunk, which `car-viewer.svelte` words ("needs a connection", `navigator.onLine`) over the car's photo.
- **Serving.** The server embeds the built web app (`scripts/pack-web.ts`, which fails when the worker imports other files)
  and answers `/sw.js` (the address installed apps already have registered) with SvelteKit's `service-worker.js`, with
  `no-cache`, an ETag (304) and the server's headers (`internal/web/app.go`). A server built without the web app answers 404.
  Every other address gets the app's page with 200, and the app itself says when it knows none (`(app)/[...path]`); only one that
  looks like a file (`/favicon.ico`) is a 404 from the server.
  It is registered as `/sw.js` with `type: "module"` and scope `/`.
  `scripts/docker-smoke.sh` checks manifest, worker and offline page.
- **Update flow.** A new worker waits (no `skipWaiting` on install) until the person clicks "Reload" in the toast,
  which posts `SKIP_WAITING` (the message the workbox worker took too); the worker then claims the open pages and only
  that tab reloads (`controllerchange`). Switching push on lets a waiting worker take over too (`web-push.md`); the toast's
  "Reload" then only reloads. A first worker takes over silently. An update check runs hourly and when the
  app becomes visible again (at most once a minute).
- **Absolute asset paths.** `paths.relative` is `false` (pinned by `src/paths.test.ts`): the precached `/offline`
  page is served as the fallback on any URL, and relative `./_app/…` links would miss the cache on nested paths.
  `docker-smoke.sh` checks that the offline page links no relative assets and that every precache URL answers 200.
- **Manifest extras and meta.** `shortcuts` (add expense `/costs/new`, submit receipt `/costs/receipts/new`, new task, record defect,
  emergency, search, in that order because Android launchers show about four; names in the browser's language; an installed app keeps the addresses it was installed with for a while, so `/costs/quick`, the former address of both, redirects), `color_scheme_dark`,
  `categories`; `format-detection: telephone=no`. No `viewport-fit=cover` and the
  status bar stays `default` (iOS 26 draws an edge blur over `cover` pages), so safe-area insets are 0 except at the
  bottom where the shell adds them explicitly.
- **No share target** (`share_target`; Chromium only, Safari ignores it): a shared file arrives as a multipart `POST` navigation to an address of the app.
  Answering it takes either (a) a server route outside `/api/v1` (say `/costs/receipts/share`): `crossSiteWrite` (`internal/web/server.go`) would refuse the
  request, so that one path needs its own exemption and its own guard (the session cookie is SameSite=Lax, which is no substitute for the origin
  check), and the route should only park the file for the signed-in person and open the form for a receipt to confirm it, never book anything; or (b) a
  service worker `fetch` handler for that one `POST` that keeps the file in the worker's
  storage until the page uploads it, which the rule above ("never holds user data") would have to allow as a narrow, deliberate exception.
  Neither is built.
