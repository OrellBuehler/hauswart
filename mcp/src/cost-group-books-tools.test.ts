import { describe, expect, it } from "vitest";
import { endpoints } from "../../src/lib/api/registry";
import { useMcp } from "./test-harness";

const ALL = ["read", "write", "costs:write"] as const;
const PEOPLE = {
  Anna: "member",
  Ben: "member",
  Carla: "outside",
  Dario: "outside",
} as const;

describe("group cost book tools", () => {
  const mcp = useMcp();

  async function connectWithTrip() {
    const c = await mcp.connect({ scopes: [...ALL] });
    const book = await c.ok("save_cost_book", { name: "Trip", people: PEOPLE });
    return { ...c, book };
  }

  describe("save_cost_book and list_cost_books", () => {
    it("makes a group book of members and people outside the household", async () => {
      const { book, ok } = await connectWithTrip();
      expect(book).toMatchObject({
        name: "Trip",
        group: true,
        people: ["Anna", "Ben", "Carla", "Dario"],
        outside: ["Carla", "Dario"],
        entries: 0,
      });
      const listed = (await ok("list_cost_books")).books.find(
        (b: { name: string }) => b.name === "Trip",
      );
      expect(listed).toMatchObject({
        group: true,
        people: ["Anna", "Ben", "Carla", "Dario"],
        outside: ["Carla", "Dario"],
      });
      const home = (await ok("list_cost_books")).books[0];
      expect(home.group).toBeUndefined();
      expect(home.people).toBeUndefined();
    });

    it("adds, archives and refuses to remove a person who is part of entries", async () => {
      const { ok, call } = await connectWithTrip();
      await ok("create_cost", {
        title: "Hotel",
        amount: "400",
        category: "travel",
        book: "Trip",
        paidBy: "Carla",
      });
      const added = await ok("save_cost_book", {
        book: "Trip",
        people: { Eva: "outside" },
      });
      expect(added.people).toEqual(["Anna", "Ben", "Carla", "Dario", "Eva"]);
      const removed = await call("save_cost_book", {
        book: "Trip",
        people: { Dario: "removed" },
      });
      expect(removed.isError).toBe(true);
      expect(removed.text).toContain("[conflict]");
      expect(removed.text).toContain("Dario (1 entry)");
      const gone = await ok("save_cost_book", {
        book: "Trip",
        people: { Eva: "removed" },
      });
      expect(gone.people).not.toContain("Eva");
      const archived = await ok("save_cost_book", {
        book: "Trip",
        people: { Dario: "archived" },
      });
      expect(archived.archivedPeople).toEqual(["Dario"]);
      const back = await ok("save_cost_book", {
        book: "Trip",
        people: { Dario: "outside" },
      });
      expect(back.archivedPeople).toBeUndefined();
    });

    it("refuses a name that is neither a member nor given as outside, and a wrong role", async () => {
      const { call } = await mcp.connect({ scopes: [...ALL] });
      const stranger = await call("save_cost_book", {
        name: "Trip",
        people: { Anna: "member", Carla: "member" },
      });
      expect(stranger.isError).toBe(true);
      expect(stranger.text).toContain("Carla");
      const solo = await call("save_cost_book", {
        name: "Solo",
        people: { Anna: "member" },
      });
      expect(solo.isError).toBe(true);
    });

    it("refuses a role that contradicts what the person is", async () => {
      const { call } = await connectWithTrip();
      const reply = await call("save_cost_book", {
        book: "Trip",
        people: { Carla: "member" },
      });
      expect(reply.isError).toBe(true);
      expect(reply.text).toContain("outside");
    });
  });

  describe("booking in a group book", () => {
    it("books with an outside payer and an equal split among everybody", async () => {
      const { ok } = await connectWithTrip();
      const hotel = await ok("create_cost", {
        title: "Hotel",
        amount: "400",
        category: "travel",
        book: "Trip",
        paidBy: "Carla",
      });
      expect(hotel).toMatchObject({
        book: "Trip",
        paidBy: "Carla",
        split: "equal",
        outside: ["Carla", "Dario"],
      });
      expect([...hotel.shares].sort()).toEqual([
        "Anna: 100.00 CHF",
        "Ben: 100.00 CHF",
        "Carla: 100.00 CHF",
        "Dario: 100.00 CHF",
      ]);
    });

    it("splits among the people named, outside ones too", async () => {
      const { ok } = await connectWithTrip();
      const dinner = await ok("create_cost", {
        title: "Dinner",
        amount: "90",
        category: "dining",
        book: "Trip",
        participants: ["Anna", "Carla", "Dario"],
      });
      expect([...dinner.shares].sort()).toEqual([
        "Anna: 30.00 CHF",
        "Carla: 30.00 CHF",
        "Dario: 30.00 CHF",
      ]);
      expect(dinner.paidBy).toBe("Anna");
    });

    it("lists the choices when a name is unknown or ambiguous", async () => {
      const { ok, call } = await connectWithTrip();
      const unknown = await call("create_cost", {
        title: "Taxi",
        amount: "20",
        category: "transport",
        book: "Trip",
        paidBy: "Eva",
      });
      expect(unknown.isError).toBe(true);
      expect(unknown.text).toContain("[not_found]");
      expect(unknown.text).toContain(
        "People: Anna, Ben, Carla (outside), Dario (outside)",
      );
      await ok("save_cost_book", {
        book: "Trip",
        people: { "Carla Two": "outside", "Carla Three": "outside" },
      });
      const ambiguous = await call("create_cost", {
        title: "Taxi",
        amount: "20",
        category: "transport",
        book: "Trip",
        paidBy: "carla t",
      });
      expect(ambiguous.isError).toBe(true);
      expect(ambiguous.text).toContain("Carla Two");
      expect(ambiguous.text).toContain("Carla Three");
    });

    it("says that a name outside the household needs the book", async () => {
      const { call } = await connectWithTrip();
      const reply = await call("create_cost", {
        title: "Taxi",
        amount: "20",
        category: "transport",
        paidBy: "Carla",
      });
      expect(reply.isError).toBe(true);
      expect(reply.text).toContain('No household member "Carla"');
      const asDefault = await call("save_cost_book", {
        book: "Trip",
        isDefault: true,
      });
      expect(asDefault.isError).toBe(true);
    });

    it("takes people by id and by me", async () => {
      const { ok, anna } = await connectWithTrip();
      const cost = await ok("create_cost", {
        title: "Taxi",
        amount: "20",
        category: "transport",
        book: "Trip",
        paidBy: anna.id,
        participants: ["me", "Carla"],
      });
      expect(cost.paidBy).toBe("Anna");
      expect([...cost.shares].sort()).toEqual([
        "Anna: 10.00 CHF",
        "Carla: 10.00 CHF",
      ]);
    });

    it("changes the payer of an entry to somebody outside, and lists by payer", async () => {
      const { ok } = await connectWithTrip();
      const cost = await ok("create_cost", {
        title: "Taxi",
        amount: "20",
        category: "transport",
        book: "Trip",
      });
      const changed = await ok("update_cost", {
        id: cost.id,
        paidBy: "Dario",
      });
      expect(changed).toMatchObject({ paidBy: "Dario", book: "Trip" });
      const rows = (await ok("list_costs", { book: "Trip", paidBy: "Dario" }))
        .costs;
      expect(rows.map((r: { id: string }) => r.id)).toEqual([cost.id]);
      expect([...rows[0].outside].sort()).toEqual(["Carla", "Dario"]);
    });

    it("splits one entry by exact amounts among outside people and members", async () => {
      const { ok } = await connectWithTrip();
      const cost = await ok("create_cost", {
        title: "Boat",
        amount: "100",
        category: "leisure",
        book: "Trip",
        shares: { Anna: "40", Carla: "35.50", Dario: "24.50" },
      });
      expect(cost.split).toBe("custom");
      expect([...cost.shares].sort()).toEqual([
        "Anna: 40.00 CHF",
        "Carla: 35.50 CHF",
        "Dario: 24.50 CHF",
      ]);
    });
  });

  describe("balances", () => {
    async function booked() {
      const c = await connectWithTrip();
      await c.ok("create_cost", {
        title: "Hotel",
        amount: "400",
        category: "travel",
        book: "Trip",
        paidBy: "Carla",
      });
      await c.ok("create_cost", {
        title: "Dinner",
        amount: "100",
        category: "dining",
        book: "Trip",
      });
      return c;
    }

    it("answers a group book with its own people and payments", async () => {
      const { call, ok } = await booked();
      const reply = await call("get_balances", { book: "Trip" });
      expect(reply.summary).toMatch(/^Trip: /);
      for (const owes of [
        "Ben owes Carla 125.00 CHF",
        "Dario owes Carla 125.00 CHF",
        "Anna owes Carla 25.00 CHF",
      ]) {
        expect(reply.summary).toContain(owes);
      }
      const data = await ok("get_balances", { book: "Trip" });
      expect(data.group).toBe(true);
      expect(data.people).toContainEqual({
        person: "Carla",
        outside: true,
        paid: "400.00 CHF",
        share: "125.00 CHF",
        balance: "275.00 CHF",
      });
      expect(data.people[0].outside).toBeUndefined();
      expect(data.suggestedPayments).toHaveLength(3);
      expect(data.suggestedPayments).toEqual(
        expect.arrayContaining([
          { from: "Ben", to: "Carla", amount: "125.00 CHF" },
          { from: "Dario", to: "Carla", amount: "125.00 CHF" },
          { from: "Anna", to: "Carla", amount: "25.00 CHF" },
        ]),
      );
    });

    it("leaves the household-wide answer as it was, with one line about group books", async () => {
      const { ok, call } = await booked();
      const reply = await call("get_balances");
      expect(reply.summary).toBe("All books: everybody is square.");
      const all = await ok("get_balances");
      expect(all.people.map((p: { person: string }) => p.person)).toEqual([
        "Anna",
        "Ben",
      ]);
      expect(all.note).toContain("Trip");
      expect(all.note).toContain("book");
    });

    it("has no note while there is no group book", async () => {
      const { ok } = await mcp.connect({ scopes: [...ALL] });
      expect((await ok("get_balances")).note).toBeUndefined();
    });

    it("summarises a group book in cost_summary", async () => {
      const { call, ok } = await booked();
      const reply = await call("cost_summary", { book: "Trip" });
      expect(reply.summary).toContain("250.00 CHF in expenses");
      expect(reply.summary).toContain("Anna owes Carla 25.00 CHF");
      expect(reply.summary).toContain("Ben owes Carla 125.00 CHF");
      const data = await ok("cost_summary", { book: "Trip" });
      expect(data.people).toHaveLength(4);
      expect(data.settlement).toHaveLength(3);
    });
  });

  describe("payments", () => {
    async function booked() {
      const c = await connectWithTrip();
      await c.ok("create_cost", {
        title: "Hotel",
        amount: "400",
        category: "travel",
        book: "Trip",
        paidBy: "Carla",
      });
      return c;
    }

    it("records a payment between outside people in the book, and lists it", async () => {
      const { ok, call } = await booked();
      const paid = await call("record_settlement", {
        from: "Dario",
        to: "Carla",
        amount: "100",
        book: "Trip",
      });
      expect(paid.isError).toBe(false);
      expect(paid.json).toMatchObject({
        from: "Dario",
        to: "Carla",
        amount: "100.00 CHF",
        outside: ["Dario", "Carla"],
        book: "Trip",
      });
      expect(paid.summary).toContain("Recorded: Dario paid Carla 100.00 CHF.");
      const listed = (await ok("list_settlements", { book: "Trip" })).payments;
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ from: "Dario", to: "Carla" });
      const byPerson = (
        await ok("list_settlements", { book: "Trip", person: "Dario" })
      ).payments;
      expect(byPerson).toHaveLength(1);
    });

    it("needs the book for a person outside the household", async () => {
      const { call } = await booked();
      const reply = await call("record_settlement", {
        from: "Dario",
        to: "Carla",
        amount: "100",
      });
      expect(reply.isError).toBe(true);
      expect(reply.text).toMatch(/No household member "(Dario|Carla)"/);
      expect(reply.text).toContain("Members: Anna, Ben");
    });

    it("changes the amount and the people of a payment in its own book", async () => {
      const { ok } = await booked();
      const paid = await ok("record_settlement", {
        from: "Dario",
        to: "Carla",
        amount: "100",
        book: "Trip",
      });
      const changed = await ok("update_settlement", {
        id: paid.id,
        from: "Ben",
        amount: "50",
      });
      expect(changed).toMatchObject({
        from: "Ben",
        to: "Carla",
        amount: "50.00 CHF",
      });
    });
  });

  describe("save_cost_book keeps what it was not asked to change", () => {
    async function ordinary() {
      const c = await mcp.connect({ scopes: [...ALL] });
      const cash = await c.ok("save_cost_book", { name: "Cash" });
      return { ...c, cash };
    }

    it("treats an empty people as not given", async () => {
      const { ok, call } = await ordinary();
      const alone = await call("save_cost_book", {
        book: "Cash",
        people: {},
      });
      expect(alone.isError).toBe(true);
      expect(alone.text).toContain("Nothing to change");
      const renamed = await ok("save_cost_book", {
        book: "Cash",
        name: "Pocket money",
        people: {},
      });
      expect(renamed.name).toBe("Pocket money");
      expect(renamed.group).toBeUndefined();
      expect(renamed.people).toBeUndefined();
      const listed = (await ok("list_cost_books")).books.find(
        (b: { name: string }) => b.name === "Pocket money",
      );
      expect(listed.group).toBeUndefined();
    });

    it("creates an ordinary book when people is empty", async () => {
      const { ok } = await ordinary();
      const created = await ok("save_cost_book", {
        name: "Petty cash",
        people: {},
      });
      expect(created.name).toBe("Petty cash");
      expect(created.group).toBeUndefined();
    });

    it("refuses what a group book cannot be before it changes the people", async () => {
      const { ok, call } = await connectWithTrip();
      for (const extra of [
        { isDefault: true },
        { defaultSplit: "ownership" },
      ]) {
        const reply = await call("save_cost_book", {
          book: "Trip",
          people: { Eva: "outside" },
          ...extra,
        });
        expect(reply.isError).toBe(true);
        expect(reply.text).toContain("[invalid_request]");
        expect(reply.text).toContain("group book");
      }
      const unchanged = (await ok("list_cost_books")).books.find(
        (b: { name: string }) => b.name === "Trip",
      );
      expect(unchanged.people).toEqual(["Anna", "Ben", "Carla", "Dario"]);
    });

    it("says that the people were changed when the rest is refused", async () => {
      const { ok, call } = await connectWithTrip();
      await ok("save_cost_book", { name: "Cash" });
      const reply = await call("save_cost_book", {
        book: "Trip",
        name: "Cash",
        people: { Eva: "outside" },
      });
      expect(reply.isError).toBe(true);
      expect(reply.text).toContain("[conflict]");
      expect(reply.text).toContain("people of the cost book");
      expect(reply.text).toContain("already changed");
      const now = (await ok("list_cost_books")).books.find(
        (b: { name: string }) => b.name === "Trip",
      );
      expect(now.people).toContain("Eva");
    });
  });

  describe("names of people", () => {
    async function withTwin() {
      const c = await connectWithTrip();
      const api = c.server.context.api;
      const current = await api.call(endpoints.costBooksGet, {
        params: { id: c.book.id },
      });
      const twin = await api.call(endpoints.costBooksParticipantsPut, {
        params: { id: c.book.id },
        body: {
          participants: [
            ...(current.participants ?? []).map((p) =>
              p.outside ? { participantId: p.id } : { userId: p.id },
            ),
            { name: "Ben" },
          ],
        },
      });
      const outsideBen = (twin.participants ?? []).find(
        (p) => p.outside && p.name === "Ben",
      );
      return { ...c, outsideBenId: outsideBen?.id as string };
    }

    it("asks which one when a member and a person outside share a name", async () => {
      const { call, ok, outsideBenId } = await withTwin();
      const reply = await call("save_cost_book", {
        book: "Trip",
        people: { Ben: "removed" },
      });
      expect(reply.isError).toBe(true);
      expect(reply.text).toContain("ambiguous");
      expect(reply.text).toContain("use the id");
      expect(reply.text).toContain(`Ben (outside, ${outsideBenId})`);
      expect(reply.text).toContain("Ben (member,");
      const stillThere = (await ok("list_cost_books")).books.find(
        (b: { name: string }) => b.name === "Trip",
      );
      expect(stillThere.people.filter((n: string) => n === "Ben")).toHaveLength(
        2,
      );
      const byId = await ok("save_cost_book", {
        book: "Trip",
        people: { [outsideBenId]: "removed" },
      });
      expect(byId.people).toEqual(["Anna", "Ben", "Carla", "Dario"]);
      expect(byId.outside).toEqual(["Carla", "Dario"]);
    });

    it("takes the role to tell a member from a person outside of the same name", async () => {
      const { ok, outsideBenId } = await withTwin();
      const closed = await ok("save_cost_book", {
        book: "Trip",
        people: { [outsideBenId]: "archived" },
      });
      expect(closed.archivedPeople).toEqual(["Ben"]);
      const open = await ok("save_cost_book", {
        book: "Trip",
        people: { Ben: "outside" },
      });
      expect(open.archivedPeople).toBeUndefined();
      expect(open.people.filter((n: string) => n === "Ben")).toHaveLength(2);
    });

    it("matches a name written with a combining accent and in other case", async () => {
      const { ok, call } = await mcp.connect({ scopes: [...ALL] });
      await ok("save_cost_book", {
        name: "Fest",
        people: { Anna: "member", Ben: "member", "\u00dcnal": "outside" },
      });
      const paid = await call("create_cost", {
        title: "Taxi",
        amount: "20",
        category: "transport",
        book: "Fest",
        paidBy: "U\u0308nal",
      });
      expect(paid.isError).toBe(false);
      expect(paid.json.paidBy).toBe("\u00dcnal");
      const upper = await ok("save_cost_book", {
        book: "Fest",
        people: { "\u00dcNAL": "archived" },
      });
      expect(upper.archivedPeople).toEqual(["\u00dcnal"]);
      const gone = await call("save_cost_book", {
        book: "Fest",
        people: { "U\u0308nal": "removed" },
      });
      expect(gone.isError).toBe(true);
      expect(gone.text).toContain("[conflict]");
      expect(gone.text).toContain("\u00dcnal (1 entry)");
    });
  });

  describe("people archived and removed", () => {
    it("names the archived person in the book listing", async () => {
      const { ok } = await connectWithTrip();
      const book = await ok("save_cost_book", {
        book: "Trip",
        people: { Dario: "archived" },
      });
      expect(book.archivedPeople).toEqual(["Dario"]);
      const listed = (await ok("list_cost_books")).books.find(
        (b: { name: string }) => b.name === "Trip",
      );
      expect(listed.archivedPeople).toEqual(["Dario"]);
    });
  });
});
