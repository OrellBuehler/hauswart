import type {
  VehicleModelExtension,
  VehicleModelRefusalCode,
} from "#lib/api/enums.ts";
import { isApiError } from "#lib/api/errors.ts";
import {
  MAX_MODEL_BYTES,
  MAX_MODEL_IMAGE_PIXELS,
  MAX_MODEL_IMAGE_SIDE,
  vehicleModelRefusalDetailsSchema,
  type VehicleModelRefusalDetails,
} from "#lib/api/schemas/vehicle-models.ts";
import { apiErrorMessage } from "#lib/error-message.ts";
import { m } from "#lib/paraglide/messages.js";

/** The reason the server gave for refusing a model, from `details` (never from the English text); null for any other error. */
export function modelRefusal(err: unknown): VehicleModelRefusalDetails | null {
  if (!isApiError(err)) return null;
  const parsed = vehicleModelRefusalDetailsSchema.safeParse(err.details);
  return parsed.success ? parsed.data : null;
}

/** The sentence for one refusal code, in the app's language. */
export function refusalMessage(
  code: VehicleModelRefusalCode,
  extension?: VehicleModelExtension,
): string {
  switch (code) {
    case "too_large":
      return m.garage_model_refusal_too_large();
    case "not_glb":
      return m.garage_model_refusal_not_glb();
    case "unsupported_container_version":
    case "unsupported_gltf_version":
      return m.garage_model_refusal_version();
    case "length_mismatch":
    case "chunk_out_of_bounds":
    case "first_chunk_not_json":
    case "unexpected_chunk":
    case "invalid_json":
      return m.garage_model_refusal_damaged();
    case "json_too_large":
      return m.garage_model_refusal_json_too_large();
    case "external_data":
      return m.garage_model_refusal_external_data();
    case "sparse_accessor":
      return m.garage_model_refusal_sparse();
    case "invalid_accessor":
      return m.garage_model_refusal_geometry();
    case "invalid_image":
      return m.garage_model_refusal_image();
    case "image_too_large":
      return m.garage_model_refusal_image_large({
        side: MAX_MODEL_IMAGE_SIDE,
        megapixels: MAX_MODEL_IMAGE_PIXELS / (1024 * 1024),
      });
    case "unsupported_extension":
      return m.garage_model_refusal_extension({
        extension: extension ?? "?",
      });
  }
}

/**
 * What a failed upload says. A refusal of the file is worded by its code; a 413 without one is not the 25 MB rule
 * (that one has a code) but the body limit of the server or of a proxy in front of it; anything else is the generic
 * message of the error.
 */
export function modelUploadError(err: unknown): string {
  const refusal = modelRefusal(err);
  if (refusal) return refusalMessage(refusal.code, refusal.extension);
  if (isApiError(err) && err.status === 413) {
    return m.garage_model_error_upload_refused();
  }
  return apiErrorMessage(err);
}

/**
 * What the server's check of the part map said (a 400 on `parts`, which names how many names are no node of the
 * model), as it wrote it; any other error is worded as usual.
 */
export function partsSaveError(err: unknown): string {
  if (isApiError(err) && err.code === "invalid_request") {
    const messages = (
      err.details as
        { body?: { fieldErrors?: Record<string, unknown> } } | undefined
    )?.body?.fieldErrors?.parts;
    const first = Array.isArray(messages) ? messages[0] : undefined;
    if (typeof first === "string" && first.trim() !== "") return first;
  }
  return apiErrorMessage(err);
}

const GLB_MAGIC = [0x67, 0x6c, 0x54, 0x46]; // "glTF"

/**
 * What can be told about a file before it is sent: too big, or not a binary glTF (under 12 bytes or no `glTF` at
 * the start). The server checks the same first and the rest; this only spares a wrong file the upload.
 */
export function precheckModel(
  size: number,
  head: Uint8Array,
): Extract<VehicleModelRefusalCode, "too_large" | "not_glb"> | null {
  if (size > MAX_MODEL_BYTES) return "too_large";
  if (size < 12 || GLB_MAGIC.some((byte, index) => head[index] !== byte)) {
    return "not_glb";
  }
  return null;
}
