import { z } from "zod";
import {
  VEHICLE_MODEL_EXTENSIONS,
  type VehicleModelExtension,
  type VehicleModelRefusalCode,
} from "#lib/api/enums.ts";
import {
  MAX_MODEL_BYTES,
  MAX_MODEL_IMAGE_PIXELS,
  MAX_MODEL_IMAGE_SIDE,
  MAX_MODEL_JSON_BYTES,
  MAX_MODEL_NODE_NAME_LENGTH,
  MAX_MODEL_NODES,
} from "#lib/api/schemas/vehicle-models.ts";

/**
 * The check of an uploaded 3D model, pure: bytes in, a verdict out. The file is hostile until this says otherwise, so
 * the check reads the container (a header of 12 bytes and chunks of length, type and data, little-endian), parses the
 * one JSON chunk once it is known to be small and walks nothing but the few lists named below (no mesh, no material).
 * Of the BIN chunk it reads nothing but the headers of embedded images, and nothing it allocates grows with a number it
 * has read before that number was compared with the real length of the file.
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
 * - shaped the way a loader indexes it: the lists it walks (`buffers`, `bufferViews`, `images`, `accessors`, `nodes`) are
 *   arrays of objects or absent, `textures`, `meshes`, `materials` and the extension lists arrays or absent (a loader
 *   reads `json.buffers[i]`, which an object with numeric keys answers as well as a list does);
 * - bounded in what a loader allocates for it: no sparse accessor, every accessor on a buffer view, its elements
 *   inside that view, every buffer view inside the BIN chunk, every embedded image a PNG or JPEG of at most
 *   `MAX_MODEL_IMAGE_SIDE` pixels a side and `MAX_MODEL_IMAGE_PIXELS` pixels together (read from the header, never
 *   decoded);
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

const objectSchema = z.record(z.string(), z.unknown());
const objects = z.array(objectSchema).optional();
const anyList = z.array(z.unknown()).optional();

/** The lists a loader indexes by number, as the check reads them: only real arrays (and, where read, of objects). */
const structureSchema = z
  .object({
    buffers: objects,
    bufferViews: objects,
    images: objects,
    accessors: objects,
    nodes: objects,
    textures: anyList,
    meshes: anyList,
    materials: anyList,
    extensionsUsed: anyList,
    extensionsRequired: anyList,
  })
  .loose();
type Structure = z.infer<typeof structureSchema>;

/** `extensionsUsed` / `extensionsRequired` as a set of names; entries that are no text name nothing. */
function extensionSet(value: unknown[] | undefined): Set<string> {
  return new Set(
    (value ?? []).filter((entry): entry is string => typeof entry === "string"),
  );
}

/** Any `uri` (whatever it holds) on a buffer or an image, or a second buffer. */
function hasExternalData(json: Structure): boolean {
  const { buffers, images } = json;
  if (buffers && buffers.length > 1) return true;
  for (const list of [buffers, images]) {
    for (const entry of list ?? []) {
      if (entry.uri !== undefined) return true;
    }
  }
  return false;
}

function usesMeshopt(bufferViews: Json[] | undefined): boolean {
  return (bufferViews ?? []).some(
    (view) =>
      isRecord(view.extensions) &&
      Object.hasOwn(view.extensions, "EXT_meshopt_compression"),
  );
}

function needsDecoder(
  extension: VehicleModelExtension,
  json: Structure,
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

function nodeNames(nodes: Json[] | undefined): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const node of nodes ?? []) {
    if (names.length === MAX_MODEL_NODES) break;
    if (typeof node.name !== "string" || node.name.trim() === "") continue;
    const name = cutName(node.name);
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

const COMPONENT_BYTES: Record<number, number> = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
};
const TYPE_COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};
/** `min` and `max` of an accessor have one number per component, 16 at most. */
const MAX_BOUNDS_LENGTH = 16;

/** A finite, non-negative, safe integer (what a count, an offset or a length must be). */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isFiniteList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= MAX_BOUNDS_LENGTH &&
    value.every((entry) => typeof entry === "number" && Number.isFinite(entry))
  );
}

interface View {
  offset: number;
  length: number;
  stride: number | undefined;
}

/** The buffer views, each inside the BIN chunk; `null` when one is not. All arithmetic is exact (BigInt). */
function readViews(
  bufferViews: Json[] | undefined,
  binLength: number,
): View[] | null {
  const views: View[] = [];
  for (const entry of bufferViews ?? []) {
    const { buffer, byteLength, byteOffset, byteStride } = entry;
    if (buffer !== 0 || !isCount(byteLength)) return null;
    if (byteOffset !== undefined && !isCount(byteOffset)) return null;
    if (byteStride !== undefined && !isCount(byteStride)) return null;
    const offset = byteOffset ?? 0;
    if (BigInt(offset) + BigInt(byteLength) > BigInt(binLength)) return null;
    views.push({ offset, length: byteLength, stride: byteStride });
  }
  return views;
}

/** Every accessor on a buffer view, with known types and its elements inside that view. */
function accessorsFit(accessors: Json[] | undefined, views: View[]): boolean {
  for (const accessor of accessors ?? []) {
    const { bufferView, componentType, type, count, byteOffset, min, max } =
      accessor;
    if (!isCount(bufferView) || bufferView >= views.length) return false;
    if (typeof componentType !== "number" || typeof type !== "string") {
      return false;
    }
    const bytes = COMPONENT_BYTES[componentType];
    const components = Object.hasOwn(TYPE_COMPONENTS, type)
      ? TYPE_COMPONENTS[type]
      : undefined;
    if (bytes === undefined || components === undefined) return false;
    if (!isCount(count)) return false;
    if (byteOffset !== undefined && !isCount(byteOffset)) return false;
    if (min !== undefined && !isFiniteList(min)) return false;
    if (max !== undefined && !isFiniteList(max)) return false;
    const view = views[bufferView]!;
    const element = BigInt(bytes * components);
    let needed = 0n;
    if (count > 0) {
      if (view.stride !== undefined) {
        if (BigInt(view.stride) < element) return false;
        needed = BigInt(count - 1) * BigInt(view.stride) + element;
      } else {
        needed = BigInt(count) * element;
      }
    }
    if (BigInt(byteOffset ?? 0) + needed > BigInt(view.length)) return false;
  }
  return true;
}

/** Width and height of a PNG from its IHDR chunk; undefined when the bytes are no PNG with one. */
function pngSize(data: Uint8Array): [number, number] | undefined {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (data.byteLength < 24 || signature.some((byte, i) => data[i] !== byte)) {
    return undefined;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const type = view.getUint32(12);
  if (view.getUint32(8) !== 13 || type !== 0x49484452) return undefined;
  return [view.getUint32(16), view.getUint32(20)];
}

/** At most this many marker segments are looked at before a JPEG is called unreadable. */
const MAX_JPEG_SEGMENTS = 512;

/** Width and height of a JPEG from its first frame header (SOF); undefined when none is found in a bounded scan. */
function jpegSize(data: Uint8Array): [number, number] | undefined {
  if (data.byteLength < 4 || data[0] !== 0xff || data[1] !== 0xd8) {
    return undefined;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 2;
  for (let segments = 0; segments < MAX_JPEG_SEGMENTS; segments++) {
    while (at < data.byteLength && data[at] === 0xff && data[at + 1] === 0xff) {
      at++;
    }
    if (at + 4 > data.byteLength || data[at] !== 0xff) return undefined;
    const marker = data[at + 1]!;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return undefined;
    const length = view.getUint16(at + 2);
    if (length < 2) return undefined;
    const frame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (frame) {
      if (length < 8 || at + 9 > data.byteLength) return undefined;
      return [view.getUint16(at + 7), view.getUint16(at + 5)];
    }
    at += 2 + length;
  }
  return undefined;
}

/** Every embedded image a PNG or JPEG of readable, bounded size; the refusal code otherwise. */
function imageRefusal(
  images: Json[] | undefined,
  views: View[],
  bin: Uint8Array,
): VehicleModelRefusalCode | null {
  let pixels = 0;
  for (const image of images ?? []) {
    const index = image.bufferView;
    if (!isCount(index) || index >= views.length) return "invalid_image";
    const view = views[index]!;
    const data = bin.subarray(view.offset, view.offset + view.length);
    const size = pngSize(data) ?? jpegSize(data);
    if (!size || size[0] === 0 || size[1] === 0) return "invalid_image";
    if (size[0] > MAX_MODEL_IMAGE_SIDE || size[1] > MAX_MODEL_IMAGE_SIDE) {
      return "image_too_large";
    }
    pixels += size[0] * size[1];
    if (pixels > MAX_MODEL_IMAGE_PIXELS) return "image_too_large";
  }
  return null;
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
  const structure = structureSchema.safeParse(json);
  if (!structure.success) return refuse("invalid_json");
  const gltf = structure.data;
  const used = extensionSet(gltf.extensionsUsed);
  const required = extensionSet(gltf.extensionsRequired);
  if (hasExternalData(gltf)) return refuse("external_data");
  for (const extension of VEHICLE_MODEL_EXTENSIONS) {
    if (needsDecoder(extension, gltf, used, required)) {
      return refuse("unsupported_extension", extension);
    }
  }
  if (gltf.accessors?.some((accessor) => accessor.sparse !== undefined)) {
    return refuse("sparse_accessor");
  }
  const bin =
    second === "end"
      ? new Uint8Array(0)
      : bytes.subarray(second.start, second.end);
  const views = readViews(gltf.bufferViews, bin.byteLength);
  if (!views || !accessorsFit(gltf.accessors, views)) {
    return refuse("invalid_accessor");
  }
  const image = imageRefusal(gltf.images, views, bin);
  if (image) return refuse(image);
  return { ok: true, nodes: nodeNames(gltf.nodes) };
}
