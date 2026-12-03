import { z } from "zod";
import {
  VEHICLE_MODEL_EXTENSIONS,
  VEHICLE_MODEL_PARTS,
  VEHICLE_MODEL_REFUSAL_CODES,
  type VehicleModelPart,
} from "../enums";
import { MAX_ATTACHMENT_BYTES, MAX_UPLOAD_REQUEST_BYTES } from "./attachments";
import { isoTimestampSchema } from "./common";

/** The most a 3D model may weigh: the file store's limit, which attachments have as well. */
export const MAX_MODEL_BYTES = MAX_ATTACHMENT_BYTES;
/** Request body limit of the upload: the file plus the multipart envelope (as for attachments). */
export const MAX_MODEL_REQUEST_BYTES = MAX_UPLOAD_REQUEST_BYTES;
/**
 * The most the JSON chunk of a model may weigh. A real car model (thousands of nodes and meshes, materials, many
 * textures) has well under 2 MiB of it; the cap bounds what parsing a hostile file can cost (a JSON text grows about
 * forty times when parsed).
 */
export const MAX_MODEL_JSON_BYTES = 4 * 1024 * 1024;
/** The longest side of an embedded texture, in pixels; larger ones are refused (`image_too_large`). */
export const MAX_MODEL_IMAGE_SIDE = 8192;
/** The most pixels all embedded textures of a model may have together (64 Mi, one image of 8192 x 8192). */
export const MAX_MODEL_IMAGE_PIXELS = 64 * 1024 * 1024;
/** The most node names a model answers with (the first ones in file order) and a part map may name. */
export const MAX_MODEL_NODES = 5000;
/** Longer node names are cut to this many characters, in the list of nodes and in the part map alike. */
export const MAX_MODEL_NODE_NAME_LENGTH = 200;

export const vehicleModelPartSchema = z.enum(VEHICLE_MODEL_PARTS);

const nodeNameSchema = z.string().min(1).max(MAX_MODEL_NODE_NAME_LENGTH);

/** One value for every part of the model. */
function perPart<T extends z.ZodType>(item: T): Record<VehicleModelPart, T> {
  return Object.fromEntries(
    VEHICLE_MODEL_PARTS.map((part) => [part, item]),
  ) as Record<VehicleModelPart, T>;
}

/** The node names of each part; every part is there, an empty list for a part with none. */
export const vehicleModelPartsSchema = z
  .object(perPart(z.array(nodeNameSchema)))
  .meta({ id: "VehicleModelParts" });
export type VehicleModelParts = z.infer<typeof vehicleModelPartsSchema>;

/** A part map with every part empty (a fresh list each time, never shared). */
export function emptyVehicleModelParts(): VehicleModelParts {
  return { wheels: [], engine: [], energy: [], body: [], accessories: [] };
}

/** What lists of a vehicle's details show of its model. */
export const vehicleModelSummarySchema = z
  .object({
    filename: z.string(),
    size: z.number().int(),
    updatedAt: isoTimestampSchema,
  })
  .meta({ id: "VehicleModelSummary" });
export type VehicleModelSummary = z.infer<typeof vehicleModelSummarySchema>;

export const vehicleModelSchema = z
  .object({
    /** The name of the uploaded file, cleaned (a path is cut off, `.glb` is the extension). */
    filename: z.string(),
    size: z.number().int(),
    sha256: z.string(),
    /**
     * The names of the nodes of the model, in file order, each once (no empty name; a name over
     * `MAX_MODEL_NODE_NAME_LENGTH` characters is cut; at most `MAX_MODEL_NODES`, the first ones). What a part can name.
     */
    nodes: z.array(z.string()),
    parts: vehicleModelPartsSchema,
    /** `GET` this for the file (`model/gltf-binary`, revalidated with its ETag). */
    fileUrl: z.string(),
    createdAt: isoTimestampSchema,
    updatedAt: isoTimestampSchema,
  })
  .meta({ id: "VehicleModel" });
export type VehicleModel = z.infer<typeof vehicleModelSchema>;

/** Multipart form: the one `file`. */
export const putVehicleModelRequestSchema = z.strictObject({
  file: z.file(),
});
export type PutVehicleModelRequest = z.output<
  typeof putVehicleModelRequestSchema
>;

/**
 * Replaces the part map: a part left out is empty. A node name belongs to one part at most and must be one of `nodes`
 * of the stored model (400 on `parts` otherwise).
 */
export const patchVehicleModelRequestSchema = z.strictObject({
  parts: z.strictObject(
    perPart(z.array(nodeNameSchema).max(MAX_MODEL_NODES).optional()),
  ),
});
export type PatchVehicleModelRequest = z.output<
  typeof patchVehicleModelRequestSchema
>;

/**
 * What the `details` of a refused model carry besides `body.fieldErrors.file` (whose message stays English text):
 * `code` says which rule of the file check it broke (`VEHICLE_MODEL_REFUSAL_CODES`), `field` is the request field the
 * 400 is reported on (`file`) and `extension` names the extension of `unsupported_extension`.
 */
export const vehicleModelRefusalDetailsSchema = z.object({
  code: z.enum(VEHICLE_MODEL_REFUSAL_CODES),
  field: z.string(),
  extension: z.enum(VEHICLE_MODEL_EXTENSIONS).optional(),
});
export type VehicleModelRefusalDetails = z.infer<
  typeof vehicleModelRefusalDetailsSchema
>;

/** The content type of the file endpoint. */
export const VEHICLE_MODEL_CONTENT_TYPE = "model/gltf-binary";
