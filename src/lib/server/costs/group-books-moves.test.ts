import { describe, expect, it } from "vitest";
import { createCostBookRequestSchema } from "#lib/api/schemas/cost-books.ts";
import {
  createCostRequestSchema,
  updateCostRequestSchema,
} from "#lib/api/schemas/costs.ts";
import { createAsset } from "#lib/server/assets/assets.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { createCostBook, listCostBooks } from "./books";
import { createCost, getCost, updateCost } from "./costs";
import { moveCostsToBook } from "./move";

type Fields = Record<string, unknown>;

describe("moving entries into a group book", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  const bookNamed = (name: string) =>
    listCostBooks(ctx(), {}, { limit: 50 }).items.find((b) => b.name === name)!
      .id;
  const entry = (over: Fields = {}) =>
    createCost(
      ctx(),
      createCostRequestSchema.parse({
        title: "Einkauf",
        amountMinor: 10000,
        category: "groceries",
        date: "2026-03-10",
        ...over,
      }),
      null,
    );
  const patch = (id: string, over: Fields) =>
    updateCost(ctx(), id, updateCostRequestSchema.parse(over));

  /** What a refused request answers: the field of the 400 and the structured reason a client words it from. */
  const refusal = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      const e = err as {
        status?: number;
        details?: Record<string, unknown> & {
          body?: { fieldErrors?: object };
        };
      };
      expect(e.status).toBe(400);
      return {
        field: Object.keys(e.details?.body?.fieldErrors ?? {})[0],
        code: e.details?.code,
        entryCount: e.details?.entryCount,
      };
    }
    throw new Error("expected a refusal");
  };

  /** The household is Anna and Ben, and both take part in the weekend, with two people outside the household. */
  async function weekend() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const book = createCostBook(
      ctx(),
      createCostBookRequestSchema.parse({
        name: "Skiweekend",
        participants: [
          { userId: anna.id },
          { userId: ben.id },
          { name: "Carla" },
          { name: "Dario" },
        ],
      }),
    );
    return { anna, ben, bookId: book.id };
  }
  const wohnung = () => bookNamed("Wohnung");

  it("refuses to move an entry split by ownership shares: a group book has none (400 on bookId, with the reason)", async () => {
    const { anna, bookId } = await weekend();
    const owned = entry({
      bookId: wohnung(),
      splitMode: "ownership",
      paidByUserId: anna.id,
    });
    expect(owned.splitMode).toBe("ownership");
    expect(refusal(() => patch(owned.id, { bookId }))).toEqual({
      field: "bookId",
      code: "book_split",
      entryCount: 1,
    });
    expect(
      refusal(() => moveCostsToBook(ctx(), { bookId, ids: [owned.id] })),
    ).toEqual({ field: "bookId", code: "book_split", entryCount: 1 });
    // Nothing moved, nothing else changed.
    expect(getCost(ctx(), owned.id)).toMatchObject({
      bookId: wohnung(),
      splitMode: "ownership",
    });
  });

  it("counts the entries a bulk move refuses, a dry run says the same and moves nothing, and one that would move is not enough", async () => {
    const { anna, bookId } = await weekend();
    const owned = [1, 2].map(() =>
      entry({
        bookId: wohnung(),
        splitMode: "ownership",
        paidByUserId: anna.id,
      }),
    );
    const equal = entry({
      bookId: wohnung(),
      splitMode: "equal",
      paidByUserId: anna.id,
    });
    const ids = [...owned.map((e) => e.id), equal.id];
    for (const dryRun of [false, true]) {
      expect(
        refusal(() => moveCostsToBook(ctx(), { bookId, ids, dryRun })),
      ).toEqual({ field: "bookId", code: "book_split", entryCount: 2 });
    }
    for (const e of [...owned, equal]) {
      expect(getCost(ctx(), e.id).bookId).toBe(wohnung());
    }
    // Without the ownership entries the same move goes through.
    expect(
      moveCostsToBook(ctx(), { bookId, ids: [equal.id], dryRun: true }),
    ).toMatchObject({ moved: 1, dryRun: true });
    expect(moveCostsToBook(ctx(), { bookId, ids: [equal.id] })).toMatchObject({
      moved: 1,
    });
  });

  it("refuses the entries of a whole device the same way", async () => {
    const { anna, bookId } = await weekend();
    const device = createAsset(ctx(), {
      kind: "device",
      name: "Boiler",
      showOnEmergency: false,
    });
    entry({
      bookId: wohnung(),
      assetId: device.id,
      splitMode: "ownership",
      paidByUserId: anna.id,
    });
    expect(
      refusal(() =>
        moveCostsToBook(ctx(), { bookId, assetId: device.id, dryRun: true }),
      ),
    ).toEqual({ field: "bookId", code: "book_split", entryCount: 1 });
  });

  it("lets the same request choose another split, and moves an entry that is not split or split by hand", async () => {
    const { anna, ben, bookId } = await weekend();
    const owned = entry({
      bookId: wohnung(),
      splitMode: "ownership",
      paidByUserId: anna.id,
    });
    const moved = patch(owned.id, {
      bookId,
      splitMode: "equal",
      participantIds: [anna.id, ben.id],
    });
    expect(moved).toMatchObject({ bookId, splitMode: "equal" });
    expect(moved.shares.map((s) => s.shareBps)).toEqual([5000, 5000]);

    const none = entry({ bookId: wohnung(), splitMode: "none" });
    const custom = entry({
      bookId: wohnung(),
      splitMode: "custom",
      shares: [
        { userId: anna.id, shareBps: 7000 },
        { userId: ben.id, shareBps: 3000 },
      ],
      paidByUserId: anna.id,
    });
    expect(
      moveCostsToBook(ctx(), { bookId, ids: [none.id, custom.id] }),
    ).toMatchObject({ moved: 2 });
  });

  it("names the people first when an entry has both problems, so one refusal does not hide the other", async () => {
    const { anna, bookId } = await weekend();
    // Eva is a member of the household and not part of the weekend.
    await createTestUser({ displayName: "Eva" });
    const both = entry({
      bookId: wohnung(),
      splitMode: "ownership",
      paidByUserId: anna.id,
    });
    expect(refusal(() => patch(both.id, { bookId }))).toMatchObject({
      field: "bookId",
      code: "book_people",
    });
    expect(
      refusal(() => moveCostsToBook(ctx(), { bookId, ids: [both.id] })),
    ).toMatchObject({ field: "bookId", code: "book_people", entryCount: 1 });
  });

  it("still moves an entry split by ownership between ordinary books, and out of a group book", async () => {
    const { anna } = await weekend();
    const owned = entry({
      bookId: wohnung(),
      splitMode: "ownership",
      paidByUserId: anna.id,
    });
    expect(patch(owned.id, { bookId: bookNamed("Haushalt") })).toMatchObject({
      bookId: bookNamed("Haushalt"),
      splitMode: "ownership",
    });
    expect(
      moveCostsToBook(ctx(), { bookId: wohnung(), ids: [owned.id] }),
    ).toMatchObject({ moved: 1 });
  });
});
