import { z } from "zod";
import {
  ASSET_KINDS,
  FLOOR_PLAN_OBJECT_KINDS,
  FLOOR_PLAN_OPENING_KINDS,
} from "../enums";
import { polygonArea } from "../../floor-plans/geometry";
import {
  atLeastOne,
  idSchema,
  isoTimestampSchema,
  nullableText,
  paginated,
  paginationQuerySchema,
} from "./common";
import { ROOM_NAME_MAX } from "./rooms";

export const FLOOR_PLAN_NAME_MAX = 100;
/** Shapes one scan may bring and one plan may hold. */
export const FLOOR_PLAN_MAX_ROOMS = 60;
export const FLOOR_PLAN_MAX_CORNERS = 200;
const MAX_WALLS = 200;
const MAX_OPENINGS = 100;
const MAX_OBJECTS = 200;
const MAX_ASSETS = 200;
/** A coordinate, 200 m to either side of the origin. */
const MAX_MM = 200_000;
/** A tenth of a square metre: a smaller floor is a scan that went wrong. */
const MIN_AREA_MM2 = 100_000;
/** Request limit of a scan: `FLOOR_PLAN_MAX_ROOMS` rooms with far more corners and furniture than a home has. */
export const FLOOR_PLAN_MAX_REQUEST_BYTES = 2 * 1024 * 1024;

const mm = z.number().int().min(-MAX_MM).max(MAX_MM);
const lengthMm = z.number().int().min(0).max(MAX_MM);
const degrees = z.number().int().min(0).max(359);

export const floorPlanPointSchema = z
  .object({ x: mm, y: mm })
  .meta({ id: "FloorPlanPoint" });

export const floorPlanWallSchema = z
  .object({ x1: mm, y1: mm, x2: mm, y2: mm })
  .meta({ id: "FloorPlanWall" });

export const floorPlanOpeningSchema = z
  .object({
    kind: z.enum(FLOOR_PLAN_OPENING_KINDS),
    x1: mm,
    y1: mm,
    x2: mm,
    y2: mm,
  })
  .meta({ id: "FloorPlanOpening" });

export const floorPlanObjectSchema = z
  .object({
    kind: z.enum(FLOOR_PLAN_OBJECT_KINDS),
    /** The centre. */
    x: mm,
    y: mm,
    width: lengthMm,
    depth: lengthMm,
    rotation: degrees,
  })
  .meta({ id: "FloorPlanObject" });

export const floorPlanGeometrySchema = z
  .object({
    /** The corners of the floor in order; the last one is joined to the first. */
    floor: z.array(floorPlanPointSchema).min(3).max(FLOOR_PLAN_MAX_CORNERS),
    walls: z.array(floorPlanWallSchema).max(MAX_WALLS),
    openings: z.array(floorPlanOpeningSchema).max(MAX_OPENINGS),
    objects: z.array(floorPlanObjectSchema).max(MAX_OBJECTS),
    /** Height of the ceiling, when the scan measured it. */
    height: lengthMm.nullable(),
  })
  .meta({ id: "FloorPlanGeometry" })
  .describe(
    "The shape of a room, seen from above: millimetres in the shape's own system, x to the right, y down.",
  );
export type FloorPlanGeometry = z.infer<typeof floorPlanGeometrySchema>;

export const floorPlanAssetSchema = z
  .object({
    assetId: z.string(),
    name: z.string(),
    kind: z.enum(ASSET_KINDS),
    category: z.string().nullable(),
    x: mm,
    y: mm,
  })
  .meta({ id: "FloorPlanAsset" })
  .describe(
    "Where an asset stands, in the system of the shape it stands in (`FloorPlanRoom.geometry`).",
  );
export type FloorPlanAsset = z.infer<typeof floorPlanAssetSchema>;

export const floorPlanRoomSchema = z
  .object({
    id: z.string(),
    /** Null when the shape stands for no room (its room was deleted, or none was chosen). */
    roomId: z.string().nullable(),
    roomName: z.string().nullable(),
    x: mm,
    y: mm,
    rotation: degrees,
    geometry: floorPlanGeometrySchema,
    /** The floor in square metres, one decimal. */
    areaSqm: z.number(),
    assets: z.array(floorPlanAssetSchema),
    createdAt: isoTimestampSchema,
    updatedAt: isoTimestampSchema,
  })
  .meta({ id: "FloorPlanRoom" })
  .describe(
    "A room on a plan. A point of `geometry` is turned by `rotation` degrees (clockwise as seen, y pointing down) and then moved by `x`, `y`.",
  );
export type FloorPlanRoom = z.infer<typeof floorPlanRoomSchema>;

export const floorPlanSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    sortOrder: z.number().int(),
    rooms: z.array(floorPlanRoomSchema),
    createdAt: isoTimestampSchema,
    updatedAt: isoTimestampSchema,
  })
  .meta({ id: "FloorPlan" });
export type FloorPlan = z.infer<typeof floorPlanSchema>;

export const listFloorPlansQuerySchema = paginationQuerySchema;
export const listFloorPlansResponseSchema = paginated(floorPlanSchema);

const planName = z.string().trim().min(1).max(FLOOR_PLAN_NAME_MAX);

const geometryRequestSchema = z.strictObject({
  floor: z
    .array(z.strictObject({ x: mm, y: mm }))
    .min(3)
    .max(FLOOR_PLAN_MAX_CORNERS)
    .refine((floor) => polygonArea(floor) >= MIN_AREA_MM2, {
      error: "The floor has no area.",
    }),
  walls: z
    .array(z.strictObject({ x1: mm, y1: mm, x2: mm, y2: mm }))
    .max(MAX_WALLS)
    .default([]),
  openings: z
    .array(
      z.strictObject({
        kind: z.enum(FLOOR_PLAN_OPENING_KINDS),
        x1: mm,
        y1: mm,
        x2: mm,
        y2: mm,
      }),
    )
    .max(MAX_OPENINGS)
    .default([]),
  objects: z
    .array(
      z.strictObject({
        kind: z.enum(FLOOR_PLAN_OBJECT_KINDS),
        x: mm,
        y: mm,
        width: lengthMm,
        depth: lengthMm,
        rotation: degrees.default(0),
      }),
    )
    .max(MAX_OBJECTS)
    .default([]),
  height: lengthMm.nullable().default(null),
});

const scannedAssetSchema = z
  .strictObject({
    assetId: idSchema.optional(),
    newAsset: z
      .strictObject({
        name: z.string().trim().min(1).max(200),
        category: nullableText(100).optional(),
      })
      .optional(),
    x: mm,
    y: mm,
  })
  .refine((a) => (a.assetId === undefined) !== (a.newAsset === undefined), {
    error: "Give either assetId or newAsset.",
  });

const scannedRoomSchema = z
  .strictObject({
    roomId: idSchema.optional(),
    newRoom: z
      .strictObject({
        name: z.string().trim().min(1).max(ROOM_NAME_MAX),
        icon: nullableText(64).optional(),
      })
      .optional(),
    x: mm,
    y: mm,
    rotation: degrees.default(0),
    geometry: geometryRequestSchema,
    assets: z.array(scannedAssetSchema).max(MAX_ASSETS).default([]),
  })
  .refine((r) => r.roomId === undefined || r.newRoom === undefined, {
    error: "Give either roomId or newRoom, not both.",
  });

function unique(ids: (string | undefined)[]): boolean {
  const given = ids.filter((id) => id !== undefined);
  return new Set(given).size === given.length;
}

export const saveFloorPlanScanRequestSchema = z
  .strictObject({
    planId: idSchema.optional(),
    /** The name of the plan to make when `planId` is left out. */
    name: planName.optional(),
    rooms: z.array(scannedRoomSchema).min(1).max(FLOOR_PLAN_MAX_ROOMS),
  })
  .refine((b) => (b.planId === undefined) !== (b.name === undefined), {
    error: "Give either planId or name.",
    path: ["planId"],
  })
  .refine((b) => unique(b.rooms.map((r) => r.roomId)), {
    error: "A room can be scanned once per request.",
    path: ["rooms"],
  })
  .refine(
    (b) => unique(b.rooms.flatMap((r) => r.assets.map((a) => a.assetId))),
    { error: "An asset can stand in one place only.", path: ["rooms"] },
  );
export type SaveFloorPlanScanRequest = z.output<
  typeof saveFloorPlanScanRequestSchema
>;

export const updateFloorPlanRequestSchema = atLeastOne(
  z.strictObject({
    name: planName.optional(),
    sortOrder: z.number().int().min(0).max(100_000).optional(),
  }),
);
export type UpdateFloorPlanRequest = z.output<
  typeof updateFloorPlanRequestSchema
>;

export const floorPlanRoomParamsSchema = z.object({
  id: idSchema,
  planRoomId: idSchema,
});

export const updateFloorPlanRoomRequestSchema = atLeastOne(
  z.strictObject({
    roomId: idSchema.nullable().optional(),
    x: mm.optional(),
    y: mm.optional(),
    rotation: degrees.optional(),
  }),
);
export type UpdateFloorPlanRoomRequest = z.output<
  typeof updateFloorPlanRoomRequestSchema
>;

export const placeAssetRequestSchema = z.strictObject({
  planRoomId: idSchema,
  x: mm,
  y: mm,
});
export type PlaceAssetRequest = z.output<typeof placeAssetRequestSchema>;
