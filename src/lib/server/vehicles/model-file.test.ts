import { describe, expect, it } from "vitest";
import type {
  VehicleModelExtension,
  VehicleModelRefusalCode,
} from "#lib/api/enums.ts";
import {
  MAX_MODEL_BYTES,
  MAX_MODEL_IMAGE_PIXELS,
  MAX_MODEL_IMAGE_SIDE,
  MAX_MODEL_JSON_BYTES,
  MAX_MODEL_NODE_NAME_LENGTH,
  MAX_MODEL_NODES,
} from "#lib/api/schemas/vehicle-models.ts";
import { DEFAULT_MAX_BYTES } from "#lib/server/files/store.ts";
import {
  GLB_CHUNK_BIN,
  GLB_CHUNK_JSON,
  binChunk,
  glbBytes,
  glbFromChunks,
  jpegHeader,
  jsonChunk,
  pngHeader,
  sampleGlb,
  sampleGlbWithImages,
  sampleModelBin,
  sampleModelJson,
  SAMPLE_NODE_NAMES,
} from "#lib/testing/fixtures/glb.ts";
import { checkModelFile } from "./model-file";

const text = (value: string) => new TextEncoder().encode(value);
const rawJson = (value: string) => ({
  type: GLB_CHUNK_JSON,
  data: text(value),
});

/** The sample model with the JSON changed by `edit`. */
const withJson = (edit: (json: Record<string, unknown>) => void) => {
  const json = sampleModelJson();
  edit(json);
  return glbBytes(json, sampleModelBin());
};

const refused = (
  code: VehicleModelRefusalCode,
  extension?: VehicleModelExtension,
) => ({ ok: false, code, ...(extension ? { extension } : {}) });

describe("checkModelFile", () => {
  it("takes the size limit of the file store", () => {
    expect(MAX_MODEL_BYTES).toBe(DEFAULT_MAX_BYTES);
  });

  describe("a well formed model", () => {
    it("is taken, with the names of its nodes in file order", () => {
      expect(checkModelFile(sampleGlb())).toEqual({
        ok: true,
        nodes: [...SAMPLE_NODE_NAMES],
      });
    });

    it("needs no BIN chunk", () => {
      const json = { asset: { version: "2.0" }, nodes: [{ name: "Body" }] };
      expect(checkModelFile(glbBytes(json))).toEqual({
        ok: true,
        nodes: ["Body"],
      });
    });

    it("takes a JSON chunk that is not padded and any glTF 2.x", () => {
      for (const version of ["2.0", "2.1", "2.0.1"]) {
        const json = JSON.stringify({ asset: { version }, nodes: [] });
        expect(checkModelFile(glbFromChunks([rawJson(json)])), version).toEqual(
          { ok: true, nodes: [] },
        );
      }
    });

    it("is taken at exactly the size limit", () => {
      const json = jsonChunk(sampleModelJson());
      const room = MAX_MODEL_BYTES - 12 - 8 - json.data.byteLength - 8;
      const bytes = glbBytes(sampleModelJson(), new Uint8Array(room));
      expect(bytes.byteLength).toBe(MAX_MODEL_BYTES);
      expect(checkModelFile(bytes)).toMatchObject({ ok: true });
    });

    it("is taken with a JSON chunk of exactly the cap", () => {
      const head = '{"asset":{"version":"2.0"},"nodes":[]}';
      const json = head + " ".repeat(MAX_MODEL_JSON_BYTES - head.length);
      expect(json.length).toBe(MAX_MODEL_JSON_BYTES);
      expect(checkModelFile(glbFromChunks([rawJson(json)]))).toEqual({
        ok: true,
        nodes: [],
      });
    });

    it("is not troubled by JSON nested very deeply, nothing in it is walked", () => {
      const depth = 200_000;
      const json = `{"asset":{"version":"2.0"},"extras":${"[".repeat(depth)}${"]".repeat(depth)},"nodes":[{"name":"Body"}]}`;
      expect(checkModelFile(glbFromChunks([rawJson(json)]))).toEqual({
        ok: true,
        nodes: ["Body"],
      });
    });
  });

  describe("the container", () => {
    const garbage = text("not a model at all");
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48,
    ]);
    const good = sampleGlb();

    it.each<[string, Uint8Array, VehicleModelRefusalCode]>([
      ["an empty file", new Uint8Array(), "not_glb"],
      ["a file shorter than the header", good.slice(0, 11), "not_glb"],
      ["text", garbage, "not_glb"],
      ["a PNG image", png, "not_glb"],
      [
        "another magic",
        glbFromChunks([jsonChunk(sampleModelJson())], { magic: "glTX" }),
        "not_glb",
      ],
      [
        "the magic in the wrong case",
        glbFromChunks([jsonChunk(sampleModelJson())], { magic: "GLTF" }),
        "not_glb",
      ],
      [
        "container version 1",
        glbFromChunks([jsonChunk(sampleModelJson())], { version: 1 }),
        "unsupported_container_version",
      ],
      [
        "container version 3",
        glbFromChunks([jsonChunk(sampleModelJson())], { version: 3 }),
        "unsupported_container_version",
      ],
      [
        "container version 0",
        glbFromChunks([jsonChunk(sampleModelJson())], { version: 0 }),
        "unsupported_container_version",
      ],
      [
        "a file cut off in the BIN chunk",
        good.slice(0, good.byteLength - 8),
        "length_mismatch",
      ],
      [
        "a file cut off right after the header",
        good.slice(0, 12),
        "length_mismatch",
      ],
      [
        "bytes after the declared end",
        Uint8Array.from([...good, 1, 2, 3, 4]),
        "length_mismatch",
      ],
      [
        "a header that declares less than the file has",
        glbFromChunks(
          [jsonChunk(sampleModelJson()), binChunk(sampleModelBin())],
          { length: good.byteLength - 4 },
        ),
        "length_mismatch",
      ],
      [
        "a header that declares more than the file has",
        glbFromChunks(
          [jsonChunk(sampleModelJson()), binChunk(sampleModelBin())],
          { length: good.byteLength + 4 },
        ),
        "length_mismatch",
      ],
      [
        "a header that declares four gigabytes",
        glbFromChunks([jsonChunk(sampleModelJson())], { length: 0xffffffff }),
        "length_mismatch",
      ],
      ["a header and nothing else", glbFromChunks([]), "first_chunk_not_json"],
      [
        "a first chunk that is the BIN chunk",
        glbFromChunks([binChunk(sampleModelBin())]),
        "first_chunk_not_json",
      ],
      [
        "a first chunk of a type nobody knows",
        glbFromChunks([{ type: 0x12345678, data: text("{}  ") }]),
        "first_chunk_not_json",
      ],
      [
        "the BIN chunk before the JSON chunk",
        glbFromChunks([
          binChunk(sampleModelBin()),
          jsonChunk(sampleModelJson()),
        ]),
        "first_chunk_not_json",
      ],
      [
        "four bytes where a chunk header should be",
        glbFromChunks([{ type: 0, data: new Uint8Array(0) }]).slice(0, 16),
        "length_mismatch",
      ],
      [
        "a chunk header that is cut off (the length is right)",
        (() => {
          const bytes = glbFromChunks([jsonChunk(sampleModelJson())]);
          const stray = Uint8Array.from([...bytes, 9, 9, 9]);
          new DataView(stray.buffer).setUint32(8, stray.byteLength, true);
          return stray;
        })(),
        "chunk_out_of_bounds",
      ],
      [
        "a chunk that claims more bytes than the file has",
        (() => {
          const bytes = glbFromChunks([jsonChunk(sampleModelJson())]);
          new DataView(bytes.buffer).setUint32(12, bytes.byteLength, true);
          return bytes;
        })(),
        "chunk_out_of_bounds",
      ],
      [
        "a chunk that claims four gigabytes",
        (() => {
          const bytes = glbFromChunks([jsonChunk(sampleModelJson())]);
          new DataView(bytes.buffer).setUint32(12, 0xffffffff, true);
          return bytes;
        })(),
        "chunk_out_of_bounds",
      ],
      [
        "a BIN chunk that claims more bytes than the file has",
        (() => {
          const bytes = glbBytes(sampleModelJson(), sampleModelBin());
          const jsonLength = new DataView(bytes.buffer).getUint32(12, true);
          new DataView(bytes.buffer).setUint32(
            20 + jsonLength,
            1_000_000,
            true,
          );
          return bytes;
        })(),
        "chunk_out_of_bounds",
      ],
    ])("refuses %s", (_name, bytes, code) => {
      expect(checkModelFile(bytes)).toEqual(refused(code));
    });
  });

  describe("the chunks after the JSON chunk", () => {
    it.each<[string, ReturnType<typeof jsonChunk>[]]>([
      [
        "a second JSON chunk (a loader would read the last one, not the one that was checked)",
        [
          jsonChunk(sampleModelJson()),
          jsonChunk({ asset: { version: "2.0" } }),
        ],
      ],
      [
        "a second BIN chunk",
        [
          jsonChunk(sampleModelJson()),
          binChunk(sampleModelBin()),
          binChunk(sampleModelBin()),
        ],
      ],
      [
        "a chunk of a type nobody knows",
        [
          jsonChunk(sampleModelJson()),
          { type: 0x58585858, data: new Uint8Array(4) },
        ],
      ],
      [
        "an unknown chunk before the BIN chunk",
        [
          jsonChunk(sampleModelJson()),
          { type: 0x58585858, data: new Uint8Array(4) },
          binChunk(sampleModelBin()),
        ],
      ],
      [
        "a JSON chunk after the BIN chunk",
        [
          jsonChunk(sampleModelJson()),
          binChunk(sampleModelBin()),
          jsonChunk({ asset: { version: "2.0" } }),
        ],
      ],
      [
        "an empty chunk at the end",
        [
          jsonChunk(sampleModelJson()),
          binChunk(sampleModelBin()),
          { type: GLB_CHUNK_BIN, data: new Uint8Array(0) },
        ],
      ],
    ])("refuses %s", (_name, chunks) => {
      expect(checkModelFile(glbFromChunks(chunks))).toEqual(
        refused("unexpected_chunk"),
      );
    });

    it("takes an empty BIN chunk", () => {
      expect(
        checkModelFile(
          glbFromChunks([
            jsonChunk({ asset: { version: "2.0" }, nodes: [] }),
            { type: GLB_CHUNK_BIN, data: new Uint8Array(0) },
          ]),
        ),
      ).toMatchObject({ ok: true });
    });
  });

  describe("the size", () => {
    it("refuses a file one byte over the limit before it looks at it", () => {
      expect(checkModelFile(new Uint8Array(MAX_MODEL_BYTES + 1))).toEqual(
        refused("too_large"),
      );
    });

    it("refuses a JSON chunk one byte over the cap", () => {
      const head = '{"asset":{"version":"2.0"},"nodes":[]}';
      const json = head + " ".repeat(MAX_MODEL_JSON_BYTES + 1 - head.length);
      expect(json.length).toBe(MAX_MODEL_JSON_BYTES + 1);
      expect(checkModelFile(glbFromChunks([rawJson(json)]))).toEqual(
        refused("json_too_large"),
      );
    });

    it("refuses the JSON chunk of a model whose BIN chunk is large, not the file", () => {
      const json = jsonChunk({
        asset: { version: "2.0" },
        pad: "x".repeat(MAX_MODEL_JSON_BYTES),
      });
      expect(checkModelFile(glbFromChunks([json]))).toEqual(
        refused("json_too_large"),
      );
    });
  });

  describe("the JSON", () => {
    it.each<[string, Uint8Array]>([
      ["an empty JSON chunk", glbFromChunks([rawJson("")])],
      ["text that is no JSON", glbFromChunks([rawJson("{asset:")])],
      [
        "a cut off object",
        glbFromChunks([rawJson('{"asset":{"version":"2.0"')]),
      ],
      [
        "NUL padding the way some tools write it",
        glbFromChunks([
          {
            type: GLB_CHUNK_JSON,
            data: Uint8Array.from([
              ...text('{"asset":{"version":"2.0"}}'),
              0,
              0,
            ]),
          },
        ]),
      ],
      [
        "bytes that are no UTF-8",
        glbFromChunks([
          {
            type: GLB_CHUNK_JSON,
            data: Uint8Array.from([0x7b, 0xff, 0xfe, 0x7d]),
          },
        ]),
      ],
      ["an array", glbFromChunks([jsonChunk([1, 2])])],
      ["null", glbFromChunks([jsonChunk("null")])],
      ["a string", glbFromChunks([jsonChunk('"2.0"')])],
      ["a number", glbFromChunks([jsonChunk("2")])],
      [
        "extensionsUsed that is no list (a loader would search the text)",
        withJson((json) => {
          json.extensionsUsed = "KHR_draco_mesh_compression";
        }),
      ],
      [
        "extensionsRequired that is no list",
        withJson((json) => {
          json.extensionsRequired = { a: 1 };
        }),
      ],
    ])("refuses %s", (_name, bytes) => {
      expect(checkModelFile(bytes)).toEqual(refused("invalid_json"));
    });

    it.each<[string, unknown]>([
      ["no asset", undefined],
      ["an asset without a version", {}],
      ["glTF 1", { version: "1.0" }],
      ["glTF 3", { version: "3.0" }],
      ["a version of 2 without the dot", { version: "2" }],
      ["a number as the version", { version: 2 }],
      ["a version in a list", { version: ["2.0"] }],
      ["an asset that is no object", "2.0"],
      ["the version written twice over in another key", { Version: "2.0" }],
    ])("refuses %s", (_name, asset) => {
      const json = sampleModelJson();
      if (asset === undefined) delete json.asset;
      else json.asset = asset;
      expect(checkModelFile(glbBytes(json, sampleModelBin()))).toEqual(
        refused("unsupported_gltf_version"),
      );
    });
  });

  describe("everything lives in the file", () => {
    it.each<[string, (json: Record<string, unknown>) => void]>([
      [
        "a buffer in another file",
        (json) => {
          json.buffers = [{ byteLength: 36, uri: "car.bin" }];
        },
      ],
      [
        "a buffer in a data URI (a fetch of it is no request, yet the app's policy would stop it)",
        (json) => {
          json.buffers = [
            {
              byteLength: 4,
              uri: "data:application/octet-stream;base64,AAAAAA==",
            },
          ];
        },
      ],
      [
        "a buffer on another server",
        (json) => {
          json.buffers = [
            { byteLength: 36, uri: "https://example.org/car.bin" },
          ];
        },
      ],
      [
        "an empty uri",
        (json) => {
          json.buffers = [{ byteLength: 36, uri: "" }];
        },
      ],
      [
        "a uri that is null",
        (json) => {
          json.buffers = [{ byteLength: 36, uri: null }];
        },
      ],
      [
        "an image in another file",
        (json) => {
          json.images = [{ uri: "paint.png" }];
        },
      ],
      [
        "an image in a data URI",
        (json) => {
          json.images = [{ uri: "data:image/png;base64,AAAA" }];
        },
      ],
      [
        "an image that names a uri next to its buffer view",
        (json) => {
          json.images = [
            { bufferView: 0, mimeType: "image/png", uri: "x.png" },
          ];
        },
      ],
      [
        "a second buffer (it could only come from outside the BIN chunk)",
        (json) => {
          json.buffers = [{ byteLength: 36 }, { byteLength: 36 }];
        },
      ],
    ])("refuses %s", (_name, edit) => {
      expect(checkModelFile(withJson(edit))).toEqual(refused("external_data"));
    });

    it("never lets a list that is no array hide a uri or a second buffer from the check", () => {
      const car = { byteLength: 36, uri: "https://example.org/a.bin" };
      const edits: [string, (json: Record<string, unknown>) => void][] = [
        ["buffers as an object", (json) => (json.buffers = { "0": car })],
        [
          "two buffers as an object",
          (json) => (json.buffers = { "0": { byteLength: 36 }, "1": car }),
        ],
        [
          "a data image as an object",
          (json) =>
            (json.images = { "0": { uri: "data:image/png;base64,AAAA" } }),
        ],
        ["buffers as a text", (json) => (json.buffers = "0")],
      ];
      for (const [name, edit] of edits) {
        expect(checkModelFile(withJson(edit)), name).toEqual(
          refused("invalid_json"),
        );
      }
    });

    it("takes an image that lives in a buffer view and a buffer without a uri", () => {
      expect(
        checkModelFile(sampleGlbWithImages([pngHeader(64, 64)])),
      ).toMatchObject({ ok: true });
    });

    it("leaves other things named uri alone", () => {
      expect(
        checkModelFile(
          withJson((json) => {
            json.extras = { uri: "https://example.org/about" };
            json.nodes = [{ name: "Body", extras: { uri: "x" } }];
            json.asset = { version: "2.0", copyright: "uri" };
          }),
        ),
      ).toEqual({ ok: true, nodes: ["Body"] });
    });
  });

  describe("lists a loader indexes by number", () => {
    const LISTS = [
      "buffers",
      "bufferViews",
      "images",
      "textures",
      "nodes",
      "meshes",
      "accessors",
      "materials",
      "extensionsUsed",
      "extensionsRequired",
    ];
    const notLists: [string, unknown][] = [
      ["an object with numeric keys", { "0": { byteLength: 36 } }],
      ["an empty object", {}],
      ["a text", "x"],
      ["a number", 3],
      ["null", null],
      ["true", true],
    ];

    it.each(
      LISTS.flatMap((list) => notLists.map(([what, v]) => [list, what, v])),
    )("refuses %s as %s", (list, _what, value) => {
      const bytes = withJson((json) => {
        json[list as string] = value;
      });
      expect(checkModelFile(bytes)).toEqual(refused("invalid_json"));
    });

    it.each(["buffers", "bufferViews", "images", "accessors", "nodes"])(
      "refuses %s that holds anything but objects",
      (list) => {
        for (const entries of [[1], ["x"], [null], [[]], [true]]) {
          const bytes = withJson((json) => {
            json[list] = entries;
          });
          expect(
            checkModelFile(bytes),
            `${list} ${JSON.stringify(entries)}`,
          ).toEqual(refused("invalid_json"));
        }
      },
    );

    it("takes the lists absent, and textures, meshes, materials of anything inside", () => {
      const json = sampleModelJson();
      json.textures = [1, "x", null];
      json.materials = [{ extras: { isTexture: 1 } }];
      expect(checkModelFile(glbBytes(json, sampleModelBin()))).toMatchObject({
        ok: true,
      });
    });

    it("reads the version before the lists", () => {
      const json = sampleModelJson();
      json.asset = { version: "1.0" };
      json.buffers = {};
      expect(checkModelFile(glbBytes(json, sampleModelBin()))).toEqual(
        refused("unsupported_gltf_version"),
      );
    });
  });

  describe("what a loader would allocate", () => {
    const accessor = (over: Record<string, unknown> = {}) => ({
      bufferView: 0,
      componentType: 5126,
      count: 3,
      type: "VEC3",
      ...over,
    });
    const view = (over: Record<string, unknown> = {}) => ({
      buffer: 0,
      byteOffset: 0,
      byteLength: 36,
      ...over,
    });
    const model = (
      accessors: unknown[],
      views: unknown[] = [view()],
      bin: Uint8Array | null = sampleModelBin(),
    ) => {
      const json = sampleModelJson();
      json.accessors = accessors;
      json.bufferViews = views;
      return glbBytes(json, bin ?? undefined);
    };

    it("takes the sample's accessors, an accessor on the very end of its view and one of count 0", () => {
      expect(checkModelFile(sampleGlb())).toMatchObject({ ok: true });
      expect(
        checkModelFile(model([accessor(), accessor({ count: 0 })])),
      ).toMatchObject({ ok: true });
      expect(
        checkModelFile(model([accessor({ byteOffset: 12, count: 2 })])),
      ).toMatchObject({ ok: true });
    });

    it("takes a strided view whose last element ends exactly at its end", () => {
      // 3 elements of 12 bytes at stride 16: 2 * 16 + 12 = 44
      const bin = new Uint8Array(44);
      expect(
        checkModelFile(
          model([accessor()], [view({ byteLength: 44, byteStride: 16 })], bin),
        ),
      ).toMatchObject({ ok: true });
      expect(
        checkModelFile(
          model([accessor()], [view({ byteLength: 43, byteStride: 16 })], bin),
        ),
      ).toEqual(refused("invalid_accessor"));
    });

    it("refuses the accessor that makes a loader allocate gigabytes out of a few bytes of JSON", () => {
      const json = {
        asset: { version: "2.0" },
        scenes: [{ nodes: [0] }],
        nodes: [{ name: "Body", mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        accessors: [{ componentType: 5126, count: 700_000_000, type: "VEC3" }],
      };
      expect(checkModelFile(glbBytes(json))).toEqual(
        refused("invalid_accessor"),
      );
    });

    it("refuses sparse accessors, with or without a buffer view", () => {
      const sparse = {
        count: 2,
        indices: { bufferView: 0, componentType: 5123 },
        values: { bufferView: 0 },
      };
      for (const over of [{ sparse }, { sparse, bufferView: undefined }]) {
        expect(checkModelFile(model([accessor(over)]))).toEqual(
          refused("sparse_accessor"),
        );
      }
    });

    it.each<[string, Record<string, unknown>]>([
      ["no buffer view", { bufferView: undefined }],
      ["a buffer view that does not exist", { bufferView: 1 }],
      ["a negative buffer view", { bufferView: -1 }],
      ["a buffer view that is a text", { bufferView: "0" }],
      ["a buffer view of 0.5", { bufferView: 0.5 }],
      ["an unknown component type", { componentType: 5127 }],
      ["a component type that is a text", { componentType: "5126" }],
      ["a component type of __proto__", { componentType: "__proto__" }],
      ["an unknown type", { type: "VEC5" }],
      ["a type of constructor", { type: "constructor" }],
      ["a type that is a number", { type: 3 }],
      ["no count", { count: undefined }],
      ["a count that is a text", { count: "3" }],
      ["a negative count", { count: -1 }],
      ["a count with a fraction", { count: 1.5 }],
      ["a count above the safe integers", { count: 2 ** 53 }],
      ["a count of null", { count: null }],
      ["a count that does not fit the view", { count: 4 }],
      ["a count that overflows when multiplied", { count: 2 ** 53 - 1 }],
      ["an offset that is negative", { byteOffset: -4 }],
      ["an offset that is a text", { byteOffset: "4" }],
      ["an offset past the end of the view", { byteOffset: 36, count: 1 }],
      ["an offset and a count that do not fit together", { byteOffset: 4 }],
      ["an offset above the safe integers", { byteOffset: 2 ** 53 }],
      ["min that is no list", { min: 0 }],
      ["max that is no list", { max: "1" }],
      ["min with a text in it", { min: [0, "0", 0] }],
      ["max with null in it (NaN once it is read)", { max: [1, null, 0] }],
      ["max with 17 entries", { max: Array.from({ length: 17 }, () => 0) }],
    ])("refuses an accessor with %s", (_name, over) => {
      const accessors = [accessor(over)];
      // JSON has no undefined: a key left out
      expect(checkModelFile(model(accessors))).toEqual(
        refused("invalid_accessor"),
      );
    });

    it("refuses numbers written out of range (JSON.parse makes them Infinity)", () => {
      const text = JSON.stringify(sampleModelJson());
      for (const [from, to] of [
        ['"count":3', '"count":1e999'],
        ['"min":[0,0,0]', '"min":[-1e999,0,0]'],
        ['"max":[1,1,0]', '"max":[1,1e999,0]'],
      ] as const) {
        expect(text).toContain(from);
        expect(
          checkModelFile(glbBytes(text.replace(from, to), sampleModelBin())),
          to,
        ).toEqual(refused("invalid_accessor"));
      }
    });

    it("takes finite bounds, however large", () => {
      expect(
        checkModelFile(
          model([accessor({ min: [-1e30, 0, 0], max: [1e30, 1, 1] })]),
        ),
      ).toMatchObject({ ok: true });
    });

    it("does the arithmetic of strides without overflow", () => {
      const huge = accessor({ count: 2 ** 52 });
      expect(
        checkModelFile(model([huge], [view({ byteStride: 2 ** 52 })])),
      ).toEqual(refused("invalid_accessor"));
      expect(
        checkModelFile(model([accessor()], [view({ byteStride: 4 })])),
      ).toEqual(refused("invalid_accessor"));
    });

    it.each<[string, Record<string, unknown>]>([
      ["a buffer other than 0", { buffer: 1 }],
      ["no buffer", { buffer: undefined }],
      ["a buffer that is a text", { buffer: "0" }],
      ["no length", { byteLength: undefined }],
      ["a negative length", { byteLength: -1 }],
      ["a length with a fraction", { byteLength: 3.5 }],
      ["a length past the end of the BIN chunk", { byteLength: 40 }],
      ["a length above the safe integers", { byteLength: 2 ** 53 }],
      ["an offset past the end of the BIN chunk", { byteOffset: 8 }],
      ["a negative offset", { byteOffset: -4 }],
      ["an offset that is a text", { byteOffset: "0" }],
      ["a stride that is negative", { byteStride: -12 }],
      ["a stride that is a text", { byteStride: "12" }],
    ])("refuses a buffer view with %s", (_name, over) => {
      const views = [view(over)];
      expect(checkModelFile(model([], views))).toEqual(
        refused("invalid_accessor"),
      );
    });

    it("refuses buffer views and accessors without a BIN chunk, and takes none without one", () => {
      expect(checkModelFile(model([accessor()], [view()], null))).toEqual(
        refused("invalid_accessor"),
      );
      expect(checkModelFile(model([], [view()], null))).toEqual(
        refused("invalid_accessor"),
      );
      expect(checkModelFile(model([], [], null))).toMatchObject({
        ok: true,
      });
    });

    it("measures the view against the BIN chunk's real length, not the buffer's claim", () => {
      const json = sampleModelJson();
      json.buffers = [{ byteLength: 1_000_000 }];
      json.bufferViews = [view({ byteLength: 1_000_000 })];
      expect(checkModelFile(glbBytes(json, sampleModelBin()))).toEqual(
        refused("invalid_accessor"),
      );
    });

    it("runs after the rules about uris and decoders", () => {
      const json = sampleModelJson();
      json.accessors = [accessor({ count: -1 })];
      json.buffers = [{ byteLength: 36, uri: "x.bin" }];
      expect(checkModelFile(glbBytes(json, sampleModelBin()))).toEqual(
        refused("external_data"),
      );
      json.buffers = [{ byteLength: 36 }];
      json.extensionsUsed = ["KHR_draco_mesh_compression"];
      expect(checkModelFile(glbBytes(json, sampleModelBin()))).toEqual(
        refused("unsupported_extension", "KHR_draco_mesh_compression"),
      );
    });
  });

  describe("embedded images", () => {
    const side = MAX_MODEL_IMAGE_SIDE;

    it("takes PNG and JPEG images up to the cap, at their exact sizes", () => {
      expect(
        checkModelFile(
          sampleGlbWithImages([pngHeader(side, side), jpegHeader(1, 1)]),
        ),
      ).toMatchObject({ ok: false, code: "image_too_large" });
      expect(
        checkModelFile(sampleGlbWithImages([pngHeader(side, side)])),
      ).toMatchObject({ ok: true });
      expect(
        checkModelFile(sampleGlbWithImages([jpegHeader(side, 1)])),
      ).toMatchObject({ ok: true });
      expect(
        checkModelFile(sampleGlbWithImages([jpegHeader(1, side)])),
      ).toMatchObject({ ok: true });
    });

    it("keeps the total, not only one image, under the cap", () => {
      expect(MAX_MODEL_IMAGE_PIXELS).toBe(side * side);
      const half = pngHeader(side, side / 2);
      expect(checkModelFile(sampleGlbWithImages([half, half]))).toMatchObject({
        ok: true,
      });
      expect(
        checkModelFile(sampleGlbWithImages([half, half, pngHeader(1, 1)])),
      ).toEqual(refused("image_too_large"));
    });

    it.each<[string, Uint8Array]>([
      ["a PNG one pixel too wide", pngHeader(side + 1, 1)],
      ["a PNG one pixel too high", pngHeader(1, side + 1)],
      [
        "a PNG of four billion pixels a side",
        pngHeader(0xffffffff, 0xffffffff),
      ],
      ["a JPEG one pixel too wide", jpegHeader(side + 1, 1)],
      ["a JPEG of 65535 pixels a side", jpegHeader(65535, 65535)],
    ])("refuses %s", (_name, image) => {
      expect(checkModelFile(sampleGlbWithImages([image]))).toEqual(
        refused("image_too_large"),
      );
    });

    it.each<[string, Uint8Array]>([
      [
        "bytes that are no image",
        new TextEncoder().encode("not an image!!!!!!"),
      ],
      ["an empty image", new Uint8Array(0)],
      ["a PNG cut off in its header", pngHeader(8, 8).slice(0, 20)],
      ["a PNG of no width", pngHeader(0, 8)],
      ["a PNG of no height", pngHeader(8, 0)],
      [
        "a PNG whose first chunk is not IHDR",
        (() => {
          const png = pngHeader(8, 8);
          png[12] = 0x58;
          return png;
        })(),
      ],
      [
        "a JPEG that is only its start",
        new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      ],
      ["a JPEG of no width", jpegHeader(0, 8)],
      [
        "a JPEG without a frame header",
        (() => {
          const jpeg = jpegHeader(8, 8);
          jpeg[21] = 0xe1;
          return jpeg;
        })(),
      ],
      ["a JPEG cut off in its frame header", jpegHeader(8, 8).slice(0, 26)],
      [
        "a WebP image (only PNG and JPEG are taken)",
        new Uint8Array([
          0x52, 0x49, 0x46, 0x46, 0x1a, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56,
          0x50, 0x38, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ]),
      ],
    ])("refuses %s", (_name, image) => {
      expect(checkModelFile(sampleGlbWithImages([image]))).toEqual(
        refused("invalid_image"),
      );
    });

    it("refuses an image that is on no buffer view", () => {
      for (const image of [{}, { bufferView: 7 }, { bufferView: -1 }]) {
        expect(
          checkModelFile(
            withJson((json) => {
              json.images = [image];
            }),
          ),
        ).toEqual(refused("invalid_image"));
      }
    });

    it("does not walk further than a few hundred segments of a JPEG that never gets to a frame", () => {
      const segments = 5000;
      const jpeg = new Uint8Array(2 + segments * 4);
      jpeg.set([0xff, 0xd8], 0);
      for (let i = 0; i < segments; i++) {
        jpeg.set([0xff, 0xe1, 0, 2], 2 + i * 4);
      }
      expect(checkModelFile(sampleGlbWithImages([jpeg]))).toEqual(
        refused("invalid_image"),
      );
    });
  });

  describe("extensions that need a decoder the app cannot run", () => {
    const draco = "KHR_draco_mesh_compression";
    const meshopt = "EXT_meshopt_compression";
    const basis = "KHR_texture_basisu";

    it.each<[string, (json: Record<string, unknown>) => void, string]>([
      [
        "Draco used",
        (json) => {
          json.extensionsUsed = [draco];
        },
        draco,
      ],
      [
        "Draco required",
        (json) => {
          json.extensionsRequired = [draco];
        },
        draco,
      ],
      [
        "Draco used and required",
        (json) => {
          json.extensionsUsed = ["KHR_materials_unlit", draco];
          json.extensionsRequired = [draco];
        },
        draco,
      ],
      [
        "meshopt required",
        (json) => {
          json.extensionsRequired = [meshopt];
        },
        meshopt,
      ],
      [
        "meshopt used by a buffer view",
        (json) => {
          json.extensionsUsed = [meshopt];
          json.bufferViews = [
            {
              buffer: 0,
              byteLength: 36,
              extensions: {
                [meshopt]: {
                  buffer: 0,
                  byteLength: 36,
                  byteStride: 12,
                  count: 3,
                  mode: "ATTRIBUTES",
                },
              },
            },
          ];
        },
        meshopt,
      ],
      [
        "meshopt used by a buffer view that the file does not list as used",
        (json) => {
          json.bufferViews = [
            { buffer: 0, byteLength: 36 },
            { buffer: 0, byteLength: 4, extensions: { [meshopt]: {} } },
          ];
        },
        meshopt,
      ],
      [
        "Basis Universal textures used",
        (json) => {
          json.extensionsUsed = [basis];
        },
        basis,
      ],
      [
        "Basis Universal textures required",
        (json) => {
          json.extensionsRequired = [basis];
        },
        basis,
      ],
      [
        "all three (the first of them is named)",
        (json) => {
          json.extensionsUsed = [basis, meshopt, draco];
          json.extensionsRequired = [basis, meshopt, draco];
        },
        draco,
      ],
      [
        "meshopt and Basis (the first of them is named)",
        (json) => {
          json.extensionsUsed = [basis, meshopt];
        },
        basis,
      ],
    ])("refuses %s", (_name, edit, extension) => {
      expect(checkModelFile(withJson(edit))).toEqual(
        refused("unsupported_extension", extension as VehicleModelExtension),
      );
    });

    it("takes a model that only lists meshopt as used, no buffer view uses it", () => {
      expect(
        checkModelFile(
          withJson((json) => {
            json.extensionsUsed = [meshopt];
          }),
        ),
      ).toMatchObject({ ok: true });
    });

    it("takes extensions that need no decoder", () => {
      const names = [
        "KHR_materials_unlit",
        "KHR_texture_transform",
        "KHR_mesh_quantization",
        "EXT_texture_webp",
      ];
      expect(
        checkModelFile(
          withJson((json) => {
            json.extensionsUsed = names;
            json.extensionsRequired = ["KHR_mesh_quantization"];
          }),
        ),
      ).toMatchObject({ ok: true });
    });

    it("takes an extension list with entries that are no names, and names in another case", () => {
      expect(
        checkModelFile(
          withJson((json) => {
            json.extensionsUsed = [1, null, {}, "khr_draco_mesh_compression"];
          }),
        ),
      ).toMatchObject({ ok: true });
    });
  });

  describe("the node names", () => {
    const names = (list: readonly unknown[]) => {
      const json = sampleModelJson();
      json.nodes = list.map((name) => (name === undefined ? {} : { name }));
      return checkModelFile(glbBytes(json, sampleModelBin()));
    };

    it("keeps the first of equal names, skips empty and missing names and names that are no text, and keeps the order", () => {
      expect(
        names(["B", "A", "B", "", undefined, 7, null, ["A"], "C", "A", "a"]),
      ).toEqual({ ok: true, nodes: ["B", "A", "C", "a"] });
    });

    it("keeps spaces and other characters as they are", () => {
      expect(names([" Wheel 1 ", "Rad vorne/links", "Tür", "車"])).toEqual({
        ok: true,
        nodes: [" Wheel 1 ", "Rad vorne/links", "Tür", "車"],
      });
    });

    it("cuts a long name and counts the cut name as the name", () => {
      const long = "x".repeat(MAX_MODEL_NODE_NAME_LENGTH);
      const result = names([long + "1", long + "2", long, "y"]);
      expect(result).toEqual({ ok: true, nodes: [long, "y"] });
    });

    it("cuts at a character, not in the middle of one", () => {
      const emoji = "🚗";
      const result = names([emoji.repeat(MAX_MODEL_NODE_NAME_LENGTH + 5)]);
      expect(result).toEqual({
        ok: true,
        nodes: [emoji.repeat(MAX_MODEL_NODE_NAME_LENGTH)],
      });
    });

    it("answers the first names up to the cap and no more", () => {
      const all = Array.from(
        { length: MAX_MODEL_NODES + 1 },
        (_, i) => `n${i}`,
      );
      const exact = names(all.slice(0, MAX_MODEL_NODES));
      expect(exact).toMatchObject({ ok: true });
      expect((exact as { nodes: string[] }).nodes).toHaveLength(
        MAX_MODEL_NODES,
      );
      const over = names(all);
      expect((over as { nodes: string[] }).nodes).toEqual(
        all.slice(0, MAX_MODEL_NODES),
      );
    });

    it("counts names, not nodes: a model of many unnamed nodes still lists the named ones", () => {
      const list: unknown[] = Array.from({ length: 20_000 }, () => undefined);
      list.push("Last");
      expect(names(list)).toEqual({ ok: true, nodes: ["Last"] });
    });

    it("has no nodes to list for a model without any", () => {
      const json = sampleModelJson();
      delete json.nodes;
      json.scenes = [];
      expect(checkModelFile(glbBytes(json, sampleModelBin()))).toEqual({
        ok: true,
        nodes: [],
      });
      expect(names([])).toEqual({ ok: true, nodes: [] });
    });

    it("skips names that are only whitespace (the viewer drops them, so they could never be matched)", () => {
      expect(names([" ", "\t\n", "\u00a0", "Body", " Wheel "])).toEqual({
        ok: true,
        nodes: ["Body", " Wheel "],
      });
    });

    it("does not take names from anywhere else", () => {
      const json = sampleModelJson();
      json.nodes = [{ name: "Body" }];
      json.meshes = [{ name: "MeshName", primitives: [] }];
      json.scenes = [{ name: "SceneName", nodes: [0] }];
      json.materials = [{ name: "MaterialName" }];
      expect(checkModelFile(glbBytes(json, sampleModelBin()))).toEqual({
        ok: true,
        nodes: ["Body"],
      });
    });
  });
});
