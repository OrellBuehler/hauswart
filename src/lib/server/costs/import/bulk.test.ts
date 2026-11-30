import { describe, expect, it } from "vitest";
import { createAssetRequestSchema } from "#lib/api/schemas/assets.ts";
import {
  createCostRequestSchema,
  type CreateCostRequest,
} from "#lib/api/schemas/costs.ts";
import { createDefectRequestSchema } from "#lib/api/schemas/defects.ts";
import { createRoomRequestSchema } from "#lib/api/schemas/rooms.ts";
import {
  createSettlementRequestSchema,
  type CreateSettlementRequest,
} from "#lib/api/schemas/settlements.ts";
import { createAsset } from "#lib/server/assets/assets.ts";
import { saveConnection } from "#lib/server/connections/connections.ts";
import {
  costEntries,
  costEntryShares,
  costEntryTags,
  financeSuggestions,
  settlements,
  type DB,
} from "#lib/server/db.ts";
import { createDefect } from "#lib/server/defects/defects.ts";
import { recordSuggestion } from "#lib/server/finance/suggestions.ts";
import { createRoom } from "#lib/server/rooms/rooms.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { createCostBook, listCostBooks, updateCostBook } from "../books";
import { insertCost } from "../costs";
import { createSettlement } from "../settlements";
import { shareColumns } from "../split";
import { createCostTag } from "../tags";
import { insertCostsInBulk, insertSettlementsInBulk } from "./bulk";

class Rollback extends Error {}

/** Runs `book` in a transaction that is rolled back afterwards, and answers what it left in the tables. */
function inRollback<T>(
  db: DB,
  now: number,
  book: (ctx: ServiceContext) => void,
  read: (db: DB) => T,
): T {
  let seen: T | undefined;
  try {
    db.transaction((tx) => {
      const inner = tx as unknown as DB;
      book({ db: inner, now });
      seen = read(inner);
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  return seen as T;
}

/** Everything a booking writes, keyed by idempotency key so two bookings with other ids compare. */
function costsOf(db: DB) {
  const entries = db.select().from(costEntries).all();
  const keyOf = new Map(
    entries.map((e) => [e.id, e.idempotencyKey ?? e.title]),
  );
  const shares = db.select(shareColumns).from(costEntryShares).all();
  const tags = db.select().from(costEntryTags).all();
  return {
    entries: Object.fromEntries(
      entries.map(({ id: _id, updatedAt: _updated, ...rest }) => [
        keyOf.get(_id),
        rest,
      ]),
    ),
    shares: shares
      .map((s) => [keyOf.get(s.entryId), s.userId, s.shareBps, s.shareMinor])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    tags: tags
      .map((t) => [keyOf.get(t.entryId), t.tagId])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    suggestions: db
      .select()
      .from(financeSuggestions)
      .all()
      .map((s) => {
        const payload = s.payloadJson as { entryId?: string };
        return [
          s.kind,
          s.status,
          payload.entryId === undefined ? null : keyOf.get(payload.entryId),
        ];
      }),
  };
}

describe("booking in bulk books exactly what insertCost books", () => {
  const test = useTestDB();

  it("for every kind of entry an import makes", async () => {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const chris = await createTestUser({ displayName: "Chris" });
    const ctx = ctxAt(test.db);
    const books = listCostBooks(
      ctx,
      { includeArchived: true },
      { limit: 50 },
    ).items;
    const book = (name: string) => books.find((b) => b.name === name)!.id;
    const room = createRoom(
      ctx,
      createRoomRequestSchema.parse({ name: "Küche" }),
    );
    const asset = createAsset(
      ctx,
      createAssetRequestSchema.parse({ name: "Backofen", roomId: room.id }),
    );
    const defect = await createDefect(
      ctx,
      createDefectRequestSchema.parse({ title: "Riss", roomId: room.id }),
      anna.id,
    );
    const bio = createCostTag(ctx, { name: "Bio" });
    const ferien = createCostTag(ctx, { name: "Ferien" });
    // A transaction waiting in Anna's inbox that one of the entries is: both paths must link it.
    const connection = saveConnection(ctx, "kept", anna.id, {
      baseUrl: "https://finance.example.org",
      token: "kept_example-token",
      allowInsecureTls: false,
    });
    recordSuggestion(ctx, {
      connectionId: connection.id,
      userId: anna.id,
      kind: "cost",
      providerRef: "tx:1",
      payload: {
        source: "finance_transaction",
        date: "2026-06-10",
        amountMinor: 4250,
        currency: "CHF",
        title: "BEISPIEL MARKT",
        payee: "Beispiel Markt",
        category: "groceries",
        url: "https://finance.example.org/tx/1",
        assetId: null,
      },
    });
    let n = 0;
    const request = (over: Record<string, unknown>): CreateCostRequest =>
      createCostRequestSchema.parse({
        date: "2026-03-01",
        title: "Eintrag",
        amountMinor: 1000,
        category: "other",
        idempotencyKey: `bulk-parity-${++n}`,
        ...over,
      });
    const requests = [
      request({
        bookId: book("Haushalt"),
        splitMode: "equal",
        paidByUserId: anna.id,
      }),
      request({
        bookId: book("Haushalt"),
        splitMode: "equal",
        participantIds: [ben.id, anna.id],
        paidByUserId: ben.id,
      }),
      request({
        splitMode: "custom",
        shareAmounts: [
          { userId: anna.id, amountMinor: 333 },
          { userId: chris.id, amountMinor: 667 },
        ],
        paidByUserId: anna.id,
      }),
      request({
        amountMinor: -1001,
        splitMode: "custom",
        shareAmounts: [
          { userId: anna.id, amountMinor: 1 },
          { userId: ben.id, amountMinor: 1000 },
        ],
      }),
      request({
        splitMode: "custom",
        shares: [
          { userId: ben.id, shareBps: 2500 },
          { userId: anna.id, shareBps: 7500 },
        ],
      }),
      request({
        bookId: book("Auto"),
        splitMode: "none",
        currency: "EUR",
        paidByUserId: chris.id,
      }),
      request({
        bookId: book("Wohnung"),
        category: "maintenance",
        deductible: "maintenance",
        assetId: asset.id,
        roomId: room.id,
      }),
      request({
        bookId: book("Wohnung"),
        category: "repair",
        defectId: defect.id,
        countsAsExpense: false,
      }),
      request({
        category: "mortgage_principal",
        tagIds: [bio.id, ferien.id],
        payee: "Beispiel Bank",
        notes: "Rate",
      }),
      request({ date: undefined, title: "Ohne Datum" }),
      request({
        title: "Einkauf Beispiel Markt",
        payee: "Beispiel Markt",
        amountMinor: 4250,
        date: "2026-06-10",
        category: "groceries",
        paidByUserId: anna.id,
        splitMode: "none",
      }),
    ];
    const one = inRollback(
      test.db,
      ctx.now,
      (c) => {
        for (const r of requests) insertCost(c, r, anna.id);
      },
      costsOf,
    );
    const bulk = inRollback(
      test.db,
      ctx.now,
      (c) => insertCostsInBulk(c, requests, anna.id),
      costsOf,
    );
    expect(Object.keys(bulk.entries)).toHaveLength(requests.length);
    expect(one.suggestions).toEqual([["link", "pending", "bulk-parity-11"]]);
    expect(bulk).toEqual(one);
  });

  it("refuses what insertCost refuses, with the same field error", async () => {
    const anna = await createTestUser({ displayName: "Anna" });
    const ctx = ctxAt(test.db);
    const closed = createCostBook(ctx, {
      name: "Alt",
      defaultSplitMode: "equal",
      taxRelevant: false,
    });
    updateCostBook(ctx, closed.id, { archived: true });
    const fieldOf = (fn: () => unknown) => {
      try {
        fn();
      } catch (err) {
        return Object.keys(
          (err as { details?: { body?: { fieldErrors?: object } } }).details
            ?.body?.fieldErrors ?? {},
        );
      }
      return [];
    };
    for (const over of [
      { bookId: closed.id },
      { bookId: "nope" },
      { paidByUserId: "nobody" },
      { assetId: "nothing" },
      { tagIds: ["no-tag"] },
      {
        deductible: "maintenance",
        bookId: listCostBooks(ctx, {}, { limit: 50 }).items.find(
          (b) => b.name === "Haushalt",
        )!.id,
      },
      {
        splitMode: "custom",
        shareAmounts: [{ userId: anna.id, amountMinor: 999 }],
      },
      { splitMode: "equal", participantIds: [anna.id, anna.id] },
    ]) {
      const r = createCostRequestSchema.parse({
        date: "2026-03-01",
        title: "X",
        amountMinor: 1000,
        category: "other",
        ...over,
      });
      expect([
        over,
        fieldOf(() => insertCostsInBulk(ctx, [r], anna.id)),
      ]).toEqual([over, fieldOf(() => insertCost(ctx, r, anna.id))]);
    }
    expect(test.db.select().from(costEntries).all()).toHaveLength(0);
  });

  it("records payments exactly as createSettlement records them", async () => {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const ctx = ctxAt(test.db);
    const books = listCostBooks(
      ctx,
      { includeArchived: true },
      { limit: 50 },
    ).items;
    const requests: CreateSettlementRequest[] = [
      createSettlementRequestSchema.parse({
        fromUserId: ben.id,
        toUserId: anna.id,
        amountMinor: 5000,
        bookId: books[0]!.id,
        date: "2026-03-01",
        note: "Zahlung",
        idempotencyKey: "pay-parity-1",
      }),
      createSettlementRequestSchema.parse({
        fromUserId: anna.id,
        toUserId: ben.id,
        amountMinor: 1,
        currency: "EUR",
        idempotencyKey: "pay-parity-2",
      }),
    ];
    const read = (db: DB) =>
      Object.fromEntries(
        db
          .select()
          .from(settlements)
          .all()
          .map(({ id: _id, updatedAt: _u, ...rest }) => [
            rest.idempotencyKey,
            rest,
          ]),
      );
    const one = inRollback(
      test.db,
      ctx.now,
      (c) => {
        for (const r of requests) createSettlement(c, r, anna.id);
      },
      read,
    );
    const bulk = inRollback(
      test.db,
      ctx.now,
      (c) => insertSettlementsInBulk(c, requests, anna.id),
      read,
    );
    expect(Object.keys(bulk)).toHaveLength(2);
    expect(bulk).toEqual(one);
  });
});
