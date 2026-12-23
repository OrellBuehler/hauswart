import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  like,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { AssetKind } from "#lib/api/enums.ts";
import {
  QR_SLUG_LENGTH,
  type CreateAssetRequest,
  type UpdateAssetRequest,
} from "#lib/api/schemas/assets.ts";
import type { VehicleSummary } from "#lib/api/schemas/vehicles.ts";
import { codeKey } from "#lib/code-key.ts";
import { commentCountSql } from "#lib/server/comments/counts.ts";
import {
  assetHints,
  assetNotes,
  assets,
  rooms,
  serviceLog,
  tireSets,
  vehicleDetails,
} from "#lib/server/db.ts";
import { paginateArray } from "#lib/server/pagination.ts";
import {
  conflict,
  invalidField,
  isUniqueViolation,
  notFound,
  type ServiceContext,
} from "#lib/server/service.ts";
import { slugify, uniqueSlug } from "#lib/server/slug.ts";
import { storedVehicleData } from "#lib/server/vehicles/kind.ts";
import {
  modelFileOf,
  releaseModelFileInBackground,
} from "#lib/server/vehicles/model.ts";
import { forgetOdometerSignal } from "#lib/server/vehicles/signal.ts";
import {
  vehicleSummaries,
  vehiclesWithPlateLike,
} from "#lib/server/vehicles/summary.ts";
import {
  assertAssetPhoto,
  removeOwnedAttachments,
} from "#lib/server/attachments/attachments.ts";

type Db = Pick<ServiceContext, "db">;
type Now = Pick<ServiceContext, "db" | "now">;

export type AssetRow = typeof assets.$inferSelect;
export interface AssetRecord extends AssetRow {
  roomName: string | null;
  /** The name of the vehicle this asset belongs to (`parentAssetId`). */
  parentAssetName: string | null;
  commentCount: number;
  /** Vehicles only: the plate and the newest odometer reading. */
  vehicle?: VehicleSummary;
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** 10 characters of base32 = 50 random bits: unguessable, short enough for a QR code. */
export function generateQrSlug(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(QR_SLUG_LENGTH));
  return Array.from(bytes, (b) => BASE32[b & 31]).join("");
}

/** The same table once more, for the vehicle an asset belongs to. */
const parentAsset = alias(assets, "parent_asset");

const selectAsset = (db: Db["db"]) =>
  db
    .select({
      asset: assets,
      roomName: rooms.name,
      parentAssetName: parentAsset.name,
      commentCount: commentCountSql("asset", assets.id),
    })
    .from(assets)
    .leftJoin(rooms, eq(assets.roomId, rooms.id))
    .leftJoin(parentAsset, eq(assets.parentAssetId, parentAsset.id));

type Joined = {
  asset: AssetRow;
  roomName: string | null;
  parentAssetName: string | null;
  commentCount: number;
};
const toRecord = ({
  asset,
  roomName,
  parentAssetName,
  commentCount,
}: Joined): AssetRecord => ({
  ...asset,
  roomName,
  parentAssetName,
  commentCount: Number(commentCount),
});

/** Vehicles among the records get their plate and newest odometer reading. */
function withVehicles(db: Db["db"], records: AssetRecord[]): AssetRecord[] {
  const ids = records.filter((r) => r.kind === "vehicle").map((r) => r.id);
  if (ids.length === 0) return records;
  const summaries = vehicleSummaries(db, ids);
  return records.map((r) => {
    const vehicle = summaries.get(r.id);
    return vehicle ? { ...r, vehicle } : r;
  });
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Assets whose serial number or barcode contains `text`, by id, compared like plates (`vehiclesWithPlateLike`). */
function assetsWithCodeLike(db: Db["db"], text: string): string[] {
  const wanted = codeKey(text);
  if (wanted === "") return [];
  return db
    .select({
      id: assets.id,
      serialNumber: assets.serialNumber,
      barcode: assets.barcode,
    })
    .from(assets)
    .where(or(isNotNull(assets.serialNumber), isNotNull(assets.barcode)))
    .all()
    .filter((row) =>
      [row.serialNumber, row.barcode].some((code) =>
        codeKey(code ?? "").includes(wanted),
      ),
    )
    .map((row) => row.id);
}

export interface AssetFilter {
  kind?: AssetKind;
  roomId?: string;
  /** The vehicle the assets belong to. */
  parentAssetId?: string;
  q?: string;
  includeArchived?: boolean;
}

export function listAssets(
  ctx: Db,
  filter: AssetFilter,
  page: { cursor?: string; limit: number },
) {
  const where: SQL[] = [];
  if (!filter.includeArchived) where.push(isNull(assets.archivedAt));
  if (filter.kind) where.push(eq(assets.kind, filter.kind));
  if (filter.roomId) where.push(eq(assets.roomId, filter.roomId));
  if (filter.parentAssetId) {
    where.push(eq(assets.parentAssetId, filter.parentAssetId));
  }
  if (filter.q) {
    const pattern = `%${escapeLike(filter.q.toLowerCase())}%`;
    // Found however the number is written: a plate, a serial number, a barcode.
    const numbered = [
      ...vehiclesWithPlateLike(ctx.db, filter.q),
      ...assetsWithCodeLike(ctx.db, filter.q),
    ];
    const match = (column: Parameters<typeof like>[0]) =>
      sql`lower(${column}) like ${pattern} escape '\\'`;
    where.push(
      or(
        match(assets.name),
        match(assets.manufacturer),
        match(assets.model),
        match(assets.category),
        match(assets.species),
        match(assets.serialNumber),
        match(assets.barcode),
        numbered.length > 0 ? inArray(assets.id, numbered) : undefined,
      ) as SQL,
    );
  }
  const rows = selectAsset(ctx.db)
    .where(and(...where))
    .orderBy(asc(assets.name), asc(assets.id))
    .all()
    .map(toRecord);
  const paged = paginateArray(rows, page.cursor, page.limit);
  return { ...paged, items: withVehicles(ctx.db, paged.items) };
}

export function findAsset(ctx: Db, id: string): AssetRecord | undefined {
  const row = selectAsset(ctx.db).where(eq(assets.id, id)).get();
  return row && withVehicles(ctx.db, [toRecord(row)])[0];
}

export function getAsset(ctx: Db, id: string): AssetRecord {
  const asset = findAsset(ctx, id);
  if (!asset) throw notFound("Asset");
  return asset;
}

export function getAssetByQr(ctx: Db, qrSlug: string): AssetRecord {
  const row = selectAsset(ctx.db).where(eq(assets.qrSlug, qrSlug)).get();
  if (!row) throw notFound("Asset");
  return withVehicles(ctx.db, [toRecord(row)])[0];
}

export function findAssetBySlug(ctx: Db, slug: string) {
  return ctx.db.select().from(assets).where(eq(assets.slug, slug)).get();
}

function assertRoom(ctx: Db, roomId: string | null | undefined) {
  if (!roomId) return;
  const room = ctx.db
    .select({ id: rooms.id })
    .from(rooms)
    .where(eq(rooms.id, roomId))
    .get();
  if (!room) throw invalidField("roomId", "Room does not exist");
}

/**
 * The vehicle an asset belongs to: it has to exist and be a vehicle, an asset cannot be its own
 * parent and a vehicle has none. `own` is the asset being changed (none while it is created) and
 * `kind` the kind it will have. A request that does not name the parent but turns an asset that
 * has one into a vehicle fails on `kind`: that is the field it asks to change.
 */
function assertParent(
  ctx: Db,
  own: { id: string; parentAssetId: string | null } | undefined,
  kind: AssetKind,
  parentAssetId: string | null | undefined,
) {
  if (parentAssetId === undefined) {
    if (kind === "vehicle" && own?.parentAssetId) {
      throw invalidField(
        "kind",
        "Unlink the asset from its vehicle before making it a vehicle",
      );
    }
    return;
  }
  if (parentAssetId === null) return;
  if (parentAssetId === own?.id) {
    throw invalidField("parentAssetId", "An asset cannot be its own parent");
  }
  if (kind === "vehicle") {
    throw invalidField("parentAssetId", "A vehicle cannot have a parent");
  }
  const parent = ctx.db
    .select({ kind: assets.kind })
    .from(assets)
    .where(eq(assets.id, parentAssetId))
    .get();
  if (!parent) {
    throw invalidField("parentAssetId", "Parent asset does not exist");
  }
  if (parent.kind !== "vehicle") {
    throw invalidField("parentAssetId", "The parent must be a vehicle");
  }
}

const EXTERNAL_TAKEN = "An asset with this external reference already exists";

function assertExternalPair(
  source: string | null | undefined,
  ref: string | null | undefined,
) {
  if (((source ?? null) === null) !== ((ref ?? null) === null)) {
    throw invalidField(
      "externalRef",
      "externalSource and externalRef go together",
    );
  }
}

const slugTaken = (ctx: Db, slug: string) =>
  findAssetBySlug(ctx, slug) !== undefined;

export function createAsset(ctx: Db, input: CreateAssetRequest): AssetRecord {
  assertRoom(ctx, input.roomId);
  assertParent(ctx, undefined, input.kind, input.parentAssetId);
  assertExternalPair(input.externalSource, input.externalRef);
  if (input.photoAttachmentId) {
    throw invalidField(
      "photoAttachmentId",
      "Upload the photo to the asset first, then set it with an update",
    );
  }
  const slug =
    input.slug ??
    uniqueSlug(slugify(input.name), (candidate) => slugTaken(ctx, candidate));
  if (input.slug && slugTaken(ctx, slug)) {
    throw conflict("An asset with this slug already exists");
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      const row = ctx.db
        .insert(assets)
        .values({
          kind: input.kind,
          name: input.name,
          slug,
          qrSlug: generateQrSlug(),
          roomId: input.roomId ?? null,
          parentAssetId: input.parentAssetId ?? null,
          category: input.category ?? null,
          manufacturer: input.manufacturer ?? null,
          model: input.model ?? null,
          serialNumber: input.serialNumber ?? null,
          barcode: input.barcode ?? null,
          purchaseDate: input.purchaseDate ?? null,
          installedDate: input.installedDate ?? null,
          warrantyUntil: input.warrantyUntil ?? null,
          warrantyExtendedUntil: input.warrantyExtendedUntil ?? null,
          showOnEmergency: input.showOnEmergency,
          notes: input.notes ?? null,
          species: input.species ?? null,
          light: input.light ?? null,
          waterNotes: input.waterNotes ?? null,
          photoAttachmentId: null,
          externalSource: input.externalSource ?? null,
          externalRef: input.externalRef ?? null,
        })
        .returning({ id: assets.id })
        .get();
      return getAsset(ctx, row.id);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      if (slugTaken(ctx, slug)) {
        throw conflict("An asset with this slug already exists");
      }
      if (/external/.test(String((err as Error).message))) {
        throw conflict(EXTERNAL_TAKEN);
      }
      // The QR slug collided (about 1 in 10^15): draw another.
      if (attempt >= 5) throw err;
    }
  }
}

export function updateAsset(
  ctx: Now,
  id: string,
  patch: UpdateAssetRequest,
): AssetRecord {
  const current = getAsset(ctx, id);
  const leavesVehicle =
    current.kind === "vehicle" &&
    patch.kind !== undefined &&
    patch.kind !== "vehicle";
  if (leavesVehicle) {
    const held = storedVehicleData(ctx.db, id);
    if (held.length > 0) {
      const words =
        held.length === 1
          ? held[0]
          : `${held.slice(0, -1).join(", ")} and ${held[held.length - 1]}`;
      throw invalidField(
        "kind",
        `Remove the vehicle's ${words} before changing its kind`,
      );
    }
  }
  if (patch.roomId !== undefined) assertRoom(ctx, patch.roomId);
  assertParent(ctx, current, patch.kind ?? current.kind, patch.parentAssetId);
  assertExternalPair(
    patch.externalSource !== undefined
      ? patch.externalSource
      : current.externalSource,
    patch.externalRef !== undefined ? patch.externalRef : current.externalRef,
  );
  if (patch.photoAttachmentId) {
    assertAssetPhoto(ctx, id, patch.photoAttachmentId);
  }
  if (patch.slug && patch.slug !== current.slug && slugTaken(ctx, patch.slug)) {
    throw conflict("An asset with this slug already exists");
  }
  const { archived, ...fields } = patch;
  // Dates a person changes are theirs: a linked document no longer overwrites them.
  const warrantyEdited =
    (patch.warrantyUntil !== undefined &&
      patch.warrantyUntil !== current.warrantyUntil) ||
    (patch.warrantyExtendedUntil !== undefined &&
      patch.warrantyExtendedUntil !== current.warrantyExtendedUntil);
  try {
    ctx.db
      .update(assets)
      .set({
        ...fields,
        ...(warrantyEdited ? { warrantySource: "manual" as const } : {}),
        ...(archived === undefined
          ? {}
          : {
              archivedAt: archived
                ? (current.archivedAt ?? new Date(ctx.now))
                : null,
            }),
      })
      .where(eq(assets.id, id))
      .run();
    // Details saved with nothing in them are no details (see `storedVehicleData`): they go.
    if (leavesVehicle) {
      ctx.db.delete(vehicleDetails).where(eq(vehicleDetails.assetId, id)).run();
    }
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict(
        /external/.test(String((err as Error).message))
          ? EXTERNAL_TAKEN
          : "An asset with this slug already exists",
      );
    }
    throw err;
  }
  return getAsset(ctx, id);
}

/**
 * Tasks that referenced the asset stay and lose the link, and so do the accessories of a vehicle (assets
 * with it as their parent: they stay, unlinked). Its service log, hints, notes, tire sets,
 * comments and attachments go with it, including the attachments of the service log entries, hints,
 * notes and tire sets (their rows are removed by cascade, the attachments have no foreign key to follow). So does
 * the 3D model of a vehicle: its row goes by cascade and the stored file is released (swept once nothing else uses it).
 */
export function deleteAsset(ctx: Now, id: string): void {
  const entryIds = ctx.db
    .select({ id: serviceLog.id })
    .from(serviceLog)
    .where(eq(serviceLog.assetId, id))
    .all()
    .map((row) => row.id);
  const hintIds = ctx.db
    .select({ id: assetHints.id })
    .from(assetHints)
    .where(eq(assetHints.assetId, id))
    .all()
    .map((row) => row.id);
  const noteIds = ctx.db
    .select({ id: assetNotes.id })
    .from(assetNotes)
    .where(eq(assetNotes.assetId, id))
    .all()
    .map((row) => row.id);
  const tireSetIds = ctx.db
    .select({ id: tireSets.id })
    .from(tireSets)
    .where(eq(tireSets.assetId, id))
    .all()
    .map((row) => row.id);
  const modelFile = modelFileOf(ctx.db, id);
  const result = ctx.db
    .delete(assets)
    .where(eq(assets.id, id))
    .returning({ id: assets.id })
    .all();
  if (result.length === 0) throw notFound("Asset");
  if (modelFile) releaseModelFileInBackground(ctx, modelFile);
  // The readings went with the asset; the signal the tasks read from them has no foreign key to follow.
  forgetOdometerSignal(ctx, id);
  removeOwnedAttachments(ctx, "asset", id);
  for (const noteId of noteIds) {
    removeOwnedAttachments(ctx, "asset_note", noteId);
  }
  for (const setId of tireSetIds) {
    removeOwnedAttachments(ctx, "tire_set", setId);
  }
  for (const entryId of entryIds) {
    removeOwnedAttachments(ctx, "service_log", entryId);
  }
  for (const hintId of hintIds) {
    removeOwnedAttachments(ctx, "asset_hint", hintId);
  }
}
