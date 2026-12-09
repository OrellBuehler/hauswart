import { describe, expect, it } from "vitest";
import { createApiClient } from "#lib/api/client.ts";
import { endpoints } from "#lib/api/registry.ts";
import { costBalancesSchema, costEntrySchema } from "#lib/api/schemas/costs.ts";
import { costBookSchema } from "#lib/api/schemas/cost-books.ts";
import { settlementSchema } from "#lib/api/schemas/settlements.ts";
import {
  createCaller,
  createInProcessFetch,
  errorCode,
} from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";

type Json = Record<string, unknown>;
type Failure = {
  error: {
    code: string;
    details?: Record<string, unknown> & {
      body?: { fieldErrors?: Record<string, string[]> };
    };
  };
};
const fieldsOf = (body: unknown) =>
  Object.keys((body as Failure).error.details?.body?.fieldErrors ?? {});

describe("costs API: several payers, other currencies and people outside the household", () => {
  useTestDB();

  async function setup() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const call = createCaller({ session: loginTestUser(anna).token });
    const bookId = async (name: string) =>
      (
        (await call("GET", "/api/v1/cost-books")).body as {
          items: { id: string; name: string }[];
        }
      ).items.find((b) => b.name === name)!.id;
    const book = async (json: Json) =>
      call("POST", "/api/v1/costs", {
        json: {
          title: "Eintrag",
          amountMinor: 10000,
          category: "groceries",
          date: "2026-03-10",
          ...json,
        },
      });
    const balances = async (query = "") => {
      const r = await call("GET", `/api/v1/costs/balances${query}`);
      expect(r.res.status).toBe(200);
      return costBalancesSchema.parse(r.body);
    };
    return { anna, ben, call, bookId, book, balances };
  }
  const byName = (b: {
    people: { userName: string | null; balanceMinor: number }[];
  }) => Object.fromEntries(b.people.map((p) => [p.userName, p.balanceMinor]));

  describe("an entry paid by two people", () => {
    it("credits both when it was paid 60/40 and says who paid what", async () => {
      const { anna, ben, book, bookId, balances } = await setup();
      const r = await book({
        bookId: await bookId("Haushalt"),
        splitMode: "equal",
        payers: [
          { userId: anna.id, amountMinor: 6000 },
          { userId: ben.id, amountMinor: 4000 },
        ],
      });
      expect(r.res.status).toBe(201);
      const cost = costEntrySchema.parse(r.body);
      expect(cost.paidByUserId).toBe(anna.id);
      expect(
        Object.fromEntries(
          (cost.payers ?? []).map((p) => [p.name, p.amountMinor]),
        ),
      ).toEqual({ Anna: 6000, Ben: 4000 });
      const b = await balances();
      expect(byName(b)).toEqual({ Anna: 1000, Ben: -1000 });
      expect(b.suggestedPayments).toMatchObject([
        { fromName: "Ben", toName: "Anna", amountMinor: 1000 },
      ]);
    });

    it("keeps one payer as before: no payers in the request, the one named in the answer", async () => {
      const { anna, book, bookId } = await setup();
      const cost = costEntrySchema.parse(
        (
          await book({
            bookId: await bookId("Haushalt"),
            paidByUserId: anna.id,
          })
        ).body,
      );
      expect(cost.payers).toMatchObject([
        { userId: anna.id, outside: false, amountMinor: 10000 },
      ]);
    });

    it("refuses payers that do not add up (400 on payers) and payers with paidByUserId", async () => {
      const { anna, ben, book } = await setup();
      const sum = await book({
        payers: [
          { userId: anna.id, amountMinor: 6000 },
          { userId: ben.id, amountMinor: 3000 },
        ],
      });
      expect(sum.res.status).toBe(400);
      expect(fieldsOf(sum.body)).toEqual(["payers"]);
      const both = await book({
        paidByUserId: anna.id,
        payers: [{ userId: anna.id, amountMinor: 10000 }],
      });
      expect(both.res.status).toBe(400);
    });

    it("patches the payers: a 60/40 entry keeps them when the client echoes paidByUserId back, scales with the amount", async () => {
      const { anna, ben, call, book, bookId } = await setup();
      const created = costEntrySchema.parse(
        (
          await book({
            bookId: await bookId("Haushalt"),
            splitMode: "equal",
            payers: [
              { userId: anna.id, amountMinor: 6000 },
              { userId: ben.id, amountMinor: 4000 },
            ],
          })
        ).body,
      );
      const echoed = await call("PATCH", `/api/v1/costs/${created.id}`, {
        json: { title: "Neu", paidByUserId: created.paidByUserId },
      });
      expect(echoed.res.status).toBe(200);
      expect(costEntrySchema.parse(echoed.body).payers).toHaveLength(2);
      const bigger = costEntrySchema.parse(
        (
          await call("PATCH", `/api/v1/costs/${created.id}`, {
            json: { amountMinor: 20000 },
          })
        ).body,
      );
      expect(
        Object.fromEntries(
          (bigger.payers ?? []).map((p) => [p.name, p.amountMinor]),
        ),
      ).toEqual({ Anna: 12000, Ben: 8000 });
    });
  });

  describe("an entry in another currency", () => {
    it("moves the balances by the converted amount of a EUR entry in a CHF household", async () => {
      const { anna, ben, call, book, bookId, balances } = await setup();
      const before = await balances();
      expect(byName(before)).toEqual({ Anna: 0, Ben: 0 });
      const r = await book({
        bookId: await bookId("Haushalt"),
        currency: "EUR",
        amountMinor: 20000,
        exchangeRate: "0.9432",
        splitMode: "equal",
        paidByUserId: anna.id,
      });
      expect(r.res.status).toBe(201);
      const cost = costEntrySchema.parse(r.body);
      expect(cost).toMatchObject({
        currency: "EUR",
        amountMinor: 20000,
        exchangeRate: "0.9432",
        convertedAmountMinor: 18864,
        convertedCurrency: "CHF",
      });
      const b = await balances();
      expect(b.otherCurrencyCount).toBe(0);
      expect(byName(b)).toEqual({ Anna: 9432, Ben: -9432 });

      // The same in the summary: the converted amount is the year's expense.
      const summary = (await call("GET", "/api/v1/costs/summary?year=2026"))
        .body as {
        expenseTotalMinor: number;
        otherCurrencyCount: number;
      };
      expect(summary).toMatchObject({
        expenseTotalMinor: 18864,
        otherCurrencyCount: 0,
      });

      // A payment in EUR with its own conversion settles part of it.
      const pay = await call("POST", "/api/v1/settlements", {
        json: {
          fromUserId: ben.id,
          toUserId: anna.id,
          amountMinor: 5000,
          currency: "EUR",
          convertedAmountMinor: 4700,
          date: "2026-04-01",
        },
      });
      expect(pay.res.status).toBe(201);
      expect(settlementSchema.parse(pay.body)).toMatchObject({
        exchangeRate: "0.94",
        convertedAmountMinor: 4700,
        convertedCurrency: "CHF",
      });
      expect(byName(await balances())).toEqual({
        Anna: 9432 - 4700,
        Ben: -(9432 - 4700),
      });
    });

    it("leaves an entry without a rate out and counts it", async () => {
      const { anna, book, bookId, balances } = await setup();
      await book({
        bookId: await bookId("Haushalt"),
        currency: "EUR",
        splitMode: "equal",
        paidByUserId: anna.id,
      });
      const b = await balances();
      expect(b.otherCurrencyCount).toBe(1);
      expect(byName(b)).toEqual({ Anna: 0, Ben: 0 });
    });

    it("refuses both a rate and a converted amount, and a conversion in the household currency", async () => {
      const { book } = await setup();
      const both = await book({
        currency: "EUR",
        exchangeRate: "0.9",
        convertedAmountMinor: 9000,
      });
      expect(both.res.status).toBe(400);
      expect(fieldsOf(both.body)).toEqual(["convertedAmountMinor"]);
      const home = await book({ exchangeRate: "1.1" });
      expect(home.res.status).toBe(400);
      expect(fieldsOf(home.body)).toEqual(["exchangeRate"]);
      const malformed = await book({ currency: "EUR", exchangeRate: "1,5" });
      expect(malformed.res.status).toBe(400);
      expect(fieldsOf(malformed.body)).toContain("exchangeRate");
    });

    it("offers the latest rate per currency to prefill a form, to every credential that may read", async () => {
      const { anna, ben, call, book } = await setup();
      await book({ currency: "EUR", exchangeRate: "0.94", date: "2026-03-01" });
      await book({ currency: "EUR", exchangeRate: "0.95", date: "2026-03-20" });
      await book({ currency: "USD", exchangeRate: "0.88", date: "2026-02-01" });
      const expected = {
        baseCurrency: "CHF",
        items: [
          { currency: "EUR", rate: "0.95", date: "2026-03-20" },
          { currency: "USD", rate: "0.88", date: "2026-02-01" },
        ],
      };
      expect((await call("GET", "/api/v1/costs/exchange-rates")).body).toEqual(
        expected,
      );
      const reader = createCaller({
        bearer: createTestToken(ben, { scopes: ["read"] }).token,
      });
      expect(
        (await reader("GET", "/api/v1/costs/exchange-rates")).body,
      ).toEqual(expected);
      const writeOnly = createCaller({
        bearer: createTestToken(anna, { scopes: ["costs:write"] }).token,
      });
      expect(
        (await writeOnly("GET", "/api/v1/costs/exchange-rates")).res.status,
      ).toBe(403);
      const typed = createApiClient(
        createInProcessFetch({
          bearer: createTestToken(anna, { scopes: ["read"] }).token,
        }),
      );
      expect(await typed.call(endpoints.costsExchangeRates)).toEqual(expected);
    });

    it("writes the rate and the converted amount into the CSV, after every column an older client knew", async () => {
      const { anna, book } = await setup();
      await book({
        title: "Hotel",
        currency: "EUR",
        amountMinor: 10000,
        exchangeRate: "0.9432",
      });
      const fetch = createInProcessFetch({
        bearer: createTestToken(anna, { scopes: ["read"] }).token,
      });
      const res = await fetch("/api/v1/costs/export.csv?year=2026");
      expect(res.status).toBe(200);
      const text = new TextDecoder().decode(await res.arrayBuffer());
      const [header, row] = text.replace("﻿", "").trim().split("\r\n");
      const columns = header!.split(";");
      expect(columns.slice(-3)).toEqual([
        "exchange_rate",
        "amount_household",
        "payers",
      ]);
      expect(columns.indexOf("tags")).toBe(columns.length - 4);
      const cells = row!.split(";");
      expect(cells[columns.indexOf("exchange_rate")]).toBe("0.9432");
      expect(cells[columns.indexOf("amount_household")]).toBe("94.32");
    });
  });

  describe("a book with people outside the household", () => {
    async function weekend() {
      const s = await setup();
      const made = await s.call("POST", "/api/v1/cost-books", {
        json: {
          name: "Skiweekend",
          participants: [
            { userId: s.anna.id },
            { userId: s.ben.id },
            { name: "Carla" },
            { name: "Dario" },
          ],
        },
      });
      expect(made.res.status).toBe(201);
      const group = costBookSchema.parse(made.body);
      const person = (name: string) =>
        group.participants!.find((p) => p.name === name)!.id;
      const cost = async (json: Json) => {
        const r = await s.book({ bookId: group.id, ...json });
        expect(r.res.status, JSON.stringify(r.body)).toBe(201);
        return costEntrySchema.parse(r.body);
      };
      return {
        ...s,
        group,
        carla: person("Carla"),
        dario: person("Dario"),
        cost,
      };
    }

    it("shows the book with its people, in the order they were given", async () => {
      const { call, group } = await weekend();
      expect(group).toMatchObject({ group: true, defaultSplitMode: "equal" });
      expect(
        group.participants!.map((p) => [p.name, p.outside, p.archived]),
      ).toEqual([
        ["Anna", false, false],
        ["Ben", false, false],
        ["Carla", true, false],
        ["Dario", true, false],
      ]);
      const fetched = costBookSchema.parse(
        (await call("GET", `/api/v1/cost-books/${group.id}`)).body,
      );
      expect(fetched.participants).toEqual(group.participants);
      const haushalt = (
        (await call("GET", "/api/v1/cost-books")).body as {
          items: { name: string }[];
        }
      ).items.find((b) => b.name === "Haushalt") as unknown;
      expect(costBookSchema.parse(haushalt)).toMatchObject({
        group: false,
        participants: [{ outside: false }, { outside: false }],
      });
    });

    it("says who pays whom when four people paid, and leaves the household's balances alone", async () => {
      const {
        anna,
        ben,
        call,
        book,
        bookId,
        balances,
        cost,
        group,
        carla,
        dario,
      } = await weekend();
      await book({
        title: "Haushaltskasse",
        bookId: await bookId("Haushalt"),
        splitMode: "equal",
        paidByUserId: anna.id,
      });
      const household = await balances();
      expect(byName(household)).toEqual({ Anna: 5000, Ben: -5000 });

      await cost({ amountMinor: 10000, paidByUserId: anna.id });
      await cost({ amountMinor: 6000, paidByParticipantId: carla });
      await cost({
        amountMinor: 4000,
        paidByParticipantId: dario,
        participantIds: [anna.id],
        outsideParticipantIds: [carla],
      });
      const shared = await cost({
        amountMinor: 8000,
        payers: [
          { userId: ben.id, amountMinor: 5000 },
          { participantId: dario, amountMinor: 3000 },
        ],
      });
      expect(
        shared.payers?.map((p) => [p.name, p.outside, p.amountMinor]),
      ).toEqual(
        expect.arrayContaining([
          ["Ben", false, 5000],
          ["Dario", true, 3000],
        ]),
      );

      const view = await balances(`?bookId=${group.id}`);
      expect(view.group).toBe(true);
      expect(
        Object.fromEntries(
          (view.parties ?? []).map((p) => [
            p.name,
            [p.balanceMinor, p.outside],
          ]),
        ),
      ).toEqual({
        Anna: [2000, false],
        Ben: [-1000, false],
        Carla: [-2000, true],
        Dario: [1000, true],
      });
      expect(
        (view.suggestedTransfers ?? [])
          .map((t) => `${t.fromName}>${t.toName}:${t.amountMinor}`)
          .sort(),
      ).toEqual(["Ben>Dario:1000", "Carla>Anna:2000"]);
      // The old fields still answer for the household's members, and suggest nothing between people they cannot all pay.
      expect(byName(view)).toEqual({ Anna: 2000, Ben: -1000 });
      expect(view.suggestedPayments).toEqual([]);

      // The household's own view is exactly what it was.
      expect(await balances()).toEqual(household);
      expect(
        (await balances("?all=true")).parties?.every((p) => !p.outside),
      ).toBe(true);

      // A payment from Carla to Anna squares part of it. Payments with outside people name the book.
      const missingBook = await call("POST", "/api/v1/settlements", {
        json: {
          fromParticipantId: carla,
          toUserId: anna.id,
          amountMinor: 2000,
        },
      });
      expect(missingBook.res.status).toBe(400);
      expect(fieldsOf(missingBook.body)).toEqual(["bookId"]);
      const paid = await call("POST", "/api/v1/settlements", {
        json: {
          bookId: group.id,
          fromParticipantId: carla,
          toUserId: anna.id,
          amountMinor: 2000,
          date: "2026-04-01",
        },
      });
      expect(paid.res.status).toBe(201);
      expect(settlementSchema.parse(paid.body)).toMatchObject({
        fromParticipantId: carla,
        fromOutside: true,
        fromName: "Carla",
        toUserId: anna.id,
        toOutside: false,
      });
      const after = await balances(`?bookId=${group.id}`);
      expect(
        Object.fromEntries(
          (after.parties ?? []).map((p) => [p.name, p.balanceMinor]),
        ),
      ).toEqual({ Anna: 0, Ben: -1000, Carla: 0, Dario: 1000 });
      expect(await balances()).toEqual(household);
    });

    it("lists payments with outside people only when asked", async () => {
      const { anna, call, group, carla, cost } = await weekend();
      await cost({ amountMinor: 10000, paidByUserId: anna.id });
      await call("POST", "/api/v1/settlements", {
        json: {
          bookId: group.id,
          fromParticipantId: carla,
          toUserId: anna.id,
          amountMinor: 1000,
        },
      });
      const plain = (await call("GET", "/api/v1/settlements")).body as {
        items: unknown[];
      };
      expect(plain.items).toEqual([]);
      const all = (await call("GET", "/api/v1/settlements?includeOutside=true"))
        .body as { items: { fromParticipantId: string }[] };
      expect(all.items.map((s) => s.fromParticipantId)).toEqual([carla]);
    });

    it("lists the payments of a person outside the household when asked for them by id, without includeOutside", async () => {
      const { anna, call, group, carla, cost } = await weekend();
      await cost({ amountMinor: 10000, paidByUserId: anna.id });
      const pay = async (fromParticipantId: string, amountMinor: number) =>
        (
          await call("POST", "/api/v1/settlements", {
            json: {
              bookId: group.id,
              fromParticipantId,
              toUserId: anna.id,
              amountMinor,
            },
          })
        ).body as { id: string };
      const first = await pay(carla, 1000);
      const idsOf = async (query: string) =>
        (
          (await call("GET", `/api/v1/settlements${query}`)).body as {
            items: { id: string }[];
          }
        ).items.map((s) => s.id);
      expect(await idsOf(`?userId=${carla}`)).toEqual([first.id]);
      // Anna's own payments with the outside person are still opt-in, as is the plain list.
      expect(await idsOf(`?userId=${anna.id}`)).toEqual([]);
      expect(await idsOf("")).toEqual([]);
      // Somebody who asks for the outside person's payments and for no outside payments gets what they asked for.
      expect(await idsOf(`?userId=${carla}&includeOutside=false`)).toEqual([]);
      expect(await idsOf(`?userId=${carla}&includeOutside=true`)).toEqual([
        first.id,
      ]);
    });

    it("counts only the household members' parts in the year's costs", async () => {
      const { anna, call, cost } = await weekend();
      await cost({ amountMinor: 10000, paidByUserId: anna.id });
      const summary = (await call("GET", "/api/v1/costs/summary?year=2026"))
        .body as {
        expenseTotalMinor: number;
      };
      expect(summary.expenseTotalMinor).toBe(5000);
      const dashboard = (await call("GET", "/api/v1/dashboard")).body as {
        costsYearToDate: { totalMinor: number } | null;
        balances: { myBalanceMinor: number } | null;
      };
      expect(dashboard.costsYearToDate?.totalMinor ?? 0).toBeLessThanOrEqual(
        5000,
      );
      expect(dashboard.balances?.myBalanceMinor ?? 0).toBe(0);
    });

    it("names only people of the book (400 on the field) and offers no ownership split", async () => {
      const { anna, book, group, carla } = await weekend();
      const eva = await createTestUser({ displayName: "Eva" });
      const unknownMember = await book({
        bookId: group.id,
        paidByUserId: eva.id,
      });
      expect(unknownMember.res.status).toBe(400);
      expect(fieldsOf(unknownMember.body)).toEqual(["paidByUserId"]);
      const unknownOutside = await book({
        bookId: group.id,
        paidByParticipantId: "someone-else",
      });
      expect(fieldsOf(unknownOutside.body)).toEqual(["paidByParticipantId"]);
      const ownership = await book({
        bookId: group.id,
        splitMode: "ownership",
        paidByUserId: anna.id,
      });
      expect(ownership.res.status).toBe(400);
      expect(fieldsOf(ownership.body)).toEqual(["splitMode"]);
      expect(carla).toBeTruthy();
    });

    it("refuses to take a person out of the book while they are in entries (409 with counts), and archives instead", async () => {
      const { anna, ben, call, cost, group, carla, dario } = await weekend();
      await cost({ amountMinor: 10000, paidByParticipantId: carla });
      await cost({
        amountMinor: 2000,
        paidByUserId: anna.id,
        participantIds: [anna.id],
        outsideParticipantIds: [dario],
      });
      const smaller = await call(
        "PUT",
        `/api/v1/cost-books/${group.id}/participants`,
        {
          json: {
            participants: [
              { userId: anna.id },
              { userId: ben.id },
              { participantId: carla },
            ],
          },
        },
      );
      expect(smaller.res.status).toBe(409);
      expect(errorCode(smaller)).toBe("conflict");
      expect((smaller.body as Failure).error.details?.people).toEqual([
        {
          userId: null,
          participantId: dario,
          name: "Dario",
          entryCount: 2,
          settlementCount: 0,
        },
      ]);
      const archived = await call(
        "PUT",
        `/api/v1/cost-books/${group.id}/participants`,
        {
          json: {
            participants: [
              { userId: anna.id },
              { userId: ben.id },
              { participantId: carla },
              { participantId: dario, archived: true },
            ],
          },
        },
      );
      expect(archived.res.status).toBe(200);
      expect(
        costBookSchema
          .parse(archived.body)
          .participants?.find((p) => p.id === dario),
      ).toMatchObject({ outside: true, archived: true });
      // Dario takes no new entry; the old ones keep him.
      const refused = await call("POST", "/api/v1/costs", {
        json: {
          bookId: group.id,
          title: "Neu",
          amountMinor: 100,
          category: "groceries",
          paidByParticipantId: dario,
        },
      });
      expect(refused.res.status).toBe(400);
      expect(fieldsOf(refused.body)).toEqual(["paidByParticipantId"]);
    });

    it("needs two people for a group book (400 on participants), and is an ordinary book again with an empty list", async () => {
      const { anna, call, group } = await weekend();
      const one = await call("POST", "/api/v1/cost-books", {
        json: { name: "Allein", participants: [{ userId: anna.id }] },
      });
      expect(one.res.status).toBe(400);
      expect(fieldsOf(one.body)).toEqual(["participants"]);
      const ordinary = await call(
        "PUT",
        `/api/v1/cost-books/${group.id}/participants`,
        {
          json: { participants: [] },
        },
      );
      expect(ordinary.res.status).toBe(200);
      expect(costBookSchema.parse(ordinary.body)).toMatchObject({
        group: false,
        participants: [{ outside: false }, { outside: false }],
      });
    });

    it("moves an entry into a group book only when its people belong to it", async () => {
      const { call, book, bookId, group } = await weekend();
      await createTestUser({ displayName: "Eva" });
      const r = await book({
        bookId: await bookId("Haushalt"),
        splitMode: "equal",
      });
      const id = costEntrySchema.parse(r.body).id;
      const patch = await call("PATCH", `/api/v1/costs/${id}`, {
        json: { bookId: group.id },
      });
      expect(patch.res.status).toBe(400);
      expect(fieldsOf(patch.body)).toEqual(["bookId"]);
      const move = await call("POST", "/api/v1/costs/move-to-book", {
        json: { bookId: group.id, ids: [id] },
      });
      expect(move.res.status).toBe(400);
      expect(fieldsOf(move.body)).toEqual(["bookId"]);
    });

    it("has the participants endpoint behind the cost scopes", async () => {
      const { anna, ben, group } = await weekend();
      const reader = createCaller({
        bearer: createTestToken(ben, { scopes: ["read"] }).token,
      });
      const denied = await reader(
        "PUT",
        `/api/v1/cost-books/${group.id}/participants`,
        {
          json: { participants: [] },
        },
      );
      expect(denied.res.status).toBe(403);
      const writer = createCaller({
        bearer: createTestToken(anna, { scopes: ["costs:write"] }).token,
      });
      const missing = await writer(
        "PUT",
        "/api/v1/cost-books/nope/participants",
        {
          json: { participants: [] },
        },
      );
      expect(missing.res.status).toBe(404);
    });
  });
});
