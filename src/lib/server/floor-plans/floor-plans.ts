import { and, asc, eq, inArray, isNull, max, ne, sql } from "drizzle-orm";
import type { AssetKind } from "#lib/api/enums.ts";
import {
  FLOOR_PLAN_MAX_ROOMS,
  type FloorPlanGeometry,
  type PlaceAssetRequest,
  type SaveFloorPlanScanRequest,
  type UpdateFloorPlanRequest,
  type UpdateFloorPlanRoomRequest,
} from "#lib/api/schemas/floor-plans.ts";
import { onFloor, type Point } from "#lib/floor-plans/geometry.ts";
import { createAsset } from "#lib/server/assets/assets.ts";
import {
  assets,
  floorPlanAssets,
  floorPlanRooms,
  floorPlans,
  rooms,
  type DB,
} from "#lib/server/db.ts";
import { paginateArray } from "#lib/server/pagination.ts";
import { forgetPlacesOfOthers } from "#lib/server/floor-plans/places.ts";
import { createRoom } from "#lib/server/rooms/rooms.ts";
import {
  conflict,
  invalidField,
  notFound,
  type ServiceContext,
} from "#lib/server/service.ts";

type Db = Pick<ServiceContext, "db">;
type PlanRow = typeof floorPlans.$inferSelect;
type ShapeRow = typeof floorPlanRooms.$inferSelect;

export interface PlacedAsset {
  assetId: string;
  name: string;
  kind: AssetKind;
  category: string | null;
  x: number;
  y: number;
}
export interface PlanRoomRecord extends ShapeRow {
  roomName: string | null;
  assets: PlacedAsset[];
}
export interface FloorPlanRecord extends PlanRow {
  rooms: PlanRoomRecord[];
}

/**
 * An asset shows where it was placed only while it belongs to that room: one that moved to another room (its form, an
 * import) leaves the plan by itself and is back in its place when it returns.
 */
function shapesOf(ctx: Db, planIds: string[]): Map<string, PlanRoomRecord[]> {
  const byPlan = new Map<string, PlanRoomRecord[]>();
  if (planIds.length === 0) return byPlan;
  const shapes = ctx.db
    .select({ shape: floorPlanRooms, roomName: rooms.name })
    .from(floorPlanRooms)
    .leftJoin(rooms, eq(floorPlanRooms.roomId, rooms.id))
    .where(inArray(floorPlanRooms.planId, planIds))
    // the rooms of one scan are stored within a millisecond: the row id keeps the order they were scanned in
    .orderBy(asc(floorPlanRooms.createdAt), sql`"floor_plan_rooms"."rowid"`)
    .all();
  const placed = ctx.db
    .select({
      planRoomId: floorPlanAssets.planRoomId,
      assetId: assets.id,
      name: assets.name,
      kind: assets.kind,
      category: assets.category,
      roomId: assets.roomId,
      x: floorPlanAssets.x,
      y: floorPlanAssets.y,
    })
    .from(floorPlanAssets)
    .innerJoin(assets, eq(floorPlanAssets.assetId, assets.id))
    .where(and(isNull(assets.archivedAt), ne(assets.kind, "vehicle")))
    .orderBy(asc(assets.name), asc(assets.id))
    .all();
  for (const { shape, roomName } of shapes) {
    const record = {
      ...shape,
      roomName,
      assets: placed
        .filter(
          (a) =>
            a.planRoomId === shape.id &&
            (shape.roomId === null || a.roomId === shape.roomId),
        )
        .map(({ planRoomId: _, roomId: __, ...asset }) => asset),
    };
    byPlan.set(shape.planId, [...(byPlan.get(shape.planId) ?? []), record]);
  }
  return byPlan;
}

function withShapes(ctx: Db, plans: PlanRow[]): FloorPlanRecord[] {
  const shapes = shapesOf(
    ctx,
    plans.map((p) => p.id),
  );
  return plans.map((p) => ({ ...p, rooms: shapes.get(p.id) ?? [] }));
}

export function listFloorPlans(
  ctx: Db,
  page: { cursor?: string; limit: number },
) {
  const all = ctx.db
    .select()
    .from(floorPlans)
    .orderBy(
      asc(floorPlans.sortOrder),
      asc(floorPlans.createdAt),
      asc(floorPlans.id),
    )
    .all();
  const paged = paginateArray(all, page.cursor, page.limit);
  return { ...paged, items: withShapes(ctx, paged.items) };
}

function planRow(ctx: Db, id: string): PlanRow {
  const plan = ctx.db
    .select()
    .from(floorPlans)
    .where(eq(floorPlans.id, id))
    .get();
  if (!plan) throw notFound("Floor plan");
  return plan;
}

export function getFloorPlan(ctx: Db, id: string): FloorPlanRecord {
  return withShapes(ctx, [planRow(ctx, id)])[0];
}

function shapeRow(ctx: Db, id: string, planId?: string): ShapeRow {
  const shape = ctx.db
    .select()
    .from(floorPlanRooms)
    .where(eq(floorPlanRooms.id, id))
    .get();
  if (!shape || (planId !== undefined && shape.planId !== planId)) {
    throw notFound("Room on the floor plan");
  }
  return shape;
}

function shapeOfRoom(ctx: Db, roomId: string): ShapeRow | undefined {
  return ctx.db
    .select()
    .from(floorPlanRooms)
    .where(eq(floorPlanRooms.roomId, roomId))
    .get();
}

function assertRoom(ctx: Db, roomId: string, field: string) {
  const room = ctx.db
    .select({ id: rooms.id })
    .from(rooms)
    .where(eq(rooms.id, roomId))
    .get();
  if (!room) throw invalidField(field, "Room does not exist");
}

/** Writes the place and moves the asset into the room the shape stands for. */
function place(
  ctx: Db,
  shape: { id: string; roomId: string | null; geometry: FloorPlanGeometry },
  asset: { id: string; roomId: string | null },
  point: Point,
) {
  const at = onFloor(shape.geometry.floor, point);
  ctx.db
    .insert(floorPlanAssets)
    .values({ assetId: asset.id, planRoomId: shape.id, ...at })
    .onConflictDoUpdate({
      target: floorPlanAssets.assetId,
      set: { planRoomId: shape.id, ...at },
    })
    .run();
  if (shape.roomId !== null && shape.roomId !== asset.roomId) {
    ctx.db
      .update(assets)
      .set({ roomId: shape.roomId })
      .where(eq(assets.id, asset.id))
      .run();
  }
}

/** The asset, when it exists; a vehicle has no room and so no place. */
function placeable(ctx: Db, assetId: string) {
  const asset = ctx.db
    .select({ id: assets.id, kind: assets.kind, roomId: assets.roomId })
    .from(assets)
    .where(eq(assets.id, assetId))
    .get();
  if (asset?.kind === "vehicle") {
    throw invalidField("assetId", "A vehicle has no place on a floor plan");
  }
  return asset;
}

/**
 * Stores what a scan measured, in one transaction: the plan (a new one when only a name is given), rooms and devices that
 * do not exist yet, the shapes and the places. A room that is on a plan already gets the new shape and moves to this plan;
 * its devices keep their places, brought back onto the floor where the new one is smaller.
 */
export function saveScan(
  ctx: ServiceContext,
  input: SaveFloorPlanScanRequest,
): FloorPlanRecord {
  return ctx.db.transaction((tx) => {
    const inner = { ...ctx, db: tx as unknown as DB };
    const planId = input.planId
      ? planRow(inner, input.planId).id
      : inner.db
          .insert(floorPlans)
          .values({ name: input.name as string, sortOrder: nextOrder(inner) })
          .returning({ id: floorPlans.id })
          .get().id;
    for (const scanned of input.rooms) {
      if (scanned.roomId) assertRoom(inner, scanned.roomId, "rooms");
      const roomId = scanned.newRoom
        ? createRoom(inner, scanned.newRoom).id
        : (scanned.roomId ?? null);
      const values = {
        planId,
        roomId,
        x: scanned.x,
        y: scanned.y,
        rotation: scanned.rotation,
        geometry: scanned.geometry,
      };
      const known = roomId ? shapeOfRoom(inner, roomId) : undefined;
      const shape = known
        ? inner.db
            .update(floorPlanRooms)
            .set(values)
            .where(eq(floorPlanRooms.id, known.id))
            .returning()
            .get()
        : inner.db.insert(floorPlanRooms).values(values).returning().get();
      if (known) bringBackOntoFloor(inner, shape);
      for (const item of scanned.assets) {
        const asset = item.newAsset
          ? createAsset(inner, {
              kind: "device",
              name: item.newAsset.name,
              category: item.newAsset.category ?? null,
              roomId,
              showOnEmergency: false,
            })
          : placeable(inner, item.assetId as string);
        if (!asset) throw invalidField("rooms", "Asset does not exist");
        place(inner, shape, asset, item);
      }
    }
    const count = inner.db
      .select({ id: floorPlanRooms.id })
      .from(floorPlanRooms)
      .where(eq(floorPlanRooms.planId, planId))
      .all().length;
    if (count > FLOOR_PLAN_MAX_ROOMS) {
      throw invalidField(
        "rooms",
        `A floor plan holds at most ${FLOOR_PLAN_MAX_ROOMS} rooms`,
      );
    }
    return getFloorPlan(inner, planId);
  });
}

function nextOrder(ctx: Db): number {
  const last = ctx.db
    .select({ m: max(floorPlans.sortOrder) })
    .from(floorPlans)
    .get()?.m;
  return (last ?? -1) + 1;
}

function bringBackOntoFloor(ctx: Db, shape: ShapeRow) {
  const placed = ctx.db
    .select()
    .from(floorPlanAssets)
    .where(eq(floorPlanAssets.planRoomId, shape.id))
    .all();
  for (const p of placed) {
    const at = onFloor(shape.geometry.floor, p);
    if (at.x === p.x && at.y === p.y) continue;
    ctx.db
      .update(floorPlanAssets)
      .set(at)
      .where(eq(floorPlanAssets.assetId, p.assetId))
      .run();
  }
}

export function updateFloorPlan(
  ctx: Db,
  id: string,
  patch: UpdateFloorPlanRequest,
): FloorPlanRecord {
  planRow(ctx, id);
  ctx.db.update(floorPlans).set(patch).where(eq(floorPlans.id, id)).run();
  return getFloorPlan(ctx, id);
}

/** The shapes and places go with the plan; rooms and assets stay as they are. */
export function deleteFloorPlan(ctx: Db, id: string): void {
  planRow(ctx, id);
  ctx.db.delete(floorPlans).where(eq(floorPlans.id, id)).run();
}

/**
 * Moves or turns a shape, or says which room it stands for. The devices that stand in it follow it into the new room: they
 * are where they were, only the name on the shape was wrong.
 */
export function updatePlanRoom(
  ctx: Db,
  planId: string,
  id: string,
  patch: UpdateFloorPlanRoomRequest,
): PlanRoomRecord {
  return ctx.db.transaction((tx) => {
    const inner = { db: tx as unknown as DB };
    const shape = shapeRow(inner, id, planId);
    const roomId = patch.roomId;
    if (shape.roomId && roomId !== undefined && roomId !== shape.roomId) {
      forgetPlacesOfOthers(inner, shape.roomId);
    }
    if (roomId && roomId !== shape.roomId) {
      assertRoom(inner, roomId, "roomId");
      if (shapeOfRoom(inner, roomId)) {
        throw conflict("This room is on a floor plan already", {
          code: "room_on_plan",
        });
      }
      const standing = getPlanRoom(inner, planId, id).assets.map(
        (a) => a.assetId,
      );
      if (standing.length > 0) {
        inner.db
          .update(assets)
          .set({ roomId })
          .where(inArray(assets.id, standing))
          .run();
      }
    }
    inner.db
      .update(floorPlanRooms)
      .set(patch)
      .where(eq(floorPlanRooms.id, id))
      .run();
    return getPlanRoom(inner, planId, id);
  });
}

function getPlanRoom(ctx: Db, planId: string, id: string): PlanRoomRecord {
  const shape = shapesOf(ctx, [planId])
    .get(planId)
    ?.find((s) => s.id === id);
  if (!shape) throw notFound("Room on the floor plan");
  return shape;
}

export function deletePlanRoom(ctx: Db, planId: string, id: string): void {
  shapeRow(ctx, id, planId);
  ctx.db.delete(floorPlanRooms).where(eq(floorPlanRooms.id, id)).run();
}

export function placeAsset(
  ctx: Db,
  assetId: string,
  input: PlaceAssetRequest,
): PlacedAsset {
  return ctx.db.transaction((tx) => {
    const inner = { db: tx as unknown as DB };
    const asset = placeable(inner, assetId);
    if (!asset) throw notFound("Asset");
    const shape = inner.db
      .select()
      .from(floorPlanRooms)
      .where(eq(floorPlanRooms.id, input.planRoomId))
      .get();
    if (!shape) {
      throw invalidField("planRoomId", "Room is not on a floor plan");
    }
    place(inner, shape, asset, input);
    return inner.db
      .select({
        assetId: assets.id,
        name: assets.name,
        kind: assets.kind,
        category: assets.category,
        x: floorPlanAssets.x,
        y: floorPlanAssets.y,
      })
      .from(floorPlanAssets)
      .innerJoin(assets, eq(floorPlanAssets.assetId, assets.id))
      .where(eq(assets.id, assetId))
      .get()!;
  });
}

/** Takes the asset off the plan; it stays in its room. */
export function unplaceAsset(ctx: Db, assetId: string): void {
  const removed = ctx.db
    .delete(floorPlanAssets)
    .where(eq(floorPlanAssets.assetId, assetId))
    .returning({ id: floorPlanAssets.assetId })
    .all();
  if (removed.length === 0) throw notFound("Place on the floor plan");
}
