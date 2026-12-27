import { describe, expect, it } from "vitest";
import { addMonths } from "#lib/dates.ts";
import { createCaller } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { today } from "#lib/testing/dates.ts";
import { useTestDB } from "#lib/testing/db.ts";

type Share = {
  userId: string;
  userName: string | null;
  shareBps: number;
  amountMinor: number;
};
type Cost = {
  id: string;
  amountMinor: number;
  splitMode: string;
  customSplitBy?: string | null;
  shares: Share[];
};
type Failure = {
  error: {
    code: string;
    details?: { body?: { fieldErrors?: Record<string, string[]> } };
  };
};

const fieldsOf = (body: unknown) =>
  Object.keys((body as Failure).error.details?.body?.fieldErrors ?? {});
const unknownKeysOf = (body: unknown) =>
  (body as { error: { details?: { body?: { unknownKeys?: string[] } } } }).error
    .details?.body?.unknownKeys;

describe("costs API: a custom split entered as amounts", () => {
  useTestDB();

  async function setup() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const call = createCaller({ session: loginTestUser(anna).token });
    const book = (json: object = {}) =>
      call("POST", "/api/v1/costs", {
        json: {
          title: "Ferienwohnung",
          amountMinor: 100000,
          category: "travel",
          paidByUserId: anna.id,
          splitMode: "custom",
          shareAmounts: [
            { userId: anna.id, amountMinor: 33333 },
            { userId: ben.id, amountMinor: 66667 },
          ],
          ...json,
        },
      });
    const parts = (c: Cost) =>
      Object.fromEntries(c.shares.map((s) => [s.userId, s.amountMinor]));
    return { anna, ben, call, book, parts };
  }

  it("books the exact parts and answers them with the way they were entered", async () => {
    const { anna, ben, call, book, parts } = await setup();
    const r = await book();
    expect(r.res.status).toBe(201);
    const cost = r.body as Cost;
    expect(cost.customSplitBy).toBe("amount");
    expect(parts(cost)).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });
    expect(
      Object.fromEntries(cost.shares.map((s) => [s.userId, s.shareBps])),
    ).toEqual({ [anna.id]: 3333, [ben.id]: 6667 });
    // The share items carry exactly the fields they always had.
    expect(Object.keys(cost.shares[0]!).sort()).toEqual([
      "amountMinor",
      "shareBps",
      "userId",
      "userName",
    ]);
    const listed = (
      (await call("GET", "/api/v1/costs")).body as { items: Cost[] }
    ).items[0]!;
    expect(listed.customSplitBy).toBe("amount");
    expect(parts(listed)).toEqual(parts(cost));
  });

  it("says percent for shares in basis points and null for any other split", async () => {
    const { anna, ben, book } = await setup();
    const percent = (
      await book({
        shareAmounts: undefined,
        shares: [
          { userId: anna.id, shareBps: 5000 },
          { userId: ben.id, shareBps: 5000 },
        ],
      })
    ).body as Cost;
    expect(percent.customSplitBy).toBe("percent");
    for (const splitMode of ["ownership", "equal", "none"]) {
      const c = (await book({ splitMode, shareAmounts: undefined }))
        .body as Cost;
      expect(c).toHaveProperty("customSplitBy", null);
    }
  });

  it.each([
    {
      name: "amounts that do not add up",
      json: (a: string, b: string) => ({
        shareAmounts: [
          { userId: a, amountMinor: 33333 },
          { userId: b, amountMinor: 66666 },
        ],
      }),
      field: "shareAmounts",
    },
    {
      name: "a person who is not a member",
      json: (a: string) => ({
        shareAmounts: [
          { userId: a, amountMinor: 50000 },
          { userId: "nobody-here", amountMinor: 50000 },
        ],
      }),
      field: "shareAmounts",
    },
    {
      name: "a person twice",
      json: (a: string) => ({
        shareAmounts: [
          { userId: a, amountMinor: 50000 },
          { userId: a, amountMinor: 50000 },
        ],
      }),
      field: "shareAmounts",
    },
    {
      name: "both shares and share amounts",
      json: (a: string) => ({ shares: [{ userId: a, shareBps: 10000 }] }),
      field: "shareAmounts",
    },
    {
      name: "share amounts for an equal split",
      json: () => ({ splitMode: "equal" }),
      field: "shareAmounts",
    },
    {
      name: "a zero amount",
      json: (a: string, b: string) => ({
        shareAmounts: [
          { userId: a, amountMinor: 0 },
          { userId: b, amountMinor: 100000 },
        ],
      }),
      field: "shareAmounts",
    },
    {
      name: "a negative amount for a refund",
      json: (a: string) => ({
        amountMinor: -100,
        shareAmounts: [{ userId: a, amountMinor: -100 }],
      }),
      field: "shareAmounts",
    },
    {
      name: "a decimal amount",
      json: (a: string) => ({
        amountMinor: 100,
        shareAmounts: [{ userId: a, amountMinor: 100.5 }],
      }),
      field: "shareAmounts",
    },
    {
      name: "an unknown key in an item",
      json: (a: string) => ({
        amountMinor: 100,
        shareAmounts: [{ userId: a, amountMinor: 100, shareBps: 10000 }],
      }),
      field: "shareAmounts",
    },
    {
      name: "an empty list",
      json: () => ({ shareAmounts: [] }),
      field: "shareAmounts",
    },
    {
      name: "more than twenty people",
      json: (a: string) => ({
        amountMinor: 21,
        shareAmounts: Array.from({ length: 21 }, (_, i) => ({
          userId: `${a}-${i}`,
          amountMinor: 1,
        })),
      }),
      field: "shareAmounts",
    },
    {
      name: "a custom split with neither",
      json: () => ({ shareAmounts: undefined }),
      field: "shares",
    },
  ])("refuses $name with a 400 on the field", async ({ json, field }) => {
    const { anna, ben, book, call } = await setup();
    const r = await book(json(anna.id, ben.id));
    expect(r.res.status).toBe(400);
    expect((r.body as Failure).error.code).toBe("invalid_request");
    expect(fieldsOf(r.body)).toEqual([field]);
    expect(
      ((await call("GET", "/api/v1/costs")).body as { items: Cost[] }).items,
    ).toEqual([]);
  });

  it("follows the rules of PATCH: amounts replace, an amount change drops them, shares clear them", async () => {
    const { anna, ben, call, book, parts } = await setup();
    const cost = (await book()).body as Cost;
    const patch = async (json: object) =>
      call("PATCH", `/api/v1/costs/${cost.id}`, { json });

    const same = (await patch({ amountMinor: 100000, title: "Neu" }))
      .body as Cost;
    expect(same.customSplitBy).toBe("amount");
    expect(parts(same)).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });

    const refused = await patch({
      shareAmounts: [{ userId: anna.id, amountMinor: 1 }],
    });
    expect(refused.res.status).toBe(400);
    expect(fieldsOf(refused.body)).toEqual(["shareAmounts"]);

    // An app that only knows basis points changes the amount: still fine, now a proportional split.
    const resized = await patch({ amountMinor: 120000 });
    expect(resized.res.status).toBe(200);
    expect((resized.body as Cost).customSplitBy).toBe("percent");
    expect(parts(resized.body as Cost)).toEqual({
      [anna.id]: 39996,
      [ben.id]: 80004,
    });

    const again = (
      await patch({
        shareAmounts: [
          { userId: anna.id, amountMinor: 20000 },
          { userId: ben.id, amountMinor: 100000 },
        ],
      })
    ).body as Cost;
    expect(again.customSplitBy).toBe("amount");
    expect(parts(again)).toEqual({ [anna.id]: 20000, [ben.id]: 100000 });

    const percent = (
      await patch({
        shares: [
          { userId: anna.id, shareBps: 5000 },
          { userId: ben.id, shareBps: 5000 },
        ],
      })
    ).body as Cost;
    expect(percent.customSplitBy).toBe("percent");
    expect(parts(percent)).toEqual({ [anna.id]: 60000, [ben.id]: 60000 });
  });

  it("counts the exact parts in the balances and the summary", async () => {
    const { anna, ben, call, book } = await setup();
    await book({ date: today() });
    const balances = (await call("GET", "/api/v1/costs/balances")).body as {
      people: { userId: string; shareMinor: number; balanceMinor: number }[];
      suggestedPayments: { amountMinor: number }[];
    };
    expect(
      Object.fromEntries(
        balances.people.map((p) => [p.userId, p.balanceMinor]),
      ),
    ).toEqual({ [anna.id]: 66667, [ben.id]: -66667 });
    expect(balances.suggestedPayments.map((p) => p.amountMinor)).toEqual([
      66667,
    ]);
    const summary = (await call("GET", "/api/v1/costs/summary")).body as {
      people: { userId: string; shareMinor: number }[];
    };
    expect(
      Object.fromEntries(summary.people.map((p) => [p.userId, p.shareMinor])),
    ).toEqual({ [anna.id]: 33333, [ben.id]: 66667 });
  });

  it("answers a retry with the same amounts with the first entry, and one with other amounts with 409", async () => {
    const { anna, ben, book, parts } = await setup();
    const first = await book({ idempotencyKey: "split-retry-0002" });
    expect(first.res.status).toBe(201);
    const same = await book({ idempotencyKey: "split-retry-0002" });
    expect(same.res.status).toBe(200);
    expect((same.body as Cost).id).toBe((first.body as Cost).id);
    const retry = await book({
      idempotencyKey: "split-retry-0002",
      shareAmounts: [
        { userId: anna.id, amountMinor: 50000 },
        { userId: ben.id, amountMinor: 50000 },
      ],
    });
    expect(retry.res.status).toBe(409);
    expect(
      (retry.body as { error: { details: { code: string } } }).error.details
        .code,
    ).toBe("idempotency_key_reused");
    expect(parts(first.body as Cost)).toEqual({
      [anna.id]: 33333,
      [ben.id]: 66667,
    });
  });

  it("works the same with a device token", async () => {
    const { anna, ben, parts } = await setup();
    const app = createCaller({
      bearer: createTestToken(anna, { scopes: ["read", "costs:write"] }).token,
    });
    const r = await app("POST", "/api/v1/costs", {
      json: {
        title: "Ferienwohnung",
        amountMinor: -100000,
        category: "travel",
        paidByUserId: ben.id,
        splitMode: "custom",
        shareAmounts: [
          { userId: anna.id, amountMinor: 33333 },
          { userId: ben.id, amountMinor: 66667 },
        ],
      },
    });
    expect(r.res.status).toBe(201);
    expect(parts(r.body as Cost)).toEqual({
      [anna.id]: -33333,
      [ben.id]: -66667,
    });
  });

  it("is not offered for recurring costs, which split in percent only", async () => {
    const { anna, call } = await setup();
    const r = await call("POST", "/api/v1/cost-recurrences", {
      json: {
        title: "Miete",
        amountMinor: 150000,
        category: "other",
        frequency: "monthly",
        startDate: addMonths(today(), 1),
        splitMode: "custom",
        shareAmounts: [{ userId: anna.id, amountMinor: 150000 }],
      },
    });
    expect(r.res.status).toBe(400);
    expect(unknownKeysOf(r.body)).toEqual(["shareAmounts"]);
  });

  it("is not offered by the fuel log or the finance inbox, which name it as a field they do not know", async () => {
    const { anna, ben, call } = await setup();
    const amounts = [
      { userId: anna.id, amountMinor: 3600 },
      { userId: ben.id, amountMinor: 3600 },
    ];
    const car = (
      await call("POST", "/api/v1/assets", {
        json: { kind: "vehicle", name: "Testauto" },
      })
    ).body as { id: string };
    const fill = {
      date: today(),
      odometer: 80_000,
      quantity: 40,
      amountMinor: 7_200,
      splitMode: "custom",
    };
    const refused = await call("POST", `/api/v1/assets/${car.id}/fuel-logs`, {
      json: { ...fill, shareAmounts: amounts },
    });
    expect(refused.res.status).toBe(400);
    expect(unknownKeysOf(refused.body)).toEqual(["shareAmounts"]);

    const created = await call("POST", `/api/v1/assets/${car.id}/fuel-logs`, {
      json: {
        ...fill,
        shares: [
          { userId: anna.id, shareBps: 5000 },
          { userId: ben.id, shareBps: 5000 },
        ],
      },
    });
    expect(created.res.status).toBe(201);
    const changed = await call(
      "PATCH",
      `/api/v1/fuel-logs/${(created.body as { id: string }).id}`,
      { json: { shareAmounts: amounts } },
    );
    expect(changed.res.status).toBe(400);
    expect(unknownKeysOf(changed.body)).toEqual(["shareAmounts"]);

    // Validation comes first, so this needs no suggestion to exist.
    const accepted = await call(
      "POST",
      "/api/v1/finance/suggestions/some-suggestion/accept",
      { json: { splitMode: "custom", shareAmounts: amounts } },
    );
    expect(accepted.res.status).toBe(400);
    expect(unknownKeysOf(accepted.body)).toEqual(["shareAmounts"]);
  });

  it("knows shareAmounts on the cost endpoints: no unknownKeys there", async () => {
    const { book } = await setup();
    const r = await book({ shareAmounts: [], extra: true });
    expect(r.res.status).toBe(400);
    expect(unknownKeysOf(r.body)).toEqual(["extra"]);
  });
});
