import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { assets } from "#lib/server/db.ts";
import { createCaller, errorCode } from "#lib/testing/api.ts";
import { createTestUser, loginTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { today } from "#lib/testing/dates.ts";

type W = {
  assetName: string;
  status: string;
  daysLeft: number;
  effectiveUntil: string;
  roomName: string | null;
};

describe("warranties API", () => {
  const test = useTestDB();
  async function setup() {
    const user = await createTestUser();
    const call = createCaller({ session: loginTestUser(user).token });
    const asset = (name: string, json: object = {}) =>
      call("POST", "/api/v1/assets", { json: { name, ...json } });
    return { call, asset };
  }

  it("lists assets with warranty dates by end date with the status computed", async () => {
    const { call, asset } = await setup();
    const room = (
      await call("POST", "/api/v1/rooms", { json: { name: "Küche" } })
    ).body as { id: string };
    await asset("ohne");
    await asset("abgelaufen", { warrantyUntil: today(-1) });
    await asset("endet heute", { warrantyUntil: today(), roomId: room.id });
    await asset("bald", { warrantyUntil: today(90) });
    await asset("gültig", { warrantyUntil: today(91) });
    await asset("verlängert", {
      warrantyUntil: today(-10),
      warrantyExtendedUntil: today(400),
    });
    const { items } = (await call("GET", "/api/v1/warranties")).body as {
      items: W[];
    };
    expect(items.map((w) => [w.assetName, w.status, w.daysLeft])).toEqual([
      ["abgelaufen", "expired", -1],
      ["endet heute", "expiring", 0],
      ["bald", "expiring", 90],
      ["gültig", "valid", 91],
      ["verlängert", "valid", 400],
    ]);
    expect(items[1]).toMatchObject({
      roomName: "Küche",
      effectiveUntil: today(),
    });
  });

  it("filters by status, pages and validates", async () => {
    const { call, asset } = await setup();
    await asset("a", { warrantyUntil: today(-5) });
    await asset("b", { warrantyUntil: today(5) });
    await asset("c", { warrantyUntil: today(500) });
    const names = async (qs: string) =>
      (
        (await call("GET", `/api/v1/warranties${qs}`)).body as { items: W[] }
      ).items.map((w) => w.assetName);
    expect(await names("?status=expired")).toEqual(["a"]);
    expect(await names("?status=expiring")).toEqual(["b"]);
    expect(await names("?status=valid")).toEqual(["c"]);
    const page = (await call("GET", "/api/v1/warranties?limit=2")).body as {
      items: W[];
      nextCursor: string;
    };
    const next = (
      await call("GET", `/api/v1/warranties?limit=2&cursor=${page.nextCursor}`)
    ).body as { items: W[]; nextCursor: null };
    expect([page.items.length, next.items.length, next.nextCursor]).toEqual([
      2,
      1,
      null,
    ]);
    expect(errorCode(await call("GET", "/api/v1/warranties?status=soon"))).toBe(
      "invalid_request",
    );
  });

  it("refuses warranty dates outside 1900 to 2200", async () => {
    const { call, asset } = await setup();
    const kept = (await asset("bald", { warrantyUntil: today(10) })).body as {
      id: string;
    };
    for (const date of [
      "0000-06-01",
      "0001-01-01",
      "1899-12-31",
      "9999-12-31",
    ]) {
      for (const field of [
        "warrantyUntil",
        "warrantyExtendedUntil",
        "purchaseDate",
        "installedDate",
      ]) {
        const created = await asset("x", { [field]: date });
        expect(
          [created.res.status, errorCode(created)],
          `${field} ${date}`,
        ).toEqual([400, "invalid_request"]);
        const patched = await call("PATCH", `/api/v1/assets/${kept.id}`, {
          json: { [field]: date },
        });
        expect(
          [patched.res.status, errorCode(patched)],
          `${field} ${date}`,
        ).toEqual([400, "invalid_request"]);
      }
    }
    for (const date of ["1900-01-01", "2200-12-31"]) {
      expect(
        (await asset(date, { warrantyUntil: date })).res.status,
        date,
      ).toBe(201);
    }
    const list = await call("GET", "/api/v1/warranties");
    expect(list.res.status).toBe(200);
    expect((list.body as { items: W[] }).items.map((w) => w.assetName)).toEqual(
      ["1900-01-01", "bald", "2200-12-31"],
    );
    expect((await call("GET", "/api/v1/dashboard")).res.status).toBe(200);
  });

  it("leaves an asset stored with a date that is none out of the overview and the dashboard", async () => {
    const { call, asset } = await setup();
    await asset("bald", { warrantyUntil: today(10) });
    const broken = (await asset("Jahr null", { warrantyUntil: today(20) }))
      .body as { id: string };
    test.db
      .update(assets)
      .set({ warrantyUntil: "0000-06-01" })
      .where(eq(assets.id, broken.id))
      .run();

    const list = await call("GET", "/api/v1/warranties");
    expect(list.res.status).toBe(200);
    expect((list.body as { items: W[] }).items.map((w) => w.assetName)).toEqual(
      ["bald"],
    );
    const dashboard = await call("GET", "/api/v1/dashboard");
    expect(dashboard.res.status).toBe(200);
    expect(
      (
        dashboard.body as { expiringWarranties: { title: string }[] }
      ).expiringWarranties.map((w) => w.title),
    ).toEqual(["bald"]);

    const fixed = await call("PATCH", `/api/v1/assets/${broken.id}`, {
      json: { warrantyUntil: today(20) },
    });
    expect(fixed.res.status).toBe(200);
    expect(
      (
        (await call("GET", "/api/v1/warranties")).body as { items: W[] }
      ).items.map((w) => w.assetName),
    ).toEqual(["bald", "Jahr null"]);
  });

  it("fills the dashboard with expiring and recently expired warranties", async () => {
    const { call, asset } = await setup();
    await asset("lang vorbei", { warrantyUntil: today(-31) });
    await asset("kürzlich", { warrantyUntil: today(-30) });
    await asset("bald", { warrantyUntil: today(10) });
    await asset("später", { warrantyUntil: today(120) });
    const d = (await call("GET", "/api/v1/dashboard")).body as {
      expiringWarranties: {
        id: string;
        title: string;
        date: string;
        status: string;
        daysLeft: number;
        assetId: string;
      }[];
    };
    expect(
      d.expiringWarranties.map((w) => [w.title, w.status, w.daysLeft, w.date]),
    ).toEqual([
      ["kürzlich", "expired", -30, today(-30)],
      ["bald", "expiring", 10, today(10)],
    ]);
    expect(d.expiringWarranties[0].id).toBe(d.expiringWarranties[0].assetId);
  });
});
