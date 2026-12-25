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

- **Tables** (migration `0042`): `floor_plans` (a level: name, order), `floor_plan_rooms` (a **shape**: plan, room, `x`, `y`, `rotation`,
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
  room lists whatever was placed in it.
- **Contract**: `GET /floor-plans` answers whole plans (a home has one to three). Writing needs `write`. `features` has `floorPlans`. Sync topic
  `floorPlans` (the three tables, rooms, assets). Limits: 60 rooms a plan, 200 corners a room, 2 MiB a scan.
- **Not built**: drawing a room by hand, the 3D model of the scan (USDZ is not kept), MCP tools, plans on guest or emergency pages, tasks or
  defects on the plan.
