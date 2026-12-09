import { describe, expect, it } from "vitest";
import { createCostBookRequestSchema } from "#lib/api/schemas/cost-books.ts";
import {
  createCostRequestSchema,
  updateCostRequestSchema,
} from "#lib/api/schemas/costs.ts";
import { createSettlementRequestSchema } from "#lib/api/schemas/settlements.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { costBalances, dashboardBalances } from "./balances";
import {
  createCostBook,
  getCostBook,
  listCostBooks,
  setCostBookParticipants,
  updateCostBook,
} from "./books";
import { createCost, getCost, updateCost } from "./costs";
import { costsCsv } from "./csv";
import { moveCostsToBook } from "./move";
import { createSettlement, listSettlements } from "./settlements";
import { costsSummary, costsYearToDate } from "./summary";

type Fields = Record<string, unknown>;

describe("group books: people outside the household", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  const haushalt = () =>
    listCostBooks(ctx(), {}, { limit: 50 }).items.find(
      (b) => b.name === "Haushalt",
    )!.id;
  const newBook = (over: Fields = {}) =>
    createCostBook(
      ctx(),
      createCostBookRequestSchema.parse({ name: "Skiweekend", ...over }),
    );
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
  const pay = (over: Fields) =>
    createSettlement(
      ctx(),
      createSettlementRequestSchema.parse({ date: "2026-04-01", ...over }),
      null,
    );
  const setPeople = (bookId: string, participants: Fields[]) =>
    setCostBookParticipants(ctx(), bookId, {
      participants: participants as never,
    });

  const fieldOf = (fn: () => unknown, status = 400): string => {
    try {
      fn();
    } catch (err) {
      const e = err as {
        status?: number;
        details?: { body?: { fieldErrors?: object } };
      };
      expect(e.status).toBe(status);
      return Object.keys(e.details?.body?.fieldErrors ?? {})[0] ?? "none";
    }
    throw new Error("expected a refusal");
  };
  const conflictOf = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      const e = err as { status?: number; details?: Record<string, unknown> };
      expect(e.status).toBe(409);
      return e.details ?? {};
    }
    throw new Error("expected a conflict");
  };

  /** Two members and two people outside the household in one group book. */
  async function weekend() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const book = newBook({
      participants: [
        { userId: anna.id },
        { userId: ben.id },
        { name: "Carla" },
        { name: "Dario" },
      ],
    });
    const id = (name: string) =>
      book.participants.find((p) => p.name === name)!.id;
    return {
      anna,
      ben,
      book,
      bookId: book.id,
      carla: id("Carla"),
      dario: id("Dario"),
    };
  }
  const parties = (bookId: string) =>
    Object.fromEntries(
      (costBalances(ctx(), { bookId }).parties ?? []).map((p) => [
        p.name,
        p.balanceMinor,
      ]),
    );

  describe("making a book a group book", () => {
    it("lists the people in the order they were given and splits equally by default", async () => {
      const { book, anna, ben } = await weekend();
      expect(book).toMatchObject({ group: true, defaultSplitMode: "equal" });
      expect(
        book.participants.map((p) => [p.name, p.outside, p.archived]),
      ).toEqual([
        ["Anna", false, false],
        ["Ben", false, false],
        ["Carla", true, false],
        ["Dario", true, false],
      ]);
      expect(book.participants[0]!.id).toBe(anna.id);
      expect(book.participants[1]!.id).toBe(ben.id);
      expect(book.participants[2]!.id).not.toBe(book.participants[3]!.id);
    });

    it("leaves an ordinary book an ordinary book, with every member in participants", async () => {
      const anna = await createTestUser({ displayName: "Anna" });
      const ben = await createTestUser({ displayName: "Ben" });
      const book = getCostBook(
        ctx(),
        listCostBooks(ctx(), {}, { limit: 50 }).items[0]!.id,
      );
      expect(book.group).toBe(false);
      expect(book.participants.map((p) => p.id).sort()).toEqual(
        [anna.id, ben.id].sort(),
      );
      expect(book.participants.every((p) => !p.outside)).toBe(true);
    });

    it("needs at least two people, 400 on participants", async () => {
      const anna = await createTestUser({ displayName: "Anna" });
      expect(
        fieldOf(() => newBook({ participants: [{ userId: anna.id }] })),
      ).toBe("participants");
      const ordinary = newBook({ name: "Ferien" });
      expect(fieldOf(() => setPeople(ordinary.id, [{ name: "Carla" }]))).toBe(
        "participants",
      );
    });

    it("refuses a duplicate name without regard to case, a member twice and an unknown member", async () => {
      const anna = await createTestUser({ displayName: "Anna" });
      expect(
        fieldOf(() =>
          newBook({ participants: [{ name: "Carla" }, { name: "carla" }] }),
        ),
      ).toBe("participants");
      expect(
        fieldOf(() =>
          newBook({ participants: [{ userId: anna.id }, { userId: anna.id }] }),
        ),
      ).toBe("participants");
      expect(
        fieldOf(() =>
          newBook({
            participants: [{ userId: anna.id }, { userId: "nobody" }],
          }),
        ),
      ).toBe("participants");
    });

    it("has no ownership split: a default split of ownership is a 400 on defaultSplitMode", async () => {
      const anna = await createTestUser({ displayName: "Anna" });
      expect(
        fieldOf(() =>
          newBook({
            defaultSplitMode: "ownership",
            participants: [{ userId: anna.id }, { name: "Carla" }],
          }),
        ),
      ).toBe("defaultSplitMode");
      const { bookId } = await weekend();
      expect(
        fieldOf(() =>
          updateCostBook(ctx(), bookId, { defaultSplitMode: "ownership" }),
        ),
      ).toBe("defaultSplitMode");
    });

    it("turns a default split of ownership into equal when an ordinary book becomes a group book", async () => {
      const anna = await createTestUser({ displayName: "Anna" });
      const ordinary = newBook({ name: "Ferien" });
      expect(ordinary.defaultSplitMode).toBe("ownership");
      const group = setPeople(ordinary.id, [
        { userId: anna.id },
        { name: "Carla" },
      ]);
      expect(group).toMatchObject({ group: true, defaultSplitMode: "equal" });
    });
  });

  describe("entries with people outside the household", () => {
    it("books an entry paid by any of the four and says who owes whom", async () => {
      const { anna, ben, bookId, carla, dario } = await weekend();
      // Anna pays 100.00 for everybody: 25.00 each.
      entry({ bookId, paidByUserId: anna.id });
      // Carla pays 60.00 for everybody: 15.00 each.
      entry({ bookId, amountMinor: 6000, paidByParticipantId: carla });
      // Dario pays 40.00 for Anna and Carla only: 20.00 each.
      entry({
        bookId,
        amountMinor: 4000,
        paidByParticipantId: dario,
        participantIds: [anna.id],
        outsideParticipantIds: [carla],
      });
      // Ben and Dario together pay 80.00 for everybody: 20.00 each.
      const split = entry({
        bookId,
        amountMinor: 8000,
        payers: [
          { userId: ben.id, amountMinor: 5000 },
          { participantId: dario, amountMinor: 3000 },
        ],
      });
      expect(split.paidByUserId).toBe(ben.id);
      expect(split.payers).toHaveLength(2);
      expect(split.payers.find((p) => p.userName === "Dario")?.outside).toBe(
        true,
      );

      expect(parties(bookId)).toEqual({
        Anna: 2000,
        Ben: -1000,
        Carla: -2000,
        Dario: 1000,
      });
      const balances = costBalances(ctx(), { bookId });
      expect(balances.group).toBe(true);
      const transfers = (balances.suggestedTransfers ?? []).map(
        (t) => `${t.fromName}>${t.toName}:${t.amountMinor}`,
      );
      expect(transfers.sort()).toEqual(["Ben>Dario:1000", "Carla>Anna:2000"]);
      // The old fields keep their meaning: members only, no suggestions between people who cannot all be paid.
      expect(balances.people.map((p) => p.userName).sort()).toEqual([
        "Anna",
        "Ben",
      ]);
      expect(balances.suggestedPayments).toEqual([]);
    });

    it("leaves the household's balances, dashboard and totals of the household's books as they were", async () => {
      const { anna, ben, bookId, carla } = await weekend();
      entry({
        title: "Haushaltskasse",
        bookId: haushalt(),
        paidByUserId: anna.id,
        splitMode: "equal",
      });
      const before = costBalances(ctx(), {});
      entry({ bookId, paidByUserId: anna.id });
      entry({ bookId, amountMinor: 6000, paidByParticipantId: carla });
      const after = costBalances(ctx(), {});
      expect(after.people).toEqual(before.people);
      expect(
        after.people.map((p) => p.balanceMinor).sort((a, b) => a - b),
      ).toEqual([-5000, 5000]);
      expect(after.suggestedPayments).toEqual(before.suggestedPayments);
      expect(after.group).toBe(false);
      expect(after.parties?.every((p) => !p.outside)).toBe(true);
      const mine = dashboardBalances(ctx(), anna.id);
      expect(mine.myBalanceMinor).toBe(5000);
      expect(dashboardBalances(ctx(), ben.id).myBalanceMinor).toBe(-5000);
    });

    it("counts only the household members' parts in the totals", async () => {
      const { anna, bookId, carla } = await weekend();
      entry({ bookId, paidByUserId: anna.id });
      entry({ bookId, amountMinor: 6000, paidByParticipantId: carla });
      entry({
        bookId,
        amountMinor: 4000,
        paidByUserId: anna.id,
        participantIds: [anna.id],
        outsideParticipantIds: [carla],
      });
      // 100.00 -> 50.00 for the two members, 60.00 -> 30.00, 40.00 -> 20.00.
      expect(costsSummary(ctx(), 2026, {}).expenseTotalMinor).toBe(10000);
      expect(costsSummary(ctx(), 2026, { bookId }).expenseTotalMinor).toBe(
        10000,
      );
      expect(costsYearToDate(ctx()).totalMinor).toBe(10000);
      const byBook = costsYearToDate(ctx()).byBook;
      expect(byBook.map((b) => [b.bookId, b.totalMinor])).toEqual([
        [bookId, 10000],
      ]);
    });

    it("books an entry with the shares of a custom split between members and outside people", async () => {
      const { anna, bookId, carla, dario } = await weekend();
      const c = entry({
        bookId,
        amountMinor: 10000,
        paidByUserId: anna.id,
        splitMode: "custom",
        shareAmounts: [
          { userId: anna.id, amountMinor: 2500 },
          { participantId: carla, amountMinor: 3500 },
          { participantId: dario, amountMinor: 4000 },
        ],
      });
      expect(c.customSplitBy).toBe("amount");
      expect(
        Object.fromEntries(c.shares.map((s) => [s.userName, s.amountMinor])),
      ).toEqual({ Anna: 2500, Carla: 3500, Dario: 4000 });
      expect(
        c.shares
          .filter((s) => s.outside)
          .map((s) => s.userName)
          .sort(),
      ).toEqual(["Carla", "Dario"]);
      expect(parties(bookId)).toMatchObject({
        Anna: 7500,
        Carla: -3500,
        Dario: -4000,
      });
      const percent = entry({
        bookId,
        amountMinor: 10000,
        paidByParticipantId: carla,
        splitMode: "custom",
        shares: [
          { userId: anna.id, shareBps: 5000 },
          { participantId: dario, shareBps: 5000 },
        ],
      });
      expect(percent.customSplitBy).toBe("percent");
    });

    it("splits equally among the people who are not archived when nobody is named", async () => {
      const { bookId, book, carla, dario } = await weekend();
      const c = entry({ bookId, paidByParticipantId: carla });
      expect(c.shares).toHaveLength(4);
      expect(c.shares.map((s) => s.shareBps)).toEqual([2500, 2500, 2500, 2500]);
      setPeople(
        bookId,
        book.participants.map((p) => ({
          ...(p.outside ? { participantId: p.id } : { userId: p.id }),
          archived: p.id === dario,
        })),
      );
      const later = entry({ bookId, paidByParticipantId: carla });
      expect(later.shares.map((s) => s.userName).sort()).toEqual([
        "Anna",
        "Ben",
        "Carla",
      ]);
      expect(
        later.shares.every((s) => s.shareBps === 3334 || s.shareBps === 3333),
      ).toBe(true);
      expect(fieldOf(() => entry({ bookId, paidByParticipantId: dario }))).toBe(
        "paidByParticipantId",
      );
    });

    it("names only people of the book, 400 on the field", async () => {
      const { bookId, carla } = await weekend();
      const stranger = await createTestUser({ displayName: "Eva" });
      const other = newBook({
        name: "Anderes Wochenende",
        participants: [{ userId: stranger.id }, { name: "Frieda" }],
      });
      const frieda = other.participants.find((p) => p.name === "Frieda")!.id;
      expect(fieldOf(() => entry({ bookId, paidByUserId: stranger.id }))).toBe(
        "paidByUserId",
      );
      expect(
        fieldOf(() => entry({ bookId, paidByParticipantId: frieda })),
      ).toBe("paidByParticipantId");
      expect(
        fieldOf(() =>
          entry({ bookId, paidByUserId: null, participantIds: [stranger.id] }),
        ),
      ).toBe("participantIds");
      expect(
        fieldOf(() => entry({ bookId, outsideParticipantIds: [frieda] })),
      ).toBe("outsideParticipantIds");
      expect(
        fieldOf(() =>
          entry({
            bookId,
            splitMode: "custom",
            shareAmounts: [
              { participantId: frieda, amountMinor: 5000 },
              { participantId: carla, amountMinor: 5000 },
            ],
          }),
        ),
      ).toBe("shareAmounts");
      expect(
        fieldOf(() =>
          entry({
            bookId,
            payers: [{ participantId: frieda, amountMinor: 10000 }],
          }),
        ),
      ).toBe("payers");
    });

    it("names no outside person in an ordinary book", async () => {
      const anna = await createTestUser({ displayName: "Anna" });
      expect(
        fieldOf(() =>
          entry({ bookId: haushalt(), paidByParticipantId: "someone" }),
        ),
      ).toBe("paidByParticipantId");
      expect(
        fieldOf(() =>
          entry({
            bookId: haushalt(),
            paidByUserId: anna.id,
            outsideParticipantIds: ["someone"],
          }),
        ),
      ).toBe("outsideParticipantIds");
    });

    it("has no ownership split: 400 on splitMode", async () => {
      const { anna, bookId } = await weekend();
      expect(
        fieldOf(() =>
          entry({ bookId, splitMode: "ownership", paidByUserId: anna.id }),
        ),
      ).toBe("splitMode");
      const c = entry({ bookId, paidByUserId: anna.id });
      expect(fieldOf(() => patch(c.id, { splitMode: "ownership" }))).toBe(
        "splitMode",
      );
    });
  });

  describe("taking a person out of the book", () => {
    it("refuses with 409 and counts while the person is in entries or payments, archives instead", async () => {
      const { anna, ben, book, bookId, carla, dario } = await weekend();
      entry({ bookId, paidByParticipantId: carla });
      entry({
        bookId,
        amountMinor: 4000,
        paidByUserId: anna.id,
        participantIds: [anna.id],
        outsideParticipantIds: [dario],
      });
      pay({
        bookId,
        fromParticipantId: dario,
        toUserId: anna.id,
        amountMinor: 1000,
      });
      const without = (...skip: string[]) =>
        book.participants
          .filter((p) => !skip.includes(p.id))
          .map((p) => (p.outside ? { participantId: p.id } : { userId: p.id }));
      const details = conflictOf(() => setPeople(bookId, without(dario)));
      expect(details.people).toEqual([
        {
          userId: null,
          participantId: dario,
          name: "Dario",
          entryCount: 2,
          settlementCount: 1,
        },
      ]);
      const memberless = conflictOf(() =>
        setPeople(bookId, without(ben.id, dario)),
      );
      expect(
        (memberless.people as { name: string }[]).map((p) => p.name).sort(),
      ).toEqual(["Ben", "Dario"]);
      // Archived, the person stays in what they are part of and takes nothing new.
      const archived = setPeople(
        bookId,
        book.participants.map((p) => ({
          ...(p.outside ? { participantId: p.id } : { userId: p.id }),
          archived: p.id === dario,
        })),
      );
      expect(archived.participants.find((p) => p.id === dario)?.archived).toBe(
        true,
      );
      expect(parties(bookId)).toHaveProperty("Dario");
    });

    it("removes a person without history and renames one", async () => {
      const { book, bookId, carla } = await weekend();
      const smaller = setPeople(bookId, [
        { userId: book.participants[0]!.id },
        { userId: book.participants[1]!.id },
        { participantId: carla, name: "Carlotta" },
      ]);
      expect(smaller.participants.map((p) => p.name)).toEqual([
        "Anna",
        "Ben",
        "Carlotta",
      ]);
      expect(smaller.participants[2]!.id).toBe(carla);
    });

    it("lets a name move from one person to another in one request", async () => {
      const { book, bookId, carla, dario } = await weekend();
      const swapped = setPeople(bookId, [
        { userId: book.participants[0]!.id },
        { userId: book.participants[1]!.id },
        { participantId: carla, name: "Dario" },
        { participantId: dario, name: "Carla" },
      ]);
      expect(swapped.participants.map((p) => [p.id, p.name]).slice(2)).toEqual([
        [carla, "Dario"],
        [dario, "Carla"],
      ]);
    });

    it("refuses a participantId that is not in the book", async () => {
      const { book, bookId } = await weekend();
      expect(
        fieldOf(() =>
          setPeople(bookId, [
            { userId: book.participants[0]!.id },
            { participantId: "not-in-this-book" },
          ]),
        ),
      ).toBe("participants");
    });
  });

  describe("going back to an ordinary book", () => {
    it("is allowed while no person outside the household is in entries or payments", async () => {
      const { anna, bookId } = await weekend();
      entry({
        bookId,
        paidByUserId: anna.id,
        participantIds: [anna.id],
      });
      const ordinary = setPeople(bookId, []);
      expect(ordinary.group).toBe(false);
      expect(ordinary.participants.every((p) => !p.outside)).toBe(true);
      expect(ordinary.participants).toHaveLength(2);
    });

    it("is a 409 with counts while an outside person is part of an entry or a payment", async () => {
      const { anna, bookId, carla, dario } = await weekend();
      entry({ bookId, paidByParticipantId: carla });
      const details = conflictOf(() => setPeople(bookId, []));
      // An equal split names everybody: both people outside the household are part of the entry.
      expect(
        (details.people as { participantId: string; entryCount: number }[])
          .map((p) => [p.participantId, p.entryCount])
          .sort(),
      ).toEqual(
        [
          [carla, 1],
          [dario, 1],
        ].sort(),
      );
      expect(anna.id).toBeTruthy();
    });
  });

  describe("making a book that has entries a group book", () => {
    it("takes the members of its entries along, else 409", async () => {
      const anna = await createTestUser({ displayName: "Anna" });
      const ben = await createTestUser({ displayName: "Ben" });
      const c = entry({ bookId: haushalt(), paidByUserId: anna.id });
      const details = conflictOf(() =>
        setPeople(haushalt(), [{ userId: anna.id }, { name: "Carla" }]),
      );
      expect(
        (details.people as { userId: string }[]).map((p) => p.userId),
      ).toEqual([ben.id]);
      const group = setPeople(haushalt(), [
        { userId: anna.id },
        { userId: ben.id },
        { name: "Carla" },
      ]);
      expect(group.group).toBe(true);
      // It left the household's balances for the group's.
      expect(costBalances(ctx(), {}).people.map((p) => p.balanceMinor)).toEqual(
        [0, 0],
      );
      expect(parties(haushalt())).toMatchObject({ Anna: 5000, Ben: -5000 });
      expect(getCost(ctx(), c.id).shares).toHaveLength(2);
    });
  });

  describe("moving entries between books", () => {
    it("refuses to move an entry into a group book whose people do not include everybody on it (400 on bookId)", async () => {
      const { anna, bookId } = await weekend();
      const stranger = await createTestUser({ displayName: "Eva" });
      const ordinary = entry({ bookId: haushalt(), paidByUserId: anna.id });
      // The household's entry names Eva as a bearer, who is not in the weekend.
      expect(ordinary.shares.map((s) => s.userId)).toContain(stranger.id);
      expect(fieldOf(() => patch(ordinary.id, { bookId }))).toBe("bookId");
      expect(
        fieldOf(() => moveCostsToBook(ctx(), { bookId, ids: [ordinary.id] })),
      ).toBe("bookId");
      expect(getCost(ctx(), ordinary.id).bookId).toBe(haushalt());
    });

    it("says in the details of the 400 that it is the people (`code`), and how many entries, so a client can word it", async () => {
      const { anna, bookId } = await weekend();
      const stranger = await createTestUser({ displayName: "Eva" });
      const a = entry({ bookId: haushalt(), paidByUserId: anna.id });
      const b = entry({ bookId: haushalt(), paidByUserId: anna.id });
      expect(a.shares.map((s) => s.userId)).toContain(stranger.id);
      const detailsOf = (fn: () => unknown) => {
        try {
          fn();
        } catch (err) {
          return (err as { details?: Record<string, unknown> }).details ?? {};
        }
        throw new Error("expected a refusal");
      };
      expect(detailsOf(() => patch(a.id, { bookId }))).toMatchObject({
        code: "book_people",
        entryCount: 1,
      });
      expect(
        detailsOf(() => moveCostsToBook(ctx(), { bookId, ids: [a.id, b.id] })),
      ).toMatchObject({ code: "book_people", entryCount: 2 });
      // A book that does not exist is not that: no code.
      expect(
        detailsOf(() =>
          moveCostsToBook(ctx(), { bookId: "does-not-exist", ids: [a.id] }),
        ),
      ).not.toHaveProperty("code");
    });

    it("moves an entry whose people all belong to the group book, both ways, and keeps its frozen shares", async () => {
      const { anna, ben, bookId } = await weekend();
      const c = entry({
        bookId: haushalt(),
        paidByUserId: anna.id,
        splitMode: "equal",
      });
      const moved = patch(c.id, { bookId });
      expect(moved.bookId).toBe(bookId);
      expect(moved.shares.map((s) => s.userId).sort()).toEqual(
        [anna.id, ben.id].sort(),
      );
      expect(parties(bookId)).toMatchObject({ Anna: 5000, Ben: -5000 });
      expect(costBalances(ctx(), {}).people.map((p) => p.balanceMinor)).toEqual(
        [0, 0],
      );
      const back = moveCostsToBook(ctx(), { bookId: haushalt(), ids: [c.id] });
      expect(back.moved).toBe(1);
    });

    it("refuses to move an entry with an outside person out of its group book", async () => {
      const { anna, bookId, carla } = await weekend();
      const c = entry({
        bookId,
        paidByUserId: anna.id,
        outsideParticipantIds: [carla],
        participantIds: [anna.id],
      });
      expect(fieldOf(() => patch(c.id, { bookId: haushalt() }))).toBe("bookId");
      expect(
        fieldOf(() =>
          moveCostsToBook(ctx(), { bookId: haushalt(), ids: [c.id] }),
        ),
      ).toBe("bookId");
      // A dry run says the same and moves nothing.
      expect(
        fieldOf(() =>
          moveCostsToBook(ctx(), {
            bookId: haushalt(),
            ids: [c.id],
            dryRun: true,
          }),
        ),
      ).toBe("bookId");
    });

    it("keeps an outside person to the book they were added to", async () => {
      const { anna, bookId, carla } = await weekend();
      const otherBook = newBook({
        name: "Zweites Wochenende",
        participants: [{ userId: anna.id }, { name: "Frieda" }],
      });
      const c = entry({
        bookId,
        paidByUserId: anna.id,
        outsideParticipantIds: [carla],
        participantIds: [anna.id],
      });
      expect(fieldOf(() => patch(c.id, { bookId: otherBook.id }))).toBe(
        "bookId",
      );
    });
  });

  describe("payments with people outside the household", () => {
    it("needs the group book in bookId", async () => {
      const { anna, bookId, carla } = await weekend();
      expect(
        fieldOf(() =>
          pay({
            fromParticipantId: carla,
            toUserId: anna.id,
            amountMinor: 1000,
          }),
        ),
      ).toBe("bookId");
      expect(
        fieldOf(() =>
          pay({
            bookId: haushalt(),
            fromParticipantId: carla,
            toUserId: anna.id,
            amountMinor: 1000,
          }),
        ),
      ).toBe("fromParticipantId");
      expect(bookId).toBeTruthy();
    });

    it("names people of the book only", async () => {
      const { anna, bookId, carla } = await weekend();
      const stranger = await createTestUser({ displayName: "Eva" });
      expect(
        fieldOf(() =>
          pay({
            bookId,
            fromParticipantId: carla,
            toUserId: stranger.id,
            amountMinor: 1000,
          }),
        ),
      ).toBe("toUserId");
      expect(
        fieldOf(() =>
          pay({
            bookId,
            fromParticipantId: "someone",
            toUserId: anna.id,
            amountMinor: 1000,
          }),
        ),
      ).toBe("fromParticipantId");
    });

    it("squares the balances of the group, and stays out of the household's list unless asked", async () => {
      const { anna, bookId, carla, dario } = await weekend();
      entry({ bookId, paidByUserId: anna.id });
      const p = pay({
        bookId,
        fromParticipantId: carla,
        toUserId: anna.id,
        amountMinor: 2500,
      });
      expect(p).toMatchObject({
        fromParticipantId: carla,
        fromOutside: true,
        fromName: "Carla",
        toUserId: anna.id,
        toOutside: false,
      });
      expect(p.fromUserId).toBeNull();
      expect(parties(bookId)).toMatchObject({
        Anna: 5000,
        Carla: 0,
        Dario: -2500,
      });
      const visible = listSettlements(ctx(), {}, { limit: 20 }, anna.id).items;
      expect(visible).toEqual([]);
      const all = listSettlements(
        ctx(),
        { includeOutside: true },
        { limit: 20 },
        anna.id,
      ).items;
      expect(all.map((s) => s.id)).toEqual([p.id]);
      const byPerson = listSettlements(
        ctx(),
        { includeOutside: true, userId: carla },
        { limit: 20 },
        anna.id,
      ).items;
      expect(byPerson).toHaveLength(1);
      expect(dario).toBeTruthy();
    });

    it("lets a person between two members of the group pay in a group book", async () => {
      const { anna, ben, bookId } = await weekend();
      entry({ bookId, paidByUserId: anna.id });
      pay({ bookId, fromUserId: ben.id, toUserId: anna.id, amountMinor: 2500 });
      expect(parties(bookId)).toMatchObject({ Anna: 5000, Ben: 0 });
    });
  });

  describe("the CSV and refunds", () => {
    it("exports the group book's entries with the payers of the entry", async () => {
      const { ben, bookId, dario } = await weekend();
      entry({
        title: "Skipass",
        bookId,
        amountMinor: 8000,
        payers: [
          { userId: ben.id, amountMinor: 5000 },
          { participantId: dario, amountMinor: 3000 },
        ],
      });
      const lines = costsCsv(ctx(), 2026).trim().split("\r\n");
      const header = lines[0]!.replace("﻿", "").split(";");
      const cells = lines.find((l) => l.includes(";Skipass;"))!.split(";");
      expect(cells[header.indexOf("payers")]).toContain("Dario 30.00");
      expect(cells[header.indexOf("payers")]).toContain("Ben 50.00");
    });

    it("reverses a refund like the expense it cancels", async () => {
      const { anna, bookId, carla } = await weekend();
      entry({ bookId, paidByUserId: anna.id });
      entry({ bookId, amountMinor: -10000, paidByUserId: anna.id });
      expect(parties(bookId)).toMatchObject({ Anna: 0, Carla: 0 });
      expect(carla).toBeTruthy();
    });
  });
});
