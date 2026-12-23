import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createAssetRequestSchema } from "#lib/api/schemas/assets.ts";
import { createCostRequestSchema } from "#lib/api/schemas/costs.ts";
import { createFuelLogRequestSchema } from "#lib/api/schemas/fuel-logs.ts";
import { createAsset } from "#lib/server/assets/assets.ts";
import { createCost, getCost } from "#lib/server/costs/costs.ts";
import {
  aiTasks,
  assets,
  costBooks,
  odometerReadings,
  vehicleDetails,
} from "#lib/server/db.ts";
import { plainPng } from "#lib/server/files/test-images.ts";
import { createFuelLog } from "#lib/server/vehicles/fuel-logs.ts";
import { putVehicle } from "#lib/server/vehicles/vehicles.ts";
import { putVehicleRequestSchema } from "#lib/api/schemas/vehicles.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { at, ctxAt, NOW } from "#lib/testing/domain.ts";
import { samplePdf, useTestFilesDir } from "#lib/testing/files.ts";
import { failure, fieldErrors, makeVehicle } from "#lib/testing/vehicles.ts";
import {
  completeAiTask,
  countAiTasks,
  createAiTask,
  dismissAiTask,
  getAiTask,
  listAiTasks,
  recordAiTask,
  type NewAiTask,
} from "./ai-tasks";

const KEY = "fuel-key-0001";

describe("fuel receipts in the queue", () => {
  const test = useTestDB();
  const files = useTestFilesDir();
  const ctx = (now = NOW) => ctxAt(test.db, now);

  async function world() {
    const anna = await createTestUser({ displayName: "Anna", role: "admin" });
    const car = makeVehicle(ctx());
    const input = (over: Partial<NewAiTask> = {}): NewAiTask => ({
      kind: "fuel_receipt",
      bytes: plainPng(64, 48),
      filename: "beleg.png",
      declaredMime: "image/png",
      assetId: car.id,
      odometer: 48_210,
      ...over,
    });
    const upload = (over: Partial<NewAiTask> = {}, now = NOW) =>
      createAiTask(ctx(now), input(over), anna.id);
    const record = (over: Partial<NewAiTask> = {}, now = NOW) =>
      recordAiTask(ctx(now), input(over), anna.id);
    const reading = (date: string, value: number) =>
      createFuelLog(
        ctx(),
        car.id,
        createFuelLogRequestSchema.parse({
          date,
          odometer: value,
          quantity: 30,
          amountMinor: 5_000,
        }),
        anna.id,
      );
    const setUnit = (unit: "km" | "mi") =>
      putVehicle(
        ctx(),
        car.id,
        putVehicleRequestSchema.parse({ odometerUnit: unit }),
      );
    return { anna, car, input, upload, record, reading, setUnit };
  }

  const rows = () => test.db.select().from(aiTasks).all();

  it("keeps the reading, a full tank and today by default, and records no reading", async () => {
    const { car, upload } = await world();
    const task = await upload();
    expect(task).toMatchObject({
      kind: "fuel_receipt",
      status: "pending",
      assetId: car.id,
      assetName: "Testauto",
      odometer: 48_210,
      odometerUnit: "km",
      fullTank: true,
      fuelDate: "2026-06-15",
    });
    expect(test.db.select().from(odometerReadings).all()).toHaveLength(0);
  });

  it("keeps a partial fill, an earlier date, a decimal reading and the vehicle's unit", async () => {
    const { upload, setUnit } = await world();
    setUnit("mi");
    const task = await upload({
      odometer: 12_345.5,
      fullTank: false,
      fuelDate: "2026-06-01",
    });
    expect(task).toMatchObject({
      odometer: 12_345.5,
      odometerUnit: "mi",
      fullTank: false,
      fuelDate: "2026-06-01",
    });
  });

  it("takes today in the household zone, not the server's or UTC", async () => {
    const { upload } = await world();
    // 00:30 on 16 June in Zurich is still 15 June in UTC.
    const task = await upload({}, at("2026-06-16", "00:30"));
    expect(task.fuelDate).toBe("2026-06-16");
  });

  it("refuses a date in the future on fuelDate and stores nothing", async () => {
    const { upload } = await world();
    const err = await failure(() => upload({ fuelDate: "2026-06-16" }));
    expect(err.code).toBe("invalid_request");
    expect(fieldErrors(err, "fuelDate")).toEqual(["Must not be in the future"]);
    expect(rows()).toHaveLength(0);
    expect(await readdir(files.dir)).toHaveLength(0);
  });

  it("needs a vehicle and a reading", async () => {
    const { upload } = await world();
    const device = createAsset(
      ctx(),
      createAssetRequestSchema.parse({ name: "Backofen" }),
    );
    for (const [over, field] of [
      [{ assetId: undefined }, "assetId"],
      [{ assetId: "nobody" }, "assetId"],
      [{ assetId: device.id }, "assetId"],
      [{ odometer: undefined }, "odometer"],
    ] as const) {
      const err = await failure(() => upload(over));
      expect([field, fieldErrors(err, field).length]).toEqual([field, 1]);
    }
    expect(rows()).toHaveLength(0);
  });

  it("refuses the three fields for a plain receipt, on the field", async () => {
    const { car, upload, record } = await world();
    for (const [field, value] of [
      ["odometer", 100],
      ["fullTank", true],
      ["fullTank", false],
      ["fuelDate", "2026-06-10"],
    ] as const) {
      const over = {
        kind: "receipt",
        assetId: car.id,
        odometer: undefined,
        [field]: value,
      } as Partial<NewAiTask>;
      for (const call of [upload, record]) {
        const err = await failure(() => call(over));
        expect([field, fieldErrors(err, field).length]).toEqual([field, 1]);
      }
    }
    expect(rows()).toHaveLength(0);
    // Without them the same request is an ordinary receipt for the car.
    const task = await upload({ kind: "receipt", odometer: undefined });
    expect(task).toMatchObject({ kind: "receipt", odometer: null });
  });

  it("checks the reading against those around the date, like a fill, with the reading in the way", async () => {
    const { upload, reading } = await world();
    reading("2026-06-01", 48_000);
    reading("2026-06-10", 48_500);
    const lower = await failure(() =>
      upload({ fuelDate: "2026-06-12", odometer: 48_400 }),
    );
    expect(fieldErrors(lower, "odometer")).toHaveLength(1);
    expect(lower.details).toMatchObject({
      code: "lower_than_previous",
      field: "odometer",
      reading: { value: 48_500, date: "2026-06-10" },
    });
    const higher = await failure(() =>
      upload({ fuelDate: "2026-06-05", odometer: 48_600 }),
    );
    expect(higher.details).toMatchObject({
      code: "higher_than_next",
      field: "odometer",
      reading: { value: 48_500, date: "2026-06-10" },
    });
    expect(rows()).toHaveLength(0);
    expect(await readdir(files.dir)).toHaveLength(0);
    // Between them, and equal to a neighbour, is fine.
    for (const [fuelDate, odometer] of [
      ["2026-06-05", 48_300],
      ["2026-06-12", 48_500],
      ["2026-06-12", 49_000],
    ] as const) {
      await upload({ fuelDate, odometer });
    }
    expect(rows()).toHaveLength(3);
  });

  it("answers a retry with the first task even once a later reading would refuse it", async () => {
    const { record, reading } = await world();
    const first = await record({ idempotencyKey: KEY });
    reading("2026-06-15", 48_900);
    const again = await record({ idempotencyKey: KEY });
    expect(again.replayed).toBe(true);
    expect(again.task.id).toBe(first.task.id);
    expect(rows()).toHaveLength(1);
  });

  it("answers a retry after midnight, when the date was left out both times", async () => {
    const { record } = await world();
    const first = await record(
      { idempotencyKey: KEY },
      at("2026-06-15", "23:59"),
    );
    const again = await record(
      { idempotencyKey: KEY },
      at("2026-06-16", "00:01"),
    );
    expect(again.replayed).toBe(true);
    expect(again.task.fuelDate).toBe(first.task.fuelDate);
  });

  it("refuses the key for another reading, tank state or date; leaving fullTank out is true", async () => {
    const { record } = await world();
    await record({ idempotencyKey: KEY });
    for (const over of [
      { odometer: 48_211 },
      { fullTank: false },
      { fuelDate: "2026-06-15" },
    ]) {
      const err = await failure(() => record({ idempotencyKey: KEY, ...over }));
      expect([Object.keys(over), err.code]).toEqual([
        Object.keys(over),
        "conflict",
      ]);
    }
    expect(
      (await record({ idempotencyKey: KEY, fullTank: true })).replayed,
    ).toBe(true);
    // A plain receipt of the same bytes and device under the same key is another receipt.
    const err = await failure(() =>
      record({ idempotencyKey: KEY, kind: "receipt", odometer: undefined }),
    );
    expect(err.code).toBe("conflict");
    expect(rows()).toHaveLength(1);
  });

  it("keeps the digest of a plain receipt exactly as it was before the fuel fields", async () => {
    const { anna } = await world();
    const book = test.db
      .insert(costBooks)
      .values({ id: "pin-book", name: "Reise", slug: "reise" })
      .returning()
      .get();
    test.db
      .insert(assets)
      .values({
        id: "pin-asset",
        name: "Gerät",
        slug: "geraet",
        qrSlug: "pinasset01",
        kind: "device",
      })
      .run();
    const digestOfKey = async (key: string, over: Partial<NewAiTask>) => {
      const { task } = await recordAiTask(
        ctx(),
        {
          kind: "receipt",
          bytes: samplePdf(),
          filename: "beleg.pdf",
          declaredMime: "application/pdf",
          idempotencyKey: key,
          ...over,
        },
        anna.id,
      );
      return test.db
        .select({ digest: aiTasks.idempotencyDigest })
        .from(aiTasks)
        .where(eq(aiTasks.id, task.id))
        .get()?.digest;
    };
    // The values written by releases up to 1.1.1; changing them breaks every retry across an upgrade.
    expect(await digestOfKey("pin-key-0001", {})).toBe(
      "74ac35627cc167729666dc3ee13cd2f98a5e0e88ac92a77a14d036180bd2bada",
    );
    expect(
      await digestOfKey("pin-key-0002", {
        bookId: book.id,
        assetId: "pin-asset",
      }),
    ).toBe("dedac7550ddf3ccb508cec74e53aa87073b5b281167c5cfc0b0cbb8a4e047bca");
  });

  it("pins the digest of a fuel receipt as the plain one plus the three values", async () => {
    const { anna } = await world();
    test.db
      .insert(assets)
      .values({
        id: "pin-car",
        name: "Auto",
        slug: "auto",
        qrSlug: "pincar0001",
        kind: "vehicle",
      })
      .run();
    const { task } = await recordAiTask(
      ctx(),
      {
        kind: "fuel_receipt",
        bytes: samplePdf(),
        filename: "beleg.pdf",
        declaredMime: "application/pdf",
        assetId: "pin-car",
        odometer: 100,
        idempotencyKey: KEY,
      },
      anna.id,
    );
    const file = createHash("sha256").update(samplePdf()).digest("hex");
    expect(
      test.db
        .select({ digest: aiTasks.idempotencyDigest })
        .from(aiTasks)
        .where(eq(aiTasks.id, task.id))
        .get()?.digest,
    ).toBe(
      createHash("sha256")
        .update(
          JSON.stringify([
            "fuel_receipt",
            null,
            "pin-car",
            file,
            100,
            true,
            null,
          ]),
        )
        .digest("hex"),
    );
  });

  it("is booked with a fill and completed, dismissed, counted and listed like any receipt", async () => {
    const { anna, car, upload } = await world();
    const booked = await upload();
    const thrownAway = await upload();
    await upload({ kind: "receipt", odometer: undefined, assetId: undefined });
    const fill = createFuelLog(
      ctx(),
      car.id,
      createFuelLogRequestSchema.parse({
        odometer: booked.odometer,
        quantity: 40,
        amountMinor: 7_500,
        fullTank: booked.fullTank,
        receiptTaskId: booked.id,
      }),
      anna.id,
    );
    const done = completeAiTask(
      ctx(),
      booked.id,
      { createdFuelLogIds: [fill.id] },
      "mcp",
      anna.id,
    );
    expect(done.status).toBe("done");
    expect(done.resultCosts.map((c) => c.fuelLogId)).toEqual([fill.id]);
    const entry = getCost(ctx(), done.resultCosts[0].id);
    expect(entry.reviewNeeded).toBe(true);
    expect(done.attachment).toMatchObject({
      ownerType: "cost",
      ownerId: entry.id,
    });
    expect(
      dismissAiTask(ctx(), thrownAway.id, {}, "session", anna.id).status,
    ).toBe("dismissed");

    const ids = (filter: Parameters<typeof listAiTasks>[1]) =>
      listAiTasks(ctx(), filter, { limit: 50 }).items.map((t) => t.id);
    expect(ids({ kind: "fuel_receipt" }).sort()).toEqual(
      [booked.id, thrownAway.id].sort(),
    );
    expect(countAiTasks(ctx(), { kind: "fuel_receipt" })).toBe(2);
    expect(countAiTasks(ctx(), { kind: "fuel_receipt", status: "done" })).toBe(
      1,
    );
    expect(countAiTasks(ctx(), { kind: "receipt" })).toBe(1);
  });

  it("keeps the reading and its unit when the vehicle is deleted, and can still be closed", async () => {
    const { anna, car, upload, setUnit } = await world();
    setUnit("mi");
    const task = await upload();
    test.db.delete(assets).where(eq(assets.id, car.id)).run();
    expect(getAiTask(ctx(), task.id)).toMatchObject({
      assetId: null,
      assetName: null,
      odometer: 48_210,
      odometerUnit: "mi",
      fuelDate: "2026-06-15",
    });
    const entry = createCost(
      ctx(),
      createCostRequestSchema.parse({
        title: "Tanken",
        amountMinor: 7_500,
        category: "fuel",
        receiptTaskId: task.id,
      }),
      anna.id,
    );
    expect(
      completeAiTask(
        ctx(),
        task.id,
        { createdCostIds: [entry.id] },
        "mcp",
        anna.id,
      ).status,
    ).toBe("done");
  });

  it("shows the unit the vehicle has now", async () => {
    const { car, upload, setUnit } = await world();
    const task = await upload();
    expect(task.odometerUnit).toBe("km");
    setUnit("mi");
    expect(getAiTask(ctx(), task.id).odometerUnit).toBe("mi");
    test.db
      .delete(vehicleDetails)
      .where(eq(vehicleDetails.assetId, car.id))
      .run();
    expect(getAiTask(ctx(), task.id).odometerUnit).toBe("km");
  });

  it("takes a receipt for an archived vehicle, as the fuel log does", async () => {
    const { car, upload } = await world();
    test.db
      .update(assets)
      .set({ archivedAt: new Date(NOW) })
      .where(eq(assets.id, car.id))
      .run();
    expect((await upload()).assetId).toBe(car.id);
  });
});
