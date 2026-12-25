import { describe, expect, it } from "vitest";
import { createCaller, errorCode, type ApiCall } from "#lib/testing/api.ts";
import { createTestUser, loginTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import type { FloorPlan } from "#lib/api/schemas/floor-plans.ts";

const SCAN = "/api/v1/floor-plans/scan";

/** A room of `w` x `d` millimetres around its own origin. */
const box = (w: number, d: number, extra = {}) => ({
  floor: [
    { x: -w / 2, y: -d / 2 },
    { x: w / 2, y: -d / 2 },
    { x: w / 2, y: d / 2 },
    { x: -w / 2, y: d / 2 },
  ],
  walls: [{ x1: -w / 2, y1: -d / 2, x2: w / 2, y2: -d / 2 }],
  ...extra,
});

describe("floor plans API", () => {
  useTestDB();

  async function member() {
    const user = await createTestUser();
    return createCaller({ session: loginTestUser(user).token });
  }
  async function make(call: ApiCall, path: string, json: unknown) {
    const r = await call("POST", path, { json });
    expect(r.res.status, JSON.stringify(r.body)).toBe(201);
    return r.body as { id: string };
  }
  const room = (call: ApiCall, name: string) =>
    make(call, "/api/v1/rooms", { name });
  const device = (call: ApiCall, name: string, extra = {}) =>
    make(call, "/api/v1/assets", { name, kind: "device", ...extra });
  const asset = async (call: ApiCall, id: string) =>
    (await call("GET", `/api/v1/assets/${id}`)).body as {
      roomId: string | null;
    };
  const plan = async (call: ApiCall, id: string) =>
    (await call("GET", `/api/v1/floor-plans/${id}`)).body as FloorPlan;
  const scan = async (call: ApiCall, json: unknown) =>
    (await make(call, SCAN, json)) as FloorPlan;

  it("stores a scan with an existing and a new room, an existing and a new device", async () => {
    const call = await member();
    const kitchen = await room(call, "Küche");
    const fridge = await device(call, "Kühlschrank");
    const stored = await scan(call, {
      name: "Wohnung",
      rooms: [
        {
          roomId: kitchen.id,
          x: 0,
          y: 0,
          geometry: box(4000, 3000, {
            openings: [{ kind: "door", x1: -2000, y1: 0, x2: -2000, y2: 900 }],
            objects: [
              { kind: "refrigerator", x: 1600, y: 0, width: 600, depth: 600 },
            ],
            height: 2400,
          }),
          assets: [
            { assetId: fridge.id, x: 1600, y: 0 },
            {
              newAsset: { name: "Backofen", category: "Haushaltgerät" },
              x: 0,
              y: -1200,
            },
          ],
        },
        {
          newRoom: { name: "Bad", icon: "bath" },
          x: 4100,
          y: 0,
          geometry: box(2000, 3000),
        },
      ],
    });
    expect(stored).toMatchObject({ name: "Wohnung", sortOrder: 0 });
    expect(stored.rooms.map((r) => [r.roomName, r.areaSqm])).toEqual([
      ["Küche", 12],
      ["Bad", 6],
    ]);
    expect(stored.rooms[0]).toMatchObject({
      rotation: 0,
      geometry: { height: 2400, objects: [{ rotation: 0 }] },
      assets: [
        { name: "Backofen", category: "Haushaltgerät", x: 0, y: -1200 },
        { assetId: fridge.id, name: "Kühlschrank", x: 1600, y: 0 },
      ],
    });
    expect((await asset(call, fridge.id)).roomId).toBe(kitchen.id);
    expect((await asset(call, stored.rooms[0].assets[0].assetId)).roomId).toBe(
      kitchen.id,
    );
    const list = await call("GET", "/api/v1/floor-plans");
    expect(list.body).toEqual({ items: [stored], nextCursor: null });
  });

  it("replaces the shape of a room that is scanned again and keeps its devices on the floor", async () => {
    const call = await member();
    const kitchen = await room(call, "Küche");
    const lamp = await device(call, "Lampe");
    const oven = await device(call, "Backofen");
    const first = await scan(call, {
      name: "Wohnung",
      rooms: [
        {
          roomId: kitchen.id,
          x: 0,
          y: 0,
          geometry: box(4000, 3000),
          assets: [
            { assetId: lamp.id, x: 100, y: 100 },
            { assetId: oven.id, x: 1900, y: 0 },
          ],
        },
      ],
    });
    const again = await scan(call, {
      planId: first.id,
      rooms: [
        {
          roomId: kitchen.id,
          x: 500,
          y: 0,
          rotation: 90,
          geometry: box(3000, 3000),
        },
      ],
    });
    expect(again.rooms).toHaveLength(1);
    expect(again.rooms[0]).toMatchObject({
      id: first.rooms[0].id,
      x: 500,
      rotation: 90,
      areaSqm: 9,
      assets: [
        { name: "Backofen", x: 1500, y: 0 },
        { name: "Lampe", x: 100, y: 100 },
      ],
    });
  });

  it("stores nothing when a part of the scan is refused", async () => {
    const call = await member();
    const car = await device(call, "Auto", { kind: "vehicle" });
    const kitchen = await room(call, "Küche");
    const geometry = box(4000, 3000);
    const at = { x: 0, y: 0, geometry };
    const refused: unknown[] = [
      { name: "A", rooms: [] },
      { name: "A", planId: "p", rooms: [at] },
      { rooms: [at] },
      { name: "A", rooms: [{ ...at, roomId: "nope" }] },
      { name: "A", rooms: [{ ...at, roomId: "x", newRoom: { name: "B" } }] },
      {
        name: "A",
        rooms: [
          { ...at, roomId: kitchen.id },
          { ...at, roomId: kitchen.id },
        ],
      },
      {
        name: "A",
        rooms: [
          {
            ...at,
            newRoom: { name: "Neu" },
            assets: [{ assetId: "nope", x: 0, y: 0 }],
          },
        ],
      },
      {
        name: "A",
        rooms: [
          {
            ...at,
            newRoom: { name: "Neu" },
            assets: [{ assetId: car.id, x: 0, y: 0 }],
          },
        ],
      },
      { name: "A", rooms: [{ ...at, assets: [{ x: 0, y: 0 }] }] },
      { name: "A", rooms: [{ ...at, geometry: box(0, 3000) }] },
      { name: "A", rooms: [{ ...at, geometry: box(4001.5, 3000) }] },
    ];
    for (const json of refused) {
      const r = await call("POST", SCAN, { json });
      expect(r.res.status, JSON.stringify(json)).toBe(400);
    }
    expect(
      errorCode(
        await call("POST", SCAN, { json: { planId: "gone", rooms: [at] } }),
      ),
    ).toBe("not_found");
    expect((await call("GET", "/api/v1/floor-plans")).body).toMatchObject({
      items: [],
    });
    expect((await call("GET", "/api/v1/rooms")).body).toMatchObject({
      items: [{ name: "Küche" }],
    });
  });

  it("answers a repeated scan with the first result", async () => {
    const call = await member();
    const json = {
      name: "Wohnung",
      rooms: [
        { newRoom: { name: "Bad" }, x: 0, y: 0, geometry: box(2000, 2000) },
      ],
    };
    const headers = { "idempotency-key": "scan-0001-abcd" };
    const a = await call("POST", SCAN, { json, headers });
    const b = await call("POST", SCAN, { json, headers });
    expect([a.res.status, b.res.status]).toEqual([201, 200]);
    expect(b.body).toEqual(a.body);
    expect((await call("GET", "/api/v1/rooms")).body).toMatchObject({
      items: [{ name: "Bad" }],
    });
  });

  it("places, moves and removes a device", async () => {
    const call = await member();
    const kitchen = await room(call, "Küche");
    const washer = await device(call, "Waschmaschine");
    const p = await scan(call, {
      name: "Wohnung",
      rooms: [
        { roomId: kitchen.id, x: 0, y: 0, geometry: box(4000, 3000) },
        { newRoom: { name: "Bad" }, x: 4100, y: 0, geometry: box(2000, 3000) },
      ],
    });
    const path = `/api/v1/assets/${washer.id}/floor-plan-place`;
    const put = (json: unknown, at = path) => call("PUT", at, { json });
    const [k, bath] = p.rooms;
    expect((await put({ planRoomId: k.id, x: 9000, y: 0 })).body).toEqual({
      assetId: washer.id,
      name: "Waschmaschine",
      kind: "device",
      category: null,
      x: 2000,
      y: 0,
    });
    expect((await asset(call, washer.id)).roomId).toBe(kitchen.id);
    await put({ planRoomId: bath.id, x: 0, y: 0 });
    expect((await asset(call, washer.id)).roomId).toBe(bath.roomId);
    const now = await plan(call, p.id);
    expect(now.rooms.map((r) => r.assets.length)).toEqual([0, 1]);

    expect(errorCode(await put({ planRoomId: "gone", x: 0, y: 0 }))).toBe(
      "invalid_request",
    );
    const nobody = "/api/v1/assets/nope/floor-plan-place";
    expect(errorCode(await put({ planRoomId: k.id, x: 0, y: 0 }, nobody))).toBe(
      "not_found",
    );
    const car = await device(call, "Auto", { kind: "vehicle" });
    expect(
      errorCode(
        await put(
          { planRoomId: k.id, x: 0, y: 0 },
          `/api/v1/assets/${car.id}/floor-plan-place`,
        ),
      ),
    ).toBe("invalid_request");

    expect((await call("DELETE", path)).res.status).toBe(204);
    expect(errorCode(await call("DELETE", path))).toBe("not_found");
    expect((await asset(call, washer.id)).roomId).toBe(bath.roomId);
  });

  it("shows a device only while it belongs to the room it was placed in", async () => {
    const call = await member();
    const kitchen = await room(call, "Küche");
    const cellar = await room(call, "Keller");
    const fan = await device(call, "Ventilator");
    const p = await scan(call, {
      name: "Wohnung",
      rooms: [
        {
          roomId: kitchen.id,
          x: 0,
          y: 0,
          geometry: box(4000, 3000),
          assets: [{ assetId: fan.id, x: 10, y: 20 }],
        },
      ],
    });
    const names = async () =>
      (await plan(call, p.id)).rooms[0].assets.map((a) => a.name);
    const patch = (json: unknown) =>
      call("PATCH", `/api/v1/assets/${fan.id}`, { json });
    await patch({ roomId: cellar.id });
    expect(await names()).toEqual([]);
    await patch({ roomId: kitchen.id });
    expect(await names()).toEqual(["Ventilator"]);
    await patch({ archived: true });
    expect(await names()).toEqual([]);
  });

  it("moves and assigns a shape, with the devices that stand in it", async () => {
    const call = await member();
    const kitchen = await room(call, "Küche");
    const bath = await room(call, "Bad");
    const hall = await room(call, "Gang");
    const washer = await device(call, "Waschmaschine");
    const geometry = box(2000, 2000);
    const p = await scan(call, {
      name: "Wohnung",
      rooms: [
        {
          roomId: kitchen.id,
          x: 0,
          y: 0,
          geometry,
          assets: [{ assetId: washer.id, x: 0, y: 0 }],
        },
        { roomId: hall.id, x: 3000, y: 0, geometry },
      ],
    });
    const path = `/api/v1/floor-plans/${p.id}/rooms/${p.rooms[0].id}`;
    const patch = (json: unknown) => call("PATCH", path, { json });
    expect((await patch({ x: -500, rotation: 270 })).body).toMatchObject({
      x: -500,
      y: 0,
      rotation: 270,
      roomName: "Küche",
    });
    const taken = await patch({ roomId: hall.id });
    expect(taken.res.status).toBe(409);
    expect(taken.body).toMatchObject({
      error: { details: { code: "room_on_plan" } },
    });
    expect((await patch({ roomId: bath.id })).body).toMatchObject({
      roomName: "Bad",
      assets: [{ name: "Waschmaschine" }],
    });
    expect((await asset(call, washer.id)).roomId).toBe(bath.id);
    expect(errorCode(await patch({ roomId: "nope" }))).toBe("invalid_request");
    expect(errorCode(await patch({ rotation: 360 }))).toBe("invalid_request");
    expect(
      errorCode(
        await call("PATCH", `/api/v1/floor-plans/x/rooms/${p.rooms[0].id}`, {
          json: { x: 1 },
        }),
      ),
    ).toBe("not_found");
  });

  it.each([
    [
      "the room is deleted",
      (call: ApiCall, roomId: string, _shape: string) =>
        call("DELETE", `/api/v1/rooms/${roomId}`),
    ],
    [
      "the shape is given no room",
      (call: ApiCall, _roomId: string, shape: string) =>
        call("PATCH", shape, { json: { roomId: null } }),
    ],
    [
      "the shape is given another room",
      async (call: ApiCall, _roomId: string, shape: string) => {
        const hall = await room(call, "Gang");
        return call("PATCH", shape, { json: { roomId: hall.id } });
      },
    ],
  ])(
    "forgets the place of a device that has moved away when %s",
    async (_, leave) => {
      const call = await member();
      const kitchen = await room(call, "Küche");
      const cellar = await room(call, "Keller");
      const attic = await room(call, "Estrich");
      const moved = await device(call, "Ventilator");
      const stays = await device(call, "Backofen");
      const p = await scan(call, {
        name: "Wohnung",
        rooms: [
          {
            roomId: kitchen.id,
            x: 0,
            y: 0,
            geometry: box(4000, 3000),
            assets: [
              { assetId: moved.id, x: 10, y: 20 },
              { assetId: stays.id, x: 30, y: 40 },
            ],
          },
        ],
      });
      await call("PATCH", `/api/v1/assets/${moved.id}`, {
        json: { roomId: cellar.id },
      });
      const shape = `/api/v1/floor-plans/${p.id}/rooms/${p.rooms[0].id}`;
      expect((await leave(call, kitchen.id, shape)).res.ok).toBe(true);
      const names = (r: FloorPlan["rooms"][number]) =>
        r.assets.map((a) => a.name);
      expect(names((await plan(call, p.id)).rooms[0])).toEqual(["Backofen"]);
      const given = await call("PATCH", shape, { json: { roomId: attic.id } });
      expect(names(given.body as FloorPlan["rooms"][number])).toEqual([
        "Backofen",
      ]);
      expect((await asset(call, moved.id)).roomId).toBe(cellar.id);
      expect((await asset(call, stays.id)).roomId).toBe(attic.id);
    },
  );

  it("keeps the shape of a deleted room, and rooms and devices when a shape or the plan goes", async () => {
    const call = await member();
    const kitchen = await room(call, "Küche");
    const bath = await room(call, "Bad");
    const geometry = box(2000, 2000);
    const p = await scan(call, {
      name: "Wohnung",
      rooms: [
        { roomId: kitchen.id, x: 0, y: 0, geometry },
        { roomId: bath.id, x: 3000, y: 0, geometry },
      ],
    });
    await call("DELETE", `/api/v1/rooms/${kitchen.id}`);
    expect((await plan(call, p.id)).rooms[0]).toMatchObject({
      roomId: null,
      roomName: null,
      areaSqm: 4,
    });
    const shape = `/api/v1/floor-plans/${p.id}/rooms/${p.rooms[1].id}`;
    expect((await call("DELETE", shape)).res.status).toBe(204);
    expect(errorCode(await call("DELETE", shape))).toBe("not_found");
    const renamed = await call("PATCH", `/api/v1/floor-plans/${p.id}`, {
      json: { name: "Erdgeschoss" },
    });
    expect(renamed.body).toMatchObject({ name: "Erdgeschoss" });
    expect(
      (await call("DELETE", `/api/v1/floor-plans/${p.id}`)).res.status,
    ).toBe(204);
    expect(errorCode(await call("GET", `/api/v1/floor-plans/${p.id}`))).toBe(
      "not_found",
    );
    expect((await call("GET", `/api/v1/rooms/${bath.id}`)).res.status).toBe(
      200,
    );
  });
});
