import { describe, expect, it } from "vitest";
import { createAssetRequestSchema } from "#lib/api/schemas/assets.ts";
import { ApiError } from "#lib/api/errors.ts";
import { tasks } from "#lib/server/db.ts";
import { createRoom } from "#lib/server/rooms/rooms.ts";
import { ctxAt, makeTask } from "#lib/testing/domain.ts";
import { useTestDB } from "#lib/testing/db.ts";
import {
  createAsset,
  deleteAsset,
  generateQrSlug,
  getAsset,
  getAssetByQr,
  listAssets,
  updateAsset,
} from "./assets";

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return (err as ApiError).code;
  }
  return null;
};

describe("assets", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);
  const asset = (input: Record<string, unknown>) =>
    createAsset(ctx(), createAssetRequestSchema.parse(input));

  it("generates 10-character base32 QR slugs that differ", () => {
    const slugs = new Set(Array.from({ length: 200 }, generateQrSlug));
    expect(slugs.size).toBe(200);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z2-7]{10}$/);
  });

  it("creates with defaults, a name-derived slug and its own QR slug", () => {
    const a = asset({ name: "Kühlschrank" });
    expect(a).toMatchObject({
      kind: "device",
      slug: "kuehlschrank",
      showOnEmergency: false,
      roomId: null,
      roomName: null,
      archivedAt: null,
    });
    expect(a.qrSlug).toMatch(/^[a-z2-7]{10}$/);
    expect(a.qrSlug).not.toBe(a.slug);
    expect(asset({ name: "Kühlschrank" }).slug).toBe("kuehlschrank-2");
  });

  it("resolves an asset by QR slug, archived or not", () => {
    const a = asset({ name: "Backofen" });
    expect(getAssetByQr(ctx(), a.qrSlug).id).toBe(a.id);
    updateAsset(ctx(), a.id, { archived: true });
    expect(getAssetByQr(ctx(), a.qrSlug).archivedAt).not.toBeNull();
    expect(codeOf(() => getAssetByQr(ctx(), "aaaaaaaaaa"))).toBe("not_found");
  });

  it("carries the room name and rejects an unknown room", () => {
    const room = createRoom(ctx(), { name: "Küche" });
    expect(asset({ name: "Herd", roomId: room.id }).roomName).toBe("Küche");
    expect(codeOf(() => asset({ name: "Herd", roomId: "nope" }))).toBe(
      "invalid_request",
    );
    const a = asset({ name: "Mixer" });
    expect(codeOf(() => updateAsset(ctx(), a.id, { roomId: "nope" }))).toBe(
      "invalid_request",
    );
  });

  it("filters by kind, room, search text and archive state", () => {
    const kitchen = createRoom(ctx(), { name: "Küche" });
    const living = createRoom(ctx(), { name: "Wohnzimmer" });
    asset({
      name: "Backofen",
      roomId: kitchen.id,
      manufacturer: "Muster AG",
      serialNumber: "SN-BACK-1",
      barcode: "2098765432109",
    });
    asset({
      name: "Monstera",
      kind: "plant",
      roomId: living.id,
      species: "Monstera deliciosa",
    });
    const old = asset({ name: "Alter Toaster", roomId: kitchen.id });
    updateAsset(ctx(), old.id, { archived: true });
    const names = (filter: Parameters<typeof listAssets>[1]) =>
      listAssets(ctx(), filter, { limit: 50 }).items.map((a) => a.name);

    expect(names({})).toEqual(["Backofen", "Monstera"]);
    expect(names({ includeArchived: true })).toEqual([
      "Alter Toaster",
      "Backofen",
      "Monstera",
    ]);
    expect(names({ kind: "plant" })).toEqual(["Monstera"]);
    expect(names({ roomId: kitchen.id })).toEqual(["Backofen"]);
    expect(names({ q: "muster" })).toEqual(["Backofen"]);
    expect(names({ q: "deliciosa" })).toEqual(["Monstera"]);
    expect(names({ q: "sn-back" })).toEqual(["Backofen"]);
    expect(names({ q: "2098765432109" })).toEqual(["Backofen"]);
    expect(names({ q: "snback1" })).toEqual(["Backofen"]);
    expect(names({ q: "SN BACK 1" })).toEqual(["Backofen"]);
    expect(names({ q: "2 098765 432109" })).toEqual(["Backofen"]);
    expect(names({ q: "100%" })).toEqual([]);
    expect(names({ q: "_" })).toEqual([]);
  });

  it("archives and restores, keeping the first archive time", () => {
    const a = asset({ name: "Boiler" });
    const archived = updateAsset(ctx(), a.id, { archived: true });
    expect(archived.archivedAt).toBeInstanceOf(Date);
    const again = updateAsset({ db: test.db, now: ctx().now + 5000 }, a.id, {
      archived: true,
    });
    expect(again.archivedAt?.getTime()).toBe(archived.archivedAt?.getTime());
    expect(updateAsset(ctx(), a.id, { archived: false }).archivedAt).toBeNull();
  });

  it("updates plant fields and clears with null", () => {
    const a = asset({
      name: "Ficus",
      kind: "plant",
      species: "Ficus",
      light: "hell",
    });
    const updated = updateAsset(ctx(), a.id, {
      species: null,
      waterNotes: "wöchentlich",
    });
    expect(updated).toMatchObject({
      species: null,
      light: "hell",
      waterNotes: "wöchentlich",
    });
  });

  it("conflicts on a taken explicit slug", () => {
    asset({ name: "A", slug: "gleich" });
    const b = asset({ name: "B" });
    expect(codeOf(() => asset({ name: "C", slug: "gleich" }))).toBe("conflict");
    expect(codeOf(() => updateAsset(ctx(), b.id, { slug: "gleich" }))).toBe(
      "conflict",
    );
  });

  it("deleting detaches tasks and 404s for unknown ids", async () => {
    const a = asset({ name: "Dampfabzug" });
    const task = await makeTask(ctx(), { assetId: a.id });
    expect(task.assetName).toBe("Dampfabzug");
    deleteAsset(ctx(), a.id);
    expect(test.db.select().from(tasks).get()?.assetId).toBeNull();
    expect(codeOf(() => getAsset(ctx(), a.id))).toBe("not_found");
    expect(codeOf(() => deleteAsset(ctx(), a.id))).toBe("not_found");
  });
});

describe("accessories of a vehicle", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);
  const asset = (input: Record<string, unknown>) =>
    createAsset(ctx(), createAssetRequestSchema.parse(input));
  const car = (name = "Familienauto") => asset({ kind: "vehicle", name });
  const fieldErrors = (fn: () => unknown, field: string) => {
    try {
      fn();
    } catch (err) {
      const details = (err as ApiError).details as {
        body?: { fieldErrors?: Record<string, string[]> };
      };
      expect((err as ApiError).code).toBe("invalid_request");
      expect((err as ApiError).status).toBe(400);
      return details.body?.fieldErrors?.[field] ?? [];
    }
    throw new Error("expected the call to fail");
  };
  const names = (filter: Parameters<typeof listAssets>[1]) =>
    listAssets(ctx(), filter, { limit: 50 }).items.map((a) => a.name);

  it("links an asset to a vehicle when it is created and names the vehicle", () => {
    const vehicle = car();
    const box = asset({
      name: "Dachbox",
      manufacturer: "Beispiel",
      parentAssetId: vehicle.id,
    });
    expect(box).toMatchObject({
      kind: "device",
      parentAssetId: vehicle.id,
      parentAssetName: "Familienauto",
    });
    expect(getAsset(ctx(), box.id)).toMatchObject({
      parentAssetId: vehicle.id,
      parentAssetName: "Familienauto",
    });
    expect(
      listAssets(ctx(), { q: "dachbox" }, { limit: 50 }).items[0],
    ).toMatchObject({
      parentAssetId: vehicle.id,
      parentAssetName: "Familienauto",
    });
    expect(getAssetByQr(ctx(), box.qrSlug).parentAssetName).toBe(
      "Familienauto",
    );
  });

  it("has no parent unless one is given, and a vehicle never has one", () => {
    const vehicle = car();
    const plain = asset({ name: "Backofen" });
    expect(plain).toMatchObject({ parentAssetId: null, parentAssetName: null });
    expect(getAsset(ctx(), vehicle.id)).toMatchObject({
      parentAssetId: null,
      parentAssetName: null,
    });
    expect(
      asset({ name: "Kindersitz", parentAssetId: null }).parentAssetId,
    ).toBe(null);
  });

  it("follows the vehicle's name when it is renamed", () => {
    const vehicle = car();
    const box = asset({ name: "Dachbox", parentAssetId: vehicle.id });
    updateAsset(ctx(), vehicle.id, { name: "Zweitwagen" });
    expect(getAsset(ctx(), box.id).parentAssetName).toBe("Zweitwagen");
  });

  it("any kind but a vehicle may belong to one", () => {
    const vehicle = car();
    for (const kind of ["device", "fixture", "other", "plant"] as const) {
      expect(
        asset({ name: `Teil ${kind}`, kind, parentAssetId: vehicle.id }),
      ).toMatchObject({ kind, parentAssetId: vehicle.id });
    }
  });

  it("links, moves and unlinks an existing asset with an update", () => {
    const first = car("Erstwagen");
    const second = car("Zweitwagen");
    const seat = asset({ name: "Kindersitz" });
    expect(
      updateAsset(ctx(), seat.id, { parentAssetId: first.id }),
    ).toMatchObject({
      parentAssetId: first.id,
      parentAssetName: "Erstwagen",
    });
    expect(
      updateAsset(ctx(), seat.id, { parentAssetId: second.id }),
    ).toMatchObject({
      parentAssetId: second.id,
      parentAssetName: "Zweitwagen",
    });
    expect(updateAsset(ctx(), seat.id, { name: "Kindersitz 2" })).toMatchObject(
      {
        parentAssetId: second.id,
      },
    );
    expect(updateAsset(ctx(), seat.id, { parentAssetId: null })).toMatchObject({
      parentAssetId: null,
      parentAssetName: null,
    });
  });

  it("refuses a parent that does not exist, on parentAssetId", () => {
    const seat = asset({ name: "Kindersitz" });
    expect(
      fieldErrors(
        () => asset({ name: "Dachbox", parentAssetId: "nope" }),
        "parentAssetId",
      ),
    ).toEqual(["Parent asset does not exist"]);
    expect(
      fieldErrors(
        () => updateAsset(ctx(), seat.id, { parentAssetId: "nope" }),
        "parentAssetId",
      ),
    ).toEqual(["Parent asset does not exist"]);
    expect(getAsset(ctx(), seat.id).parentAssetId).toBeNull();
    expect(names({})).toEqual(["Kindersitz"]);
  });

  it("refuses a parent that is no vehicle, on parentAssetId", () => {
    const oven = asset({ name: "Backofen" });
    const plant = asset({ name: "Monstera", kind: "plant" });
    const seat = asset({ name: "Kindersitz" });
    for (const parent of [oven, plant]) {
      expect(
        fieldErrors(
          () => asset({ name: "Dachbox", parentAssetId: parent.id }),
          "parentAssetId",
        ),
      ).toEqual(["The parent must be a vehicle"]);
      expect(
        fieldErrors(
          () => updateAsset(ctx(), seat.id, { parentAssetId: parent.id }),
          "parentAssetId",
        ),
      ).toEqual(["The parent must be a vehicle"]);
    }
    expect(names({})).toEqual(["Backofen", "Kindersitz", "Monstera"]);
  });

  it("refuses a parent for a vehicle, on parentAssetId", () => {
    const first = car("Erstwagen");
    const second = car("Zweitwagen");
    expect(
      fieldErrors(
        () =>
          asset({ kind: "vehicle", name: "Anhänger", parentAssetId: first.id }),
        "parentAssetId",
      ),
    ).toEqual(["A vehicle cannot have a parent"]);
    expect(
      fieldErrors(
        () => updateAsset(ctx(), second.id, { parentAssetId: first.id }),
        "parentAssetId",
      ),
    ).toEqual(["A vehicle cannot have a parent"]);
    // The rule about the vehicle comes before the one about the parent.
    const oven = asset({ name: "Backofen" });
    expect(
      fieldErrors(
        () => updateAsset(ctx(), second.id, { parentAssetId: oven.id }),
        "parentAssetId",
      ),
    ).toEqual(["A vehicle cannot have a parent"]);
    expect(getAsset(ctx(), second.id).parentAssetId).toBeNull();
  });

  it("refuses an asset as its own parent, on parentAssetId", () => {
    const vehicle = car();
    const seat = asset({ name: "Kindersitz", parentAssetId: vehicle.id });
    for (const own of [vehicle, seat]) {
      expect(
        fieldErrors(
          () => updateAsset(ctx(), own.id, { parentAssetId: own.id }),
          "parentAssetId",
        ),
      ).toEqual(["An asset cannot be its own parent"]);
    }
    expect(getAsset(ctx(), seat.id).parentAssetId).toBe(vehicle.id);
  });

  it("does not let a linked asset become a vehicle, unless the same request unlinks it", () => {
    const vehicle = car();
    const seat = asset({ name: "Kindersitz", parentAssetId: vehicle.id });
    expect(
      fieldErrors(
        () => updateAsset(ctx(), seat.id, { kind: "vehicle" }),
        "kind",
      ),
    ).toEqual(["Unlink the asset from its vehicle before making it a vehicle"]);
    expect(
      fieldErrors(
        () =>
          updateAsset(ctx(), seat.id, {
            kind: "vehicle",
            parentAssetId: vehicle.id,
          }),
        "parentAssetId",
      ),
    ).toEqual(["A vehicle cannot have a parent"]);
    expect(getAsset(ctx(), seat.id)).toMatchObject({
      kind: "device",
      parentAssetId: vehicle.id,
    });
    expect(
      updateAsset(ctx(), seat.id, { kind: "vehicle", parentAssetId: null }),
    ).toMatchObject({ kind: "vehicle", parentAssetId: null });
  });

  it("repeating the current kind and parent changes nothing and is no error", () => {
    const vehicle = car();
    const seat = asset({ name: "Kindersitz", parentAssetId: vehicle.id });
    expect(
      updateAsset(ctx(), seat.id, {
        kind: "device",
        parentAssetId: vehicle.id,
      }),
    ).toMatchObject({ kind: "device", parentAssetId: vehicle.id });
    expect(
      updateAsset(ctx(), vehicle.id, { kind: "vehicle", parentAssetId: null }),
    ).toMatchObject({ kind: "vehicle", parentAssetId: null });
  });

  it("allows an archived vehicle as the parent, and keeps the link when the vehicle is archived", () => {
    const vehicle = car();
    const seat = asset({ name: "Kindersitz", parentAssetId: vehicle.id });
    updateAsset(ctx(), vehicle.id, { archived: true });
    expect(getAsset(ctx(), seat.id)).toMatchObject({
      parentAssetId: vehicle.id,
      parentAssetName: "Familienauto",
    });
    expect(
      asset({ name: "Dachbox", parentAssetId: vehicle.id }).parentAssetId,
    ).toBe(vehicle.id);
    const other = asset({ name: "Fahrradträger" });
    expect(
      updateAsset(ctx(), other.id, { parentAssetId: vehicle.id }).parentAssetId,
    ).toBe(vehicle.id);
  });

  it("filters the list by the vehicle an asset belongs to", () => {
    const first = car("Erstwagen");
    const second = car("Zweitwagen");
    asset({ name: "Dachbox", parentAssetId: first.id });
    asset({ name: "Kindersitz", parentAssetId: first.id });
    asset({ name: "Fahrradträger", parentAssetId: second.id });
    asset({ name: "Backofen" });
    const old = asset({ name: "Alte Matten", parentAssetId: first.id });
    updateAsset(ctx(), old.id, { archived: true });

    expect(names({ parentAssetId: first.id })).toEqual([
      "Dachbox",
      "Kindersitz",
    ]);
    expect(names({ parentAssetId: second.id })).toEqual(["Fahrradträger"]);
    expect(names({ parentAssetId: first.id, includeArchived: true })).toEqual([
      "Alte Matten",
      "Dachbox",
      "Kindersitz",
    ]);
    expect(names({ parentAssetId: first.id, q: "kinder" })).toEqual([
      "Kindersitz",
    ]);
    expect(names({ parentAssetId: first.id, kind: "vehicle" })).toEqual([]);
    expect(names({ parentAssetId: "nope" })).toEqual([]);
    expect(names({})).toEqual([
      "Backofen",
      "Dachbox",
      "Erstwagen",
      "Fahrradträger",
      "Kindersitz",
      "Zweitwagen",
    ]);
  });

  it("deleting the vehicle leaves its accessories standing, unlinked", () => {
    const vehicle = car();
    const other = car("Zweitwagen");
    const box = asset({ name: "Dachbox", parentAssetId: vehicle.id });
    const seat = asset({ name: "Kindersitz", parentAssetId: other.id });
    deleteAsset(ctx(), vehicle.id);
    expect(getAsset(ctx(), box.id)).toMatchObject({
      name: "Dachbox",
      parentAssetId: null,
      parentAssetName: null,
    });
    expect(getAsset(ctx(), seat.id)).toMatchObject({
      parentAssetId: other.id,
      parentAssetName: "Zweitwagen",
    });
    expect(names({ parentAssetId: vehicle.id })).toEqual([]);
    // Deleting an accessory takes nothing with it but itself.
    deleteAsset(ctx(), seat.id);
    expect(getAsset(ctx(), other.id).name).toBe("Zweitwagen");
  });
});
