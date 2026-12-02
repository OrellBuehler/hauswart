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
  (`nav.ts`); the bottom bar's `mobileTabs` did not change, so on a phone it is under "Mehr". `headerTitleFor` and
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
  has no parameter, so `garageHref(id)` is the plain address), `garageCostsHref`, `assetNotesHref`. They return what
  `resolve()` returns (the type is inferred, never annotated `string`), which is what `svelte/no-navigation-without-resolve`
  accepts for `<a href>` and `goto()`. `fuelLogHref` (`lib/vehicles/links.ts`) is `garageHref(id, "energy", "fuel-log")`, so
  the cost form's and the cost page's link to a fill lands on the fuel log.

## The car's page

- **Load** (`garage/[id]/+page.ts`, `page-load.test.ts`): one `Promise.all` for the asset, its tasks, the household, the
  extras every asset has (`loadAssetExtras`: hints, contacts, parts, service log, policies, open notes, planned
  appointments), the documentation pages, the vehicle extras (`loadVehicleExtras`: details, readings, tire sets, fuel log,
  statistics for all time and for the year, people, cost books) and the latest bills (`loadLatestBills`: `GET /costs?assetId=`,
  `LATEST_BILLS` = 5). Both extras functions live in `lib/garage/load.ts` (the device page uses `loadAssetExtras` too). An
  asset of another kind is a 404 (the vehicle-only reads fail with one, and the load checks `kind` as well). **The load reads
  nothing of the address outside `untrack`** (`url.pathname` only inside it, for the sign-in return; read plainly it marks
  the whole address as used), so a change of `?part=` or `?termine=` fetches nothing (the test fails when it reads more).
- **Parts** (`lib/garage/parts.ts`): `?part=overview|tires|service|energy|papers|accessories`; `parsePart` takes any other
  or a missing value as `overview`. The page reads `page.url` for it, never the load. Overview = what is due (appointments,
  recurring tasks with "Termine einrichten", open notes, the latest bills, the year's costs); Tires = `TireSetsCard`;
  Service = `OdometerHistoryCard`, `AssetServiceLogCard`, `AssetNotesCard`; Energy = `FuelLogCard` (anchor `#fuel-log`);
  Papers = `VehicleCard`, the device facts, policies, documentation pages, files (with the photo behaviour), Paperless
  links, care hints, contacts, spare parts, comments and the QR card; Accessories = `AccessoriesPanel`, still an empty
  state: the server stores accessories now (assets linked to the car by `parentAssetId`, `GET /assets?parentAssetId=<id>`,
  see "Vehicles") but the panel does not read them yet. The label of Energy depends on the fuel type (`hasBattery`:
  electric only is "Batterie", every other one, hybrids included, "Tank"). Only the active panel is mounted, so no card
  exists twice.
  The QR card stays printable, everything else is `print:hidden`.
- **Hero**: above the panel, two columns from `lg`: `CarStage` and `PartMenu`. **`CarStage` is a placeholder**: the car's
  photo or a neutral icon, with `data-active` and `data-hovered` on the element, so a later viewer (an exploded 3D view
  of the tires, the battery ...) can follow the part without a change to the page. Do not hang logic on the placeholder.
  `PartMenu` is a `<nav>` of real links (`aria-current="page"` on the active one, `data-sveltekit-reset="false"`
  (Kit 3's one option for what `noscroll` and `keepfocus` were), so a click leaves the scroll and the focus); hover and focus of a row set the bindable `hovered`. After a
  click on a phone the page scrolls the panel into view when it starts below 60 % of the viewport (`revealPanel`, which
  respects reduced motion).
- **The status line of each row** comes from pure functions in `lib/garage/status.ts` (`status.test.ts`, table-driven,
  both languages, `today` injected): `overviewStatus` (the most urgent overdue or due task named and the others counted,
  else the next planned appointment, else the next dated task, else "Nichts fällig"), `tiresStatus` (mounted season and
  tread depth, a warning below the limit), `serviceStatus` (the vehicle's service task by `findExistingTask("service")`: how
  far in distance and date, plus the open notes), `energyStatus` (average consumption of the unit of the last fill and
  the day of it), `papersStatus` (active policies and the nearest cancellation deadline, a warning within
  `CANCELLATION_WARNING_DAYS`), `accessoriesStatus`; `nextTaskWhen` words the next task on a car's card in the list. They
  return the text already worded (like `lib/vehicles/`), so tests run in `de` and `en` through `overwriteGetLocale`. A
  tone (`default|warning|danger`) is shown by colour and always by the words too.
- **Header**: photo, name, `PlateBadge`, the odometer reading with "Stand erfassen" (`OdometerDialog`, refresh with
  `invalidateAfterOverlay`), edit and a menu with archive/restore and delete (items use `onSelect`). Archiving goes back to
  `/garage`; delete uses `gotoFromOverlay(garageListHref(), { refreshAll: true })`. Pinned care hints are `HintCallout`s above
  the hero.
- **`?termine=1`** (a vehicle that was just created, `vehicleSetupHref`): `afterNavigate` cleans the address with a shallow
  `goto(..., { replace: true, state: page.state })` and opens `VehicleSetupDialog` once (only with the `write` scope).
- **The asset form** (`assets/[id]/edit`, `assets/new`, `AssetForm`) stays the one form for every kind; for a vehicle its
  back links and the navigation after saving lead to the Garage (a new vehicle to `vehicleSetupHref`).

## The list

- **`/garage`** (`garage/+page.ts`): every vehicle (`GET /assets?kind=vehicle`, archived included), by name, and the
  statistics (`GET /assets/{id}/vehicle/stats`, all time) of the first `MAX_STATS` = 8 that are not archived: the mounted
  tires and the next task of the card. A household has a few cars, so the calls stay few; a ninth car shows without them.
  `CarCard`: photo, name, `PlateBadge`, odometer, the mounted tire season (`tireSeasonLabels`), the next task (`nextTaskWhen`),
  the whole card is one link. Archived cars sit behind a switch like the inventory's. **One car is not forwarded**: the list is
  shown anyway, so the way to a second car and to "new vehicle" is always there. The empty state offers `newAssetHref("vehicle")`.

## Not built

- The 3D model and the exploded view of the car (`CarStage` keeps the seam; no dependency was added for it).
- The Accessories panel showing the accessories: they exist as data (`parentAssetId`), the panel is still an empty state.
- A page of its own for the car's documents: they are the cards of the Papers panel, the Paperless links included.
