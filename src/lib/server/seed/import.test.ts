import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import { createApiClient, type FetchLike } from "#lib/api/client.ts";
import { endpoints } from "#lib/api/registry.ts";
import {
  seedSchema,
  type Seed,
  type SeedInput,
} from "#lib/api/schemas/seed.ts";
import {
  assets,
  rooms,
  taskPreparations,
  taskSteps,
  tasks,
} from "#lib/server/db.ts";
import { createInProcessFetch } from "#lib/testing/api.ts";
import { createTestToken, createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { importSeed, SeedError } from "./import";

const exampleJson = (): SeedInput =>
  JSON.parse(
    readFileSync(join(process.cwd(), "seed", "example.de.json"), "utf8"),
  );
type SeedAssign = NonNullable<SeedInput["tasks"]>[number]["assign"];
const example = (): Seed => seedSchema.parse(exampleJson());
const vehiclesInFile = (seed: Seed) =>
  seed.assets.filter((a) => a.vehicle !== undefined).length;
const tasksWithSteps = (seed: Seed) =>
  seed.tasks.filter((t) => t.steps !== undefined).length;

describe("seed import", () => {
  const test = useTestDB();

  async function client(
    scopes: ("read" | "write" | "admin")[] = ["read", "write"],
  ) {
    const user = await createTestUser({ displayName: "Anna", role: "admin" });
    await createTestUser({ displayName: "Ben" });
    const calls: string[] = [];
    const inner = createInProcessFetch({
      bearer: createTestToken(user, { kind: "integration", scopes }).token,
    });
    const spy: FetchLike = (input, init) => {
      calls.push(`${init?.method ?? "GET"} ${input.split("?")[0]}`);
      return inner(input, init);
    };
    return {
      user,
      api: createApiClient(spy, "http://localhost"),
      writes: () => calls.filter((c) => !c.startsWith("GET ")),
      reset: () => calls.splice(0),
    };
  }
  const rowCounts = () => ({
    rooms: test.db.select().from(rooms).all().length,
    assets: test.db.select().from(assets).all().length,
    tasks: test.db.select().from(tasks).all().length,
    preps: test.db.select().from(taskPreparations).all().length,
    steps: test.db.select().from(taskSteps).all().length,
  });

  it("validates the example seed file", () => {
    const seed = example();
    expect(seed.rooms.map((r) => r.name)).toEqual([
      "Küche",
      "Bad",
      "Wohnzimmer",
      "Keller",
      "Schlafzimmer",
    ]);
    expect(seed.assets.map((a) => a.name)).toEqual(
      expect.arrayContaining([
        "Waschmaschine",
        "Kühlschrank",
        "Backofen",
        "Monstera",
      ]),
    );
    expect(seed.tasks.map((t) => t.trigger.type)).toEqual(
      expect.arrayContaining(["interval", "calendar", "min_per_period"]),
    );
  });

  it("imports the example through the API", async () => {
    const { api } = await client();
    const seed = example();
    const lines: string[] = [];
    const report = await importSeed(api, seed, { log: (l) => lines.push(l) });
    expect(report).toEqual({
      household: "skipped",
      rooms: { created: 5, updated: 0, unchanged: 0 },
      assets: { created: seed.assets.length, updated: 0, unchanged: 0 },
      vehicles: { created: vehiclesInFile(seed), updated: 0, unchanged: 0 },
      tasks: { created: seed.tasks.length, updated: 0, unchanged: 0 },
      preparations: {
        created: seed.tasks.reduce((n, t) => n + t.preparations.length, 0),
        updated: 0,
        unchanged: 0,
      },
      steps: { created: tasksWithSteps(seed), updated: 0, unchanged: 0 },
    });
    expect(lines).toContain("room kueche created");
    expect(lines).toContain("steps of dampfabzug-filter written");
    expect(lines.some((l) => l.startsWith("household skipped"))).toBe(true);
    expect(rowCounts()).toMatchObject({
      rooms: 5,
      assets: seed.assets.length,
      tasks: seed.tasks.length,
    });

    const filter = test.db
      .select()
      .from(tasks)
      .all()
      .find((t) => t.externalRef === "dampfabzug-filter")!;
    expect(filter).toMatchObject({
      source: "seed",
      externalSource: "seed",
      category: "filter",
      priority: "high",
    });
    const { items } = await api.call(
      (await import("#lib/api/registry.ts")).endpoints.tasksList,
      {
        query: { limit: 200 },
      },
    );
    const byRef = new Map(items.map((t) => [t.externalRef, t]));
    expect(byRef.get("dampfabzug-filter")).toMatchObject({
      assetName: "Dampfabzug",
      state: { status: expect.any(String) },
    });
    expect(byRef.get("putzen-bad")).toMatchObject({
      assignMode: "rotate",
      roomName: "Bad",
    });
    expect(byRef.get("putzen-bad")?.rotationOrder).toHaveLength(2);
    expect(byRef.get("putzen-kueche")?.rotationStrategy).toBe("fair");
    expect(items.every((t) => t.state !== null)).toBe(true);
  });

  it("sets the household when the token may", async () => {
    const { api } = await client(["read", "write", "admin"]);
    const first = await importSeed(api, example());
    expect(first.household).toBe("updated");
    expect(await importSeed(api, example())).toMatchObject({
      household: "unchanged",
    });
    const household = await api.call(endpoints.householdGet);
    expect(household).toMatchObject({
      name: "Musterwohnung",
      handoverDate: "2026-01-01",
    });
  });

  it("is idempotent: a second run writes nothing", async () => {
    const { api, writes, reset } = await client(["read", "write", "admin"]);
    const seed = example();
    await importSeed(api, seed);
    const before = rowCounts();
    reset();
    const report = await importSeed(api, seed);
    expect(writes()).toEqual([]);
    expect(report).toEqual({
      household: "unchanged",
      rooms: { created: 0, updated: 0, unchanged: 5 },
      assets: { created: 0, updated: 0, unchanged: seed.assets.length },
      vehicles: { created: 0, updated: 0, unchanged: vehiclesInFile(seed) },
      tasks: { created: 0, updated: 0, unchanged: seed.tasks.length },
      preparations: {
        created: 0,
        updated: 0,
        unchanged: seed.tasks.reduce((n, t) => n + t.preparations.length, 0),
      },
      steps: { created: 0, updated: 0, unchanged: tasksWithSteps(seed) },
    });
    expect(rowCounts()).toEqual(before);
  });

  it("only adds what is new", async () => {
    const { api } = await client();
    const json = exampleJson();
    await importSeed(api, seedSchema.parse(json));
    json.rooms = [...(json.rooms ?? []), { key: "balkon", name: "Balkon" }];
    json.tasks = [
      ...(json.tasks ?? []),
      {
        key: "balkon-fegen",
        title: "Balkon fegen",
        room: "balkon",
        trigger: { v: 1, type: "one_off", date: "2026-12-01" },
      },
    ];
    const report = await importSeed(api, seedSchema.parse(json));
    expect(report.rooms).toMatchObject({ created: 1, unchanged: 5 });
    expect(report.tasks).toMatchObject({ created: 1 });
    expect(rowCounts().tasks).toBe((json.tasks ?? []).length);
  });

  it("leaves edited entries alone unless asked to update", async () => {
    const { api } = await client();
    const json = exampleJson();
    await importSeed(api, seedSchema.parse(json));
    json.tasks = (json.tasks ?? []).map((t) =>
      t.key === "backofen-reinigen"
        ? { ...t, title: "Backofen gründlich reinigen" }
        : t,
    );
    json.rooms = (json.rooms ?? []).map((r) =>
      r.key === "bad" ? { ...r, name: "Badezimmer" } : r,
    );
    const skipped = await importSeed(api, seedSchema.parse(json));
    expect(skipped.tasks.updated).toBe(0);
    expect(
      test.db
        .select()
        .from(tasks)
        .all()
        .some((t) => t.title === "Backofen reinigen"),
    ).toBe(true);

    const updated = await importSeed(api, seedSchema.parse(json), {
      update: true,
    });
    expect(updated.rooms).toMatchObject({ updated: 1, unchanged: 4 });
    expect(updated.tasks.updated).toBe((json.tasks ?? []).length);
    expect(
      test.db
        .select()
        .from(tasks)
        .all()
        .some((t) => t.title === "Backofen gründlich reinigen"),
    ).toBe(true);
    expect(
      test.db
        .select()
        .from(rooms)
        .all()
        .map((r) => r.name),
    ).toContain("Badezimmer");
    expect(rowCounts().tasks).toBe((json.tasks ?? []).length);
  });

  it("finds tasks by key even after they were archived", async () => {
    const { api } = await client();
    const seed = example();
    await importSeed(api, seed);
    test.db.update(tasks).set({ archivedAt: new Date() }).run();
    const report = await importSeed(api, seed);
    expect(report.tasks).toMatchObject({
      created: 0,
      unchanged: seed.tasks.length,
    });
  });

  it("resolves people by display name and refuses unknown ones", async () => {
    const { api, user } = await client();
    const json = exampleJson();
    json.tasks = [
      {
        key: "fest",
        title: "Fest zugewiesen",
        trigger: { v: 1, type: "one_off", date: "2026-12-01" },
        assign: { mode: "fixed", user: "ben" },
      },
    ];
    await importSeed(api, seedSchema.parse(json));
    const row = test.db
      .select()
      .from(tasks)
      .all()
      .find((t) => t.externalRef === "fest");
    expect(row?.assignMode).toBe("fixed");
    expect(row?.assigneeUserId).not.toBe(user.id);
    expect(row?.assigneeUserId).toBeTruthy();

    json.tasks = [
      {
        key: "fremd",
        title: "Unbekannt",
        trigger: { v: 1, type: "one_off", date: "2026-12-01" },
        assign: { mode: "fixed", user: "Niemand" },
      },
    ];
    await expect(importSeed(api, seedSchema.parse(json))).rejects.toThrow(
      SeedError,
    );
    await expect(importSeed(api, seedSchema.parse(json))).rejects.toThrow(
      'No user named "Niemand"',
    );
  });

  it("a fixed assignment may name several people, and a second import with --update sets exactly the people of the file", async () => {
    const { api, user } = await client();
    const json = exampleJson();
    const task = (assign: SeedAssign) => ({
      key: "zu-zweit",
      title: "Zu zweit",
      trigger: { v: 1 as const, type: "one_off" as const, date: "2026-12-01" },
      assign,
    });
    json.tasks = [task({ mode: "fixed", users: ["ben", "anna"] })];
    await importSeed(api, seedSchema.parse(json));
    const row = () =>
      test.db
        .select()
        .from(tasks)
        .all()
        .find((t) => t.externalRef === "zu-zweit");
    const ben = row()?.assigneeUserIds[0];
    expect(row()?.assigneeUserIds).toHaveLength(2);
    expect(row()?.assigneeUserIds[1]).toBe(user.id);
    expect(row()?.assigneeUserId).toBe(ben);

    json.tasks = [task({ mode: "fixed", user: "ben" })];
    await importSeed(api, seedSchema.parse(json), { update: true });
    expect(row()?.assigneeUserIds).toEqual([ben]);
  });

  it("refuses a fixed assignment that names neither or both of user and users", () => {
    const json = exampleJson();
    for (const assign of [
      { mode: "fixed" },
      { mode: "fixed", user: "ben", users: ["anna"] },
      { mode: "fixed", users: [] },
    ] satisfies SeedAssign[]) {
      json.tasks = [
        {
          key: "fest",
          title: "Fest",
          trigger: { v: 1, type: "one_off", date: "2026-12-01" },
          assign,
        },
      ];
      expect(seedSchema.safeParse(json).success, JSON.stringify(assign)).toBe(
        false,
      );
    }
  });

  it("surfaces API errors, e.g. a token without write access", async () => {
    const { api } = await client(["read"]);
    await expect(importSeed(api, example())).rejects.toBeInstanceOf(ApiError);
    await expect(importSeed(api, example())).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(rowCounts()).toEqual({
      rooms: 0,
      assets: 0,
      tasks: 0,
      preps: 0,
      steps: 0,
    });
  });

  it("imports plants and fixtures with their fields", async () => {
    const { api } = await client();
    await importSeed(api, example());
    const monstera = test.db
      .select()
      .from(assets)
      .all()
      .find((a) => a.slug === "monstera");
    expect(monstera).toMatchObject({
      kind: "plant",
      species: "Monstera deliciosa",
    });
    expect(monstera?.roomId).toBeTruthy();
    expect(monstera?.qrSlug).toMatch(/^[a-z2-7]{10}$/);
  });

  describe("steps", () => {
    const stepsOf = async (
      api: Awaited<ReturnType<typeof client>>["api"],
      key: string,
    ) => {
      const row = test.db
        .select()
        .from(tasks)
        .all()
        .find((t) => t.externalRef === key)!;
      return (
        (await api.call(endpoints.tasksGet, { params: { id: row.id } }))
          .steps ?? []
      );
    };
    const withSteps = (
      key: string,
      steps: { title: string; body?: string }[],
    ) => {
      const json = exampleJson();
      json.tasks = (json.tasks ?? []).map((t) =>
        t.key === key ? { ...t, steps } : t,
      );
      return seedSchema.parse(json);
    };

    it("writes the steps of the example with the task, in order", async () => {
      const { api } = await client();
      await importSeed(api, example());
      const steps = await stepsOf(api, "dampfabzug-filter");
      expect(steps.map((s) => s.position)).toEqual([0, 1, 2, 3, 4]);
      expect(steps[0]).toMatchObject({
        title: "Dampfabzug ausschalten",
        images: [],
      });
      expect((await stepsOf(api, "backofen-reinigen"))[1]).toMatchObject({
        title: "Bleche und Roste herausnehmen und einweichen",
        body: "",
      });
      expect(await stepsOf(api, "kehricht")).toEqual([]);
    });

    it("leaves steps alone unless asked to update, but fills in a task that has none", async () => {
      const { api, writes, reset } = await client();
      await importSeed(api, example());
      const edited = withSteps("dampfabzug-filter", [
        { title: "Nur noch einer" },
      ]);
      reset();
      const skipped = await importSeed(api, edited);
      expect(skipped.steps).toMatchObject({ created: 0, updated: 0 });
      expect(writes().filter((w) => w.includes("/steps"))).toEqual([]);
      expect(await stepsOf(api, "dampfabzug-filter")).toHaveLength(5);

      // A task a run left without steps gets them on the next run, without `update`.
      test.db.delete(taskSteps).run();
      const filled = await importSeed(api, example());
      expect(filled.steps.created).toBe(tasksWithSteps(example()));
      expect(await stepsOf(api, "dampfabzug-filter")).toHaveLength(5);
    });

    it("replaces by place with update, keeps the ids (and so the pictures) and deletes nothing", async () => {
      const { api, writes, reset } = await client();
      await importSeed(api, example());
      const before = await stepsOf(api, "dampfabzug-filter");

      const shorter = withSteps("dampfabzug-filter", [
        { title: "Neu eins", body: "Neuer Text." },
        { title: before[1]!.title, body: before[1]!.body },
      ]);
      const updated = await importSeed(api, shorter, { update: true });
      expect(updated.steps.updated).toBe(1);
      const after = await stepsOf(api, "dampfabzug-filter");
      expect(after.map((s) => s.id)).toEqual(before.map((s) => s.id));
      expect(after.map((s) => s.title)).toEqual([
        "Neu eins",
        before[1]!.title,
        before[2]!.title,
        before[3]!.title,
        before[4]!.title,
      ]);
      expect(after[0]!.body).toBe("Neuer Text.");

      reset();
      const again = await importSeed(api, shorter, { update: true });
      expect(again.steps.updated).toBe(0);
      expect(writes().filter((w) => w.includes("/steps"))).toEqual([]);
    });

    it("appends the steps a longer file adds", async () => {
      const { api } = await client();
      await importSeed(api, example());
      const before = await stepsOf(api, "backofen-reinigen");
      const longer = withSteps("backofen-reinigen", [
        ...before.map((s) => ({ title: s.title, body: s.body })),
        { title: "Fenster innen reinigen" },
      ]);
      const report = await importSeed(api, longer, { update: true });
      expect(report.steps.updated).toBe(1);
      const after = await stepsOf(api, "backofen-reinigen");
      expect(after.slice(0, before.length).map((s) => s.id)).toEqual(
        before.map((s) => s.id),
      );
      expect(after.at(-1)).toMatchObject({ title: "Fenster innen reinigen" });
    });

    it("rejects a step without a title, too many steps and unknown fields", () => {
      const bad = (steps: unknown) => {
        const json = exampleJson();
        (json.tasks ?? [])[0]!.steps = steps as never;
        return seedSchema.safeParse(json).success;
      };
      expect(bad([{ title: "" }])).toBe(false);
      expect(bad([{ title: "x", image: "a.png" }])).toBe(false);
      expect(bad(Array.from({ length: 31 }, () => ({ title: "x" })))).toBe(
        false,
      );
      expect(bad([{ title: "Ein Schritt" }])).toBe(true);
      expect(bad([])).toBe(true);
    });
  });

  describe("vehicles", () => {
    const detailsOf = async (
      api: Awaited<ReturnType<typeof client>>["api"],
    ) => {
      const car = test.db
        .select()
        .from(assets)
        .all()
        .find((a) => a.slug === "familienauto")!;
      return {
        car,
        details: await api.call(endpoints.vehiclesGet, {
          params: { id: car.id },
        }),
      };
    };
    const withVehicle = (over: Record<string, unknown>): SeedInput => {
      const json = exampleJson();
      json.assets = (json.assets ?? []).map((a) =>
        a.key === "familienauto"
          ? { ...a, vehicle: { ...a.vehicle, ...over } }
          : a,
      );
      return json;
    };

    it("saves the details of the example vehicle with the asset", async () => {
      const { api } = await client();
      const report = await importSeed(api, example());
      expect(report.vehicles).toEqual({ created: 1, updated: 0, unchanged: 0 });
      const { car, details } = await detailsOf(api);
      expect(car).toMatchObject({ kind: "vehicle", name: "Familienauto" });
      expect(car.roomId).toBeNull();
      expect(details).toMatchObject({
        plate: "ZH 000000",
        firstRegistration: "2022-03-10",
        fuelType: "plugin_hybrid",
        tireSizeWinter: "205/55 R16 91H",
        location: "Tiefgarage, Platz 0",
        odometerUnit: "km",
      });
    });

    it("leaves saved details alone unless asked to update", async () => {
      const { api, writes, reset } = await client();
      await importSeed(api, example());
      reset();
      const changed = seedSchema.parse(withVehicle({ plate: "ZH 000001" }));
      const skipped = await importSeed(api, changed);
      expect(skipped.vehicles).toEqual({
        created: 0,
        updated: 0,
        unchanged: 1,
      });
      expect(writes().filter((w) => w.includes("/vehicle"))).toEqual([]);
      expect((await detailsOf(api)).details.plate).toBe("ZH 000000");

      const updated = await importSeed(api, changed, { update: true });
      expect(updated.vehicles).toEqual({
        created: 0,
        updated: 1,
        unchanged: 0,
      });
      expect((await detailsOf(api)).details.plate).toBe("ZH 000001");

      reset();
      const again = await importSeed(api, changed, { update: true });
      expect(again.vehicles).toEqual({ created: 0, updated: 0, unchanged: 1 });
      expect(writes().filter((w) => w.includes("/vehicle"))).toEqual([]);
    });

    it("keeps the cost book a person chose for the vehicle when an update rewrites the details", async () => {
      const { api } = await client();
      await importSeed(api, example());
      const { car } = await detailsOf(api);
      const books = await api.call(endpoints.costBooksList, {
        query: { limit: 50 },
      });
      const auto = books.items.find((b) => b.name === "Auto")!;
      await api.call(endpoints.vehiclesPut, {
        params: { id: car.id },
        body: { plate: "ZH 000000", costBookId: auto.id },
      });
      const changed = seedSchema.parse(withVehicle({ plate: "ZH 000002" }));
      const updated = await importSeed(api, changed, { update: true });
      expect(updated.vehicles.updated).toBe(1);
      expect((await detailsOf(api)).details).toMatchObject({
        plate: "ZH 000002",
        costBookId: auto.id,
      });
    });

    it("saves details that a run which stopped half way left out", async () => {
      const { api } = await client();
      await importSeed(
        api,
        seedSchema.parse({
          version: 1,
          assets: [
            { key: "familienauto", kind: "vehicle", name: "Familienauto" },
          ],
        }),
      );
      expect((await detailsOf(api)).details.updatedAt).toBeNull();
      const report = await importSeed(api, example());
      expect(report.assets.unchanged).toBeGreaterThanOrEqual(1);
      expect(report.vehicles).toEqual({ created: 1, updated: 0, unchanged: 0 });
      expect((await detailsOf(api)).details.plate).toBe("ZH 000000");
    });

    it("clears what the file leaves out when updating (PUT replaces)", async () => {
      const { api } = await client();
      await importSeed(api, example());
      const json = exampleJson();
      json.assets = (json.assets ?? []).map((a) =>
        a.key === "familienauto"
          ? { ...a, vehicle: { plate: "BE 000000" } }
          : a,
      );
      await importSeed(api, seedSchema.parse(json), { update: true });
      expect((await detailsOf(api)).details).toMatchObject({
        plate: "BE 000000",
        vin: null,
        fuelType: null,
        odometerUnit: "km",
      });
    });

    it("rejects details on an asset that is no vehicle, and unknown fields", () => {
      const json = exampleJson();
      json.assets = (json.assets ?? []).map((a) =>
        a.key === "backofen" ? { ...a, vehicle: { plate: "ZH 000001" } } : a,
      );
      const result = seedSchema.safeParse(json);
      expect(result.success).toBe(false);
      expect(
        result.error?.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      ).toEqual([
        expect.stringMatching(
          /^assets\.\d+\.vehicle: Only an asset of kind "vehicle"/,
        ),
      ]);
      expect(seedSchema.safeParse(withVehicle({ colour: "red" })).success).toBe(
        false,
      );
    });
  });

  describe("accessories", () => {
    const bySlug = (slug: string) =>
      test.db
        .select()
        .from(assets)
        .all()
        .find((a) => a.slug === slug)!;

    it("links the roof box of the example to the example vehicle", async () => {
      const { api } = await client();
      await importSeed(api, example());
      const box = bySlug("dachbox");
      expect(box).toMatchObject({
        kind: "other",
        name: "Dachbox",
        manufacturer: "Beispiel",
        parentAssetId: bySlug("familienauto").id,
      });
      expect(bySlug("familienauto").parentAssetId).toBeNull();
    });

    it("does not need the vehicle to come first in the file", async () => {
      const { api } = await client();
      const json = exampleJson();
      json.assets = [...(json.assets ?? [])].reverse();
      await importSeed(api, seedSchema.parse(json));
      expect(bySlug("dachbox").parentAssetId).toBe(bySlug("familienauto").id);
    });

    it("leaves a link a person changed alone unless asked to update, and a file without a link never unlinks", async () => {
      const { api } = await client();
      await importSeed(api, example());
      const second = await api.call(endpoints.assetsCreate, {
        body: { kind: "vehicle", name: "Zweitwagen" },
      });
      await api.call(endpoints.assetsUpdate, {
        params: { id: bySlug("dachbox").id },
        body: { parentAssetId: second.id },
      });
      const again = await importSeed(api, example());
      expect(again.assets).toEqual({
        created: 0,
        updated: 0,
        unchanged: example().assets.length,
      });
      expect(bySlug("dachbox").parentAssetId).toBe(second.id);

      const updated = await importSeed(api, example(), { update: true });
      expect(updated.assets.updated).toBe(1);
      expect(bySlug("dachbox").parentAssetId).toBe(bySlug("familienauto").id);

      const json = exampleJson();
      json.assets = (json.assets ?? []).map((a) => ({
        ...a,
        parentAsset: undefined,
      }));
      await importSeed(api, seedSchema.parse(json), { update: true });
      expect(bySlug("dachbox").parentAssetId).toBe(bySlug("familienauto").id);
    });

    it("rejects a parent that is no vehicle of the file, and a vehicle with a parent", () => {
      const problems = (
        edit: (assets: NonNullable<SeedInput["assets"]>) => void,
      ) => {
        const json = exampleJson();
        edit(json.assets ?? []);
        const result = seedSchema.safeParse(json);
        return result.success
          ? []
          : result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      };
      const box = (assets: NonNullable<SeedInput["assets"]>) =>
        assets.find((a) => a.key === "dachbox")!;
      expect(
        problems((assets) => (box(assets).parentAsset = "nirgends")),
      ).toEqual([
        expect.stringMatching(
          /^assets\.\d+\.parentAsset: Unknown vehicle "nirgends"/,
        ),
      ]);
      expect(
        problems((assets) => (box(assets).parentAsset = "backofen")),
      ).toEqual([
        expect.stringMatching(
          /^assets\.\d+\.parentAsset: Unknown vehicle "backofen"/,
        ),
      ]);
      expect(
        problems((assets) => {
          assets.find((a) => a.key === "familienauto")!.parentAsset =
            "familienauto";
        }),
      ).toEqual([
        expect.stringMatching(
          /^assets\.\d+\.parentAsset: A vehicle cannot belong to another asset/,
        ),
      ]);
    });
  });
});

describe("seedSchema", () => {
  const base = (): SeedInput => ({
    version: 1,
    rooms: [{ key: "bad", name: "Bad" }],
    assets: [{ key: "boiler", name: "Boiler", room: "bad" }],
    tasks: [
      {
        key: "entkalken",
        title: "Boiler entkalken",
        asset: "boiler",
        trigger: { v: 1, type: "one_off", date: "2026-12-01" },
      },
    ],
  });
  const issues = (input: unknown) => {
    const r = seedSchema.safeParse(input);
    return r.success
      ? []
      : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
  };

  it("accepts a minimal valid file and fills defaults", () => {
    const seed = seedSchema.parse(base());
    expect(seed.tasks[0]).toMatchObject({
      category: "other",
      priority: "normal",
      assign: { mode: "none" },
      notifyMode: "assignee",
      graceDays: 0,
      preparations: [],
    });
    expect(seedSchema.parse({ version: 1 })).toMatchObject({
      rooms: [],
      assets: [],
      tasks: [],
    });
  });

  it("rejects what cannot be imported", () => {
    const dupes = base();
    dupes.rooms = [
      ...(dupes.rooms ?? []),
      { key: "bad", name: "Noch ein Bad" },
    ];
    expect(issues(dupes)).toEqual(['rooms.1.key: Duplicate key "bad"']);

    const badRoom = base();
    (badRoom.assets ?? [])[0].room = "keller";
    expect(issues(badRoom)).toEqual(['assets.0.room: Unknown room "keller"']);

    const badAsset = base();
    (badAsset.tasks ?? [])[0].asset = "ofen";
    expect(issues(badAsset)).toEqual(['tasks.0.asset: Unknown asset "ofen"']);

    expect(issues({ ...base(), version: 2 })).not.toEqual([]);
    expect(issues({ ...base(), extra: true })).not.toEqual([]);
    expect(
      issues({ ...base(), rooms: [{ key: "Bad Raum", name: "x" }] }),
    ).not.toEqual([]);
    const badTrigger = base();
    (badTrigger.tasks ?? [])[0].trigger = { v: 1, type: "interval" } as never;
    expect(
      issues(badTrigger).some((i) => i.startsWith("tasks.0.trigger")),
    ).toBe(true);
    const badAssign = base();
    (badAssign.tasks ?? [])[0].assign = { mode: "rotate", users: [] } as never;
    expect(issues(badAssign)).not.toEqual([]);
  });
});
