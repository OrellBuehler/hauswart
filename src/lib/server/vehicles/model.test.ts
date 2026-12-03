import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import { VEHICLE_MODEL_PARTS } from "#lib/api/enums.ts";
import {
  MAX_MODEL_BYTES,
  patchVehicleModelRequestSchema,
  vehicleModelRefusalDetailsSchema,
} from "#lib/api/schemas/vehicle-models.ts";
import {
  createAsset,
  deleteAsset,
  updateAsset,
} from "#lib/server/assets/assets.ts";
import {
  settleBackgroundWork,
  sweepOrphanFiles,
} from "#lib/server/attachments/attachments.ts";
import { vehicleModels } from "#lib/server/db.ts";
import { mirrorFiles } from "#lib/server/backup/backup.ts";
import { plainPng } from "#lib/server/files/test-images.ts";
import { createAssetRequestSchema } from "#lib/api/schemas/assets.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt, NOW } from "#lib/testing/domain.ts";
import { useTestFilesDir } from "#lib/testing/files.ts";
import {
  SAMPLE_NODE_NAMES,
  glbBytes,
  sampleGlb,
  sampleModelBin,
  sampleModelJson,
} from "#lib/testing/fixtures/glb.ts";
import { failure, fieldErrors, makeVehicle } from "#lib/testing/vehicles.ts";
import {
  deleteVehicleModel,
  getVehicleModel,
  putVehicleModel,
  setVehicleModelParts,
} from "./model";
import { getVehicle } from "./vehicles";

// A hook between the write of the file and the transaction that follows it, to stand in for what a concurrent request does.
const afterPut = vi.hoisted(() => ({ run: null as null | (() => void) }));
vi.mock("#lib/server/files/store.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("#lib/server/files/store.ts")>();
  return {
    ...original,
    putCheckedFile: async (
      ...args: Parameters<typeof original.putCheckedFile>
    ) => {
      const result = await original.putCheckedFile(...args);
      const run = afterPut.run;
      afterPut.run = null;
      run?.();
      return result;
    },
  };
});

const parts = (body: Record<string, string[]>) =>
  patchVehicleModelRequestSchema.parse({ parts: body }).parts;

describe("a vehicle's 3D model", () => {
  const test = useTestDB();
  const files = useTestFilesDir();
  // The real clock, as in a request: the sweep that releases a file compares its age with `now`.
  const ctx = (now = Date.now()) => ctxAt(test.db, now);
  const upload = (
    assetId: string,
    bytes: Uint8Array = sampleGlb(),
    filename = "Auto.glb",
    now?: number,
  ) => putVehicleModel(ctx(now), assetId, { bytes, filename });

  const stored = async () => {
    const out: string[] = [];
    for (const shard of await readdir(files.dir)) {
      for (const name of await readdir(join(files.dir, shard))) {
        out.push(join(files.dir, shard, name));
      }
    }
    return out;
  };
  /** Backdates the stored files, so a sweep may take them (it keeps what is younger than a minute). */
  const age = async () => {
    const old = new Date(Date.now() - 3600_000);
    for (const path of await stored()) await utimes(path, old, old);
  };

  describe("storing", () => {
    it("keeps the file by its sha256 and the names of its nodes, and answers all of it", async () => {
      const car = makeVehicle(test);
      const model = await upload(car.id);
      expect(model).toMatchObject({
        assetId: car.id,
        filename: "Auto.glb",
        size: sampleGlb().byteLength,
        nodes: [...SAMPLE_NODE_NAMES],
        parts: {
          wheels: [],
          engine: [],
          energy: [],
          body: [],
          accessories: [],
        },
      });
      expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(model.path).toBe(`${model.sha256.slice(0, 2)}/${model.sha256}`);
      expect(await stored()).toEqual([join(files.dir, model.path)]);
      expect(getVehicleModel(ctx(), car.id)).toEqual(model);
    });

    it("cleans the name of the file and makes it end in .glb", async () => {
      const car = makeVehicle(test);
      for (const [given, expected] of [
        ["Auto.glb", "Auto.glb"],
        ["AUTO.GLB", "AUTO.GLB"],
        ["../../etc/Auto v2.glb", "Auto v2.glb"],
        ["C:\\models\\car.glb", "car.glb"],
        ["car.png", "car.glb"],
        ["car", "car.glb"],
        ["car.v2", "car.v2.glb"],
        ["", "model.glb"],
        ["...", "model.glb"],
        ["a\r\nb\u202e.glb", "ab.glb"],
      ] as const) {
        expect((await upload(car.id, sampleGlb(), given)).filename, given).toBe(
          expected,
        );
      }
    });

    it("stamps the creation and every change with the time of the request", async () => {
      const car = makeVehicle(test);
      const first = await putVehicleModel(ctx(NOW), car.id, {
        bytes: sampleGlb(),
        filename: "a.glb",
      });
      expect([first.createdAt.getTime(), first.updatedAt.getTime()]).toEqual([
        NOW,
        NOW,
      ]);
      const later = await putVehicleModel(ctx(NOW + 5000), car.id, {
        bytes: sampleGlb(["Body"]),
        filename: "b.glb",
      });
      expect([later.createdAt.getTime(), later.updatedAt.getTime()]).toEqual([
        NOW,
        NOW + 5000,
      ]);
      const mapped = setVehicleModelParts(ctx(NOW + 9000), car.id, parts({}));
      expect(mapped.updatedAt.getTime()).toBe(NOW + 9000);
    });

    it("refuses a file that fails the check, with the reason in details, and keeps nothing of it", async () => {
      const car = makeVehicle(test);
      const draco = glbBytes(
        {
          ...sampleModelJson(),
          extensionsUsed: ["KHR_draco_mesh_compression"],
        },
        sampleModelBin(),
      );
      const err = await failure(() => upload(car.id, draco));
      expect(err.code).toBe("invalid_request");
      expect(err.status).toBe(400);
      expect(fieldErrors(err, "file")).toHaveLength(1);
      expect(vehicleModelRefusalDetailsSchema.parse(err.details)).toEqual({
        code: "unsupported_extension",
        field: "file",
        extension: "KHR_draco_mesh_compression",
      });
      expect(await stored()).toEqual([]);
      expect(test.db.select().from(vehicleModels).all()).toEqual([]);

      const text = await failure(() => upload(car.id, plainPng()));
      expect(vehicleModelRefusalDetailsSchema.parse(text.details)).toEqual({
        code: "not_glb",
        field: "file",
      });
    });

    it("answers 413 for a file over the limit", async () => {
      const car = makeVehicle(test);
      const err = await failure(() =>
        upload(car.id, new Uint8Array(MAX_MODEL_BYTES + 1)),
      );
      expect(err.status).toBe(413);
      expect(err.code).toBe("invalid_request");
      expect(vehicleModelRefusalDetailsSchema.parse(err.details).code).toBe(
        "too_large",
      );
    });

    it("keeps an earlier model when the new file is refused", async () => {
      const car = makeVehicle(test);
      const model = await upload(car.id);
      await failure(() => upload(car.id, plainPng()));
      expect(getVehicleModel(ctx(), car.id)).toEqual(model);
      expect(await stored()).toHaveLength(1);
    });

    describe("when the world changes while the file is written", () => {
      it("is a 404 and takes the file back when the vehicle was deleted meanwhile", async () => {
        const car = makeVehicle(test);
        afterPut.run = () => deleteAsset(ctx(), car.id);
        const err = await failure(() => upload(car.id));
        expect([err.status, err.code]).toEqual([404, "not_found"]);
        expect(test.db.select().from(vehicleModels).all()).toEqual([]);
        expect(await stored()).toEqual([]);
      });

      it("is a 400 and takes the file back when the asset stopped being a vehicle meanwhile", async () => {
        const car = makeVehicle(test);
        afterPut.run = () => {
          updateAsset(ctx(), car.id, { kind: "device" } as Parameters<
            typeof updateAsset
          >[2]);
        };
        const err = await failure(() => upload(car.id));
        expect([err.status, err.code]).toEqual([400, "invalid_request"]);
        expect(test.db.select().from(vehicleModels).all()).toEqual([]);
        expect(await stored()).toEqual([]);
      });

      it("takes the file back when the database write fails, and keeps the earlier model", async () => {
        const car = makeVehicle(test);
        const first = await upload(car.id);
        const other = sampleGlb(["Other"]);
        afterPut.run = () => {
          test.db.$client.exec(
            "CREATE TRIGGER fail_model BEFORE UPDATE ON vehicle_models BEGIN SELECT RAISE(ABORT, 'boom'); END",
          );
        };
        await expect(upload(car.id, other)).rejects.toThrow();
        test.db.$client.exec("DROP TRIGGER fail_model");
        expect(getVehicleModel(ctx(), car.id)).toEqual(first);
        expect(await stored()).toHaveLength(1);
      });

      it("keeps a file that another vehicle's model uses", async () => {
        const one = makeVehicle(test);
        const two = makeVehicle(test);
        await upload(one.id);
        afterPut.run = () => deleteAsset(ctx(), two.id);
        await failure(() => upload(two.id));
        expect(await stored()).toHaveLength(1);
        expect(getVehicleModel(ctx(), one.id).filename).toBe("Auto.glb");
      });
    });

    it("is for vehicles: another kind is a 400 and a missing asset a 404, before the file is looked at", async () => {
      const device = createAsset(
        test,
        createAssetRequestSchema.parse({ name: "Backofen" }),
      );
      for (const bytes of [sampleGlb(), plainPng()]) {
        const err = await failure(() => upload(device.id, bytes));
        expect([err.status, err.code, err.details]).toEqual([
          400,
          "invalid_request",
          undefined,
        ]);
      }
      const missing = await failure(() => upload("missing"));
      expect([missing.status, missing.code]).toEqual([404, "not_found"]);
      expect(await stored()).toEqual([]);
      expect(test.db.select().from(vehicleModels).all()).toEqual([]);
    });

    it("has nothing to answer for a vehicle that has none, or for an asset of another kind", async () => {
      const car = makeVehicle(test);
      const device = createAsset(
        test,
        createAssetRequestSchema.parse({ name: "Backofen" }),
      );
      for (const id of [car.id, device.id, "missing"]) {
        const err = await failure(() => getVehicleModel(ctx(), id));
        expect([err.status, err.code], id).toEqual([404, "not_found"]);
      }
    });
  });

  describe("replacing", () => {
    it("takes the new file and releases the old one", async () => {
      const car = makeVehicle(test);
      const first = await upload(car.id, sampleGlb(["Body", "Wheel"]), "a.glb");
      await age();
      const second = await upload(car.id, sampleGlb(["Body", "Rim"]), "b.glb");
      expect(second.sha256).not.toBe(first.sha256);
      expect(second).toMatchObject({
        filename: "b.glb",
        nodes: ["Body", "Rim"],
      });
      expect(test.db.select().from(vehicleModels).all()).toHaveLength(1);
      expect(await stored()).toEqual([join(files.dir, second.path)]);
    });

    it("keeps the file when it is replaced by itself", async () => {
      const car = makeVehicle(test);
      const first = await upload(car.id, sampleGlb(), "a.glb");
      await age();
      const again = await upload(car.id, sampleGlb(), "b.glb");
      expect(again.sha256).toBe(first.sha256);
      expect(again.filename).toBe("b.glb");
      expect(await stored()).toEqual([join(files.dir, first.path)]);
    });

    it("keeps the part map when every name in it is a node of the new file", async () => {
      const car = makeVehicle(test);
      await upload(car.id, sampleGlb(["Body", "Wheel", "Engine"]));
      setVehicleModelParts(
        ctx(),
        car.id,
        parts({ wheels: ["Wheel"], body: ["Body"] }),
      );
      const replaced = await upload(
        car.id,
        sampleGlb(["Engine", "Body", "Wheel", "Roof"]),
      );
      expect(replaced.parts).toEqual({
        wheels: ["Wheel"],
        engine: [],
        energy: [],
        body: ["Body"],
        accessories: [],
      });
    });

    it("starts the map again when a name in it is no node of the new file", async () => {
      const car = makeVehicle(test);
      await upload(car.id, sampleGlb(["Body", "Wheel"]));
      setVehicleModelParts(
        ctx(),
        car.id,
        parts({ wheels: ["Wheel"], body: ["Body"] }),
      );
      const replaced = await upload(car.id, sampleGlb(["Body", "Rim"]));
      expect(replaced.parts).toEqual({
        wheels: [],
        engine: [],
        energy: [],
        body: [],
        accessories: [],
      });
      expect(test.db.select().from(vehicleModels).get()?.partMap).toEqual({});
    });

    it("keeps an empty map empty, and names are matched exactly", async () => {
      const car = makeVehicle(test);
      await upload(car.id, sampleGlb(["Body"]));
      expect((await upload(car.id, sampleGlb(["Rim"]))).parts.wheels).toEqual(
        [],
      );
      setVehicleModelParts(ctx(), car.id, parts({ body: ["Rim"] }));
      const replaced = await upload(car.id, sampleGlb(["rim"]));
      expect(replaced.parts.body).toEqual([]);
    });
  });

  describe("the part map", () => {
    const setup = async () => {
      const car = makeVehicle(test);
      await upload(car.id);
      return car;
    };

    it("is saved whole: a part that is left out is empty", () => {
      return setup().then((car) => {
        const saved = setVehicleModelParts(
          ctx(),
          car.id,
          parts({
            wheels: ["Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR"],
            engine: ["Engine"],
          }),
        );
        expect(saved.parts).toEqual({
          wheels: ["Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR"],
          engine: ["Engine"],
          energy: [],
          body: [],
          accessories: [],
        });
        const again = setVehicleModelParts(
          ctx(),
          car.id,
          parts({ accessories: ["Roof_Box"] }),
        );
        expect(again.parts).toEqual({
          wheels: [],
          engine: [],
          energy: [],
          body: [],
          accessories: ["Roof_Box"],
        });
        expect(getVehicleModel(ctx(), car.id).parts).toEqual(again.parts);
        expect(setVehicleModelParts(ctx(), car.id, parts({})).parts).toEqual({
          wheels: [],
          engine: [],
          energy: [],
          body: [],
          accessories: [],
        });
      });
    });

    it("keeps the order of the names it was given", async () => {
      const car = await setup();
      const saved = setVehicleModelParts(
        ctx(),
        car.id,
        parts({ body: ["Roof_Box", "Body", "Battery"] }),
      );
      expect(saved.parts.body).toEqual(["Roof_Box", "Body", "Battery"]);
    });

    it("refuses a node in two parts, or twice in one, with a 400 on parts", async () => {
      const car = await setup();
      const maps: Record<string, string[]>[] = [
        { wheels: ["Body"], body: ["Body"] },
        { wheels: ["Wheel_FL", "Wheel_FL"] },
        { wheels: ["Body"], engine: ["Engine"], accessories: ["Body"] },
      ];
      for (const map of maps) {
        const err = await failure(() =>
          setVehicleModelParts(ctx(), car.id, parts(map)),
        );
        expect([err.status, err.code], JSON.stringify(map)).toEqual([
          400,
          "invalid_request",
        ]);
        expect(fieldErrors(err, "parts")).toHaveLength(1);
      }
      expect(
        fieldErrors(
          await failure(() =>
            setVehicleModelParts(
              ctx(),
              car.id,
              parts({ wheels: ["Body", "Engine"], body: ["Body", "Engine"] }),
            ),
          ),
          "parts",
        ),
      ).toEqual([
        "A node belongs to one part at most: 2 names are used more than once",
      ]);
      expect(getVehicleModel(ctx(), car.id).parts.wheels).toEqual([]);
    });

    it("refuses names that are no node of the model, and says how many", async () => {
      const car = await setup();
      const one = await failure(() =>
        setVehicleModelParts(
          ctx(),
          car.id,
          parts({ wheels: ["Body", "Nope"] }),
        ),
      );
      expect(fieldErrors(one, "parts")).toEqual([
        "1 name is no node of this model",
      ]);
      const three = await failure(() =>
        setVehicleModelParts(
          ctx(),
          car.id,
          parts({ wheels: ["a", "b"], body: ["Body", "c"] }),
        ),
      );
      expect(fieldErrors(three, "parts")).toEqual([
        "3 names are no node of this model",
      ]);
      // Names count exactly.
      const cased = await failure(() =>
        setVehicleModelParts(ctx(), car.id, parts({ wheels: ["body"] })),
      );
      expect(fieldErrors(cased, "parts")).toHaveLength(1);
      expect(getVehicleModel(ctx(), car.id).parts.wheels).toEqual([]);
    });

    it("has nothing to change for a vehicle without a model, and is for vehicles", async () => {
      const car = makeVehicle(test);
      const none = await failure(() =>
        setVehicleModelParts(ctx(), car.id, parts({})),
      );
      expect([none.status, none.code]).toEqual([404, "not_found"]);
      const device = createAsset(
        test,
        createAssetRequestSchema.parse({ name: "Backofen" }),
      );
      const other = await failure(() =>
        setVehicleModelParts(ctx(), device.id, parts({})),
      );
      expect([other.status, other.code]).toEqual([400, "invalid_request"]);
      const missing = await failure(() =>
        setVehicleModelParts(ctx(), "missing", parts({})),
      );
      expect([missing.status, missing.code]).toEqual([404, "not_found"]);
    });

    it("has a key for every part the contract names", () => {
      expect(VEHICLE_MODEL_PARTS).toEqual([
        "wheels",
        "engine",
        "energy",
        "body",
        "accessories",
      ]);
    });
  });

  describe("deleting", () => {
    it("removes the row and releases the file", async () => {
      const car = makeVehicle(test);
      const model = await upload(car.id);
      await age();
      await deleteVehicleModel(ctx(), car.id);
      expect(test.db.select().from(vehicleModels).all()).toEqual([]);
      expect(await stored()).toEqual([]);
      const err = await failure(() => getVehicleModel(ctx(), car.id));
      expect(err.status).toBe(404);
      expect(getVehicle(ctx(), car.id).model).toBeNull();
      expect(model.assetId).toBe(car.id);
    });

    it("keeps a file younger than a minute for the daily sweep", async () => {
      const car = makeVehicle(test);
      await upload(car.id);
      await deleteVehicleModel(ctx(), car.id);
      expect(await stored()).toHaveLength(1);
      await age();
      expect(await sweepOrphanFiles(ctx(Date.now()), files.dir)).toEqual({
        files: 1,
        temps: 0,
      });
      expect(await stored()).toEqual([]);
    });

    it("is a 404 without a model, a 400 for another kind and a 404 for a missing asset", async () => {
      const car = makeVehicle(test);
      const device = createAsset(
        test,
        createAssetRequestSchema.parse({ name: "Backofen" }),
      );
      expect(
        (await failure(() => deleteVehicleModel(ctx(), car.id))).status,
      ).toBe(404);
      expect(
        (await failure(() => deleteVehicleModel(ctx(), device.id))).status,
      ).toBe(400);
      expect(
        (await failure(() => deleteVehicleModel(ctx(), "missing"))).status,
      ).toBe(404);
    });

    it("lets a vehicle take a model again afterwards", async () => {
      const car = makeVehicle(test);
      await upload(car.id);
      await deleteVehicleModel(ctx(), car.id);
      const again = await upload(car.id, sampleGlb(["Body"]));
      expect(again.nodes).toEqual(["Body"]);
    });
  });

  describe("the stored file", () => {
    it("is stored once for two vehicles that have the same model, and kept until neither has it", async () => {
      const first = makeVehicle(test, "Auto");
      const second = makeVehicle(test, "Zweitwagen");
      const a = await upload(first.id);
      const b = await upload(second.id);
      expect(b.sha256).toBe(a.sha256);
      expect(await stored()).toHaveLength(1);
      await age();

      await deleteVehicleModel(ctx(), first.id);
      expect(await stored()).toHaveLength(1);
      expect(getVehicleModel(ctx(), second.id).sha256).toBe(a.sha256);

      await deleteVehicleModel(ctx(), second.id);
      expect(await stored()).toEqual([]);
    });

    it("keeps their part maps apart", async () => {
      const first = makeVehicle(test, "Auto");
      const second = makeVehicle(test, "Zweitwagen");
      await upload(first.id);
      await upload(second.id);
      setVehicleModelParts(ctx(), first.id, parts({ engine: ["Engine"] }));
      expect(getVehicleModel(ctx(), second.id).parts.engine).toEqual([]);
    });

    it("is not deleted by the orphan sweep while a model uses it, and is once none does", async () => {
      const car = makeVehicle(test);
      await upload(car.id);
      await age();
      expect(await sweepOrphanFiles(ctx(Date.now()), files.dir)).toEqual({
        files: 0,
        temps: 0,
      });
      expect(await stored()).toHaveLength(1);
      test.db
        .delete(vehicleModels)
        .where(eq(vehicleModels.assetId, car.id))
        .run();
      expect(await sweepOrphanFiles(ctx(Date.now()), files.dir)).toEqual({
        files: 1,
        temps: 0,
      });
    });

    it("is part of the backup: the files mirror copies it with the rest", async () => {
      const car = makeVehicle(test);
      const model = await upload(car.id);
      const backups = await mkdtemp(join(tmpdir(), "hauswart-model-backup-"));
      try {
        expect(mirrorFiles(files.dir, backups)).toEqual({
          copied: 1,
          skipped: 0,
        });
        expect(
          await readdir(join(backups, "files", model.sha256.slice(0, 2))),
        ).toEqual([model.sha256]);
      } finally {
        await rm(backups, { recursive: true, force: true });
      }
    });
  });

  describe("with the asset", () => {
    it("goes with a deleted vehicle: the row and, once nothing uses it, the file", async () => {
      const car = makeVehicle(test);
      await upload(car.id);
      await age();
      deleteAsset(ctx(), car.id);
      await settleBackgroundWork();
      expect(test.db.select().from(vehicleModels).all()).toEqual([]);
      expect(await stored()).toEqual([]);
    });

    it("leaves the file to the vehicle that still has it", async () => {
      const first = makeVehicle(test, "Auto");
      const second = makeVehicle(test, "Zweitwagen");
      await upload(first.id);
      const kept = await upload(second.id);
      await age();
      deleteAsset(ctx(), first.id);
      await settleBackgroundWork();
      expect(await stored()).toEqual([join(files.dir, kept.path)]);
      expect(getVehicleModel(ctx(), second.id).sha256).toBe(kept.sha256);
    });

    it("keeps a vehicle from changing its kind while it has a model", async () => {
      const car = makeVehicle(test);
      await upload(car.id);
      const err = await failure(() =>
        Promise.resolve().then(() =>
          updateAsset(ctx(), car.id, { kind: "device" }),
        ),
      );
      expect([err.status, err.code]).toEqual([400, "invalid_request"]);
      expect(fieldErrors(err, "kind")).toEqual([
        "Remove the vehicle's 3D model before changing its kind",
      ]);
      await deleteVehicleModel(ctx(), car.id);
      expect(updateAsset(ctx(), car.id, { kind: "device" }).kind).toBe(
        "device",
      );
    });

    it("names it with the other things that keep a vehicle's kind", async () => {
      const car = makeVehicle(test);
      await upload(car.id);
      test.db.$client.exec(
        `insert into vehicle_details (asset_id, plate) values ('${car.id}', 'ZH 000000')`,
      );
      const err = await failure(() =>
        Promise.resolve().then(() =>
          updateAsset(ctx(), car.id, { kind: "device" }),
        ),
      );
      expect(fieldErrors(err, "kind")).toEqual([
        "Remove the vehicle's saved details and 3D model before changing its kind",
      ]);
    });

    it("is summed up in the details of the vehicle", async () => {
      const car = makeVehicle(test);
      expect(getVehicle(ctx(), car.id).model).toBeNull();
      const model = await upload(car.id, sampleGlb(), "Auto.glb", NOW);
      expect(getVehicle(ctx(), car.id).model).toEqual({
        filename: "Auto.glb",
        size: model.size,
        updatedAt: new Date(NOW),
      });
    });
  });

  it("is a refusal with no file name in it: a name is the household's own", async () => {
    const car = makeVehicle(test);
    const err = await failure(() =>
      upload(car.id, plainPng(), "Meine Garage Strasse 1.glb"),
    );
    expect(JSON.stringify(err.toBody())).not.toContain("Garage");
    expect(err).toBeInstanceOf(ApiError);
  });
});
