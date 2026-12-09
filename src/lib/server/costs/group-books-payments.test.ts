import { describe, expect, it } from "vitest";
import { createCostBookRequestSchema } from "#lib/api/schemas/cost-books.ts";
import { createSettlementRequestSchema } from "#lib/api/schemas/settlements.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { costBalances } from "./balances";
import { createCostBook, setCostBookParticipants } from "./books";
import {
  createSettlement,
  getSettlement,
  listSettlements,
} from "./settlements";

type Fields = Record<string, unknown>;

describe("the payments list next to the household's balance", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  const pay = (over: Fields) =>
    createSettlement(
      ctx(),
      createSettlementRequestSchema.parse({ date: "2026-04-01", ...over }),
      null,
    );
  const list = (filter: Fields, viewerId: string) =>
    listSettlements(ctx(), filter, { limit: 50 }, viewerId).items;
  const notes = (filter: Fields, viewerId: string) =>
    list(filter, viewerId)
      .map((s) => s.note)
      .sort();

  /** Two members, an ordinary book and a group book with two people outside, and a payment in each place. */
  async function household() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const ordinary = createCostBook(
      ctx(),
      createCostBookRequestSchema.parse({ name: "Haushalt 2" }),
    );
    const trip = createCostBook(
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
    const carla = trip.participants.find((p) => p.name === "Carla")!.id;
    const inOrdinary = pay({
      bookId: ordinary.id,
      fromUserId: ben.id,
      toUserId: anna.id,
      amountMinor: 1000,
      note: "ordinary",
    });
    const acrossBooks = pay({
      fromUserId: ben.id,
      toUserId: anna.id,
      amountMinor: 2000,
      note: "across",
    });
    const betweenMembers = pay({
      bookId: trip.id,
      fromUserId: ben.id,
      toUserId: anna.id,
      amountMinor: 3000,
      note: "trip members",
    });
    const withOutsider = pay({
      bookId: trip.id,
      fromParticipantId: carla,
      toUserId: anna.id,
      amountMinor: 4000,
      note: "trip outsider",
    });
    return {
      anna,
      ben,
      ordinary,
      trip,
      carla,
      inOrdinary,
      acrossBooks,
      betweenMembers,
      withOutsider,
    };
  }

  it("leaves the payments of a group book out of the household-wide list, whoever is in them", async () => {
    const { anna } = await household();
    expect(notes({}, anna.id)).toEqual(["across", "ordinary"]);
  });

  it("shows them for the book that names the group book, the ones with outside people only when asked", async () => {
    const { anna, trip } = await household();
    expect(notes({ bookId: trip.id }, anna.id)).toEqual(["trip members"]);
    expect(notes({ bookId: trip.id, includeOutside: true }, anna.id)).toEqual([
      "trip members",
      "trip outsider",
    ]);
    expect(notes({ bookId: trip.id, includeOutside: false }, anna.id)).toEqual([
      "trip members",
    ]);
  });

  it("shows everything with includeOutside=true and no book", async () => {
    const { anna } = await household();
    expect(notes({ includeOutside: true }, anna.id)).toEqual([
      "across",
      "ordinary",
      "trip members",
      "trip outsider",
    ]);
  });

  it("keeps a plain includeOutside=false list the household's", async () => {
    const { anna } = await household();
    expect(notes({ includeOutside: false }, anna.id)).toEqual([
      "across",
      "ordinary",
    ]);
  });

  it("answers the ordinary book and the payments across all books as before", async () => {
    const { anna, ordinary } = await household();
    expect(notes({ bookId: ordinary.id }, anna.id)).toEqual(["ordinary"]);
  });

  it("narrows by person the same way: a member's list is the household's, an outside person's is the group's", async () => {
    const { anna, ben, carla } = await household();
    expect(notes({ userId: "me" }, anna.id)).toEqual(["across", "ordinary"]);
    expect(notes({ userId: ben.id }, anna.id)).toEqual(["across", "ordinary"]);
    expect(notes({ userId: carla }, anna.id)).toEqual(["trip outsider"]);
    expect(notes({ userId: ben.id, includeOutside: true }, anna.id)).toEqual([
      "across",
      "ordinary",
      "trip members",
    ]);
  });

  it("filters by year and date the same way, and pages through what remains", async () => {
    const { anna, ben } = await household();
    pay({
      fromUserId: ben.id,
      toUserId: anna.id,
      amountMinor: 500,
      date: "2025-12-24",
      note: "old",
    });
    expect(notes({ year: 2025 }, anna.id)).toEqual(["old"]);
    expect(notes({ from: "2026-01-01" }, anna.id)).toEqual([
      "across",
      "ordinary",
    ]);
    const first = listSettlements(ctx(), {}, { limit: 1 }, anna.id);
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    const second = listSettlements(
      ctx(),
      {},
      { limit: 1, cursor: first.nextCursor! },
      anna.id,
    );
    const third = listSettlements(
      ctx(),
      {},
      { limit: 1, cursor: second.nextCursor! },
      anna.id,
    );
    expect(
      [...first.items, ...second.items, ...third.items].map((s) => s.note),
    ).toEqual(expect.arrayContaining(["across", "ordinary", "old"]));
    expect(third.nextCursor).toBeNull();
  });

  it("lists exactly the payments the household's balance counts", async () => {
    const { anna, ben } = await household();
    const listed = list({}, anna.id).reduce((sum, s) => sum + s.amountMinor, 0);
    expect(listed).toBe(3000);
    const people = costBalances(ctx()).people;
    const of = (id: string) => people.find((p) => p.userId === id)!;
    expect(of(anna.id).receivedMinor).toBe(listed);
    expect(of(ben.id).sentMinor).toBe(listed);
  });

  it("still reads one payment of a group book by its id", async () => {
    const { betweenMembers } = await household();
    expect(getSettlement(ctx(), betweenMembers.id).note).toBe("trip members");
  });

  it("follows a book that becomes a group book, and back", async () => {
    const { anna, ben, ordinary } = await household();
    expect(notes({}, anna.id)).toContain("ordinary");
    setCostBookParticipants(ctx(), ordinary.id, {
      participants: [{ userId: anna.id }, { userId: ben.id }, { name: "Emil" }],
    });
    expect(notes({}, anna.id)).toEqual(["across"]);
    expect(notes({ bookId: ordinary.id }, anna.id)).toEqual(["ordinary"]);
    setCostBookParticipants(ctx(), ordinary.id, { participants: [] });
    expect(notes({}, anna.id)).toEqual(["across", "ordinary"]);
  });

  it("lists a payment recorded after the book became a group book in the book alone", async () => {
    const { anna, ben, trip } = await household();
    pay({
      date: "2026-04-02",
      bookId: trip.id,
      fromUserId: anna.id,
      toUserId: ben.id,
      amountMinor: 700,
      note: "later",
    });
    expect(notes({}, anna.id)).toEqual(["across", "ordinary"]);
    expect(notes({ bookId: trip.id }, anna.id)).toContain("later");
  });
});
