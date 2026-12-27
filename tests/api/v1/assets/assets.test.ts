import { describe, expect, it } from "vitest";
import { createCaller, errorCode } from "#lib/testing/api.ts";
import { createTestUser, loginTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";

describe("assets API", () => {
  useTestDB();
  async function member() {
    const user = await createTestUser();
    return createCaller({ session: loginTestUser(user).token });
  }
  type Asset = { id: string; qrSlug: string; slug: string; name: string };

  it("creates a device with defaults and a QR slug", async () => {
    const call = await member();
    const r = await call("POST", "/api/v1/assets", {
      json: { name: "Waschmaschine" },
    });
    expect(r.res.status).toBe(201);
    expect(r.body).toMatchObject({
      kind: "device",
      name: "Waschmaschine",
      slug: "waschmaschine",
      roomId: null,
      roomName: null,
      parentAssetId: null,
      parentAssetName: null,
      showOnEmergency: false,
      archivedAt: null,
    });
    expect((r.body as Asset).qrSlug).toMatch(/^[a-z2-7]{10}$/);
  });

  it("creates a plant in a room with all fields", async () => {
    const call = await member();
    const room = (
      await call("POST", "/api/v1/rooms", { json: { name: "Wohnzimmer" } })
    ).body as { id: string };
    const r = await call("POST", "/api/v1/assets", {
      json: {
        kind: "plant",
        name: "Monstera",
        roomId: room.id,
        species: "Monstera deliciosa",
        light: "hell, indirekt",
        waterNotes: "alle 7 Tage",
        purchaseDate: "2026-04-10",
        warrantyUntil: "2028-04-10",
        showOnEmergency: true,
        notes: "# Pflege\n\nNicht in die Sonne.",
      },
    });
    expect(r.body).toMatchObject({
      kind: "plant",
      roomName: "Wohnzimmer",
      species: "Monstera deliciosa",
      purchaseDate: "2026-04-10",
      showOnEmergency: true,
    });
  });

  it("reads by id and by QR slug, updates, archives and deletes", async () => {
    const call = await member();
    const a = (
      await call("POST", "/api/v1/assets", { json: { name: "Backofen" } })
    ).body as Asset;
    expect((await call("GET", `/api/v1/assets/${a.id}`)).body).toEqual(a);
    expect(
      (await call("GET", `/api/v1/assets/by-qr/${a.qrSlug}`)).body,
    ).toEqual(a);
    expect(
      (
        await call("PATCH", `/api/v1/assets/${a.id}`, {
          json: { manufacturer: "Muster AG", model: null },
        })
      ).body,
    ).toMatchObject({ manufacturer: "Muster AG", model: null });

    const archived = await call("PATCH", `/api/v1/assets/${a.id}`, {
      json: { archived: true },
    });
    expect((archived.body as { archivedAt: string }).archivedAt).toMatch(/Z$/);
    expect(
      ((await call("GET", "/api/v1/assets")).body as { items: unknown[] })
        .items,
    ).toHaveLength(0);
    expect(
      (
        (await call("GET", "/api/v1/assets?includeArchived=true")).body as {
          items: unknown[];
        }
      ).items,
    ).toHaveLength(1);
    expect(
      (
        await call("PATCH", `/api/v1/assets/${a.id}`, {
          json: { archived: false },
        })
      ).body,
    ).toMatchObject({ archivedAt: null });

    expect((await call("DELETE", `/api/v1/assets/${a.id}`)).res.status).toBe(
      204,
    );
    expect(errorCode(await call("GET", `/api/v1/assets/${a.id}`))).toBe(
      "not_found",
    );
  });

  it("filters and pages the list", async () => {
    const call = await member();
    const room = (
      await call("POST", "/api/v1/rooms", { json: { name: "Keller" } })
    ).body as { id: string };
    await call("POST", "/api/v1/assets", {
      json: { name: "Heizung", roomId: room.id, manufacturer: "Muster" },
    });
    await call("POST", "/api/v1/assets", {
      json: { name: "Ficus", kind: "plant" },
    });
    await call("POST", "/api/v1/assets", {
      json: { name: "Tiefkühler", roomId: room.id },
    });
    const names = async (q: string) =>
      (
        (await call("GET", `/api/v1/assets${q}`)).body as { items: Asset[] }
      ).items.map((a) => a.name);
    expect(await names("")).toEqual(["Ficus", "Heizung", "Tiefkühler"]);
    expect(await names("?kind=plant")).toEqual(["Ficus"]);
    expect(await names(`?roomId=${room.id}`)).toEqual([
      "Heizung",
      "Tiefkühler",
    ]);
    expect(await names("?q=muster")).toEqual(["Heizung"]);
    const page = (await call("GET", "/api/v1/assets?limit=2")).body as {
      items: Asset[];
      nextCursor: string;
    };
    expect(page.items).toHaveLength(2);
    const rest = (
      await call("GET", `/api/v1/assets?limit=2&cursor=${page.nextCursor}`)
    ).body as { items: Asset[]; nextCursor: null };
    expect(rest.items.map((a) => a.name)).toEqual(["Tiefkühler"]);
    expect(rest.nextCursor).toBeNull();
  });

  it("validates input", async () => {
    const call = await member();
    for (const json of [
      {},
      { name: "x", kind: "spaceship" },
      { name: "x", purchaseDate: "10.04.2026" },
      { name: "x", extra: true },
      { name: "x", showOnEmergency: "yes" },
    ]) {
      const r = await call("POST", "/api/v1/assets", { json });
      expect([r.res.status, errorCode(r)]).toEqual([400, "invalid_request"]);
    }
    expect((await call("GET", "/api/v1/assets?kind=nope")).res.status).toBe(
      400,
    );
    expect(
      (await call("GET", "/api/v1/assets?includeArchived=maybe")).res.status,
    ).toBe(400);
    expect(
      (await call("GET", "/api/v1/assets/by-qr/NOT-VALID")).res.status,
    ).toBe(400);
    const a = (await call("POST", "/api/v1/assets", { json: { name: "x" } }))
      .body as Asset;
    expect(
      (await call("PATCH", `/api/v1/assets/${a.id}`, { json: {} })).res.status,
    ).toBe(400);
    const unknownRoom = await call("POST", "/api/v1/assets", {
      json: { name: "y", roomId: "nope" },
    });
    expect([unknownRoom.res.status, errorCode(unknownRoom)]).toEqual([
      400,
      "invalid_request",
    ]);
  });

  it("answers 404 for unknown ids and QR slugs", async () => {
    const call = await member();
    for (const [method, path, json] of [
      ["GET", "/api/v1/assets/nope", undefined],
      ["PATCH", "/api/v1/assets/nope", { name: "x" }],
      ["DELETE", "/api/v1/assets/nope", undefined],
      ["GET", "/api/v1/assets/by-qr/aaaaaaaaaa", undefined],
    ] as const) {
      const r = await call(method, path, { json });
      expect([r.res.status, errorCode(r)], `${method} ${path}`).toEqual([
        404,
        "not_found",
      ]);
    }
  });

  it("answers 409 for a taken slug", async () => {
    const call = await member();
    await call("POST", "/api/v1/assets", {
      json: { name: "A", slug: "gleich" },
    });
    const r = await call("POST", "/api/v1/assets", {
      json: { name: "B", slug: "gleich" },
    });
    expect([r.res.status, errorCode(r)]).toEqual([409, "conflict"]);
  });
});

describe("assets API: accessories of a vehicle", () => {
  useTestDB();
  async function member() {
    const user = await createTestUser();
    return createCaller({ session: loginTestUser(user).token });
  }
  type Call = Awaited<ReturnType<typeof member>>;
  type Asset = {
    id: string;
    name: string;
    kind: string;
    parentAssetId: string | null;
    parentAssetName: string | null;
  };
  const make = async (call: Call, json: Record<string, unknown>) =>
    (await call("POST", "/api/v1/assets", { json })).body as Asset;
  const fieldErrors = (r: { body: unknown }, field: string) =>
    (
      r.body as {
        error: {
          details?: { body?: { fieldErrors?: Record<string, string[]> } };
        };
      }
    ).error.details?.body?.fieldErrors?.[field];

  it("creates an accessory of a vehicle and reads the link back everywhere an asset is read", async () => {
    const call = await member();
    const car = await make(call, { kind: "vehicle", name: "Familienauto" });
    const r = await call("POST", "/api/v1/assets", {
      json: {
        name: "Dachbox",
        manufacturer: "Beispiel",
        parentAssetId: car.id,
      },
    });
    expect(r.res.status).toBe(201);
    expect(r.body).toMatchObject({
      kind: "device",
      parentAssetId: car.id,
      parentAssetName: "Familienauto",
    });
    const box = r.body as Asset & { qrSlug: string };
    expect((await call("GET", `/api/v1/assets/${box.id}`)).body).toEqual(box);
    expect(
      (await call("GET", `/api/v1/assets/by-qr/${box.qrSlug}`)).body,
    ).toEqual(box);
    expect((await call("GET", `/api/v1/assets/${car.id}`)).body).toMatchObject({
      parentAssetId: null,
      parentAssetName: null,
    });
  });

  it("links, moves and unlinks with PATCH, and null clears", async () => {
    const call = await member();
    const first = await make(call, { kind: "vehicle", name: "Erstwagen" });
    const second = await make(call, { kind: "vehicle", name: "Zweitwagen" });
    const seat = await make(call, { name: "Kindersitz" });
    const patch = async (json: Record<string, unknown>) =>
      call("PATCH", `/api/v1/assets/${seat.id}`, { json });
    expect((await patch({ parentAssetId: first.id })).body).toMatchObject({
      parentAssetId: first.id,
      parentAssetName: "Erstwagen",
    });
    expect((await patch({ parentAssetId: second.id })).body).toMatchObject({
      parentAssetId: second.id,
      parentAssetName: "Zweitwagen",
    });
    expect((await patch({ name: "Kindersitz 2" })).body).toMatchObject({
      parentAssetId: second.id,
    });
    expect((await patch({ parentAssetId: null })).body).toMatchObject({
      parentAssetId: null,
      parentAssetName: null,
    });
  });

  it("answers 400 with a field error on parentAssetId for each rule", async () => {
    const call = await member();
    const car = await make(call, { kind: "vehicle", name: "Familienauto" });
    const other = await make(call, { kind: "vehicle", name: "Zweitwagen" });
    const oven = await make(call, { name: "Backofen" });
    const seat = await make(call, {
      name: "Kindersitz",
      parentAssetId: car.id,
    });
    const cases: [string, string, Record<string, unknown>, string][] = [
      [
        "POST",
        "/api/v1/assets",
        { name: "x", parentAssetId: "nope" },
        "Parent asset does not exist",
      ],
      [
        "POST",
        "/api/v1/assets",
        { name: "x", parentAssetId: oven.id },
        "The parent must be a vehicle",
      ],
      [
        "POST",
        "/api/v1/assets",
        { name: "x", kind: "vehicle", parentAssetId: car.id },
        "A vehicle cannot have a parent",
      ],
      [
        "PATCH",
        `/api/v1/assets/${seat.id}`,
        { parentAssetId: "nope" },
        "Parent asset does not exist",
      ],
      [
        "PATCH",
        `/api/v1/assets/${seat.id}`,
        { parentAssetId: oven.id },
        "The parent must be a vehicle",
      ],
      [
        "PATCH",
        `/api/v1/assets/${other.id}`,
        { parentAssetId: car.id },
        "A vehicle cannot have a parent",
      ],
      [
        "PATCH",
        `/api/v1/assets/${seat.id}`,
        { parentAssetId: seat.id },
        "An asset cannot be its own parent",
      ],
      [
        "PATCH",
        `/api/v1/assets/${car.id}`,
        { parentAssetId: car.id },
        "An asset cannot be its own parent",
      ],
    ];
    for (const [method, path, json, message] of cases) {
      const r = await call(method as "POST" | "PATCH", path, { json });
      expect([r.res.status, errorCode(r)], message).toEqual([
        400,
        "invalid_request",
      ]);
      expect(fieldErrors(r, "parentAssetId"), message).toEqual([message]);
    }
    expect((await call("GET", `/api/v1/assets/${seat.id}`)).body).toMatchObject(
      {
        parentAssetId: car.id,
      },
    );
    expect(
      ((await call("GET", "/api/v1/assets")).body as { items: unknown[] })
        .items,
    ).toHaveLength(4);
  });

  it("refuses an id that is not a string and unknown query values like any other field", async () => {
    const call = await member();
    for (const parentAssetId of [1, "", {}, true]) {
      const r = await call("POST", "/api/v1/assets", {
        json: { name: "x", parentAssetId },
      });
      expect([r.res.status, errorCode(r)]).toEqual([400, "invalid_request"]);
    }
    const empty = await call("GET", "/api/v1/assets?parentAssetId=");
    expect(empty.res.status).toBe(400);
  });

  it("refuses to make a linked asset a vehicle, and a vehicle with accessories anything else", async () => {
    const call = await member();
    const car = await make(call, { kind: "vehicle", name: "Familienauto" });
    const box = await make(call, { name: "Dachbox", parentAssetId: car.id });
    const toVehicle = await call("PATCH", `/api/v1/assets/${box.id}`, {
      json: { kind: "vehicle" },
    });
    expect([toVehicle.res.status, errorCode(toVehicle)]).toEqual([
      400,
      "invalid_request",
    ]);
    expect(fieldErrors(toVehicle, "kind")).toEqual([
      "Unlink the asset from its vehicle before making it a vehicle",
    ]);
    const leave = await call("PATCH", `/api/v1/assets/${car.id}`, {
      json: { kind: "other" },
    });
    expect([leave.res.status, errorCode(leave)]).toEqual([
      400,
      "invalid_request",
    ]);
    expect(fieldErrors(leave, "kind")).toEqual([
      "Remove the vehicle's accessories before changing its kind",
    ]);
    await call("PATCH", `/api/v1/assets/${box.id}`, {
      json: { parentAssetId: null },
    });
    expect(
      (
        await call("PATCH", `/api/v1/assets/${car.id}`, {
          json: { kind: "other" },
        })
      ).res.status,
    ).toBe(200);
  });

  it("lists the accessories of one vehicle with the filter, archived ones on request", async () => {
    const call = await member();
    const first = await make(call, { kind: "vehicle", name: "Erstwagen" });
    const second = await make(call, { kind: "vehicle", name: "Zweitwagen" });
    await make(call, { name: "Dachbox", parentAssetId: first.id });
    const old = await make(call, {
      name: "Alte Matten",
      parentAssetId: first.id,
    });
    await make(call, { name: "Fahrradträger", parentAssetId: second.id });
    await make(call, { name: "Backofen" });
    await call("PATCH", `/api/v1/assets/${old.id}`, {
      json: { archived: true },
    });
    const names = async (query: string) =>
      (
        (await call("GET", `/api/v1/assets${query}`)).body as {
          items: Asset[];
        }
      ).items.map((a) => a.name);
    expect(await names(`?parentAssetId=${first.id}`)).toEqual(["Dachbox"]);
    expect(
      await names(`?parentAssetId=${first.id}&includeArchived=true`),
    ).toEqual(["Alte Matten", "Dachbox"]);
    expect(await names(`?parentAssetId=${second.id}`)).toEqual([
      "Fahrradträger",
    ]);
    expect(await names("?parentAssetId=nope")).toEqual([]);
    expect(await names("?kind=vehicle")).toEqual(["Erstwagen", "Zweitwagen"]);
  });

  it("deleting the vehicle leaves the accessory as an ordinary asset", async () => {
    const call = await member();
    const car = await make(call, { kind: "vehicle", name: "Familienauto" });
    const box = await make(call, { name: "Dachbox", parentAssetId: car.id });
    expect((await call("DELETE", `/api/v1/assets/${car.id}`)).res.status).toBe(
      204,
    );
    expect((await call("GET", `/api/v1/assets/${box.id}`)).body).toMatchObject({
      name: "Dachbox",
      parentAssetId: null,
      parentAssetName: null,
    });
  });

  it("an archived vehicle can still be the parent", async () => {
    const call = await member();
    const car = await make(call, { kind: "vehicle", name: "Altwagen" });
    await call("PATCH", `/api/v1/assets/${car.id}`, {
      json: { archived: true },
    });
    const r = await call("POST", "/api/v1/assets", {
      json: { name: "Dachbox", parentAssetId: car.id },
    });
    expect([r.res.status, (r.body as Asset).parentAssetName]).toEqual([
      201,
      "Altwagen",
    ]);
  });
});
