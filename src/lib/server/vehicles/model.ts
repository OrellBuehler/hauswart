import { eq } from "drizzle-orm";
import { ApiError } from "#lib/api/errors.ts";
import {
  VEHICLE_MODEL_PARTS,
  type VehicleModelRefusalCode,
} from "#lib/api/enums.ts";
import {
  emptyVehicleModelParts,
  type PatchVehicleModelRequest,
  type VehicleModelParts,
  type VehicleModelRefusalDetails,
} from "#lib/api/schemas/vehicle-models.ts";
import {
  isShaReferenced,
  sweepStoredFile,
  trackBackground,
} from "#lib/server/attachments/attachments.ts";
import { vehicleModels, type DB } from "#lib/server/db.ts";
import { sanitizeFilename, withExtension } from "#lib/server/files/filename.ts";
import {
  defaultFilesRoot,
  deleteIfUnreferenced,
  openFile,
  putCheckedFile,
} from "#lib/server/files/store.ts";
import {
  invalidField,
  notFound,
  type ServiceContext,
} from "#lib/server/service.ts";
import { assertVehicleForRead, assertVehicleForWrite } from "./kind";
import { checkModelFile, type ModelFileCheck } from "./model-file";

type Ctx = Pick<ServiceContext, "db" | "now">;

export type VehicleModelRow = typeof vehicleModels.$inferSelect;

/** The stored model of a vehicle, the part map complete (every part has a list). */
export interface VehicleModelRecord extends Omit<
  VehicleModelRow,
  "partMap" | "nodes"
> {
  nodes: string[];
  parts: VehicleModelParts;
}

function toRecord(row: VehicleModelRow): VehicleModelRecord {
  const { partMap, nodes, ...rest } = row;
  const parts = emptyVehicleModelParts();
  for (const part of VEHICLE_MODEL_PARTS)
    parts[part] = [...(partMap[part] ?? [])];
  return { ...rest, nodes: [...nodes], parts };
}

function findRow(
  db: Pick<DB, "select">,
  assetId: string,
): VehicleModelRow | undefined {
  return db
    .select()
    .from(vehicleModels)
    .where(eq(vehicleModels.assetId, assetId))
    .get();
}

/** What a vehicle's details say of its model; null when it has none. No check of the asset's kind: the caller made it. */
export function vehicleModelSummary(
  db: Pick<DB, "select">,
  assetId: string,
): { filename: string; size: number; updatedAt: Date } | null {
  const row = db
    .select({
      filename: vehicleModels.filename,
      size: vehicleModels.size,
      updatedAt: vehicleModels.updatedAt,
    })
    .from(vehicleModels)
    .where(eq(vehicleModels.assetId, assetId))
    .get();
  return row ?? null;
}

/** The model of a vehicle: 404 for an asset that is no vehicle or has none (the vehicle-only rule, a read). */
export function getVehicleModel(
  ctx: Pick<ServiceContext, "db">,
  assetId: string,
): VehicleModelRecord {
  assertVehicleForRead(ctx.db, assetId);
  const row = findRow(ctx.db, assetId);
  if (!row) throw notFound("3D model");
  return toRecord(row);
}

/** English texts of the refusals: for people reading a response, no contract (clients go by `details.code`). */
const REFUSALS: Record<VehicleModelRefusalCode, string> = {
  too_large: "The file is too large",
  not_glb: "This is not a binary glTF (.glb) file",
  unsupported_container_version:
    "Only version 2 of the GLB format is supported",
  length_mismatch: "The file is cut off or has bytes after its end",
  chunk_out_of_bounds: "The file is damaged: a part of it reaches past its end",
  first_chunk_not_json:
    "The file is damaged: it does not start with its JSON part",
  unexpected_chunk:
    "The file has parts other than one JSON part and at most one binary part",
  json_too_large: "The description in the file is too large",
  invalid_json: "The description in the file cannot be read",
  unsupported_gltf_version: "Only glTF 2.x is supported",
  external_data:
    "The model must be self-contained: buffers and images belong in the file itself, not in other files or data addresses",
  unsupported_extension: "The model is compressed in a way the app cannot read",
  sparse_accessor: "Sparse accessors are not supported",
  invalid_accessor:
    "The geometry in the file is inconsistent: data reaches past the file or has an impossible size",
  invalid_image: "An embedded texture is not a readable PNG or JPEG image",
  image_too_large: "An embedded texture is too large",
};

/** A refused file as the 400 (413 for a file that is too large) the endpoint answers; `details` say which rule it broke. */
function refusal(check: Extract<ModelFileCheck, { ok: false }>): ApiError {
  const base = invalidField("file", REFUSALS[check.code]);
  const details: VehicleModelRefusalDetails = {
    code: check.code,
    field: "file",
    ...(check.extension ? { extension: check.extension } : {}),
  };
  return new ApiError("invalid_request", base.message, {
    status: check.code === "too_large" ? 413 : 400,
    details: { ...(base.details as object), ...details },
  });
}

const partNames = (parts: Partial<Record<string, string[]>>): string[] =>
  VEHICLE_MODEL_PARTS.flatMap((part) => parts[part] ?? []);

/**
 * Removes a stored file when nothing refers to it any more. A failure is logged by name only (the file is then
 * swept by the daily orphan sweep): the row is changed already, so the request has succeeded.
 */
export async function releaseModelFile(
  ctx: Ctx,
  sha256: string,
  root: string = defaultFilesRoot(),
): Promise<void> {
  try {
    await sweepStoredFile(ctx, sha256, root);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "vehicle_models.sweep_failed",
        name: err instanceof Error ? err.name : "NonError",
      }),
    );
  }
}

/**
 * Takes back a file that was written for a request that then failed, unless a row (of this or another vehicle, or
 * an attachment) uses it. The one-minute grace of the sweep is for files a concurrent request may be about to use;
 * this one is known to belong to nobody. A failure of the removal is logged by name only (the daily sweep follows).
 */
async function discardUnusedFile(
  ctx: Ctx,
  sha256: string,
  root: string,
): Promise<void> {
  try {
    await deleteIfUnreferenced(
      root,
      sha256,
      (sha) => isShaReferenced(ctx.db, sha),
      // No age at all: the file was written after `ctx.now` was taken, so an age measured from it is negative
      // and "at least 0 ms old" would keep the file.
      { minAgeMs: Number.NEGATIVE_INFINITY },
    );
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "vehicle_models.discard_failed",
        name: err instanceof Error ? err.name : "NonError",
      }),
    );
  }
}

/** The stored file of a vehicle's model, to release after the vehicle is deleted (its row goes with it); null for none. */
export function modelFileOf(
  db: Pick<DB, "select">,
  assetId: string,
): string | null {
  return findRow(db, assetId)?.sha256 ?? null;
}

/** Releases a file in the background: for synchronous callers (the delete of an asset). */
export function releaseModelFileInBackground(ctx: Ctx, sha256: string): void {
  trackBackground(releaseModelFile(ctx, sha256), "vehicle_models.sweep_failed");
}

export interface NewVehicleModel {
  bytes: Uint8Array;
  /** The name of the uploaded file; it is cleaned and ends in `.glb`. */
  filename: string;
  /** Files directory; defaults to `HAUSWART_FILES_DIR`. */
  root?: string;
}

/**
 * Stores the model of a vehicle, or replaces it. Only a vehicle has one (400 for another kind, 404 for a missing
 * asset, before the file is looked at). The file must pass `checkModelFile` (400 with `details.code`, 413 for a file
 * that is too large). A new file keeps the part map when every node name in it is a node of the new file, else the map
 * starts empty. The file that was replaced is released.
 */
export async function putVehicleModel(
  ctx: Ctx,
  assetId: string,
  input: NewVehicleModel,
): Promise<VehicleModelRecord> {
  assertVehicleForWrite(ctx.db, assetId, "a 3D model");
  const checked = checkModelFile(input.bytes);
  if (!checked.ok) throw refusal(checked);
  const root = input.root ?? defaultFilesRoot();
  const stored = await putCheckedFile(root, input.bytes);
  const filename = withExtension(
    sanitizeFilename(input.filename, "model"),
    "glb",
  );
  const now = new Date(ctx.now);

  let replaced: string | null;
  try {
    replaced = ctx.db.transaction((tx) => {
      // The vehicle may have been deleted or changed its kind while the file was written.
      assertVehicleForWrite(tx, assetId, "a 3D model");
      const before = findRow(tx, assetId);
      const known = new Set(checked.nodes);
      const keepMap =
        before !== undefined &&
        partNames(before.partMap).every((name) => known.has(name));
      const values = {
        sha256: stored.sha256,
        path: stored.path,
        size: stored.size,
        filename,
        nodes: checked.nodes,
        partMap: keepMap ? before.partMap : {},
      };
      tx.insert(vehicleModels)
        .values({ assetId, ...values, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({
          target: vehicleModels.assetId,
          set: { ...values, updatedAt: now },
        })
        .run();
      return before?.sha256 ?? null;
    });
  } catch (err) {
    await discardUnusedFile(ctx, stored.sha256, root);
    throw err;
  }
  if (replaced !== null && replaced !== stored.sha256) {
    await releaseModelFile(ctx, replaced, root);
  }
  return getVehicleModel(ctx, assetId);
}

/**
 * Replaces the part map. A part left out is empty; a name in two places (two parts, or twice in one) is a 400 on
 * `parts`, and so is a name that is no node of the stored model (the message says how many).
 */
export function setVehicleModelParts(
  ctx: Ctx,
  assetId: string,
  parts: PatchVehicleModelRequest["parts"],
): VehicleModelRecord {
  assertVehicleForWrite(ctx.db, assetId, "a 3D model");
  const row = findRow(ctx.db, assetId);
  if (!row) throw notFound("3D model");
  const names = partNames(parts);
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  if (repeated.size > 0) {
    throw invalidField(
      "parts",
      `A node belongs to one part at most: ${repeated.size} ${repeated.size === 1 ? "name is" : "names are"} used more than once`,
    );
  }
  const nodes = new Set(row.nodes);
  const unknown = names.filter((name) => !nodes.has(name)).length;
  if (unknown > 0) {
    throw invalidField(
      "parts",
      `${unknown} ${unknown === 1 ? "name is" : "names are"} no node of this model`,
    );
  }
  const partMap = Object.fromEntries(
    VEHICLE_MODEL_PARTS.map((part) => [part, [...(parts[part] ?? [])]]),
  ) as VehicleModelRow["partMap"];
  ctx.db
    .update(vehicleModels)
    .set({ partMap, updatedAt: new Date(ctx.now) })
    .where(eq(vehicleModels.assetId, assetId))
    .run();
  return getVehicleModel(ctx, assetId);
}

/** Deletes the model of a vehicle and releases its file. 400 for an asset that is no vehicle, 404 for none. */
export async function deleteVehicleModel(
  ctx: Ctx,
  assetId: string,
  root: string = defaultFilesRoot(),
): Promise<void> {
  assertVehicleForWrite(ctx.db, assetId, "a 3D model");
  const removed = ctx.db
    .delete(vehicleModels)
    .where(eq(vehicleModels.assetId, assetId))
    .returning({ sha256: vehicleModels.sha256 })
    .get();
  if (!removed) throw notFound("3D model");
  await releaseModelFile(ctx, removed.sha256, root);
}

/** The stored file of a model; null when it is gone from the disk. */
export function openVehicleModelFile(
  row: Pick<VehicleModelRecord, "path">,
  root: string = defaultFilesRoot(),
): ReturnType<typeof openFile> {
  return openFile(root, row.path);
}
