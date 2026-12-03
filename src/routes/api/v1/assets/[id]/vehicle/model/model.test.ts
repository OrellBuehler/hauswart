import { createHash } from "node:crypto";
import { readdir, utimes } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createApiClient, endpointUrl } from "#lib/api/client.ts";
import { endpoints } from "#lib/api/registry.ts";
import {
  MAX_MODEL_BYTES,
  MAX_MODEL_REQUEST_BYTES,
  vehicleModelRefusalDetailsSchema,
} from "#lib/api/schemas/vehicle-models.ts";
import { settleBackgroundWork } from "#lib/server/attachments/attachments.ts";
import {
  createCaller,
  createInProcessFetch,
  errorCode,
} from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { useTestFilesDir } from "#lib/testing/files.ts";
import {
  SAMPLE_NODE_NAMES,
  glbBytes,
  sampleGlb,
  sampleModelBin,
  sampleModelJson,
} from "#lib/testing/fixtures/glb.ts";

interface ModelBody {
  filename: string;
  size: number;
  sha256: string;
  nodes: string[];
  parts: Record<string, string[]>;
  fileUrl: string;
  createdAt: string;
  updatedAt: string;
}

const EMPTY_PARTS = {
  wheels: [],
  engine: [],
  energy: [],
  body: [],
  accessories: [],
};

const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

describe("vehicle 3D model API", () => {
  useTestDB();
  const files = useTestFilesDir();

  async function setup() {
    const user = await createTestUser();
    const call = createCaller({ session: loginTestUser(user).token });
    const create = async (name: string, kind = "vehicle") =>
      (await call("POST", "/api/v1/assets", { json: { name, kind } })).body as {
        id: string;
      };
    return { user, call, create, car: await create("Familienauto") };
  }

  const form = (bytes: Uint8Array, name = "Auto.glb") => ({
    file: new File([bytes as BlobPart], name, { type: "model/gltf-binary" }),
  });
  const modelUrl = (id: string) => `/api/v1/assets/${id}/vehicle/model`;

  async function put(
    call: ReturnType<typeof createCaller>,
    id: string,
    bytes: Uint8Array = sampleGlb(),
    name = "Auto.glb",
  ) {
    return call("PUT", modelUrl(id), { form: form(bytes, name) });
  }

  const storedFiles = async () => {
    const out: string[] = [];
    for (const shard of await readdir(files.dir)) {
      for (const name of await readdir(join(files.dir, shard))) {
        out.push(join(files.dir, shard, name));
      }
    }
    return out;
  };
  const age = async () => {
    const old = new Date(Date.now() - 3600_000);
    for (const path of await storedFiles()) await utimes(path, old, old);
  };

  describe("PUT /assets/{id}/vehicle/model", () => {
    it("stores the model and answers with it, the names of its nodes included", async () => {
      const { call, car } = await setup();
      const bytes = sampleGlb();
      const r = await put(call, car.id, bytes, "Mein Auto.glb");
      expect(r.res.status).toBe(200);
      expect(r.res.headers.get("cache-control")).toBe("no-store");
      expect(r.body).toEqual({
        filename: "Mein Auto.glb",
        size: bytes.byteLength,
        sha256: sha(bytes),
        nodes: [...SAMPLE_NODE_NAMES],
        parts: EMPTY_PARTS,
        fileUrl: `/api/v1/assets/${car.id}/vehicle/model/file`,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
      // Where the file lies on the disk is the server's business.
      expect(r.body).not.toHaveProperty("path");
    });

    it("works with an API token of the write scope and needs no Origin", async () => {
      const { user, call, car } = await setup();
      const bearer = createTestToken(user, { scopes: ["read", "write"] }).token;
      const viaToken = createCaller({ bearer });
      const r = await viaToken("PUT", modelUrl(car.id), {
        form: form(sampleGlb()),
        origin: null,
      });
      expect(r.res.status).toBe(200);
      expect((await call("GET", modelUrl(car.id))).res.status).toBe(200);
    });

    it("is refused for a token that can only read, and for a cookie from another origin", async () => {
      const { user, call, car } = await setup();
      const readOnly = createCaller({
        bearer: createTestToken(user, { scopes: ["read"] }).token,
      });
      const denied = await readOnly("PUT", modelUrl(car.id), {
        form: form(sampleGlb()),
      });
      expect([denied.res.status, errorCode(denied)]).toEqual([
        403,
        "forbidden",
      ]);
      const cross = await call("PUT", modelUrl(car.id), {
        form: form(sampleGlb()),
        origin: "https://evil.example",
      });
      expect([cross.res.status, errorCode(cross)]).toEqual([
        403,
        "csrf_failed",
      ]);
      expect((await call("GET", modelUrl(car.id))).res.status).toBe(404);
    });

    it("needs exactly one file part", async () => {
      const { user, call, car } = await setup();
      const none = await call("PUT", modelUrl(car.id), { form: { x: "y" } });
      expect([none.res.status, errorCode(none)]).toEqual([
        400,
        "invalid_request",
      ]);
      const text = await call("PUT", modelUrl(car.id), {
        form: { file: "not a file" },
      });
      expect([text.res.status, errorCode(text)]).toEqual([
        400,
        "invalid_request",
      ]);
      const extra = await call("PUT", modelUrl(car.id), {
        form: { ...form(sampleGlb()), caption: "x" },
      });
      expect(extra.res.status).toBe(400);
      expect(
        (
          extra.body as {
            error: { details: { body: { unknownKeys: string[] } } };
          }
        ).error.details.body.unknownKeys,
      ).toEqual(["caption"]);
      // A cookie must send multipart (403 otherwise, the CSRF rule); a token that sends JSON is told to send a form.
      const asJson = await call("PUT", modelUrl(car.id), { json: {} });
      expect([asJson.res.status, errorCode(asJson)]).toEqual([
        403,
        "csrf_failed",
      ]);
      const viaToken = createCaller({
        bearer: createTestToken(user, { scopes: ["write"] }).token,
      });
      const json = await viaToken("PUT", modelUrl(car.id), { json: {} });
      expect(json.res.status).toBe(415);
      expect(await storedFiles()).toEqual([]);
    });

    it("refuses a file that fails the check with its reason in details", async () => {
      const { call, car } = await setup();
      const draco = glbBytes(
        {
          ...sampleModelJson(),
          extensionsRequired: ["KHR_draco_mesh_compression"],
        },
        sampleModelBin(),
      );
      const r = await put(call, car.id, draco);
      expect([r.res.status, errorCode(r)]).toEqual([400, "invalid_request"]);
      const { details } = (
        r.body as {
          error: {
            details: {
              body: { fieldErrors: Record<string, string[]> };
            };
          };
        }
      ).error;
      expect(details.body.fieldErrors.file).toHaveLength(1);
      expect(vehicleModelRefusalDetailsSchema.parse(details)).toEqual({
        code: "unsupported_extension",
        field: "file",
        extension: "KHR_draco_mesh_compression",
      });

      const png = await put(
        call,
        car.id,
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]),
      );
      expect(
        vehicleModelRefusalDetailsSchema.parse(
          (png.body as { error: { details: unknown } }).error.details,
        ).code,
      ).toBe("not_glb");
      const external = await put(
        call,
        car.id,
        glbBytes(
          {
            ...sampleModelJson(),
            buffers: [{ byteLength: 36, uri: "car.bin" }],
          },
          sampleModelBin(),
        ),
      );
      expect(
        vehicleModelRefusalDetailsSchema.parse(
          (external.body as { error: { details: unknown } }).error.details,
        ).code,
      ).toBe("external_data");
      const huge = await put(
        call,
        car.id,
        glbBytes({
          asset: { version: "2.0" },
          meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
          nodes: [{ name: "Body", mesh: 0 }],
          accessors: [
            { componentType: 5126, count: 700_000_000, type: "VEC3" },
          ],
        }),
      );
      expect([huge.res.status, errorCode(huge)]).toEqual([
        400,
        "invalid_request",
      ]);
      expect(
        vehicleModelRefusalDetailsSchema.parse(
          (huge.body as { error: { details: unknown } }).error.details,
        ).code,
      ).toBe("invalid_accessor");
      const objectBuffers = await put(
        call,
        car.id,
        glbBytes(
          {
            ...sampleModelJson(),
            buffers: {
              "0": { uri: "https://example.org/a.bin", byteLength: 36 },
            },
          },
          sampleModelBin(),
        ),
      );
      expect(
        vehicleModelRefusalDetailsSchema.parse(
          (objectBuffers.body as { error: { details: unknown } }).error.details,
        ).code,
      ).toBe("invalid_json");
      expect(await storedFiles()).toEqual([]);
      expect((await call("GET", modelUrl(car.id))).res.status).toBe(404);
    });

    it("answers 413 with the code too_large for a file over the limit that still fits the request", async () => {
      const { call, car } = await setup();
      const r = await put(call, car.id, new Uint8Array(MAX_MODEL_BYTES + 1));
      expect([r.res.status, errorCode(r)]).toEqual([413, "invalid_request"]);
      expect(
        vehicleModelRefusalDetailsSchema.parse(
          (r.body as { error: { details: unknown } }).error.details,
        ).code,
      ).toBe("too_large");
    });

    it("answers 413 without details for a body over the request limit, as an attachment does", async () => {
      const { call, car } = await setup();
      const r = await put(
        call,
        car.id,
        new Uint8Array(MAX_MODEL_REQUEST_BYTES + 10),
      );
      expect([r.res.status, errorCode(r)]).toEqual([413, "invalid_request"]);
      expect(
        (r.body as { error: { details?: unknown } }).error.details,
      ).toBeUndefined();
    });

    it("takes a model of exactly the size limit", async () => {
      const { call, car } = await setup();
      const json = sampleModelJson();
      const base = glbBytes(json, new Uint8Array(0));
      const room = MAX_MODEL_BYTES - base.byteLength;
      const bytes = glbBytes(json, new Uint8Array(room));
      expect(bytes.byteLength).toBe(MAX_MODEL_BYTES);
      expect((await put(call, car.id, bytes)).res.status).toBe(200);
    });

    it("replaces the model, keeps the part map only when it still fits, and releases the old file", async () => {
      const { call, car } = await setup();
      await put(call, car.id, sampleGlb(["Body", "Wheel", "Engine"]));
      await call("PATCH", modelUrl(car.id), {
        json: { parts: { wheels: ["Wheel"], engine: ["Engine"] } },
      });
      await age();

      const kept = await put(
        call,
        car.id,
        sampleGlb(["Engine", "Wheel", "Body", "Roof"]),
        "Neu.glb",
      );
      expect(kept.res.status).toBe(200);
      expect(kept.body).toMatchObject({
        filename: "Neu.glb",
        nodes: ["Engine", "Wheel", "Body", "Roof"],
        parts: { ...EMPTY_PARTS, wheels: ["Wheel"], engine: ["Engine"] },
      });
      expect(await storedFiles()).toHaveLength(1);
      await age();

      const reset = await put(call, car.id, sampleGlb(["Body", "Rim"]));
      expect(reset.body).toMatchObject({
        nodes: ["Body", "Rim"],
        parts: EMPTY_PARTS,
      });
      expect(await storedFiles()).toHaveLength(1);
      expect((await call("GET", modelUrl(car.id))).body).toEqual(reset.body);
    });

    it("works through the typed client with the file passed as a File", async () => {
      const { user, car } = await setup();
      const session = loginTestUser(user).token;
      const api = createApiClient(createInProcessFetch({ session }));
      const bytes = sampleGlb();
      const model = await api.call(endpoints.vehicleModelPut, {
        params: { id: car.id },
        body: { file: new File([bytes as BlobPart], "Auto.glb") },
      });
      expect(model.nodes).toEqual([...SAMPLE_NODE_NAMES]);
      expect(model.fileUrl).toBe(
        endpointUrl(endpoints.vehicleModelFile, { params: { id: car.id } }),
      );
      const file = await api.call(endpoints.vehicleModelFile, {
        params: { id: car.id },
      });
      expect(file.headers.get("content-type")).toBe("model/gltf-binary");
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
      const patched = await api.call(endpoints.vehicleModelPatch, {
        params: { id: car.id },
        body: { parts: { body: ["Body"] } },
      });
      expect(patched.parts.body).toEqual(["Body"]);
      const got = await api.call(endpoints.vehicleModelGet, {
        params: { id: car.id },
      });
      expect(got).toEqual(patched);
      await api.call(endpoints.vehicleModelDelete, { params: { id: car.id } });
    });
  });

  describe("GET /assets/{id}/vehicle/model", () => {
    it("is a 404 for a vehicle without a model", async () => {
      const { call, car } = await setup();
      const r = await call("GET", modelUrl(car.id));
      expect([r.res.status, errorCode(r)]).toEqual([404, "not_found"]);
    });

    it("answers the model, with every part in the map", async () => {
      const { call, car } = await setup();
      await put(call, car.id);
      const r = await call("GET", modelUrl(car.id));
      expect(r.res.status).toBe(200);
      expect(r.body).toMatchObject({
        filename: "Auto.glb",
        nodes: [...SAMPLE_NODE_NAMES],
        parts: EMPTY_PARTS,
      });
    });

    it("can be read with a token of the read scope", async () => {
      const { user, call, car } = await setup();
      await put(call, car.id);
      const readOnly = createCaller({
        bearer: createTestToken(user, { scopes: ["read"] }).token,
      });
      expect((await readOnly("GET", modelUrl(car.id))).res.status).toBe(200);
      expect(
        (await readOnly("GET", `${modelUrl(car.id)}/file`)).res.status,
      ).toBe(200);
    });

    it("is the same for every user: the household shares its vehicles", async () => {
      const { call, car } = await setup();
      await put(call, car.id);
      const other = await createTestUser();
      const theirs = createCaller({ session: loginTestUser(other).token });
      const r = await theirs("GET", modelUrl(car.id));
      expect(r.res.status).toBe(200);
      expect((await theirs("DELETE", modelUrl(car.id))).res.status).toBe(204);
    });
  });

  describe("GET /assets/{id}/vehicle/model/file", () => {
    it("serves the stored bytes as a binary glTF, sandboxed, as an attachment", async () => {
      const { call, car } = await setup();
      const bytes = sampleGlb();
      await put(call, car.id, bytes, "Mein Auto.glb");
      const r = await call("GET", `${modelUrl(car.id)}/file`);
      expect(r.res.status).toBe(200);
      expect(r.body).toBeInstanceOf(Uint8Array);
      expect(r.body as Uint8Array).toEqual(bytes);
      const h = r.res.headers;
      expect(h.get("content-type")).toBe("model/gltf-binary");
      expect(h.get("x-content-type-options")).toBe("nosniff");
      expect(h.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(h.get("content-security-policy")).toContain("default-src 'none'");
      expect(h.get("content-security-policy")).toContain("sandbox");
      expect(h.get("referrer-policy")).toBe("no-referrer");
      expect(h.get("etag")).toBe(`"${sha(bytes)}"`);
      expect(h.get("cache-control")).toBe("private, no-cache");
      expect(h.get("content-length")).toBe(String(bytes.byteLength));
      expect(h.get("content-disposition")).toBe(
        "attachment; filename=\"Mein Auto.glb\"; filename*=UTF-8''Mein%20Auto.glb",
      );
    });

    it("answers a matching If-None-Match with 304 and no body, and the ETag follows the file", async () => {
      const { call, car } = await setup();
      const first = sampleGlb();
      await put(call, car.id, first);
      const url = `${modelUrl(car.id)}/file`;
      const etag = `"${sha(first)}"`;

      const same = await call("GET", url, {
        headers: { "if-none-match": etag },
      });
      expect(same.res.status).toBe(304);
      expect(same.body).toBeNull();
      expect(same.res.headers.get("etag")).toBe(etag);
      expect(same.res.headers.get("cache-control")).toBe("private, no-cache");

      const second = sampleGlb(["Body"]);
      await put(call, car.id, second);
      const changed = await call("GET", url, {
        headers: { "if-none-match": etag },
      });
      expect(changed.res.status).toBe(200);
      expect(changed.body as Uint8Array).toEqual(second);
      expect(changed.res.headers.get("etag")).toBe(`"${sha(second)}"`);
      const again = await call("GET", url, {
        headers: { "if-none-match": `"${sha(second)}"` },
      });
      expect(again.res.status).toBe(304);
    });

    it("is a 404 for a vehicle without a model and for a model whose file is gone", async () => {
      const { call, car } = await setup();
      const url = `${modelUrl(car.id)}/file`;
      expect(errorCode(await call("GET", url))).toBe("not_found");
      await put(call, car.id);
      const { rm } = await import("node:fs/promises");
      for (const path of await storedFiles()) await rm(path);
      const gone = await call("GET", url);
      expect([gone.res.status, errorCode(gone)]).toEqual([404, "not_found"]);
    });

    it("refuses an attachment's address for it and the other way round: they share nothing", async () => {
      const { call, car } = await setup();
      await put(call, car.id);
      const id = ((await call("GET", modelUrl(car.id))).body as ModelBody)
        .sha256;
      const attachment = await call("GET", `/api/v1/attachments/${id}/content`);
      expect(attachment.res.status).toBe(404);
    });
  });

  describe("PATCH /assets/{id}/vehicle/model", () => {
    async function withModel() {
      const world = await setup();
      await put(world.call, world.car.id);
      return world;
    }
    const patch = (
      call: ReturnType<typeof createCaller>,
      id: string,
      json: unknown,
    ) => call("PATCH", modelUrl(id), { json });

    it("saves the part map and answers the model", async () => {
      const { call, car } = await withModel();
      const r = await patch(call, car.id, {
        parts: {
          wheels: ["Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR"],
          body: ["Body"],
          accessories: ["Roof_Box"],
        },
      });
      expect(r.res.status).toBe(200);
      expect((r.body as ModelBody).parts).toEqual({
        wheels: ["Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR"],
        engine: [],
        energy: [],
        body: ["Body"],
        accessories: ["Roof_Box"],
      });
      expect((await call("GET", modelUrl(car.id))).body).toEqual(r.body);
    });

    it("replaces the whole map, and empty parts clear it", async () => {
      const { call, car } = await withModel();
      await patch(call, car.id, { parts: { engine: ["Engine"] } });
      const r = await patch(call, car.id, { parts: { energy: ["Battery"] } });
      expect((r.body as ModelBody).parts).toEqual({
        ...EMPTY_PARTS,
        energy: ["Battery"],
      });
      const cleared = await patch(call, car.id, { parts: {} });
      expect((cleared.body as ModelBody).parts).toEqual(EMPTY_PARTS);
    });

    it("is a 400 on parts for a node in two parts or twice in one", async () => {
      const { call, car } = await withModel();
      for (const parts of [
        { wheels: ["Body"], body: ["Body"] },
        { wheels: ["Wheel_FL", "Wheel_FL"] },
      ]) {
        const r = await patch(call, car.id, { parts });
        expect([r.res.status, errorCode(r)]).toEqual([400, "invalid_request"]);
        const fieldErrors = (
          r.body as {
            error: {
              details: { body: { fieldErrors: Record<string, string[]> } };
            };
          }
        ).error.details.body.fieldErrors;
        expect(Object.keys(fieldErrors)).toEqual(["parts"]);
      }
    });

    it("is a 400 on parts naming how many names are no node of the model", async () => {
      const { call, car } = await withModel();
      const r = await patch(call, car.id, {
        parts: { wheels: ["Nope", "Body", "Nothing"] },
      });
      expect(r.res.status).toBe(400);
      expect(
        (
          r.body as {
            error: {
              details: { body: { fieldErrors: { parts: string[] } } };
            };
          }
        ).error.details.body.fieldErrors.parts,
      ).toEqual(["2 names are no node of this model"]);
    });

    it("refuses what the schema does not take", async () => {
      const { call, car } = await withModel();
      for (const json of [
        {},
        { parts: null },
        { parts: [] },
        { parts: { tires: ["Body"] } },
        { parts: { wheels: "Body" } },
        { parts: { wheels: [1] } },
        { parts: { wheels: [""] } },
        { parts: { wheels: ["x".repeat(201)] } },
        { parts: { wheels: Array.from({ length: 5001 }, (_, i) => `n${i}`) } },
        { parts: {}, extra: true },
      ]) {
        const r = await patch(call, car.id, json);
        expect(
          [r.res.status, errorCode(r)],
          JSON.stringify(json).slice(0, 60),
        ).toEqual([400, "invalid_request"]);
      }
    });

    it("takes the largest part map there is: 5000 names of 200 characters, as long as UTF-8 makes them", async () => {
      const { call, car } = await setup();
      const names = Array.from(
        { length: 5000 },
        (_, i) => `${i}`.padStart(8, "0") + "\u00e4".repeat(192),
      );
      expect((await put(call, car.id, sampleGlb(names))).res.status).toBe(200);
      const body = {
        parts: {
          wheels: names.slice(0, 1000),
          engine: names.slice(1000, 2500),
          body: names.slice(2500),
        },
      };
      // Over a megabyte, which is what a smaller request limit would have refused.
      expect(
        new TextEncoder().encode(JSON.stringify(body)).byteLength,
      ).toBeGreaterThan(1024 * 1024);
      const r = await patch(call, car.id, body);
      expect(r.res.status).toBe(200);
      const parts = (r.body as ModelBody).parts;
      expect(
        [parts.wheels, parts.engine, parts.body].map((list) => list.length),
      ).toEqual([1000, 1500, 2500]);
    });

    it("is a 404 for a vehicle without a model", async () => {
      const { call, car } = await setup();
      const r = await patch(call, car.id, { parts: {} });
      expect([r.res.status, errorCode(r)]).toEqual([404, "not_found"]);
    });
  });

  describe("DELETE /assets/{id}/vehicle/model", () => {
    it("answers 204, removes the model and releases the file", async () => {
      const { call, car } = await setup();
      await put(call, car.id);
      await age();
      const r = await call("DELETE", modelUrl(car.id));
      expect(r.res.status).toBe(204);
      expect(r.body).toBeNull();
      expect(errorCode(await call("GET", modelUrl(car.id)))).toBe("not_found");
      expect(errorCode(await call("GET", `${modelUrl(car.id)}/file`))).toBe(
        "not_found",
      );
      expect(await storedFiles()).toEqual([]);
    });

    it("is a 404 when there is none, also the second time", async () => {
      const { call, car } = await setup();
      expect(errorCode(await call("DELETE", modelUrl(car.id)))).toBe(
        "not_found",
      );
      await put(call, car.id);
      expect((await call("DELETE", modelUrl(car.id))).res.status).toBe(204);
      expect(errorCode(await call("DELETE", modelUrl(car.id)))).toBe(
        "not_found",
      );
    });

    it("leaves the other vehicle's model alone when two vehicles have the same file", async () => {
      const { call, create, car } = await setup();
      const second = await create("Zweitwagen");
      await put(call, car.id);
      await put(call, second.id);
      expect(await storedFiles()).toHaveLength(1);
      await age();
      expect((await call("DELETE", modelUrl(car.id))).res.status).toBe(204);
      expect(await storedFiles()).toHaveLength(1);
      const served = await call("GET", `${modelUrl(second.id)}/file`);
      expect(served.res.status).toBe(200);
      expect(served.body as Uint8Array).toEqual(sampleGlb());
      expect((await call("DELETE", modelUrl(second.id))).res.status).toBe(204);
      expect(await storedFiles()).toEqual([]);
    });

    it("goes with the vehicle: the model is gone and the file released", async () => {
      const { call, create, car } = await setup();
      const second = await create("Zweitwagen");
      await put(call, car.id);
      await put(call, second.id);
      await age();
      expect(
        (await call("DELETE", `/api/v1/assets/${car.id}`)).res.status,
      ).toBe(204);
      await settleBackgroundWork();
      expect(await storedFiles()).toHaveLength(1);
      expect((await call("GET", modelUrl(second.id))).res.status).toBe(200);
      expect(
        (await call("DELETE", `/api/v1/assets/${second.id}`)).res.status,
      ).toBe(204);
      await settleBackgroundWork();
      expect(await storedFiles()).toEqual([]);
      expect(errorCode(await call("GET", modelUrl(car.id)))).toBe("not_found");
    });
  });

  describe("GET /assets/{id}/vehicle", () => {
    it("tells whether the vehicle has a model: its name, size and time, null without one", async () => {
      const { call, car } = await setup();
      const before = await call("GET", `/api/v1/assets/${car.id}/vehicle`);
      expect(before.body).toMatchObject({ model: null });
      const bytes = sampleGlb();
      const stored = (await put(call, car.id, bytes, "Auto.glb"))
        .body as ModelBody;
      const after = await call("GET", `/api/v1/assets/${car.id}/vehicle`);
      expect((after.body as { model: unknown }).model).toEqual({
        filename: "Auto.glb",
        size: bytes.byteLength,
        updatedAt: stored.updatedAt,
      });
      const saved = await call("PUT", `/api/v1/assets/${car.id}/vehicle`, {
        json: { plate: "ZH 000000" },
      });
      expect((saved.body as { model: unknown }).model).toMatchObject({
        filename: "Auto.glb",
      });
      await call("DELETE", modelUrl(car.id));
      const gone = await call("GET", `/api/v1/assets/${car.id}/vehicle`);
      expect(gone.body).toMatchObject({ model: null });
    });

    it("leaves the asset itself as it was", async () => {
      const { call, car } = await setup();
      await put(call, car.id);
      const asset = (await call("GET", `/api/v1/assets/${car.id}`))
        .body as Record<string, unknown>;
      expect(asset).not.toHaveProperty("model3d");
      expect(asset).not.toHaveProperty("modelFile");
      expect(asset.vehicle).toEqual({ plate: null, odometer: null });
    });
  });
});
