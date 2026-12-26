---
paths:
  - "src/routes/?app?/garage/**"
  - "src/routes/?app?/assets/*/+page.*"
  - "src/lib/garage/**"
  - "src/lib/components/garage/**"
---

# Garage

The Garage is where the household's vehicles live in the web app: `/garage` (the cars) and `/garage/<id>` (one car).
It is a view on what "Vehicles" and "Insurance and asset notes" already store, so it has no table, service or endpoint of
its own: every page reads and writes through the existing API. Changing what a car stores is a change of those domains
(see `vehicles.md`, `insurance-asset-notes.md`), not of this one.

- **Entry**: "Garage" (`nav_garage`, `CarIcon`) sits in the Home group of the sidebar directly after "Inventar"
  (`nav.ts`), so on a phone it is under "Mehr". `headerTitleFor` and
  `back-target.ts` know `/garage` (title "Garage") and `/garage/<id>` (back arrow to `/garage`), `nav.test.ts` and
  `back-target.test.ts` pin both.
- **Vehicles are not in the inventory any more**: `INVENTORY_KINDS` (`lib/assets/kinds.ts`) is `device`, `fixture`, `other`
  (`kinds.test.ts`), the inventory load leaves vehicles out (plants have their page already) and the page has no "new
  vehicle" button. Everything else that names an asset (search, tasks, costs, notifications, the QR sheet and the `/d/<slug>`
  code) still links to `/assets/<id>`; that address forwards (next point).
- **`/assets/<id>` forwards a vehicle**: its `+page.ts` loads the asset first and answers a vehicle with a 307 to
  `garageHref(id)` plus `url.search`, so `?termine=1` (a new vehicle's setup dialog) and `?part=` survive. A client-side
  redirect drops the `#fragment` (a `load` cannot read `url.hash`): a link to a vehicle that needs one goes to the Garage
  directly (`fuelLogHref`, `vehicleSetupHref`), and where the kind is not known (`assetNotesHref`, the badge of open notes
  on a list row) the part goes in the query (`?part=service&at=notes#notes`; the Garage page scrolls to the element named by
  `at`, a device ignores both and neither load runs again for a new query). A full page load keeps the fragment. The device page has no vehicle branch left.
- **Links** (`lib/garage/links.ts`, `links.test.ts`): `garageListHref()`, `garageHref(assetId, part?, hash?)` (the overview
  has no parameter, so `garageHref(id)` is the plain address), `garageCostsHref`, `assetNotesHref`, `newAccessoryHref(vehicleId)`
  (`/assets/new?vehicle=<id>`, see "Accessories"). They return what
  `resolve()` returns (the type is inferred, never annotated `string`), which is what `svelte/no-navigation-without-resolve`
  accepts for `<a href>` and `goto()`. `fuelLogHref` (`lib/vehicles/links.ts`) is `garageHref(id, "energy", "fuel-log")`, so
  the cost form's and the cost page's link to a fill lands on the fuel log.

## The car's page

- **Load** (`garage/[id]/+page.ts`, `page-load.test.ts`): one `Promise.all` for the asset, its tasks, the household, the
  extras every asset has (`loadAssetExtras`: hints, contacts, parts, service log, policies, open notes, planned
  appointments), the documentation pages, the vehicle extras (`loadVehicleExtras`: details, readings, tire sets, fuel log,
  statistics for all time and for the year, people, cost books, and **the 3D model** (`loadVehicleModel`, `GET /assets/{id}/vehicle/model`, only
  when the vehicle summary says there is one; gone by then = null, any other error is the page's; the call chains after the details call, so no
  second round trip, and it is part of `data.vehicle.model`)), the latest bills (`loadLatestBills`: `GET /costs?assetId=`,
  `LATEST_BILLS` = 5) and the accessories (`loadAccessories`: `GET /assets?parentAssetId=<id>&includeArchived=true`, every
  page). These functions live in `lib/garage/load.ts` (the device page uses `loadAssetExtras` too; `loadVehicles`, every vehicle
  with the archived ones, is for the asset form's picker). An
  asset of another kind is a 404 (the vehicle-only reads fail with one, and the load checks `kind` as well). **The load reads
  nothing of the address outside `untrack`** (`url.pathname` only inside it, for the sign-in return; read plainly it marks
  the whole address as used), so a change of `?part=` or `?termine=` fetches nothing (the test fails when it reads more).
- **Parts** (`lib/garage/parts.ts`): `?part=overview|tires|service|energy|papers|accessories`; `parsePart` takes any other
  or a missing value as `overview`. The page reads `page.url` for it, never the load. Overview = what is due (appointments,
  recurring tasks with "Termine einrichten", open notes, the latest bills, the year's costs); Tires = `TireSetsCard`;
  Service = `OdometerHistoryCard`, `AssetServiceLogCard`, `AssetNotesCard`; Energy = `FuelLogCard` (anchor `#fuel-log`);
  Papers = `VehicleCard`, the device facts, policies, documentation pages, files (with the photo behaviour), Paperless
  links, care hints, contacts, spare parts, comments and the QR card; Accessories = `AccessoriesPanel` (next point). The
  label of Energy depends on the fuel type (`hasBattery`:
  electric only is "Batterie", every other one, hybrids included, "Tank"). Only the active panel is mounted, so no card
  exists twice.
  The QR card stays printable, everything else is `print:hidden`.
- **Hero**: above the panel, two columns from `lg`: `CarStage` and `PartMenu`. **`CarStage`** is the 3D view of the car's model when it has
  one (`CarViewer`, see "3D viewer"), else its photo or a neutral icon, always with `data-active`, `data-hovered`, `data-model` (a model exists)
  and `data-model-part` (the part of the model moving out) on the element and the same stable box (`aspect-video`, from `lg` the height of the
  menu) so the page does not jump when the model arrives. With the `write` scope it carries a button: "3D-Modell hochladen" in the corner
  without a model, an icon button "3D-Modell verwalten" with one. `PartMenu` is a `<nav>` of real links (`aria-current="page"` on the active
  one, `data-sveltekit-reset="false"` (Kit 3's one option for what `noscroll` and `keepfocus` were), so a click leaves the scroll and the focus); hover and focus of a row set the bindable `hovered`. After a
  click on a phone the chosen part starts at the top of the page (`showPart`; for the menu's links only, a pick in the 3D view leaves the page
  where it is).
- **On a phone a part is its own page** (below `md`): the part's name is the `h1` with the car's name under it; the odometer, the pinned
  hints, the menu and, without a model, the stage are hidden. The header's back arrow leads to the car (`back-target.ts` reads `?part=`). The
  car's own page has no "Übersicht" row in the menu and no stage while there is neither a model nor a photo; "3D-Modell hochladen" is then in the
  actions menu.
- **The status line of each row** comes from pure functions in `lib/garage/status.ts` (`status.test.ts`, table-driven,
  both languages, `today` injected): `overviewStatus` (the most urgent overdue or due task named and the others counted,
  else the next planned appointment, else the next dated task, else "Nichts fällig"), `tiresStatus` (mounted season and
  tread depth, a warning below the limit), `serviceStatus` (the vehicle's service task by `findExistingTask("service")`: how
  far in distance and date, plus the open notes), `energyStatus` (average consumption of the unit of the last fill and
  the day of it), `papersStatus` (active policies and the nearest cancellation deadline, a warning within
  `CANCELLATION_WARNING_DAYS`), `accessoriesStatus` (the count of the accessories that are not archived, "Noch kein Zubehör"
  for none, and with a warning the nearest warranty that runs out within `WARRANTY_EXPIRING_DAYS` = 90, by `warrantyStatus`:
  "Garantie von Dachbox bis 12. Mär."; plants and archived accessories leave it out); `nextTaskWhen` words the next task on a car's card in the list. They
  return the text already worded (like `lib/vehicles/`), so tests run in `de` and `en` through `overwriteGetLocale`. A
  tone (`default|warning|danger`) is shown by colour and always by the words too.
- **Accessories** (`components/garage/accessories-panel.svelte`, `link-accessory-dialog.svelte`; the data model is in
  "Vehicles"): an accessory is an ordinary asset linked to the car by `parentAssetId`, so the panel lists what the load read
  and nothing else is stored for it. A row is the photo (`AssetPhoto`), the name (one link to `/assets/<id>`, stretched over
  the row), make and model, the purchase date and the warranty badge of the inventory (`WarrantyBadge`, `warrantyStatus`; none
  for a plant). Archived accessories keep their link and stay listed behind a "Archivierte anzeigen" switch that only appears
  when there is one (`listedAccessories`, `accessories.ts`). With the `write` scope the panel offers **"Zubehör hinzufügen"**
  (a link to `newAccessoryHref`: the asset form prefilled with this car, which returns here after saving, see "The asset
  form"), **"Vorhandenes verknüpfen"** and a row menu with "Bearbeiten" and **"Verknüpfung lösen"**; without it the rows are
  plain and the empty state shows only its text. Unlinking is `PATCH /assets/{id}` with `parentAssetId: null`: the row is
  dimmed and its menu locked while it runs, a failure is a toast with `apiErrorMessage`, a success a toast with "Rückgängig"
  (links it again), and the page refreshes with `refreshAll` (a menu is no overlay with a history entry). The dialog
  **link existing** (`FormDialog` with the shared `PickerList`, which shows its search box from seven entries on) reads
  `GET /assets` when it opens and offers the assets that are not vehicles, not archived and not linked to this car yet
  (`linkCandidates`); one that belongs to another car shows "Gehört zu «…»" and a note under the list says choosing it
  moves it. Linking is `PATCH /assets/{id}` with `parentAssetId: <car>` (the server moves it), refreshed with
  `invalidateAfterOverlay`. The empty state (no accessory at all) names both actions.
- **Header**: photo, name, `PlateBadge`, the odometer reading with "Stand erfassen" (`OdometerDialog`, refresh with
  `invalidateAfterOverlay`), edit and a menu with archive/restore and delete (items use `onSelect`). Archiving goes back to
  `/garage`; delete uses `gotoFromOverlay(garageListHref(), { refreshAll: true })`. Pinned care hints are `HintCallout`s above
  the hero.
- **`?termine=1`** (a vehicle that was just created, `vehicleSetupHref`): `afterNavigate` cleans the address with a shallow
  `goto(..., { replace: true, state: page.state })` and opens `VehicleSetupDialog` once (only with the `write` scope).
- **The asset form** (`assets/[id]/edit`, `assets/new`, `AssetForm`) stays the one form for every kind; for a vehicle its
  back links and the navigation after saving lead to the Garage (a new vehicle to `vehicleSetupHref`). **`/assets/new?vehicle=<id>`**
  (`newAccessoryHref`) starts a new device that belongs to that car: the load keeps the id only when it names a vehicle
  (and the kind of the form is not `vehicle`), the page is titled "Zubehör hinzufügen" with a back link to the car's
  accessories (the header arrow on a phone too, `backTarget` reads `?vehicle=`), the "belongs to vehicle" picker is preselected, and cancelling or saving a new asset that still belongs to
  that car returns to `garageHref(id, "accessories")` (changed to another car or to none, saving opens the asset's own
  page as before). The picker and the rule that turning a linked asset into a vehicle clears the link are described in
  "Vehicles" under "In the web app". `backTarget` and the header title of a phone know nothing of `?vehicle=` (it is a device form).

## 3D viewer

The server half (a `.glb` per vehicle and the part map) is "3D model" in `vehicles.md`; this is what the web app does with it. **No model
ships with the app**: the household uploads its own, so nothing about a make or model is in the code, the tests or the docs.

- **What the person sees.** On the car's page the stage shows the car in three quarters, orbit controls with damping, zoom limits (0.3x to
  1.8x of the fitted distance) and no pan. Hovering or focusing a row of the part menu (on a phone the chosen part, the URL's `?part=`) moves
  the nodes of that part out of the car, and the part stands out in the accent colour while the rest turns into a ghost; leaving the row
  returns it (350 ms, instant with `prefers-reduced-motion`). A click or tap on a mesh navigates like the menu does (`pickPart` in the page:
  the node's part -> the menu part -> `goto(garageHref(id, part), { reset: false })`); on the background it does nothing. A row whose part has
  no nodes in the model changes nothing (`menuPartHasNodes`), and the car stays as the address has it. The map between the menu and the
  model: tires -> `wheels`, service -> `engine`, energy -> `energy`, papers -> `body`, accessories -> `accessories`, overview -> none
  (`MODEL_PART_OF_MENU`, `lib/garage/model-parts.ts`).
- **Touch must not trap the page.** The canvas has `touch-action: pan-y`: a vertical swipe scrolls the page, a horizontal one turns the car,
  a pinch zooms. A touch screen (`pointer: coarse`) also gets a toggle "Frei drehen" that switches to `touch-action: none` for one-finger
  rotation in every direction; the next touch outside the stage ends it. The wheel zooms only after a click on the canvas (or with ctrl/meta,
  which is a trackpad pinch), so a page scrolled with the wheel does not zoom the car on its way past; leaving the canvas ends that.
- **The core is framework-free** (`lib/garage/viewer/`, `index.ts` re-exports it): it imports `three` and its `examples/jsm` add-ons and
  nothing else (no Svelte, no `#lib` module, no Paraglide), so the native apps' web view can load the same code later. The Svelte wrapper
  and the page do everything that needs the app: the file, the strings, the theme, the part map.
  `createCarViewer(canvas, { theme, parts?, reducedMotion?, touchMode? }): CarViewer` with `load(bytes: ArrayBuffer): Promise<LoadedModel>`
  (`{ nodes, triangles, outlines }`), `setParts(parts)`, `setActive(part | null)`, `setTheme({ background: string | null, accent: string })`,
  `highlightNode(name | null)`, `onPick(cb): () => void` (the node's file name, `null` on the background), `onContextLost(cb): () => void`,
  `setTouchMode("scroll" | "free")`, `resize()`, `dispose()`. Failures are `ViewerError` (`code` `no_webgl | parse_failed | no_meshes | too_heavy | degenerate |
superseded`, `isViewerError`): `no_meshes` is a scene with nothing to draw (after the lights and cameras of the file are taken out, what hung
  below one is kept in place with `attach()` and counted), `too_heavy` more than `MAX_TRIANGLES` (4,000,000) triangles or `MAX_VERTICES`
  (4,000,000) vertices, instances counted (checked before the bounding box is computed or anything is drawn, because a few thousand nodes
  that share one mesh can ask for billions), `degenerate` a box that is not finite or turned inside out (`assertUsableSize`, also inside
  `fitDistance`; a model with no size at all gets `MIN_FIT_DISTANCE` instead of a NaN distance, and `explodeOffset` is zero and
  `explodeDirection` up for a box or a node that is no number), `parse_failed` anything else, including an update of the shown model that throws
  (`onError(cb)`: the viewer then stops drawing and puts the model's own materials back; the wrapper words it). `load` leaves nothing of a model
  that failed in the scene. Right after the load `sanitizeScene` cuts everything a file wrote into `extras` away: `userData` of nodes, meshes,
  materials and geometries is `{}` but for `name` on the nodes, so `Material.clone` (a JSON round trip of `userData`) cannot throw on a nest of
  extras. `dispose()` runs every step on its own (`runAll`): one that throws is logged by the name of its error and does not keep the others, the
  renderer and the release of its context from running; `dispose.ts` tests for a real `Texture` (`instanceof`), never `"isTexture" in`, because
  `extras` land in `userData`. The maths and the matching that need no three are pure and table-tested next to it: `explode.ts` (where a
  part goes: wheels along the narrower horizontal axis to their side, accessories above the roof, everything else away from the centre,
  a node at the centre up), `model-parts.ts` (`guessParts`: whole-word matching on the node names in English and German, wheels vs
  "steering", `applyGuess` fills only unassigned nodes), `viewer/camera.ts`, `viewer/motion.ts`, `viewer/pick.ts` (tap or drag).
- **How it draws.** Render on demand (a frame only while something moves or changes; none while the tab is hidden or the canvas is off the
  screen, `IntersectionObserver`), device pixel ratio capped at 2, `RoomEnvironment` through `PMREMGenerator` plus one key light, neutral tone
  mapping, a soft ground shadow. A mesh is matched to its part through the nearest assigned node above it (itself included) by the file's
  name (`userData.name`, which `sanitizeScene` takes from the glTF JSON through `gltf.parser.associations` (object -> `{nodes: index}`) and
  `parser.json.nodes[index].name`: three.js changes `name` and applies a node's `extras` after the name, so neither is the file's name), so a node assigned to a part takes its whole subtree along. Ghosts and highlights are
  material clones, so the file's own materials stay as they are; the outline (`EdgesGeometry`) is skipped for a mesh over 80,000
  triangles and every outline for a model over 600,000 (`HEAVY_TRIANGLES`). `dispose()` frees geometry, materials, textures, the
  environment and the renderer (`forceContextLoss`, skipped when the device has taken the context already). A lost context is reported
  through `onContextLost`; the wrapper then offers "Erneut versuchen", which makes a **new canvas** (a forced loss cannot be undone).
- **Loading and the CSP: no policy change.** The Content-Security-Policy stays `connect-src 'self'`, `img-src 'self' data: blob:`, no `blob:`
  for workers, no `wasm-unsafe-eval`. `GLTFLoader.parseAsync(bytes)` gets a plugin (`load-model.ts`) that sets `parser.textureLoader` to a
  `TextureLoader`, so an embedded texture becomes a `blob:` URL read by an `<img>` (`img-src`); the default `ImageBitmapLoader` would
  `fetch()` that URL, which `connect-src` forbids. The server refuses the files that would need anything else at upload (Draco, meshopt,
  Basis, any `uri`, see "3D model"). Checked in a production build with a textured model: no violation and no console error from three.
  (Every page reports `script-src eval` once: it is zod probing `new Function`, caught by zod, there before the viewer.)
- **Chunk and service worker.** `components/garage/car-viewer.svelte` loads the core with a dynamic `import()` in an effect, so three.js
  is a chunk of its own that a page without a model never fetches (659 kB minified, 166 kB gzip); the service worker does not precache
  it (`pwa.md`). Offline the stage shows the car's photo with "braucht eine Verbindung".
- **`CarViewer`** (the wrapper; props `assetId`, `model`, `parts`, `active`, `highlight`, `name`, `touchToggle`, `onpick`, `onready`,
  `fallback`): fetches the file with `api.call(endpoints.vehicleModelFile)` and `arrayBuffer()` (so the typed client, the session and the
  error mapping are the app's), shows a skeleton with the file size while it loads, keeps the viewer in step with its props through
  effects, reads the theme from the CSS custom properties (`readViewerTheme`: accent from `--brand`, updated when `<html>` changes its
  class or style, so the dark switch applies at once) and shows the `fallback` (the photo) under an alert with a retry button for everything
  that goes wrong: a failed request (`apiErrorMessage`), no WebGL, a file three.js cannot read, a model without meshes, too heavy or degenerate
  (no retry), a lost context, a failed update (`onError`), a chunk that cannot be fetched (a second failure of the import offers "Seite neu
  laden" instead of another retry: a browser may remember the failed import). With `onmanage` (the stage passes it to people with `write`) every
  problem also offers "3D-Modell verwalten", so a model the viewer cannot show can still be replaced or deleted. The effect checks that it was not
  superseded after the chunk and after the download, and cancels the request through an `AbortController` (`api.call(..., { signal })`).
  `suspended` removes the canvas (the viewer is disposed and its context released) and shows the fallback. A new file (`model.sha256`) starts over, also out of a problem state. The canvas has
  `role="img"` and a label.
- **The model dialog** (`model-dialog.svelte`, opened from the stage, `write` scope; tabs "Datei" / "Teile zuordnen" once a model exists):
  - **Upload or replace**: `<input type="file" accept=".glb,model/gltf-binary">`; before sending, `precheckModel` (`model-errors.ts`) refuses a
    file over 25 MB or without the `glTF` magic. `PUT /assets/{id}/vehicle/model` with pending state; every refusal of the server is
    worded from `details.code` (`refusalMessage`: 16 codes onto 11 sentences; `unsupported_extension` names the extension and says
    to export without it, `external_data` says textures and buffers must be embedded, `image_too_large` names the 8192 pixel and 64
    megapixel caps; a 413 without `details` is not the 25 MB rule (that has a code) but the body limit of the server or a proxy, and is worded
    like the import's: whoever runs hauswart has to raise it).
    A help section says what a usable file is (glTF binary, uncompressed, embedded, 25 MB) without naming a site or a brand.
  - **After an upload**: a notice says what happened to the assignment: kept (every name is in the new file), reset (the new file has
    other nodes), and `guessParts` runs when nothing is assigned; if it found something the dialog opens the assignment with the guess
    **filled in but unsaved** ("Nicht gespeichert" and the save button say so).
  - **Assign** (`model-parts-editor.svelte`): the viewer (sticky above the list on a phone) beside a list of the nodes with a search, 50
    rows and "N weitere anzeigen", a part select per row (`OptionSelect`), counts per part, "Vorschlag übernehmen" (`applyGuess`, only
    unassigned nodes), hover or focus on a row makes the node stand out in the view, and a click on the model selects the node and scrolls
    its row into view (the search is cleared and the list widened when it is not shown). Save sends the **whole map** (`PATCH`), pending
    and error state, a 400 on `parts` shown as the server wrote it (`partsSaveError`), and the page refreshes with
    `invalidateAfterOverlay` when the dialog closes after a change.
  - **Unsaved changes**: every way out but "Zuordnung speichern" (Cancel, Close, Escape, a click outside, the back gesture) goes through
    `leave()`; with a draft that differs from the saved map (`samePartMap`; the guess after an upload counts, it is unsaved) it opens a
    `ConfirmDialog` "Änderungen verwerfen?" instead of closing. The back gesture has taken the dialog's history entry by then
    (`page.state.overlay` is undefined), so the dialog gets a new one first (`closeOnBack` goes false and true again) and the question opens
    on top of it, and Back closes the question only.
  - **One WebGL context**: while the dialog shows its own view (`viewing`, bound by the page: open, parts step, a read model) the stage is
    `suspended` and releases its context; it loads again when the dialog's view goes away. The dialog opens on the file step and loads its
    view only when the person asks for the parts (or after an upload that guessed something), never on the model that just failed in the
    stage; if that view fails it shows the same error.
  - **A model that could not be read** (`loadVehicleModel` answers `{ model, failed }`: a failing `GET .../vehicle/model` other than a 404 or
    a lost session does not fail the car page): the stage shows the photo, "Das 3D-Modell konnte nicht gelesen werden" with "Erneut
    versuchen" (`refreshAll`) and the manage button; the dialog gets `summary` (the filename, size and date from the car's details) and
    offers replace and delete, without the parts step.
  - **Delete** with a confirm dialog (`ConfirmDialog`). Both dialogs give up their history entry while a request runs, so the back
    gesture closes the confirm first, then the dialog.
- **Tests** (`bun run test`): `explode`, `model-parts`, `model-errors`, `viewer-theme`, `viewer/camera|motion|pick|dispose` and `pwa/skip` are pure
  tables; `viewer/load-model.test.ts` runs the real `GLTFLoader` in node on glb files built in code (no WebGL needed) for names, `extras`,
  the budget and the lights; the renderer and the Svelte files are not unit-tested (three is not mocked): they are checked in a browser against a
  throwaway model built in code (a car of boxes and cylinders; `lib/testing/fixtures/glb.ts` builds containers), never one that is committed.

## The list

- **`/garage`** (`garage/+page.ts`): every vehicle (`GET /assets?kind=vehicle`, archived included), by name, and the
  statistics (`GET /assets/{id}/vehicle/stats`, all time) of the first `MAX_STATS` = 8 that are not archived: the mounted
  tires and the next task of the card. A household has a few cars, so the calls stay few; a ninth car shows without them.
  `CarCard`: photo, name, `PlateBadge`, odometer, the mounted tire season (`tireSeasonLabels`), the next task (`nextTaskWhen`),
  the whole card is one link. Archived cars sit behind a switch like the inventory's. **One car is not forwarded**: the list is
  shown anyway, so the way to a second car and to "new vehicle" is always there. The empty state offers `newAssetHref("vehicle")`.

## Not built

- Keyboard orbit of the 3D view (the canvas takes pointer input only; the part menu and the dialog are the keyboard's way to the same parts),
  moving the camera to the picked
  part, and a model per part of the car that is not one of the five (`wheels`, `engine`, `energy`, `body`, `accessories`).
- A page of its own for an accessory, or a count of them on the car's card in the list: an accessory is a device and
  keeps `/assets/<id>`; the Garage only lists it under its car. The inventory lists accessories too (the car's name is
  part of the row's subtitle, there is no filter for them).
- A page of its own for the car's documents: they are the cards of the Papers panel, the Paperless links included.

## In the mobile apps

- **Entry and screens** (`mobile/`, `feature/garage`, Android `ui/garage/`, iOS `Features/Garage/`): "Garage" (`nav_garage`) is in the More list's Home group. The list (`GarageListStore`: cars with plate, odometer, mounted tires, next task from `vehicleStats`, fetched in parallel so one failure only marks that row; archived switch; "add vehicle") opens the car (`GarageCarStore`: header with name, plate, odometer and "record reading", the part menu with a status line each, then appointments, the car's tasks with "Termine einrichten", open notes, the latest 5 bills, the statistics entry). The status lines come from `GarageStatus.kt` (same rules as `status.ts`, dates in the app's short form).
- **Parts reuse the existing screens**: Tires = the tire sets screen, Energy = the fuel log (both vehicle screens), Service = odometer history link, service log and notes, Papers = vehicle details card with its edit form, the car's insurance policies (rows open the policy), care hints, contacts, parts, files, document links and comments, Accessories = the accessories screen. The car screen itself is the overview, so the menu has no row for it and `parts` has none either; on iOS the row that leads to the appointments names the next one (`GarageCarState.nextAppointment`). On iOS the shared `List` sections (appointments, files, document links, comments) are one row away on their own small screens, as on the asset screen.
- **Vehicles left the inventory** (`INVENTORY_KINDS` without `vehicle`, no "new vehicle" there); **the asset route forwards a vehicle** to the car screen, decided once per platform in the asset detail screen (the detail store of a vehicle skips the tasks and stops reloading: the car screen loads for itself). App links: `/garage`, `/garage/<id>` and `?part=tires|service|energy|papers|accessories` (`AppLink.kt`); `/assets/<id>` of a vehicle forwards, and `/assets/<id>?part=...` carries the part (`AppLink.part`) so the forward opens that part's screen (a device ignores it). A car whose asset stops being a vehicle (`GarageCarState.notVehicle`: car, parts, tasks and bills cleared) hands over to the asset's own page: Android replaces the route, iOS swaps the view. After creating a vehicle the app opens its car screen (Android through the asset route, iOS through the sheet's `onSaved`).
- **Forms**: tire sets, fuel log and vehicle details keep their essentials outside and the rest in "Weitere Angaben" (see `vehicles.md`, "Forms");
  the sheet that links an accessory and the other picker sheets pass `draft` / `dirty`, so closing after a choice asks first.
- **Accessories**: list with the archived switch (rows open the asset), "add accessory" (asset form with the car preselected, returns to the list), "link existing" (searchable picker, shows the car of an asset that belongs to another one, choosing moves it) and "unlink" with undo. The asset form has the "belongs to vehicle" picker for every kind but vehicle (shown when the household has a car or the asset is linked; an older server's assets read as "no car"); the asset detail of an accessory has a row "Zubehör für «car»" that opens the car's accessories. The inventory row subtitle names the car.
- **Reads degrade, they do not fail the screen**: the car's asset and vehicle details are required; every other read of the car screen (tasks, appointments, tire sets, fuel log, statistics, policies, open notes, accessories, bills) may fail on its own: its part row says "not available" (`m_garage_part_unavailable`), its list is empty, and `GarageCarState.error` carries code `partial`. A failed reload keeps the data shown and every screen shows `error` above it. Each store keeps its load `Job` and cancels the previous one, so the last started load wins. Accessories are the assets whose `parentAssetId` is the car, picked out on the client as well (a server from before the field ignores the filter and answers every asset, so the list is empty there); a link or a form save whose answer lacks the requested `parentAssetId` is reported (`m_garage_accessories_unsupported`) instead of done. A new accessory's form starts with its car whatever the list of cars says (an archived car is marked, an unknown one named neutrally); an edit sends the link only when it differs from what the form started with.
- **The 3D view in the apps** (`CarModelStore`, `ModelBridge.kt`, `ModelCache.kt`; Android `ui/garage/CarModelView.kt`, iOS `Features/Garage/CarModelView.swift`; how it is built and what stops what is "The 3D view" in `mobile/CLAUDE.md`): the car header shows the web's viewer (the core of `lib/garage/viewer/`, bundled into one HTML file per `bun run mobile:viewer`, with the channels the CSP does not cover removed by `mobile/viewer/lockdown.ts`) in a 16:10 web view when `GET .../vehicle` says the car has a `model`. The app reads `vehicleModelGet` (parts, sha256, size) and the file with its token; a model over 25 MiB by its details is refused before the download, the file is read with that size as the limit and stored only when its length equals `size` (else the failed state with "Erneut versuchen", nothing cached). The file goes to the app's cache folder (one file per car, `<car>_<sha256>.glb`, reused while sha256 and size match, replaced on a new sha256, at most 6 files, the least recently used car goes first, emptied on sign-out; a file the system removed is downloaded again) and the page fetches it from the app (never the token); a 404 on either read means no model. A skeleton with the size ("3D-Modell wird geladen (4.2 MB)") while loading, an error with "Erneut versuchen" worded from the viewer's code (the web's `garage_model_*` texts; no retry for too heavy, degenerate, no meshes); on `no_webgl` the header is what it is without a model; a lost context (a phone takes it from a web view in the background) is an error with a retry, and the viewer is built again when the screen is back. One finger turns the car sideways and a vertical swipe scrolls the screen (`touchMode: "scroll"`); a "Frei drehen" button switches to every direction (`"free"`, until "Fertig" or the screen is left; the outer iOS scroll view stops panning meanwhile). A tap on a part moves it out (`setActive`) and marks its row of the part menu and scrolls it into view (node -> model part from the map -> menu part, as `MODEL_PART_OF_MENU`); the same part again, the background or leaving the screen clears it; an unassigned node changes nothing. A row still opens the part's screen. The accent is the app's, light and dark live; reduced motion is the system's (Android follows a change while the screen is open). **Stays web-only**: upload, replace, delete and the assignment of parts, and the car's photo.
- **Not in the apps**: uploading, replacing and deleting the 3D model and assigning its parts (they only show it), "show all bills" (the costs list has no asset filter), the car's photo, a setup dialog after creating a vehicle (the car screen has "Termine einrichten").
