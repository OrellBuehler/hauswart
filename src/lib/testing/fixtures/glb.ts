/*
 * Binary glTF (`.glb`) files for tests, built in code: the container is a 12 byte header (magic, version, length) and
 * chunks of length, type and data, everything little-endian. No model of a real vehicle, no dependency, no node API,
 * so route tests and browser tests can both use it.
 */

export const GLB_MAGIC = 0x46546c67; // "glTF"
export const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"
export const GLB_CHUNK_BIN = 0x004e4942; // "BIN\0"

export interface GlbChunk {
  type: number;
  data: Uint8Array;
}

export interface GlbHeader {
  /** Default `glTF`; four characters. */
  magic?: string;
  /** Container version, default 2. */
  version?: number;
  /** The length the header declares; default the real one. */
  length?: number;
}

const text = (value: string) => new TextEncoder().encode(value);

function pad(data: Uint8Array, fill: number): Uint8Array {
  const padded = new Uint8Array(Math.ceil(data.byteLength / 4) * 4);
  padded.fill(fill);
  padded.set(data);
  return padded;
}

/** A GLB from chunks exactly as given (no padding, no checks), so a test can build a broken container. */
export function glbFromChunks(
  chunks: readonly GlbChunk[],
  header: GlbHeader = {},
): Uint8Array {
  const total =
    12 + chunks.reduce((sum, chunk) => sum + 8 + chunk.data.byteLength, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(text(header.magic ?? "glTF"), 0);
  view.setUint32(4, header.version ?? 2, true);
  view.setUint32(8, header.length ?? total, true);
  let offset = 12;
  for (const chunk of chunks) {
    view.setUint32(offset, chunk.data.byteLength, true);
    view.setUint32(offset + 4, chunk.type, true);
    out.set(chunk.data, offset + 8);
    offset += 8 + chunk.data.byteLength;
  }
  return out;
}

/** The JSON chunk of a model: the text padded with spaces to a multiple of four bytes, as the format asks. */
export const jsonChunk = (json: unknown | string): GlbChunk => ({
  type: GLB_CHUNK_JSON,
  data: pad(text(typeof json === "string" ? json : JSON.stringify(json)), 0x20),
});

/** The BIN chunk of a model, padded with zeros. */
export const binChunk = (data: Uint8Array): GlbChunk => ({
  type: GLB_CHUNK_BIN,
  data: pad(data, 0),
});

/** A well formed GLB: the JSON chunk and, when there is one, the BIN chunk. */
export function glbBytes(json: unknown | string, bin?: Uint8Array): Uint8Array {
  return glbFromChunks([jsonChunk(json), ...(bin ? [binChunk(bin)] : [])]);
}

/** The names of a small car, the way a model of one would call its nodes. */
export const SAMPLE_NODE_NAMES = [
  "Body",
  "Wheel_FL",
  "Wheel_FR",
  "Wheel_RL",
  "Wheel_RR",
  "Engine",
  "Battery",
  "Roof_Box",
] as const;

/**
 * The glTF JSON of a model with one triangle shared by a node per name, in the order given (no name: a node that has
 * none). Self-contained: the one buffer is the BIN chunk.
 */
export function sampleModelJson(
  names: readonly (string | undefined)[] = SAMPLE_NODE_NAMES,
): Record<string, unknown> {
  return {
    asset: { version: "2.0", generator: "hauswart tests" },
    scene: 0,
    scenes: [{ nodes: names.map((_, i) => i) }],
    nodes: names.map((name) => ({
      ...(name === undefined ? {} : { name }),
      mesh: 0,
    })),
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36, target: 34962 }],
    buffers: [{ byteLength: 36 }],
  };
}

/** One triangle: three positions of three float32. */
export function sampleModelBin(): Uint8Array {
  const out = new Uint8Array(36);
  const view = new DataView(out.buffer);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, i) =>
    view.setFloat32(i * 4, value, true),
  );
  return out;
}

/** A small valid model whose nodes carry the given names. */
export function sampleGlb(
  names: readonly (string | undefined)[] = SAMPLE_NODE_NAMES,
): Uint8Array {
  return glbBytes(sampleModelJson(names), sampleModelBin());
}
