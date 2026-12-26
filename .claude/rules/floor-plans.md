---
paths:
  - "src/lib/floor-plans/**"
  - "src/lib/server/floor-plans/**"
  - "src/lib/server/api/handlers/floorPlans.ts"
  - "src/lib/api/schemas/floor-plans.ts"
  - "src/routes/api/v1/floor-plans/**"
  - "src/lib/components/floor-plans/**"
  - "src/routes/?app?/rooms/plan/**"
  - "mobile/shared/src/commonMain/kotlin/ch/orellbuehler/hauswart/feature/floorplan/**"
  - "mobile/iosApp/Hauswart/Features/FloorPlan/**"
  - "mobile/androidApp/src/androidMain/kotlin/ch/orellbuehler/hauswart/android/ui/floorplan/**"
---

# Floor plans

A plan of the home with the devices where they stand. The rooms are measured by the iPhone app (Apple's RoomPlan, LiDAR only); every
client shows the plan, places devices and arranges rooms.

- **Tables** (migration `0044`): `floor_plans` (a level: name, order), `floor_plan_rooms` (a **shape**: plan, room, `x`, `y`, `rotation`,
  `geometry` as JSON) and `floor_plan_assets` (the place of an asset, one at most: shape, `x`, `y`). Deleting a plan or a shape takes the places
  with it, never a room or an asset. A deleted room leaves its shape without a room (`room_id` null); it can be given another one.
- **Units**: whole millimetres and degrees, x to the right, y down, angles clockwise as seen (SVG's). `geometry` and the places are in the
  **shape's own system**; a point is turned by `rotation`, then moved by `x`, `y` (`toPlan` / `toShape` in `lib/floor-plans/geometry.ts`), so moving a
  shape takes everything in it along. Clients turn in steps of 90°, the API takes any whole degree.
- **`POST /floor-plans/scan`** is the only way rooms get onto a plan: one transaction, an existing plan (`planId`) or a new one (`name`), per
  room `roomId`, `newRoom` or neither, and the devices to place (`assetId` or `newAsset`, created as a `device` in that room). It takes the
  `Idempotency-Key`, so the app can queue a scan made without a connection. A room that has a shape gets the new one (same id) and moves to
  this plan; its other devices keep their places. For that the **client** hands over the new geometry in the old shape's system.
- **A place is always on the floor**: the server moves a point outside to the nearest edge (`onFloor`), also the kept places of a smaller new shape.
- **Place and room agree.** Placing an asset moves it to the shape's room. An asset is listed on a plan only while it belongs to that room, is not
  archived and is no vehicle: when its room changes elsewhere it leaves the plan by itself, the stored place waits until it returns or is
  placed again. Giving a shape another room moves the assets that stand in it (409 `room_on_plan` when that room has a shape). A shape without a
  room lists whatever was placed in it; so that no device that has moved away shows up there again, the waiting places of a shape are deleted when it
  stops standing for its room (`forgetPlacesOfOthers`: the room is deleted, or the shape gets another room or none).
- **Contract**: `GET /floor-plans` answers whole plans (a home has one to three). Writing needs `write`. `features` has `floorPlans`. Sync topic
  `floorPlans` (the three tables, rooms, assets). Limits: 60 rooms a plan, 200 corners a room, 2 MiB a scan.
- **Not built**: drawing a room by hand, the 3D model of the scan (USDZ is not kept), MCP tools, plans on guest or emergency pages, tasks or
  defects on the plan.

## UI (web)

- **Page** `/rooms/plan`, reached from the header button of `/rooms`; the nav entry is Rooms. The address says what is shown: `?plan=<id>` a plan
  (else the first), `?room=<planRoomId>` one shape, `?asset=<assetId>` the shape the device stands in, or that of its room when it is not placed,
  with the device marked (`viewOf`, `floorPlanHref`). The load reads the address in `untrack`, so going from room to room fetches nothing. On
  phones the header arrow leads from a room back to its plan (`back-target.ts`).
- **Drawing** (`components/floor-plans/floor-plan-drawing.svelte`, pure math in `lib/floor-plans/drawing.ts`): inline SVG in plan millimetres.
  Text, dots and markers keep their pixel size; walls are 100 mm, kept between 2 and 7 px. A door or opening of another shape within 300 mm
  cuts the wall too, and a door two rooms have is drawn once. Smaller shapes are painted on top, so one dropped onto a larger one stays in
  reach. A room's name and area shrink, lose the area, are cut short or are left out rather than cross a wall.
- **One room**: numbered markers, spread apart and kept on the floor, match the list of placed devices; a second list has the room's devices
  without a place (no vehicles, no archived ones). Placing and moving: a hint bar, then a tap (or arrows and Enter) on the drawing; the point is
  turned into the shape's system and clamped with `onFloor`. Cancel or Escape ends it, a failed save keeps it open.
- **Arranging** (whole plan): drag (`touch-action: none` on the drawing only then), arrows 100 mm (Shift 10 mm), turns by 90° about the shape's
  visible middle. The view holds still meanwhile. `Arrangement` (`lib/floor-plans/arrange.svelte.ts`) shows a change at once, saves in order, one
  PATCH for a run of arrow keys (600 ms), and puts the old place back when a save fails.
- **Menu** (`write`): assign a room or none (rooms on a plan are disabled; a 409 reads the plans again), take the room off the plan, rename and delete the
  plan. The room actions are about the room shown, or the one chosen while arranging.
- **Elsewhere**: the room page has a card with the shape (`RoomPlanCard`), a device that stands on a plan a link to it (`AssetPlanLink`). Both
  read the plans with `loadFloorPlans`: a failed read does not fail the page, the card or line says so and offers a retry.
