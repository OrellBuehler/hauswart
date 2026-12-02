import { describe, expect, it } from "vitest";
import type {
  VehicleModelExtension,
  VehicleModelRefusalCode,
} from "#lib/api/enums.ts";
import {
  MAX_MODEL_BYTES,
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
  jsonChunk,
  sampleGlb,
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
            jsonChunk(sampleModelJson()),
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

    it("takes an image that lives in a buffer view and a buffer without a uri", () => {
      expect(
        checkModelFile(
          withJson((json) => {
            json.images = [{ bufferView: 0, mimeType: "image/png" }];
          }),
        ),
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

    it("has no nodes to list for a model without any, or where nodes is no list, or holds no objects", () => {
      for (const nodes of [undefined, null, "Body", { name: "Body" }, 5]) {
        const json = sampleModelJson();
        if (nodes === undefined) delete json.nodes;
        else json.nodes = nodes;
        expect(
          checkModelFile(glbBytes(json, sampleModelBin())),
          String(nodes),
        ).toEqual({ ok: true, nodes: [] });
      }
      expect(names([])).toEqual({ ok: true, nodes: [] });
      const json = sampleModelJson();
      json.nodes = [1, "x", null, [], { name: "Body" }];
      expect(checkModelFile(glbBytes(json, sampleModelBin()))).toEqual({
        ok: true,
        nodes: ["Body"],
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
