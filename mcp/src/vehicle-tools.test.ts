import { describe, expect, it } from "vitest";
import { putVehicleRequestSchema } from "../../src/lib/api/schemas/vehicles";
import { putVehicleModel } from "../../src/lib/server/vehicles/model";
import { putVehicle } from "../../src/lib/server/vehicles/vehicles";
import { sampleGlb } from "../../src/lib/testing/fixtures/glb";
import { useTestFilesDir } from "../../src/lib/testing/files";
import { useMcp } from "./test-harness";

describe("vehicle tools", () => {
  const mcp = useMcp();
  useTestFilesDir();

  async function connect(scopes: ("read" | "write")[] = ["read", "write"]) {
    const session = await mcp.connect({ scopes });
    const vehicle = async (
      name: string,
      plate: string | null,
      extra: Record<string, unknown> = {},
    ) => {
      const asset = await session.ok("create_asset", { name, kind: "vehicle" });
      if (plate !== null || Object.keys(extra).length > 0) {
        putVehicle(
          { db: mcp.db.db, now: Date.now() },
          asset.id,
          putVehicleRequestSchema.parse({ plate, ...extra }),
        );
      }
      return asset.id as string;
    };
    return { ...session, vehicle };
  }

  it("offers get_vehicle to a reader and record_odometer to a writer only", async () => {
    const reader = await connect(["read"]);
    const names = (await reader.client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("get_vehicle");
    expect(names).not.toContain("record_odometer");
    expect(names).not.toContain("set_vehicle_details");
    const writer = await connect();
    expect((await writer.client.listTools()).tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "get_vehicle",
        "record_odometer",
        "set_vehicle_details",
      ]),
    );
  });

  it("sets the details of a vehicle and changes only the fields passed", async () => {
    const { ok, call, vehicle } = await connect();
    const id = await vehicle("Familienauto", null);
    const book = await mcp.db.db.query.costBooks.findFirst();
    putVehicle(
      { db: mcp.db.db, now: Date.now() },
      id,
      putVehicleRequestSchema.parse({
        location: "Tiefgarage",
        costBookId: book?.id,
      }),
    );
    const saved = await ok("set_vehicle_details", {
      vehicle: "Familienauto",
      plate: " ZH 000000 ",
      vin: "TESTVIN0000000001",
      registrationNumber: "000.000.001",
      firstRegistration: "2020-01-15",
      fuel: "petrol",
      tireSizeWinter: "205/55 R16 91V",
    });
    expect(saved).toMatchObject({
      id,
      plate: "ZH 000000",
      vin: "TESTVIN0000000001",
      registrationNumber: "000.000.001",
      firstRegistration: "2020-01-15",
      fuel: "petrol",
      tireSizeWinter: "205/55 R16 91V",
      location: "Tiefgarage",
      odometerUnit: "km",
    });
    const cleared = await ok("set_vehicle_details", {
      vehicle: "zh000000",
      location: null,
      odometerUnit: "mi",
    });
    expect(cleared.location).toBeUndefined();
    expect(cleared).toMatchObject({ plate: "ZH 000000", odometerUnit: "mi" });
    const got = await ok("get_vehicle", { vehicle: id });
    expect(got).toMatchObject({
      plate: "ZH 000000",
      vin: "TESTVIN0000000001",
      fuel: "petrol",
      odometerUnit: "mi",
    });
    expect(got.location).toBeUndefined();
    expect(book).toBeDefined();
    const row = await mcp.db.db.query.vehicleDetails.findFirst();
    expect(row?.costBookId).toBe(book?.id);

    const nothing = await call("set_vehicle_details", { vehicle: id });
    expect(nothing.isError).toBe(true);
    expect(nothing.text).toContain("[invalid_request]");
    const device = await ok("create_asset", { name: "Backofen" });
    const wrong = await call("set_vehicle_details", {
      vehicle: device.id,
      plate: "ZH 000001",
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain("not a vehicle");
  });

  it("records a reading for a vehicle given by name and shows it", async () => {
    const { ok, vehicle, today } = await connect();
    const id = await vehicle("Familienauto", "ZH 000000", {
      odometerUnit: "km",
    });
    const recorded = await ok("record_odometer", {
      vehicle: "Familienauto",
      value: 82_300,
    });
    expect(recorded).toMatchObject({
      vehicle: "Familienauto",
      vehicleId: id,
      date: today,
      value: 82_300,
      unit: "km",
      current: { value: 82_300, date: today, unit: "km" },
    });
    const got = await ok("get_vehicle", { vehicle: "familienauto" });
    expect(got).toMatchObject({
      id,
      name: "Familienauto",
      plate: "ZH 000000",
      odometer: { value: 82_300, date: today, unit: "km" },
    });
  });

  it.each([
    ["the plate", "ZH 000000"],
    ["the plate in lower case without a space", "zh000000"],
    ["the plate with a dash", "zh-000000"],
    ["part of the plate", "zh 0000"],
    ["part of the name", "familie"],
  ])("finds the vehicle by %s", async (_name, ref) => {
    const { ok, vehicle } = await connect();
    const id = await vehicle("Familienauto", "ZH 000000");
    await vehicle("Roller", "BE 000000");
    expect((await ok("get_vehicle", { vehicle: ref })).id).toBe(id);
  });

  it.each(["   ", "\t", " \n "])(
    "refuses a blank vehicle %j instead of taking the only one",
    async (blank) => {
      const { call, vehicle } = await connect();
      await vehicle("Familienauto", "ZH 000000");
      for (const tool of ["get_vehicle", "record_odometer"]) {
        const reply = await call(tool, { vehicle: blank, value: 1 });
        expect(reply.isError, tool).toBe(true);
        expect(reply.text).toContain("[invalid_request]");
        expect(reply.text).toContain("id, name or plate");
      }
      const readings = await call("get_vehicle", { vehicle: "familienauto" });
      expect(readings.json.odometer).toBeUndefined();
    },
  );

  it("says not_found for a reference longer than the search takes", async () => {
    const { call, vehicle } = await connect();
    await vehicle("Familienauto", "ZH 000000");
    const reply = await call("get_vehicle", { vehicle: "x".repeat(110) });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("[not_found]");
    expect(reply.text).toContain("No vehicle matches");
  });

  it("finds it by id", async () => {
    const { ok, vehicle } = await connect();
    const id = await vehicle("Familienauto", null);
    expect((await ok("get_vehicle", { vehicle: id })).name).toBe(
      "Familienauto",
    );
  });

  it("says which vehicles it knows when none matches", async () => {
    const { call, vehicle } = await connect();
    await vehicle("Familienauto", "ZH 000000");
    const reply = await call("get_vehicle", { vehicle: "Traktor" });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("Error [not_found]");
    expect(reply.text).toContain("Familienauto, ZH 000000");
  });

  it("asks for the id when a name fits several vehicles", async () => {
    const { call, vehicle } = await connect();
    await vehicle("Auto Anna", "ZH 000001");
    await vehicle("Auto Ben", "ZH 000002");
    const reply = await call("record_odometer", { vehicle: "auto", value: 1 });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("ambiguous");
    expect(reply.text).toContain("Auto Anna");
    expect(reply.text).toContain("Auto Ben");
  });

  it("does not take a device for a vehicle", async () => {
    const { call, ok } = await connect();
    await ok("create_asset", { name: "Backofen" });
    const reply = await call("record_odometer", {
      vehicle: "Backofen",
      value: 1,
    });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("not a vehicle");
  });

  it("refuses a value lower than the reading before, and takes it with force", async () => {
    const { call, ok, vehicle } = await connect();
    await vehicle("Familienauto", null);
    await ok("record_odometer", {
      vehicle: "Familienauto",
      value: 120_000,
      date: "2020-01-01",
    });
    const refused = await call("record_odometer", {
      vehicle: "Familienauto",
      value: 500,
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("body.value");
    expect(refused.text).toContain("120000");
    const forced = await ok("record_odometer", {
      vehicle: "Familienauto",
      value: 500,
      force: true,
    });
    expect(forced.current.value).toBe(500);
  });

  it("refuses a date in the future", async () => {
    const { call, vehicle, day } = await connect();
    await vehicle("Familienauto", null);
    const reply = await call("record_odometer", {
      vehicle: "Familienauto",
      value: 1,
      date: day(3),
    });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("body.date");
  });

  it("tells which tasks of the vehicle need attention after a reading", async () => {
    const { ok, vehicle } = await connect();
    const id = await vehicle("Familienauto", "ZH 000000");
    await ok("create_task", {
      title: "Service",
      asset: "Familienauto",
      trigger: {
        type: "counter_delta",
        entityId: `odometer:${id}`,
        threshold: 15_000,
        unit: "km",
        orEvery: { every: 12, unit: "month" },
      },
    });
    const first = await ok("record_odometer", {
      vehicle: "ZH 000000",
      value: 80_000,
    });
    expect(first.tasksNeedingAttention).toEqual([]);
    const second = await ok("record_odometer", {
      vehicle: "ZH 000000",
      value: 95_200,
    });
    expect(second.tasksNeedingAttention).toMatchObject([
      { title: "Service", status: "due", asset: "Familienauto" },
    ]);
    const got = await ok("get_vehicle", { vehicle: "ZH 000000" });
    expect(got.tasks).toMatchObject([
      {
        title: "Service",
        status: "due",
        schedule:
          "every 15000 km on the odometer, or every 12 months, whichever comes first",
        progress: { current: 15_200, target: 15_000 },
      },
    ]);
  });

  it("get_vehicle lists the open tasks of the vehicle only", async () => {
    const { ok, vehicle, day } = await connect();
    await vehicle("Familienauto", null);
    await vehicle("Roller", null);
    await ok("create_task", {
      title: "MFK",
      asset: "Familienauto",
      trigger: { type: "one_off", date: day(20) },
    });
    await ok("create_task", {
      title: "Reifen",
      asset: "Roller",
      trigger: { type: "one_off", date: day(20) },
    });
    const got = await ok("get_vehicle", { vehicle: "Familienauto" });
    expect(got.tasks.map((t: { title: string }) => t.title)).toEqual(["MFK"]);
  });

  it("a vehicle without details or readings still answers", async () => {
    const { ok, vehicle } = await connect();
    await vehicle("Familienauto", null);
    const reply = await ok("get_vehicle", { vehicle: "Familienauto" });
    expect(reply).toMatchObject({ name: "Familienauto", odometerUnit: "km" });
    expect(reply.odometer).toBeUndefined();
    expect(reply.plate).toBeUndefined();
  });
});

describe("accessories of a vehicle", () => {
  const mcp = useMcp();

  async function connect(scopes: ("read" | "write")[] = ["read", "write"]) {
    const session = await mcp.connect({ scopes });
    const vehicle = async (name: string, plate: string | null = null) => {
      const asset = await session.ok("create_asset", { name, kind: "vehicle" });
      if (plate !== null) {
        putVehicle(
          { db: mcp.db.db, now: Date.now() },
          asset.id,
          putVehicleRequestSchema.parse({ plate }),
        );
      }
      return asset.id as string;
    };
    return { ...session, vehicle };
  }

  it("creates an accessory for a vehicle given by name, plate or id", async () => {
    const { ok, vehicle } = await connect();
    const id = await vehicle("Familienauto", "ZH 000000");
    await vehicle("Roller", "BE 000000");

    const byName = await ok("create_asset", {
      name: "Dachbox",
      manufacturer: "Beispiel",
      model: "Dachbox 400",
      purchaseDate: "2023-05-20",
      warrantyUntil: "2028-05-20",
      vehicle: "familienauto",
    });
    expect(byName).toMatchObject({
      kind: "device",
      vehicle: "Familienauto",
      vehicleId: id,
    });
    const byPlate = await ok("create_asset", {
      name: "Kindersitz",
      vehicle: "zh-000000",
    });
    expect(byPlate).toMatchObject({ vehicle: "Familienauto", vehicleId: id });
    const byId = await ok("create_asset", { name: "Matten", vehicle: id });
    expect(byId.vehicleId).toBe(id);
    const loose = await ok("create_asset", { name: "Besen" });
    expect(loose.vehicle).toBeUndefined();
    expect(loose.vehicleId).toBeUndefined();
  });

  it("lists the accessories of a vehicle and shows the vehicle of a row", async () => {
    const { ok, vehicle } = await connect();
    const id = await vehicle("Familienauto", "ZH 000000");
    const other = await vehicle("Roller", "BE 000000");
    await ok("create_asset", { name: "Dachbox", vehicle: id });
    await ok("create_asset", { name: "Kindersitz", vehicle: "ZH 000000" });
    await ok("create_asset", { name: "Helm", vehicle: other });
    await ok("create_asset", { name: "Backofen" });

    const names = async (args: Record<string, unknown>) =>
      (await ok("list_assets", args)).assets.map(
        (a: { name: string }) => a.name,
      );
    expect(await names({ vehicle: "Familienauto" })).toEqual([
      "Dachbox",
      "Kindersitz",
    ]);
    expect(await names({ vehicle: "be 000000" })).toEqual(["Helm"]);
    expect(await names({ vehicle: id, q: "kinder" })).toEqual(["Kindersitz"]);
    expect((await ok("list_assets", { vehicle: id })).assets[0]).toMatchObject({
      name: "Dachbox",
      vehicle: "Familienauto",
      vehicleId: id,
    });
    expect(await names({})).toHaveLength(6);
    expect(await names({ kind: "vehicle" })).toEqual([
      "Familienauto",
      "Roller",
    ]);
  });

  it("links, moves and unlinks an existing asset", async () => {
    const { ok, vehicle } = await connect();
    const id = await vehicle("Familienauto");
    const other = await vehicle("Roller");
    await ok("create_asset", { name: "Dachbox" });

    const linked = await ok("update_asset", {
      asset: "Dachbox",
      vehicle: "Familienauto",
    });
    expect(linked).toMatchObject({ vehicle: "Familienauto", vehicleId: id });
    const moved = await ok("update_asset", {
      asset: "Dachbox",
      vehicle: other,
    });
    expect(moved).toMatchObject({ vehicle: "Roller", vehicleId: other });
    const kept = await ok("update_asset", { asset: "Dachbox", model: "400" });
    expect(kept).toMatchObject({ vehicleId: other, model: "400" });
    const unlinked = await ok("update_asset", {
      asset: "Dachbox",
      vehicle: null,
    });
    expect(unlinked.vehicle).toBeUndefined();
    expect(unlinked.vehicleId).toBeUndefined();
  });

  it("says why an accessory cannot be linked", async () => {
    const { ok, call, vehicle } = await connect();
    await vehicle("Familienauto");
    await vehicle("Roller");
    await ok("create_asset", { name: "Backofen" });
    await ok("create_asset", { name: "Dachbox" });

    const notAVehicle = await call("create_asset", {
      name: "Zubehör",
      vehicle: "Backofen",
    });
    expect(notAVehicle.isError).toBe(true);
    expect(notAVehicle.text).toContain("[invalid_request]");
    expect(notAVehicle.text).toContain("not a vehicle");

    const unknown = await call("update_asset", {
      asset: "Dachbox",
      vehicle: "Traktor",
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain("[not_found]");
    expect(unknown.text).toContain("Familienauto");

    const blank = await call("update_asset", {
      asset: "Dachbox",
      vehicle: " ",
    });
    expect(blank.isError).toBe(true);
    expect(blank.text).toContain("[invalid_request]");

    const ofAVehicle = await call("update_asset", {
      asset: "Roller",
      vehicle: "Familienauto",
    });
    expect(ofAVehicle.isError).toBe(true);
    expect(ofAVehicle.text).toContain("[invalid_request]");
    expect(ofAVehicle.text).toContain("body.parentAssetId");
    expect(ofAVehicle.text).toContain("A vehicle cannot have a parent");
    expect(
      (await ok("get_asset", { asset: "Dachbox" })).vehicle,
    ).toBeUndefined();
  });

  it("get_vehicle lists the accessories of that vehicle only", async () => {
    const { ok, call, vehicle } = await connect();
    const id = await vehicle("Familienauto", "ZH 000000");
    const other = await vehicle("Roller");
    const box = await ok("create_asset", {
      name: "Dachbox",
      manufacturer: "Beispiel",
      model: "Dachbox 400",
      purchaseDate: "2023-05-20",
      warrantyUntil: "2028-05-20",
      warrantyExtendedUntil: "2029-05-20",
      serialNumber: "SN-NOT-SHOWN",
      notes: "Hinten rechts verriegeln.",
      vehicle: id,
    });
    await ok("create_asset", { name: "Helm", vehicle: other });
    await ok("create_asset", { name: "Backofen" });

    const got = await ok("get_vehicle", { vehicle: "ZH 000000" });
    expect(got.accessories).toEqual([
      {
        id: box.id,
        name: "Dachbox",
        kind: "device",
        manufacturer: "Beispiel",
        model: "Dachbox 400",
        purchaseDate: "2023-05-20",
        warrantyUntil: "2028-05-20",
        warrantyExtendedUntil: "2029-05-20",
      },
    ]);
    expect(got.accessoriesTruncated).toBeUndefined();
    const reply = await call("get_vehicle", { vehicle: id });
    expect(reply.summary).toContain("1 accessory");
  });

  it("get_vehicle says whether the vehicle has a 3D model, with its file name and size", async () => {
    const { ok, vehicle } = await connect();
    const id = await vehicle("Familienauto", "ZH 000000");
    expect((await ok("get_vehicle", { vehicle: id })).model3d).toBeUndefined();
    const bytes = sampleGlb();
    await putVehicleModel({ db: mcp.db.db, now: Date.now() }, id, {
      bytes,
      filename: "Auto.glb",
    });
    const got = await ok("get_vehicle", { vehicle: id });
    expect(got.model3d).toEqual({
      filename: "Auto.glb",
      size: bytes.byteLength,
    });
    // The car model of the asset is another thing and stays as it was.
    expect(got.model).toBeUndefined();
  });

  it("get_vehicle without accessories says so, and leaves out archived ones", async () => {
    const { ok, call, vehicle } = await connect();
    const id = await vehicle("Familienauto");
    const none = await call("get_vehicle", { vehicle: id });
    expect(none.json.accessories).toEqual([]);
    expect(none.summary).toContain("0 accessories");

    const box = await ok("create_asset", { name: "Dachbox", vehicle: id });
    await ok("update_asset", { asset: box.id, archived: true });
    expect((await ok("get_vehicle", { vehicle: id })).accessories).toEqual([]);
    expect(
      (await ok("get_asset", { asset: box.id })).vehicleId,
      "an archived accessory keeps its vehicle",
    ).toBe(id);
  });

  it("a reader sees the accessories, and a token without write cannot link", async () => {
    const writer = await connect();
    const id = await writer.vehicle("Familienauto");
    await writer.ok("create_asset", { name: "Dachbox", vehicle: id });
    const reader = await connect(["read"]);
    const got = await reader.ok("get_vehicle", { vehicle: id });
    expect(got.accessories).toHaveLength(1);
    expect(
      (await reader.ok("list_assets", { vehicle: id })).assets,
    ).toHaveLength(1);
    const names = (await reader.client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain("create_asset");
    expect(names).not.toContain("update_asset");
  });
});
