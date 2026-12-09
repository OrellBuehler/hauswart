import { describe, expect, it } from "vitest";
import { createCostBookRequestSchema } from "#lib/api/schemas/cost-books.ts";
import { createCostRequestSchema } from "#lib/api/schemas/costs.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import {
  createCostBook,
  defaultCostBook,
  deleteCostBook,
  listCostBooks,
  setCostBookParticipants,
  updateCostBook,
} from "./books";
import { createCost } from "./costs";

type Fields = Record<string, unknown>;

describe("the default cost book is never a group book", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  const books = () => listCostBooks(ctx(), {}, { limit: 50 }).items;
  const bookNamed = (name: string) => books().find((b) => b.name === name)!;
  const defaultName = () => books().find((b) => b.isDefault)?.name;
  const make = (over: Fields = {}) =>
    createCostBook(
      ctx(),
      createCostBookRequestSchema.parse({ name: "Skiweekend", ...over }),
    );
  const patch = (id: string, over: Fields) =>
    updateCostBook(ctx(), id, over as never);
  const people = (id: string, participants: Fields[]) =>
    setCostBookParticipants(ctx(), id, { participants: participants as never });

  /** The refusal: its status, the field of a 400 and what a 409 says in `details`. */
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
      return {
        status: e.status,
        field: Object.keys(e.details?.body?.fieldErrors ?? {})[0],
        details: e.details,
      };
    }
    throw new Error("expected a refusal");
  };

  /** Two members, so a group book can have people of its own. */
  async function household() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const group = (over: Fields = {}) =>
      make({
        participants: [
          { userId: anna.id },
          { userId: ben.id },
          { name: "Carla" },
        ],
        ...over,
      });
    return { anna, ben, group };
  }

  it("refuses isDefault on a group book, on create and on change (400 on isDefault)", async () => {
    const { group } = await household();
    const before = defaultName();
    expect(refusal(() => group({ isDefault: true }))).toMatchObject({
      status: 400,
      field: "isDefault",
    });
    expect(books().map((b) => b.name)).not.toContain("Skiweekend");
    const trip = group();
    expect(refusal(() => patch(trip.id, { isDefault: true }))).toMatchObject({
      status: 400,
      field: "isDefault",
    });
    expect(defaultName()).toBe(before);
  });

  it("still lets an ordinary book be made the default", async () => {
    await household();
    const auto = bookNamed("Auto");
    expect(patch(auto.id, { isDefault: true }).isDefault).toBe(true);
    expect(defaultName()).toBe("Auto");
  });

  it("refuses to give the default book people of its own (409), until another book is the default", async () => {
    const { anna, ben } = await household();
    const current = books().find((b) => b.isDefault)!;
    const list = [{ userId: anna.id }, { userId: ben.id }, { name: "Carla" }];
    expect(refusal(() => people(current.id, list))).toMatchObject({
      status: 409,
      details: { isDefault: true },
    });
    expect(bookNamed(current.name).group).toBe(false);
    patch(bookNamed("Haushalt").id, { isDefault: true });
    expect(people(current.id, list).group).toBe(true);
    expect(defaultName()).toBe("Haushalt");
  });

  it("hands the flag to the first open book without people of its own when the default is archived", async () => {
    const { group } = await household();
    // Sorts before Haushalt and Auto.
    const trip = group({ sortOrder: 0 });
    const first = books().find((b) => b.isDefault)!;
    patch(first.id, { archived: true });
    expect(trip.isDefault).toBe(false);
    expect(defaultName()).not.toBe("Skiweekend");
    expect(books().find((b) => b.isDefault)!.group).toBe(false);
    expect(defaultCostBook(ctx()).id).toBe(
      books().find((b) => b.isDefault)!.id,
    );
  });

  it("keeps the last open book without people of its own, whatever group books are open: no archiving, no deleting (409)", async () => {
    const { group } = await household();
    group();
    for (const name of ["Wohnung", "Auto"]) {
      patch(bookNamed(name).id, { archived: true });
    }
    expect(defaultName()).toBe("Haushalt");
    const last = bookNamed("Haushalt");
    expect(refusal(() => patch(last.id, { archived: true }))).toMatchObject({
      status: 409,
      details: { lastOrdinaryBook: true },
    });
    expect(refusal(() => deleteCostBook(ctx(), last.id))).toMatchObject({
      status: 409,
      details: { lastOrdinaryBook: true },
    });
    expect(defaultName()).toBe("Haushalt");
    // Another open book without people of its own, and it can go.
    make({ name: "Reserve" });
    expect(patch(last.id, { archived: true }).archivedAt).not.toBeNull();
    expect(defaultName()).toBe("Reserve");
    // A group book may be archived and deleted as long as an ordinary one stays.
    const trip = bookNamed("Skiweekend");
    expect(patch(trip.id, { archived: true }).archivedAt).not.toBeNull();
    deleteCostBook(ctx(), trip.id);
  });

  it("keeps saying that the last book of all cannot go", async () => {
    await household();
    for (const name of ["Wohnung", "Auto"]) {
      patch(bookNamed(name).id, { archived: true });
    }
    expect(
      refusal(() => patch(bookNamed("Haushalt").id, { archived: true })),
    ).toMatchObject({
      status: 409,
    });
  });

  it("books an entry without a book into an ordinary book even when the data says otherwise (a flag on a group book)", async () => {
    const { group } = await household();
    const trip = group();
    // What no request can do any more: the flag on a group book.
    test.db.$client.exec("update cost_books set is_default = 0");
    test.db.$client
      .query("update cost_books set is_default = 1 where id = ?")
      .run(trip.id);
    const entry = createCost(
      ctx(),
      createCostRequestSchema.parse({
        title: "Einkauf",
        amountMinor: 1000,
        category: "groceries",
        date: "2026-03-10",
      }),
      null,
    );
    expect(entry.bookId).not.toBe(trip.id);
    expect(defaultCostBook(ctx()).id).toBe(entry.bookId);
    const flagged = books().filter((b) => b.isDefault);
    expect(flagged.map((b) => b.id)).toEqual([entry.bookId]);
    expect(flagged[0]!.group).toBe(false);
  });
});
