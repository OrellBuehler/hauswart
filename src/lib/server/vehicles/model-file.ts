import {
  VEHICLE_MODEL_EXTENSIONS,
  type VehicleModelExtension,
  type VehicleModelRefusalCode,
} from "#lib/api/enums.ts";
import {
  MAX_MODEL_BYTES,
  MAX_MODEL_JSON_BYTES,
  MAX_MODEL_NODE_NAME_LENGTH,
  MAX_MODEL_NODES,
} from "#lib/api/schemas/vehicle-models.ts";

/**
 * The check of an uploaded 3D model, pure: bytes in, a verdict out. The file is hostile until this says otherwise, so
 * the check reads the container (a header of 12 bytes and chunks of length, type and data, little-endian), parses the
 * one JSON chunk once it is known to be small and walks nothing but the few keys named below. It never looks at meshes,
 * accessors or the BIN chunk, and nothing it allocates grows with a number it has read before that number was compared
 * with the real length of the file.
 *
 * What a model must be for the Garage to show it:
 * - a binary glTF 2 (`.glb`): magic `glTF`, container version 2, the declared length is the length of the file, the
 *   first chunk is the JSON chunk and at most one BIN chunk follows it, nothing else (a loader reads the last JSON or
 *   BIN chunk of a file, so a second one would show something other than what was checked);
 * - a JSON chunk of at most `MAX_MODEL_JSON_BYTES` that is an object with `asset.version` 2.x;
 * - self-contained: no buffer or image names a `uri`, `data:` ones included (the app's Content-Security-Policy keeps
 *   `connect-src 'self'`, and a loader reads a data URI with `fetch`), and there is no second buffer, which could only
 *   come from outside the BIN chunk; everything lives in the BIN chunk;
 * - needing no decoder: the app's policy forbids WebAssembly and workers made from a blob, which Draco, meshopt and
 *   Basis Universal need. Draco and Basis Universal are refused when the file lists them (used or required), meshopt
 *   when it is required or a buffer view really is compressed with it (a file that only lists it among the extensions
 *   it uses, and compresses nothing, is fine);
 * - at most `MAX_MODEL_BYTES` (the file store's limit).
 */

const MAGIC = 0x46546c67; // "glTF"
const CONTAINER_VERSION = 2;
const HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

export type ModelFileCheck =
  | {
      ok: true;
      /** The names of the nodes: in file order, each once, none empty, cut to `MAX_MODEL_NODE_NAME_LENGTH`, at most `MAX_MODEL_NODES`. */
      nodes: string[];
    }
  | {
      ok: false;
      code: VehicleModelRefusalCode;
      /** `unsupported_extension` names the extension. */
      extension?: VehicleModelExtension;
    };

function refuse(
  code: VehicleModelRefusalCode,
  extension?: VehicleModelExtension,
): ModelFileCheck {
  return { ok: false, code, ...(extension ? { extension } : {}) };
}

interface Chunk {
  type: number;
  /** The data, `[start, end)`. */
  start: number;
  end: number;
}

/** The chunk at `offset`; `"end"` when the file ends there, `"out_of_bounds"` when the chunk does not fit. */
function readChunk(
  view: DataView,
  offset: number,
): Chunk | "end" | "out_of_bounds" {
  if (offset === view.byteLength) return "end";
  if (offset + CHUNK_HEADER_BYTES > view.byteLength) return "out_of_bounds";
  const start = offset + CHUNK_HEADER_BYTES;
  // Compared with what is left of the file before anything is made of it: a chunk that claims 4 GB is just refused.
  if (view.getUint32(offset, true) > view.byteLength - start) {
    return "out_of_bounds";
  }
  return {
    type: view.getUint32(offset + 4, true),
    start,
    end: start + view.getUint32(offset, true),
  };
}

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `extensionsUsed` / `extensionsRequired` as a set of names; `null` when it is there but no list (a loader would look
 * for a name in whatever it is, a text included). Entries that are no text name nothing.
 */
function extensionSet(value: unknown): Set<string> | null {
  if (value === undefined) return new Set();
  if (!Array.isArray(value)) return null;
  return new Set(
    value.filter((entry): entry is string => typeof entry === "string"),
  );
}

/** Any `uri` (whatever it holds) on a buffer or an image, or a second buffer. */
function hasExternalData(json: Json): boolean {
  const { buffers, images } = json;
  if (Array.isArray(buffers) && buffers.length > 1) return true;
  for (const list of [buffers, images]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (isRecord(entry) && entry.uri !== undefined) return true;
    }
  }
  return false;
}

function usesMeshopt(bufferViews: unknown): boolean {
  if (!Array.isArray(bufferViews)) return false;
  return bufferViews.some(
    (view) =>
      isRecord(view) &&
      isRecord(view.extensions) &&
      Object.hasOwn(view.extensions, "EXT_meshopt_compression"),
  );
}

function needsDecoder(
  extension: VehicleModelExtension,
  json: Json,
  used: Set<string>,
  required: Set<string>,
): boolean {
  if (extension === "EXT_meshopt_compression") {
    return required.has(extension) || usesMeshopt(json.bufferViews);
  }
  return used.has(extension) || required.has(extension);
}

/** A name cut to `MAX_MODEL_NODE_NAME_LENGTH` characters (code points, never half of one). */
function cutName(name: string): string {
  if (name.length <= MAX_MODEL_NODE_NAME_LENGTH) return name;
  return Array.from(name.slice(0, MAX_MODEL_NODE_NAME_LENGTH * 2))
    .slice(0, MAX_MODEL_NODE_NAME_LENGTH)
    .join("");
}

function nodeNames(nodes: unknown): string[] {
  const names: string[] = [];
  if (!Array.isArray(nodes)) return names;
  const seen = new Set<string>();
  for (const node of nodes) {
    if (names.length === MAX_MODEL_NODES) break;
    if (!isRecord(node) || typeof node.name !== "string" || node.name === "") {
      continue;
    }
    const name = cutName(node.name);
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

function parseJson(data: Uint8Array): Json | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch (err) {
    if (err instanceof TypeError) return null;
    throw err;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof RangeError) return null;
    throw err;
  }
  return isRecord(json) ? json : null;
}

export function checkModelFile(bytes: Uint8Array): ModelFileCheck {
  if (bytes.byteLength > MAX_MODEL_BYTES) return refuse("too_large");
  if (bytes.byteLength < HEADER_BYTES) return refuse("not_glb");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== MAGIC) return refuse("not_glb");
  if (view.getUint32(4, true) !== CONTAINER_VERSION) {
    return refuse("unsupported_container_version");
  }
  if (view.getUint32(8, true) !== bytes.byteLength) {
    return refuse("length_mismatch");
  }

  const first = readChunk(view, HEADER_BYTES);
  if (first === "out_of_bounds") return refuse("chunk_out_of_bounds");
  if (first === "end" || first.type !== CHUNK_JSON) {
    return refuse("first_chunk_not_json");
  }
  // After the JSON chunk: nothing, or one BIN chunk and then nothing.
  const second = readChunk(view, first.end);
  if (second === "out_of_bounds") return refuse("chunk_out_of_bounds");
  if (second !== "end") {
    if (second.type !== CHUNK_BIN) return refuse("unexpected_chunk");
    const third = readChunk(view, second.end);
    if (third === "out_of_bounds") return refuse("chunk_out_of_bounds");
    if (third !== "end") return refuse("unexpected_chunk");
  }

  if (first.end - first.start > MAX_MODEL_JSON_BYTES) {
    return refuse("json_too_large");
  }
  const json = parseJson(bytes.subarray(first.start, first.end));
  if (!json) return refuse("invalid_json");
  const version = isRecord(json.asset) ? json.asset.version : undefined;
  if (typeof version !== "string" || !version.startsWith("2.")) {
    return refuse("unsupported_gltf_version");
  }
  const used = extensionSet(json.extensionsUsed);
  const required = extensionSet(json.extensionsRequired);
  if (!used || !required) return refuse("invalid_json");
  if (hasExternalData(json)) return refuse("external_data");
  for (const extension of VEHICLE_MODEL_EXTENSIONS) {
    if (needsDecoder(extension, json, used, required)) {
      return refuse("unsupported_extension", extension);
    }
  }
  return { ok: true, nodes: nodeNames(json.nodes) };
}
