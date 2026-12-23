---
paths:
  - "src/lib/server/vehicles/**"
  - "src/lib/vehicles/**"
  - "src/lib/api/schemas/{vehicles,vehicle-stats,vehicle-models,fuel-logs,tire-sets}.ts"
  - "src/lib/server/api/handlers/{vehicles,vehicleModels,fuelLogs,tireSets}.ts"
  - "src/lib/testing/fixtures/glb.ts"
  - "src/routes/api/v1/{fuel-logs,tire-sets,odometer-readings}/**"
  - "src/routes/api/v1/assets/**"
  - "src/lib/server/assets/**"
  - "src/lib/api/schemas/assets.ts"
  - "src/lib/components/vehicles/**"
  - "mcp/src/tools/{vehicles,vehicle-stats,fuel,tires,assets}.ts"
---

# Vehicles

- **A vehicle is an asset of kind `vehicle`** (no room; `GET /assets?kind=vehicle`, and `q` also matches
  the plate, both sides compared through `plateKey`: case, spaces, dots and dashes do not matter, so `zh 000.000` finds
  `ZH 000000`; `vehiclesWithPlateLike` in `vehicles/summary.ts`, in code and not in SQL, which could only strip the
  characters it was told about). `vehicle_details` (1:1, created by the first save) holds plate, VIN, Stammnummer
  (`registrationNumber`), `firstRegistration`, `fuelType`, tire sizes, `location`, `odometerUnit`
  (`km|mi`), notes and `costBookId` (the cost book its fuel fills go to, see "Fuel log"; `ON DELETE SET NULL`, migration
  `0027`). `GET|PUT /assets/{id}/vehicle`: PUT replaces (a field left out is cleared; the
  unit relabels the readings, it does not convert them), 400 for an asset of another kind, 404 for a
  missing one; GET answers empty details for a vehicle never saved and 404 for another kind. The asset
  DTO carries `vehicle: {plate, odometer: {value, date, unit} | null}` for vehicles only. The plate is
  indexed for search (see "Search"); deleting the asset removes the odometer signal as well. A vehicle cannot
  change its kind away (`PATCH /assets/{id}`) while it holds saved details (a row that says something; one saved
  with nothing in it does not count and goes with the change), odometer readings, tire sets, a 3D model or accessories: 400 field error on
  `kind` naming what is left (`vehicles/kind.ts`, `storedVehicleData`: saved details, odometer readings, tire sets, 3D model and
  accessories, e.g. "Remove the vehicle's saved details, tire sets and accessories before changing its kind"; the word for the model is
  `3D model`, which the web app's `vehicleKindError` has to know to word it). Fuel log
  entries need no check of their own, each is also an odometer reading.
- **Accessories** (`assets.parent_asset_id`, migration `0032`, indexed; `assets/assets.ts`): a roof box, a roof carrier kit
  or a child seat is an **ordinary asset linked to the vehicle it belongs to**; it keeps its own page, receipts, warranty,
  document links and costs, the link only says which car. The column references `assets` with `ON DELETE SET NULL`
  (drizzle-kit writes the foreign key of an added column without its action, so the migration spells it out; adding a
  column with a foreign key rebuilds nothing, the triggers on `assets` stay). The asset DTO carries `parentAssetId` and
  `parentAssetName` (the vehicle's current name; both null for every vehicle and every unlinked asset; optional in the schema, since a server from before them leaves them out and the apps read that as null);
  `POST /assets` and `PATCH /assets/{id}` take `parentAssetId` (a vehicle's id; `null` unlinks; left out = unchanged),
  `GET /assets?parentAssetId=<id>` lists one vehicle's accessories (archived ones with `includeArchived`). Rules, each a
  400 `invalid_request` field error on `parentAssetId` (`assertParent`, checked in this order): "An asset cannot be its own
  parent", "A vehicle cannot have a parent" (the kind the asset has after the request), "Parent asset does not exist",
  "The parent must be a vehicle". A PATCH that makes a linked asset a vehicle without naming `parentAssetId` fails on
  `kind` ("Unlink the asset from its vehicle before making it a vehicle"); sending `kind: "vehicle"` with
  `parentAssetId: null` is fine. Every kind but `vehicle` may be an accessory, plants included (nothing in the code keeps
  them out). An archived vehicle is a valid parent and keeps its accessories; an archived accessory keeps its link and
  still blocks its vehicle's kind change. **Deleting the vehicle** leaves its accessories as plain assets (`SET NULL`),
  `DELETE /assets/{id}` is a 204 as before. The seed file's `parentAsset` (key of a vehicle in the same file; the importer
  creates the vehicles first) and the example vehicle's roof box use it; MCP: `create_asset`, `update_asset` and
  `list_assets` take `vehicle`, `get_vehicle` lists the accessories (see "MCP server").
- **One rule for what only a vehicle has.** Everything under `/assets/{id}` that belongs to vehicles (`/vehicle`,
  `/vehicle/stats`, `/vehicle/model`, `/vehicle/model/file`, `/odometer`, `/fuel-logs`, `/tire-sets`, `/tire-sets/{setId}/mount`) treats an asset of another kind
  alike: a **read** is a 404 `not_found` (there is nothing of the sort to show, as for a missing asset), a **write** is a
  400 `invalid_request` (well formed, but that asset cannot have it); a missing asset is a 404 for both. It lives in
  `vehicles/kind.ts` (`assertVehicleForRead` / `assertVehicleForWrite`) and every registry description repeats it, so it
  reaches OpenAPI; `src/routes/api/v1/assets/vehicle-only.test.ts` runs the table. Endpoints addressed by the id of a
  tire set, fuel log entry or odometer reading (`/tire-sets/{id}`, `/tread`, `/fuel-logs/{id}`, `/odometer-readings/{id}`)
  look at no asset kind: those records can only exist for vehicles (see the kind rule above).
- **Odometer readings** (`odometer_readings`, never pruned): `POST /assets/{id}/odometer` (`date`
  defaults to today and is never in the future), `GET` newest first (keyset), `DELETE
/odometer-readings/{id}` (a reading written for a completion, service log entry, fuel log entry or tire change belongs to
  that record and is a 409 `conflict` naming the owner, `details.source`/`sourceId`; one whose record is gone, say a deleted
  task's completion, is free again). A value lower than the reading before it (the newest on or before the date)
  is a 400 on `value`, and so is a value higher than the reading after it (the first one on a later
  date; the same rule for every writer, completions, service log, fuel log and tire changes included), unless
  `force: true` (replaced instrument cluster). That 400 carries a structured reason in `details` besides the English field
  error (whose text is no contract): `code` `lower_than_previous` / `higher_than_next` (`ODOMETER_REFUSAL_CODES`), `field`
  (the request field it is reported on: `value`, `odometer` or `counterValue`) and `reading` `{value, date}`, the
  neighbouring reading in the way (`odometerRefusalDetailsSchema`, built by `outOfOrder` in `vehicles/odometer.ts`); every
  other 400 of a reading (future date, negative value, no vehicle) has no `code`, since `force` would not help.
  `assertReadingInOrder` is that rule on its own, with nothing written: `POST /ai-tasks` asks it about the reading of a fuel
  receipt (`receipt-queue.md`; there is no `force` there).
  `recordOdometer(ctx, {assetId, date, value, source, sourceId?, note?,
createdBy?, force?})` is what other features call when they learn the odometer on the side (fuel log,
  tire change); `source` is `manual|completion|service_log|fuel_log|tire_change` and one
  `(source, sourceId)` has one reading, so saving the record again updates it. `writeOdometer` is its
  synchronous half (runs in the caller's transaction, `fields` names the request field a problem is
  reported on); `settleOdometer` re-evaluates the tasks that read the odometer and announces what became
  due (`recordOdometer` runs both).
- **The engine reads a signal, the readings stay the truth.** `syncOdometerSignal` rebuilds, after every
  insert, update and delete, the signal `odometer:<asset id>` (`odometerSignalKey`; source `manual`, so
  it never goes stale and is never pruned; unit of the vehicle) from the newest reading and one sample
  per reading (at noon of its date in the household zone, or the moment it was entered when earlier).
  A task counts on it with `counter_delta` and `entityId: "odometer:<asset id>"` (optionally `orEvery`);
  the Home Assistant adapter never asks for such a key (not an entity id). A change of the newest value
  goes through `settleSignalChanges` (auto-complete, hint reactions, re-evaluation, notifications, as for
  an adapter's readings). Readings come in now and then, so the estimate (`estimateCrossing`, windows of 28, 90 and
  365 days for manual signals) counts its days from the day of the newest sample, not from today: without a new
  reading it stays where it is, and once that day has passed it says tomorrow with low confidence. A counter task remembers the first value it saw (`task_state.counterBaseline`) until a
  completion snapshots one; the same sync forgets that value when no reading has it any more (the typo that was deleted
  or corrected), so the task starts again from what the vehicle shows instead of counting from a number it never had.
- **Other writers.** A completion with a `counterValue` of a task that reads the odometer records a
  reading dated the day of the completion (`vehicles/events.ts`, a listener on `completionRecorded`, so
  inside the completion's transaction): a value equal to the reading on or before the completion's date
  (including the counter snapshot a completion takes by itself) adds nothing, a lower one fails the completion
  with a 400 on `counterValue`, undo removes the reading. Without a `counterValue` such a task snapshots the
  reading on or before the completion's date (`readingOnOrBefore`, the last one entered among a day's), not the
  current one, so a completion dated back counts from what the odometer showed that day (dated before the first
  reading it takes no snapshot and the task goes on from its remembered starting value; any other counter, say a
  Home Assistant one, still snapshots its current value); the complete and undo handlers then re-evaluate the other tasks that read
  the same odometer (`refreshOdometerReaders`), so they do not wait for the scheduler. A service log entry's `odometer` (vehicles only, 400 on `odometer` for anything else)
  keeps one reading in step with the entry through create, update (value or date) and delete, in the
  entry's transaction; the handlers re-evaluate the readers at once (`refreshOdometerReaders`). A task that counts on a
  vehicle's odometer says so in the lists: every dashboard task (also `nextTasks` of the statistics) carries
  `odometerAssetId`, the vehicle of its `counter_delta` on `odometer:<asset id>` (`odometerAssetOfTrigger`, read from the
  stored trigger), else null, so a one-tap completion opens the reading dialog without fetching the task first.
- **Tire sets** (`tire_sets`, `tire_set_events`, migration `0020`; `vehicles/tires.ts`, rules in `lib/vehicles/tires.ts`):
  `GET|POST /assets/{id}/tire-sets`, `GET|PATCH|DELETE /tire-sets/{id}`, `POST /assets/{id}/tire-sets/{setId}/mount`,
  `POST /tire-sets/{id}/tread`. A set has season (`summer|winter|all_season`), brand, model, size, `dot` (week and
  year, `"2423"`, validated as week 01-53 plus two digits), tread depth and the day it was measured, storage location
  and contact (a tire hotel), purchase date and `retiredAt`. At most one set per vehicle is `mounted` (partial unique
  index and the mount code). **Mounting** (`mountTireSet`) takes the mounted set off (an `unmounted` event of the same
  day and odometer), writes the `mounted` event and, with an `odometer`, a reading of the vehicle (source `tire_change`,
  the mount event as `sourceId`; lower than the reading before is a 400 on `odometer`), in one transaction; 409 for a
  retired or already mounted set. A mount dated before the day the set it takes off was (last) mounted is a 400 on `date`
  (the same day is fine), so an `unmounted` event never precedes its `mounted` one. Whether a set is mounted and its tread change only through mount and tread (each
  measurement is a `tread_measured` event, the newest is the set's depth, and an `odometer` with it is a reading of the
  same kind and rule as for mounting); `retired: true` takes a mounted set off.
  The DTO carries `treadWarning` (below 3 mm summer, 4 mm winter and all-season, `TREAD_WARNING_MM`), `ageYears` (from
  the DOT, one decimal), `mountedOn` and `distance` (`tireSetDistance`: odometer at the unmount, or the newest reading
  while mounted, minus at the mount; events without an odometer use the newest reading on or before their date).
  Completing a tire-change task does not mount anything: the frontend completes the task, then calls mount. Photos are
  attachments of the owner type `tire_set` (comments and document links are not offered).
- **Fuel log** (`fuel_logs`, migration `0021`; `vehicles/fuel-logs.ts`, consumption in `lib/vehicles/fuel.ts`):
  `GET|POST /assets/{id}/fuel-logs` (list takes `year`) and `GET|PATCH|DELETE /fuel-logs/{id}`; writing needs
  `costs:write` (it books money, like accepting a finance suggestion), reading `read`. A fill has `date`, `odometer`,
  `quantity` and `unit` (`l|kWh`, default by the vehicle's fuel type), `amountMinor` + `currency`, `fullTank`,
  `missedPrevious`, `station`, `notes`. **Creating** is one transaction: the fill, an odometer reading (source
  `fuel_log`, same monotonic rule, 400 on `odometer`) and, unless the amount is 0 (a free charge), a cost entry of the new
  category `fuel` for the vehicle (title "Tanken <station>" or "Laden ..." in the base language, payee = station, paid by
  `paidByUserId`, default the caller). **The book**: `bookId` of the request (an open book, else 400 on `bookId`, also for a
  free fill), else the vehicle's own `costBookId` while that book is open, else the default book; `splitMode` is the one
  asked for, else the split of the book the entry lands in (it used to be `ownership` always). The DTO carries `bookId`
  and `bookName` of the cost entry (null for a free fill). **PATCH** moves the reading with date and
  odometer and keeps the cost entry in step for amount, currency, date, station (title and payee, the unit decides the
  title too), payer, split and book (`bookId` moves the entry as `PATCH /costs/{id}` does, resetting a tax class the new
  book cannot have; the book it is in already is always accepted; on a free fill it changes nothing, and a fill that starts
  costing in the same request is booked into it; made free it loses the entry; costing again gets a new one in the vehicle's
  or default book; an entry somebody deleted is not brought back by other changes). **The fill owns what it booked**: on the cost entry (`PATCH|DELETE /costs/{id}`) a
  change of amount, currency, date or device (`assetId`, which would break the link to the fuel log and the vehicle's
  statistics) and a delete are a 409 `conflict` (message names the fuel log, `details.fuelLogId`;
  repeating the current values is fine, so is every other field: category, title, notes, payee, payer, split, deductible,
  room, defect, service log entry, receipts) and `CostEntry.fuelLogId` points back (null for any other entry, and once
  the fill is gone the entry is free). The fill passes `{fuelLogId}` to `updateCost` to move amount, currency and date (its
  device is the vehicle's and is never sent), and lets go of the entry (`cost_entry_id` null)
  before it deletes it. Title and payee of the entry are rewritten by a change of station or unit only while each still
  equals what the fill wrote last time (`writtenNames`), so a title edited on the cost entry stays; the two are judged apart. **DELETE** removes the reading and the cost entry with its receipts. A fill itself
  takes no attachments, comments or document links: receipts go on its cost entry. Consumption is the full-to-full method (`fuelStretches`): a full fill
  closes a stretch from the previous full fill, partial fills in between are added up, a fill flagged `missedPrevious`
  starts the chain again, litres and kWh are separate chains; the DTO carries `pricePerUnitMinor` (a rate in minor
  units, not an amount), and on a closing fill `distance`, `consumptionPer100` and `costPerDistanceMinor` (unknown when an
  amount in the stretch is in another currency), worked out from the whole log whatever page is asked for.
- **Statistics** (`GET /assets/{id}/vehicle/stats?year=`, all time without a year; `vehicles/stats.ts`, distance maths in
  `lib/vehicles/stats.ts`): `distance` and `distanceByMonth` from the odometer readings (a stretch between two readings
  counts evenly for the days after the first up to the second, so a mid-month reading splits the stretch; nothing before
  the first or after the last reading; a reading lower than the one before adds nothing), `costs` (the vehicle's cost
  entries that count as an expense, in the household currency: an entry in another currency counts by the conversion frozen with it, a group book's entry by
  what the household's members bear of it, both by category; `otherCurrencyCount` is the entries of another currency **without** a conversion, a group
  book's included, which are in no total),
  `costPerDistanceMinor`, `consumption` per unit (average weighted by distance and the last ten, over the stretches closed
  in the period), `priceTrend` (last 24 fills), the mounted `tireSet` and `nextTasks` (at most five, from
  `getUpcomingTasks(ctx, {assetId})`, the dashboard's selector). `GET /costs/summary` takes `assetId` too: everything in
  it is then that asset's alone.
- **3D model** (`vehicle_models`, 1:1 on the asset with `asset_id` as the key, `ON DELETE CASCADE`, migration `0033_vehicle_models`;
  `vehicles/model.ts`, the pure check `vehicles/model-file.ts`, contract `api/schemas/vehicle-models.ts`, handlers
  `handlers/vehicleModels.ts`): the household uploads a **binary glTF 2 (`.glb`)** per vehicle, **no model ships with the app**, and says
  which nodes of it belong to which part; the Garage's viewer (three.js) shows the car and moves the parts apart. The row holds `sha256`,
  `path` (`ab/<sha256>`), `size`, the cleaned `filename` (ends in `.glb`), `nodes` (JSON: the node names read from the file at upload,
  so no request opens it) and `part_map` (JSON: part -> node names), plus the usual timestamps. The file is stored once by sha256 in the
  files directory through `putCheckedFile` (`files/store.ts`, no sniffing, no re-encoding; `sniffMime` and `putFile` are unchanged,
  so a `.glb` is **never** an attachment: `POST /attachments` answers 415 `unsupported_type`). `attachments.isShaReferenced` also asks
  `vehicle_models`, so the orphan sweep (`startFileSweeper`) and `deleteIfUnreferenced` keep a file a model uses and release it when
  none does; replacing or deleting a model, and deleting the vehicle (`deleteAsset`, cascade plus a background release), release the
  old file the way attachments do (a file younger than a minute stays for the daily sweep); two vehicles with the same file share one
  stored file. **Endpoints** (all under the vehicle-only rule: a read of another kind is a 404, a write a 400, a missing asset a 404;
  a vehicle without a model is a 404 for GET, file, PATCH and DELETE): `PUT /assets/{id}/vehicle/model` (`vehicleModelPut`, `write`,
  multipart with one `file`, `maxBodyBytes` 26 MiB like an upload; stores or replaces, answers 200 with the model, `nodes` included),
  `GET` (`vehicleModelGet`, `read`: `{filename, size, sha256, nodes, parts, fileUrl, createdAt, updatedAt}`, `parts` always with all five
  keys), `GET .../model/file` (`vehicleModelFile`, `read`, binary `model/gltf-binary`: `fileResponse` with `MODEL_MIME`, nosniff, the
  restrictive CSP with `sandbox`, `Cross-Origin-Resource-Policy: same-origin`, `Content-Disposition: attachment` (`fetch()` ignores it;
  an address opened in a tab saves the file), ETag = `"<sha256>"` with 304, and **`Cache-Control: private, no-cache`, not `immutable`**:
  the address stays the same when the vehicle gets another model, so the browser asks every time and the ETag makes it a 304),
  `PATCH` (`vehicleModelPatch`, `write`, `{parts}`: replaces the map; request limit 4 MiB, the 5000 names of 200 characters of 4 bytes there can be) and `DELETE` (`vehicleModelDelete`, `write`, 204).
  `GET /assets/{id}/vehicle` carries `model: {filename, size, updatedAt} | null` (optional in the schema: a server from before leaves it
  out; the asset DTO is unchanged). **The file check** (`checkModelFile`, bytes -> `{ok, nodes}` or `{ok: false, code, extension?}`; the
  upload answers a refusal as 400 `invalid_request` on `file` in the shape of the odometer refusal: `details.code` one of
  `VEHICLE_MODEL_REFUSAL_CODES`, `details.field` `file`, `details.extension` for `unsupported_extension`, besides the English field
  error `details.body.fieldErrors.file`, which is no contract; `too_large` is a 413 like an attachment's, a body over the request limit
  a 413 without `details`; `vehicleModelRefusalDetailsSchema`). It never trusts the file, reads nothing proportional to a number before
  comparing it with the real length, walks nothing but the lists it names (no mesh, no material; of the BIN chunk only the headers of
  embedded images) and runs the rules in this order: `too_large` (over 25 MiB, `DEFAULT_MAX_BYTES`), `not_glb` (under 12 bytes or magic is
  not `glTF`), `unsupported_container_version` (not 2), `length_mismatch` (the declared length is not the file's: cut off or bytes after the
  end), `chunk_out_of_bounds`, `first_chunk_not_json`, `unexpected_chunk` (anything after the JSON chunk but one BIN chunk: a loader reads
  the **last** JSON or BIN chunk, so a second one would show something other than what was checked), `json_too_large` (JSON chunk over
  4 MiB; a JSON text grows about forty times when parsed, so the cap bounds what a hostile file can cost), `invalid_json` (not UTF-8, not
  JSON, or not an object), `unsupported_gltf_version` (`asset.version` not `2.x`; **so a file with no usable `asset` is this, not
  `invalid_json`, and the version is read before the lists below**), then `invalid_json` again for the shape of the lists (Zod,
  `structureSchema`: `buffers`, `bufferViews`, `images`, `accessors` and `nodes` must be arrays of objects or absent; `textures`,
  `meshes`, `materials`, `extensionsUsed` and `extensionsRequired` arrays or absent. three's loader indexes `json.buffers[i]`, which an
  object with numeric keys answers like a list, so anything else would hide a `uri` or a second buffer from the checks below), then
  `external_data` (any `uri` on a buffer or an image, **`data:` ones included**, or a second buffer: `connect-src 'self'` stops the fetch
  of a data URI that a loader makes, and everything must live in the BIN chunk), `unsupported_extension` (`KHR_draco_mesh_compression` or
  `KHR_texture_basisu` listed as used or required, `EXT_meshopt_compression` required or on a buffer view that really carries it; only
  listed as used with nothing compressed it is fine; `details.extension` names the first of the three in that order), and then the rules
  that bound what a loader allocates (a 4 MiB JSON can ask for gigabytes with `count: 700000000` and no buffer view, which the loader
  allocates without any bound): **`sparse_accessor`** (any accessor with `sparse`: refused outright), **`invalid_accessor`** (every
  buffer view must be `buffer: 0` with `byteOffset + byteLength` inside the BIN chunk's real length, so buffer views without a BIN chunk
  are refused; every accessor must have an integer `bufferView` that exists, a known `componentType` (5120-5123, 5125, 5126) and `type`
  (SCALAR, VEC2-4, MAT2-4), an integer `count`, and `byteOffset + (count - 1) * stride + element` (`count * element` without a
  `byteStride`; a stride below the element size is refused) inside its view's `byteLength`; `min` and `max`, when present, are lists of
  at most 16 finite numbers; every number is a safe non-negative integer and the arithmetic is BigInt, so nothing overflows or goes
  through NaN; the matrix padding of glTF is not counted: the check is a lower bound, not an interpreter), **`invalid_image`** (every
  image must be on a buffer view and be a **PNG or a JPEG** whose size can be read from the header: the PNG `IHDR`, or the JPEG
  SOF marker within 512 segments, nothing is decoded; any other format, WebP included, a cut header or a size of 0 is refused) and
  **`image_too_large`** (over `MAX_MODEL_IMAGE_SIDE` = 8192 pixels on a side, or `MAX_MODEL_IMAGE_PIXELS` = 64 Mi (67,108,864) pixels
  summed over all images). **Why**: the app's CSP forbids WebAssembly and workers made from a
  blob, which every one of these decoders needs, so such a model could never be shown; refusing it at upload says so at once. The check
  also returns the **node names**: `nodes[].name` in file order, each once (the first of equal names), none empty **after trimming**
  (a name of only whitespace is skipped: the viewer drops it, so it could never be matched) or without text, cut to
  200 characters (`MAX_MODEL_NODE_NAME_LENGTH`, by code point), at most 5000 (the first ones; a model with more has the rest left out of
  the list, so they cannot be assigned). A viewer's loader changes names (three.js replaces spaces and drops `.:/[]`, and applies a node's
  `extras` after its name, so `extras: {"name": ...}` would replace it in `userData.name`), so the viewer takes the name from the glTF
  JSON through the loader's `associations` (see "3D viewer" in `garage.md`). **Part map** (`VEHICLE_MODEL_PARTS`: `wheels`, `engine`, `energy`, `body`,
  `accessories`): `PATCH` replaces it whole (a part left out is empty), a node name is in one part at most and once (400 on `parts`),
  every name must be one of `nodes` of the stored model, matched exactly (400 on `parts` that says how many are not; per part at most
  5000 names of 1-200 characters, unknown parts and keys are a 400 on the schema). **Replacing** the file keeps the map when every name
  in it is a node of the new file (an empty map always is), else the map starts empty; `createdAt` stays, `updatedAt` moves. A refused
  upload changes nothing (the check runs before anything is stored, and after the vehicle rule); the vehicle is checked again **inside
  the transaction** that writes the row (deleted meanwhile: 404, no longer a vehicle: 400), and a file written for a request that then
  fails (either of those, or a database error) is taken back at once (`discardUnusedFile`, without the one-minute grace of the sweep)
  unless another row or attachment uses the same bytes. **Not supported on purpose**: Draco,
  meshopt and Basis Universal compression (WebAssembly, see above), external or `data:` buffers and images, `.gltf` with side files,
  more than one buffer, sparse accessors, accessors without a buffer view, images other than PNG and JPEG, glTF 1; a model per household or per kind (it is the vehicle's); an upload through the MCP server (`get_vehicle`
  says whether there is one: `model3d {filename, size}`, nothing more). The backup covers it: the row is in the database copy and
  `mirrorFiles` copies every stored file of the files directory, models included. `scripts/docker-smoke.sh` stores a model built in the shell on the
  image, reads it back byte for byte and checks the refusal of a PNG and of a model sent as an attachment.
- **Task templates** (`lib/vehicles/templates.ts`, pure, titles are Paraglide messages in the given
  locale): winter and summer tires (yearly calendar, October/April 15th, `earlyDays` 14, preparation
  "Garagentermin buchen" 28 days ahead), service (`counter_delta` on the odometer, 15000 km / 10000 mi,
  `orEvery` 12 months), MFK (`one_off`; `suggestMfkDate` = 4, 7, then every 2 years after the first
  registration), vignette (yearly, end of January), vehicle tax (yearly, payment), brake fluid and
  air-conditioning service (every 2 years). Each returns `{id, task, preparations}`: the frontend sends
  `task` to `POST /tasks`, then each preparation to `POST /tasks/{id}/preparations`. `task` carries the mark
  `externalSource: "vehicle_template"`, `externalRef: "<asset id>:<template id>"` (the pair is unique on the server).

- **Notes as Markdown**: the `notes` of vehicle details (`GET|PUT /assets/{id}/vehicle`), tire sets (list included) and fuel log entries
  (list included) and the `notes` of the asset itself and the service log's `descriptionMd` (an asset's list) are answered with
  `notesHtml` / `descriptionHtml`; see "Notes and descriptions as Markdown" in `parts-defects-comments.md`.

## In the web app

- **Vehicles in the web app** live in the Garage (`/garage`, `/garage/<id>`, see "Garage"); `/assets/<id>` of a vehicle forwards there
  and vehicles are not listed in the inventory. The page of a car is the cards of `components/vehicles/` under a part menu:
  `VehicleCard` (odometer with its own "record" dialog, details, cost book; Papers), `OdometerHistoryCard` (Service; delete is offered for every reading; a reading that belongs to
  a completion, service log entry, fuel log entry or tire change is a 409 whose `details.source` is worded by `readingOwner`),
  `TireSetsCard` (Tires; sets with tread and age warnings, mount, measure, retire), `FuelLogCard` (Energy, anchor `#fuel-log`; consumption and
  price trends as `Sparkline`, a small SVG without a chart library; `offerReceipt`, off for an archived car, adds "Tankbeleg einreichen" next to "add
  fill", which opens the receipt form of the queue, see `costs-ui.md`) and `VehicleCostsCard` (Overview; `/assets/{id}/vehicle/stats` per year,
  links to `/costs?asset=`). The odometer reading and its "record" dialog (`OdometerDialog`) are in the page header too. The asset form takes the vehicle details
  (`PUT /assets/{id}/vehicle` after the asset; vehicles have no room picker) and returns to the Garage.
- **Accessories in the web app**: the Garage lists a car's accessories in its Accessories panel (see "Garage"). The asset form
  (`AssetForm`) has a **"Gehört zu Fahrzeug"** picker (`FieldSelect` with "Kein Fahrzeug" for `parentAssetId: null`) for every
  kind except `vehicle`; it is shown only when the household has a vehicle to choose (`vehicleChoices`, `lib/garage/accessories.ts`:
  the vehicles that are not archived, the car the asset belongs to even when archived and marked so, never the asset itself) or
  the asset is linked already. A new asset always sends `parentAssetId`, an edit only when it changed (`null` for a vehicle; a save of something else never writes a link somebody changed meanwhile), so **turning a linked asset into a
  vehicle clears the link in the same request** (a hint says so) instead of meeting the 400 on `kind`. A refusal on
  `parentAssetId` is a field error under the picker (a fixed sentence: the English text is no contract), a refusal on `kind`
  names what the vehicle still holds through `vehicleKindError`, which knows "accessories" and "3D model" as well (`HELD`, `lib/vehicles/kind-error.ts`: the English words
  the server puts in its message, each onto a Paraglide message; a word it does not know stays as the server wrote it). The device page
  (`/assets/<id>`) shows "Zubehör für «car»" next to the room in its header, a link to `garageHref(parentAssetId,
"accessories")`; the facts card does not list the room and so not the car either. The inventory and the room page show the
  car's name in a row's subtitle after the room (`AssetRow`); the inventory has no filter for it.
- **The 3D model in the web app**: the Garage's stage shows it and moves the parts of the car out when a row of the part menu is
  hovered, a dialog uploads, assigns and deletes it; see "3D viewer" in `garage.md` (the viewer core `lib/garage/viewer/`, the part map
  between the menu and the five model parts, the wording of every refusal, why the CSP did not change and why the service worker does not
  precache the chunk). The page reads the model with `loadVehicleModel` only when `GET /assets/{id}/vehicle` says `model` is not null.
- **Odometer readings in forms**: `VehicleReading` (`lib/vehicles/odometer-state.svelte.ts`) loads a vehicle's unit and newest
  reading for a dialog and `OdometerReadingField` prefills it (not with `prefill={false}`, the fuel receipt's form, where the typed reading is
  required); an unchanged or empty field sends no reading. A task that counts on the
  odometer asks for it when completed: `CompleteButton` asks `odometerAssetOf(task)` (the dashboard's `odometerAssetId`, else the
  trigger; only a task that has neither is fetched, and a failed lookup completes plainly) and opens `CompleteOdometerDialog`, whose
  reading goes along as `counterValue`; the "with note" dialog has the same field. Odometer fields read "95.000", "95,000" and
  "95'000" as 95000 (`parseOdometerValue`), amounts, litres and millimetres keep their decimals (`parseDecimalInput`). Limits in
  messages go through `formatNumber`, never `toLocaleString("en")`. A refused reading is recognised by `refusedReading(err, field)`
  (`lib/vehicles/odometer-error.ts`) from `details.code` and `details.reading` (`odometerRefusalDetailsSchema`), never from the
  English message, and `refusedMessage` names the reading in the way for `lower_than_previous` and `higher_than_next`. Only the record
  dialog (`POST /assets/{id}/odometer`) can send `force`, so only it offers "save anyway", for both codes; the other forms
  (completion, fuel log, tire mount and tread, service log) show the explanation.
- **Serial number and barcode** (`assets.serialNumber`, `assets.barcode`, free text of up to 120 and 200 characters, neither unique: two smoke detectors of one
  model share the barcode of their packaging) are asked for devices in "Weitere Angaben", shown among the facts and found by the search (see "Search"),
  `GET /assets?q=` and the filter of the inventory, all three however they are written (`codeKey` in `lib/code-key.ts`, letters and digits only; `plateKey` is the same). They never reach guests, the emergency page or the calendar. Assets take `barcode` since the feature name
  `assetBarcode` (`GET /household`): the request schemas are strict, so an app sends it only to a server that lists the name.
- **Forms hold essentials and one closed "Weitere Angaben"** (`ui.md`, "Forms"; the same fields in the same order on the web and both apps, `filled` /
  `summary` / "invalid opens it" from one tested function per form): the new-vehicle asset form (name, make, model; the rest incl. papers, tires, units and
  the cost book with a summary in `lib/assets/form-more.ts` / `VehicleFormMore.kt`), tire set (season, brand, size; `lib/vehicles/tire-more.ts` /
  `TireFormMore.kt`), fuel log entry (`fuel-more.ts` / `FuelFormMore.kt`, the section's summary says who paid and how it is split). The dialogs and
  screens pass `dirty` (a changed form asks before it closes). In the odometer dialog "save anyway" is a visible button in the warning row on the web and
  in the iOS sheet. The apps do not take the vehicle details in the asset form and have no room picker for a vehicle.
- **Tire change offer**: `completeTask` hands the task the server answers with to `tireOffers` (`lib/vehicles/tire-offer.svelte.ts`);
  if `tireChange(task)` (`tire-task.ts`) says it is a tire change, `TireMountOffer` (in the app layout) offers to mount a set. The
  template mark decides (`tires_winter` / `tires_summer`, any other template never offers); an unmarked task is judged by its title
  ("Reifenwechsel", "Radwechsel", "Winterreifen aufziehen", ...). The mount dialogs take the mounted set's `mountedOn` as the minimum
  date (`mountedSince`) and word the server's 400 on `date`.
- **Setting up a vehicle's tasks**: "Termine einrichten" (`lib/vehicles/setup.ts`, `vehicle-setup-dialog.svelte`) creates the
  templates of `lib/vehicles/templates.ts` through the API, task first, then its preparations, each template with its own progress
  and error. Every template task carries the mark `externalSource: "vehicle_template"`, `externalRef: "<asset id>:<template id>"`
  (`lib/vehicles/template-mark.ts`); the server keeps that pair unique, so on a 409 the task that holds the mark is read (`GET /tasks` with `externalSource`,
  `externalRef` and `includeArchived`, the client's `findMarked`): archived, finished (a one-off that was completed or skipped) or
  moved to another device means the vehicle had the template before, and the creation retries with `:<n>` appended; a task that is
  still there means none is made and the template shows "already there" (`TemplateRun.state` `exists`, the page reloads); a holder
  that is gone by now gets the same mark again. `findExistingTask` finds what a vehicle has already by the mark, and only
  a task without a readable mark by likeness (title in either language, odometer counter, an inspection on a date), so nothing is
  offered twice. A mark is readable (`templateOfMark`) when it names one of `VEHICLE_TEMPLATE_IDS` (defined in `template-mark.ts`,
  re-exported by `templates.ts`); one that names another template counts as unreadable here and in the tire change offer. A new vehicle opens that dialog once through `?termine=1` (on its Garage page).
- **Costs of a vehicle**: `/costs?asset=` passes the device on to the summary (`costsSummaryQuery`; no other filter narrows its
  totals) and says so above it. A cost entry with `fuelLogId` has its amount, currency, date and device locked in the form (never sent by
  `buildUpdateBody`) with a link to the fuel log (`fuelLogHref`: the Energy part of the Garage, `#fuel-log`), and the detail page offers that link instead of delete; a 409 with
  `details.fuelLogId` that still arrives is worded (`fuelLogOfConflict`).
