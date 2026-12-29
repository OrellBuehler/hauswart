import { beforeEach, describe, expect, it } from "vitest";
import type {
  ActivityEntry,
  ListActivityQuery,
} from "#lib/api/schemas/activity.ts";
import { createCaller, type ApiCall } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
  type TestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";

describe("the activity log", () => {
  useTestDB();
  let anna: TestUser;
  let ben: TestUser;
  let asAnna: ApiCall;
  let asBen: ApiCall;

  beforeEach(async () => {
    anna = await createTestUser({ displayName: "Anna", role: "admin" });
    ben = await createTestUser({ displayName: "Ben" });
    asAnna = createCaller({ session: loginTestUser(anna).token });
    asBen = createCaller({ session: loginTestUser(ben).token });
  });

  async function log(
    query: Partial<ListActivityQuery> = {},
    call = asAnna,
  ): Promise<ActivityEntry[]> {
    const search = new URLSearchParams(
      Object.entries(query).map(([k, v]) => [k, String(v)]),
    );
    const { res, body } = await call("GET", `/api/v1/activity?${search}`);
    expect(res.status).toBe(200);
    return (body as { items: ActivityEntry[] }).items;
  }
  const made = async (call: ApiCall, path: string, json: unknown) => {
    const { res, body } = await call("POST", `/api/v1/${path}`, { json });
    expect(res.status, JSON.stringify(body)).toBe(201);
    return body as { id: string };
  };

  it("says who changed what, from what and to what", async () => {
    const room = await made(asAnna, "rooms", { name: "Küche" });
    const asset = await made(asAnna, "assets", {
      name: "Backofen",
      kind: "device",
      roomId: room.id,
    });
    await asBen("PATCH", `/api/v1/assets/${asset.id}`, {
      json: { name: "Ofen", roomId: null },
    });
    const [entry] = await log({ entityType: "asset", entityId: asset.id });
    expect(entry).toMatchObject({
      actor: { id: ben.id, displayName: "Ben" },
      source: "web",
      tokenName: null,
      action: "updated",
      entityType: "asset",
      title: "Ofen",
      url: `/assets/${asset.id}`,
      related: 0,
      onlyYou: false,
      changes: [
        {
          field: "name",
          type: "text",
          before: [{ value: "Backofen" }],
          after: [{ value: "Ofen" }],
        },
        {
          field: "roomId",
          type: "reference",
          before: [{ value: room.id, label: "Küche" }],
          after: [],
        },
      ],
    });
    expect((await asBen("GET", `/api/v1/activity/${entry.id}`)).body).toEqual(
      entry,
    );
    // Reading and a change that changes nothing leave no trace.
    await asBen("PATCH", `/api/v1/assets/${asset.id}`, {
      json: { name: "Ofen" },
    });
    expect(await log({ actorId: ben.id })).toHaveLength(1);
    expect(await log({ source: "assistant" })).toEqual([]);
    expect((await log({ area: "rooms" })).map((e) => e.title)).toEqual([
      "Küche",
    ]);
  });

  it("names the way a change came, and the token only to its owner", async () => {
    const kinds = {
      mobile: "app",
      mcp: "assistant",
      ha: "ha",
      integration: "api",
    } as const;
    for (const kind of ["mobile", "mcp", "ha", "integration"] as const) {
      const { token } = createTestToken(ben, {
        kind,
        name: `Bens ${kind}`,
        scopes: ["read", "write"],
      });
      await made(createCaller({ bearer: token }), "rooms", { name: kind });
      const seen = (await log({ source: kinds[kind] }, asBen))[0];
      expect(seen).toMatchObject({
        title: kind,
        actor: { displayName: "Ben" },
        tokenName: `Bens ${kind}`,
      });
      expect((await log({ source: kinds[kind] }))[0]).toMatchObject({
        title: kind,
        tokenName: null,
      });
    }
  });

  it("takes any token for a tool of the MCP server as an assistant", async () => {
    const { token } = createTestToken(ben, {
      kind: "integration",
      scopes: ["read", "write"],
    });
    const { res } = await createCaller({ bearer: token })(
      "POST",
      "/api/v1/mcp",
      {
        headers: { accept: "application/json, text/event-stream" },
        json: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "save_room", arguments: { name: "Keller" } },
        },
      },
    );
    expect(res.status).toBe(200);
    expect(await log()).toMatchObject([
      { title: "Keller", source: "assistant", actor: { displayName: "Ben" } },
    ]);
  });

  it("keeps what one request did together, the main thing first", async () => {
    const asset = await made(asAnna, "assets", {
      name: "Velo",
      kind: "device",
    });
    for (const body of ["Kette ölen", "Licht defekt"])
      await made(asAnna, `assets/${asset.id}/notes`, { body });
    expect(
      (await asBen("DELETE", `/api/v1/assets/${asset.id}`)).res.status,
    ).toBe(204);
    const [first, ...others] = await log({ actorId: ben.id });
    expect(others).toEqual([]);
    expect(first).toMatchObject({
      action: "deleted",
      entityType: "asset",
      title: "Velo",
      related: 2,
      url: null,
    });
    const all = await log({ batchId: first.batchId });
    expect(all.map((e) => [e.entityType, e.title, e.parent?.title])).toEqual([
      ["asset", "Velo", undefined],
      ["asset_note", expect.any(String), "Velo"],
      ["asset_note", expect.any(String), "Velo"],
    ]);
  });

  it("shows a calendar feed only to the person it belongs to", async () => {
    const feed = await asBen("POST", "/api/v1/calendar-feeds", {
      json: { name: "Mein Kalender", scope: "mine" },
    });
    expect(feed.res.status, JSON.stringify(feed.body)).toBe(201);
    const [entry] = await log({ entityType: "calendar_feed" }, asBen);
    expect(entry).toMatchObject({ title: "Mein Kalender", onlyYou: true });
    expect(await log({ entityType: "calendar_feed" })).toEqual([]);
    expect(await log({ batchId: entry.batchId })).toEqual([]);
    expect(
      (await asAnna("GET", `/api/v1/activity/${entry.id}`)).res.status,
    ).toBe(404);
  });

  it("refuses a cursor and a date that are none", async () => {
    for (const query of ["cursor=x", "from=gestern", "area=garden"]) {
      const { res } = await asAnna("GET", `/api/v1/activity?${query}`);
      expect(res.status, query).toBe(400);
    }
  });
});
