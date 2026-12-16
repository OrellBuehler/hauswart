import { describe, expect, it } from "vitest";
import type { Settlement } from "#lib/api/schemas/settlements.ts";
import { ApiError } from "#lib/api/errors.ts";
import { m } from "#lib/paraglide/messages.js";
import { withConverted, withRate } from "./exchange-form";
import {
  buildSettlementBody,
  buildSettlementUpdate,
  canSwapParties,
  draftFromSettlement,
  draftFromSuggestion,
  canEditPayment,
  emptySettlementDraft,
  isReceiverOnlyRefusal,
  parseSettlementAmount,
  parseSettlementFilters,
  settlementFilterQuery,
  settlementFiltersActive,
  settlementsQuery,
  swapParties,
  type SettlementDraft,
} from "./settlements";

const defaults = { today: "2026-10-07", currency: "CHF", bookId: "" };

function draft(over: Partial<SettlementDraft> = {}): SettlementDraft {
  return {
    ...emptySettlementDraft(defaults),
    fromUserId: "u2",
    toUserId: "u1",
    amount: "50",
    ...over,
  };
}

function settlement(over: Partial<Settlement> = {}): Settlement {
  return {
    id: "s1",
    bookId: null,
    bookName: null,
    fromUserId: "u2",
    fromName: "Ben",
    toUserId: "u1",
    toName: "Anna",
    amountMinor: 5000,
    currency: "CHF",
    date: "2026-10-01",
    note: null,
    createdBy: "u1",
    createdAt: "2026-10-01T08:00:00.000Z",
    updatedAt: "2026-10-01T08:00:00.000Z",
    ...over,
  };
}

describe("a suggestion as a settlement draft", () => {
  it("prefills who pays whom, the exact amount, today and the household currency", () => {
    expect(
      draftFromSuggestion(
        { fromId: "u2", toId: "u1", amountMinor: 1250 },
        defaults,
      ),
    ).toEqual({
      fromUserId: "u2",
      toUserId: "u1",
      amount: "12.50",
      currency: "CHF",
      date: "2026-10-07",
      bookId: "",
      note: "",
      exchange: { rate: "", converted: "", by: "" },
    });
  });

  it("settles in the book on screen", () => {
    expect(
      draftFromSuggestion(
        { fromId: "u2", toId: "u1", amountMinor: 5 },
        { ...defaults, bookId: "b2" },
      ),
    ).toMatchObject({ bookId: "b2", amount: "0.05" });
  });

  it("keeps the precision of a currency without minor units", () => {
    expect(
      draftFromSuggestion(
        { fromId: "u2", toId: "u1", amountMinor: 1500 },
        { ...defaults, currency: "JPY" },
      ).amount,
    ).toBe("1500");
  });

  it("builds the request the suggestion stands for, untouched", () => {
    const built = buildSettlementBody(
      draftFromSuggestion(
        { fromId: "u2", toId: "u1", amountMinor: 1250 },
        defaults,
      ),
    );
    expect(built.errors).toEqual({});
    expect(built.body).toEqual({
      bookId: null,
      fromUserId: "u2",
      toUserId: "u1",
      amountMinor: 1250,
      currency: "CHF",
      date: "2026-10-07",
      note: null,
    });
  });
});

describe("settlement amounts", () => {
  it("reads decimals into minor units", () => {
    expect(parseSettlementAmount("12.5", "CHF")).toEqual({
      ok: true,
      amountMinor: 1250,
    });
    expect(parseSettlementAmount("1'200", "CHF")).toEqual({
      ok: true,
      amountMinor: 120000,
    });
  });

  it("refuses empty, zero, negative and too precise amounts", () => {
    for (const text of ["", "0", "0.00", "-5", "1.234", "abc"]) {
      expect(parseSettlementAmount(text, "CHF").ok).toBe(false);
    }
    expect(parseSettlementAmount("5", "chf").ok).toBe(false);
  });
});

describe("buildSettlementBody", () => {
  it("builds the request for a payment across all books", () => {
    const built = buildSettlementBody(
      draft({ note: "  bar übergeben ", amount: "50" }),
    );
    expect(built.body).toEqual({
      bookId: null,
      fromUserId: "u2",
      toUserId: "u1",
      amountMinor: 5000,
      currency: "CHF",
      date: "2026-10-07",
      note: "bar übergeben",
    });
  });

  it("carries the book", () => {
    expect(buildSettlementBody(draft({ bookId: "b2" })).body?.bookId).toBe(
      "b2",
    );
  });

  it("needs two different people", () => {
    const built = buildSettlementBody(draft({ toUserId: "u2" }));
    expect(built.body).toBeUndefined();
    expect(built.errors.toUserId).toContain("verschiedene");
  });

  it("names every missing field", () => {
    const built = buildSettlementBody(
      draft({ fromUserId: "", toUserId: "", amount: "", date: "" }),
    );
    expect(built.body).toBeUndefined();
    expect(Object.keys(built.errors).sort()).toEqual([
      "amountMinor",
      "date",
      "fromUserId",
      "toUserId",
    ]);
  });

  it("refuses an impossible date", () => {
    expect(
      buildSettlementBody(draft({ date: "2026-02-30" })).errors.date,
    ).toBeTruthy();
  });
});

describe("buildSettlementUpdate", () => {
  it("sends nothing when nothing changed", () => {
    const existing = settlement({
      note: "bar",
      bookId: "b2",
      bookName: "Haushalt",
    });
    expect(
      buildSettlementUpdate(draftFromSettlement(existing), existing).body,
    ).toEqual({});
  });

  it("sends only what differs", () => {
    const existing = settlement();
    expect(
      buildSettlementUpdate(
        { ...draftFromSettlement(existing), amount: "40", note: "Rest folgt" },
        existing,
      ).body,
    ).toEqual({ amountMinor: 4000, note: "Rest folgt" });
  });

  it("moves a payment into a book and back across all books", () => {
    const existing = settlement();
    expect(
      buildSettlementUpdate(
        { ...draftFromSettlement(existing), bookId: "b2" },
        existing,
      ).body,
    ).toEqual({ bookId: "b2" });
    const booked = settlement({ bookId: "b2" });
    expect(
      buildSettlementUpdate(
        { ...draftFromSettlement(booked), bookId: "" },
        booked,
      ).body,
    ).toEqual({ bookId: null });
  });

  it("clears a note", () => {
    const existing = settlement({ note: "bar" });
    expect(
      buildSettlementUpdate(
        { ...draftFromSettlement(existing), note: " " },
        existing,
      ).body,
    ).toEqual({ note: null });
  });

  it("refuses the same person on both sides", () => {
    const existing = settlement();
    const built = buildSettlementUpdate(
      { ...draftFromSettlement(existing), toUserId: "u2" },
      existing,
    );
    expect(built.body).toBeUndefined();
    expect(built.errors.toUserId).toBeTruthy();
  });
});

describe("swapParties", () => {
  it("turns the payment around", () => {
    expect(swapParties(draft())).toMatchObject({
      fromUserId: "u1",
      toUserId: "u2",
      amount: "50",
    });
  });
});

describe("canSwapParties", () => {
  const member = { id: "u1", role: "member" as const };
  const admin = { id: "u9", role: "admin" as const };

  it("lets a member swap into a payment they receive", () => {
    expect(
      canSwapParties(draft({ fromUserId: "u1", toUserId: "u2" }), {
        caller: member,
      }),
    ).toBe(true);
  });

  it("does not let a member hand the receiving to another member", () => {
    expect(canSwapParties(draft(), { caller: member })).toBe(false);
  });

  it("lets a member swap to somebody outside the household, whom any member may record for", () => {
    expect(
      canSwapParties(draft({ fromUserId: "p1", toUserId: "u1" }), {
        caller: member,
        outside: new Set(["p1"]),
      }),
    ).toBe(true);
    expect(
      canSwapParties(draft({ fromUserId: "p1", toUserId: "u1" }), {
        caller: member,
        outside: new Set(),
      }),
    ).toBe(false);
  });

  it("is open to an administrator, without a caller and while nobody has paid", () => {
    expect(canSwapParties(draft(), { caller: admin })).toBe(true);
    expect(canSwapParties(draft())).toBe(true);
    expect(
      canSwapParties(draft({ fromUserId: "", toUserId: "u1" }), {
        caller: member,
      }),
    ).toBe(true);
  });

  it("never traps a member: swapping twice comes back", () => {
    const start = draft({ fromUserId: "", toUserId: "u1" });
    const swapped = swapParties(start);
    expect(canSwapParties(swapped, { caller: member })).toBe(true);
    expect(swapParties(swapped)).toEqual(start);
  });
});

describe("settlement filters", () => {
  const parse = (qs: string) => parseSettlementFilters(new URLSearchParams(qs));

  it("defaults to every book, year and person", () => {
    expect(parse("")).toEqual({ bookId: "", year: null, person: "" });
    expect(settlementFiltersActive(parse(""))).toBe(false);
  });

  it("round-trips through the address", () => {
    const filters = parse("book=b2&year=2025&person=me");
    expect(filters).toEqual({ bookId: "b2", year: 2025, person: "me" });
    expect(parse(settlementFilterQuery(filters).slice(1))).toEqual(filters);
    expect(settlementFiltersActive(filters)).toBe(true);
  });

  it("writes every book explicitly", () => {
    expect(settlementFilterQuery(parse(""))).toBe("?book=all");
  });

  it("ignores a year that is not one", () => {
    expect(parse("year=abc").year).toBeNull();
    expect(parse("year=1800").year).toBeNull();
    expect(parse("year=20260").year).toBeNull();
  });

  it("asks the list endpoint only for what is set", () => {
    expect(settlementsQuery(parse(""))).toEqual({ limit: 200 });
    expect(
      settlementsQuery(parse("book=b2&year=2025&person=u1"), "next"),
    ).toEqual({
      limit: 200,
      cursor: "next",
      bookId: "b2",
      year: 2025,
      userId: "u1",
    });
  });
});

describe("payments with people outside the household", () => {
  const outside = new Set(["x1"]);
  const group = (over: Partial<SettlementDraft> = {}) =>
    draft({ bookId: "g1", fromUserId: "x1", toUserId: "u1", ...over });

  it("names the side from outside by participantId and a member by userId", () => {
    const { body, errors } = buildSettlementBody(group(), { outside });
    expect(errors).toEqual({});
    expect(body).toMatchObject({
      bookId: "g1",
      fromParticipantId: "x1",
      toUserId: "u1",
    });
    expect(body).not.toHaveProperty("fromUserId");
    expect(body).not.toHaveProperty("toParticipantId");
  });

  it("works both ways round", () => {
    const { body } = buildSettlementBody(
      group({ fromUserId: "u1", toUserId: "x1" }),
      { outside },
    );
    expect(body).toMatchObject({ fromUserId: "u1", toParticipantId: "x1" });
  });

  it("needs the group book: a payment across all books cannot have them", () => {
    const { body, errors } = buildSettlementBody(group({ bookId: "" }), {
      outside,
    });
    expect(body).toBeUndefined();
    expect(errors.bookId).toBeTruthy();
  });

  it("is a payment between members as before without the options", () => {
    const { body } = buildSettlementBody(draft());
    expect(body).toMatchObject({ fromUserId: "u2", toUserId: "u1" });
  });

  it("starts from a suggestion between two people of a group", () => {
    expect(
      draftFromSuggestion(
        { fromId: "x1", toId: "u1", amountMinor: 2000 },
        { ...defaults, bookId: "g1" },
      ),
    ).toMatchObject({ fromUserId: "x1", toUserId: "u1", bookId: "g1" });
  });

  it("reads a payment with somebody from outside as the person ids it holds", () => {
    const stored = settlement({
      bookId: "g1",
      fromUserId: "x1",
      fromParticipantId: "x1",
      fromOutside: true,
    });
    expect(draftFromSettlement(stored)).toMatchObject({ fromUserId: "x1" });
    // Nothing changed: nothing is sent, even though the person is named by another field.
    expect(
      buildSettlementUpdate(draftFromSettlement(stored), stored, { outside })
        .body,
    ).toEqual({});
  });

  it("replaces a side with the field of its kind when the person changes it", () => {
    const stored = settlement({
      bookId: "g1",
      fromUserId: "u2",
      toUserId: "u1",
    });
    const next = draftFromSettlement(stored);
    expect(
      buildSettlementUpdate({ ...next, fromUserId: "x1" }, stored, { outside })
        .body,
    ).toEqual({ fromParticipantId: "x1" });
    expect(
      buildSettlementUpdate({ ...next, toUserId: "u3" }, stored, { outside })
        .body,
    ).toEqual({ toUserId: "u3" });
  });

  it("asks for the payments of a group book with includeOutside, never otherwise", () => {
    const filters = parseSettlementFilters(new URLSearchParams("book=g1"));
    expect(settlementsQuery(filters)).not.toHaveProperty("includeOutside");
    expect(settlementsQuery(filters, undefined, true)).toMatchObject({
      bookId: "g1",
      includeOutside: "true",
    });
  });
});

describe("a payment in another currency", () => {
  const options = { household: "CHF" };
  const eur = (over: Partial<SettlementDraft> = {}) =>
    draft({ currency: "EUR", amount: "100", ...over });

  it("carries the rate or the converted amount, whichever was typed last", () => {
    expect(
      buildSettlementBody(eur({ exchange: withRate("0.9432") }), options).body,
    ).toMatchObject({ exchangeRate: "0.9432" });
    const converted = buildSettlementBody(
      eur({ exchange: withConverted("94.00") }),
      options,
    ).body;
    expect(converted).toMatchObject({ convertedAmountMinor: 9400 });
    expect(converted).not.toHaveProperty("exchangeRate");
  });

  it("carries none without one, and none for the household's own currency", () => {
    expect(buildSettlementBody(eur(), options).body).not.toHaveProperty(
      "exchangeRate",
    );
    expect(
      buildSettlementBody(draft({ exchange: withRate("0.9432") }), options)
        .body,
    ).not.toHaveProperty("exchangeRate");
  });

  it("names the field of a rate that cannot be", () => {
    const { body, errors } = buildSettlementBody(
      eur({ exchange: withRate("zero") }),
      options,
    );
    expect(body).toBeUndefined();
    expect(errors.exchangeRate).toBeTruthy();
  });

  it("shows the conversion a payment has and sends nothing for it as it is", () => {
    const stored = settlement({
      currency: "EUR",
      amountMinor: 10000,
      exchangeRate: "0.9432",
      convertedAmountMinor: 9432,
      convertedCurrency: "CHF",
    });
    const next = draftFromSettlement(stored, "CHF");
    expect(next.exchange.rate).toBe("0.9432");
    expect(buildSettlementUpdate(next, stored, options).body).toEqual({});
    expect(
      buildSettlementUpdate(
        { ...next, exchange: withRate("") },
        stored,
        options,
      ).body,
    ).toEqual({ exchangeRate: null });
  });
});

describe("only the receiver records a payment", () => {
  const anna = { id: "u1", role: "member" } as const;
  const ben = { id: "u2", role: "member" } as const;
  const boss = { id: "u9", role: "admin" } as const;

  it("starts a new payment with the person recording as the one who receives", () => {
    const next = emptySettlementDraft({ ...defaults, toUserId: "u1" });
    expect(next).toMatchObject({ fromUserId: "", toUserId: "u1" });
  });

  it("builds the payment for the receiver", () => {
    const { body, errors } = buildSettlementBody(draft(), { caller: anna });
    expect(errors).toEqual({});
    expect(body).toMatchObject({ fromUserId: "u2", toUserId: "u1" });
  });

  it("refuses, on the receiver, what the one who pays or a bystander records", () => {
    for (const caller of [ben, { id: "u3", role: "member" } as const]) {
      const { body, errors } = buildSettlementBody(draft(), { caller });
      expect(body).toBeUndefined();
      expect(errors.toUserId).toBe(m.settlement_receiver_only());
    }
  });

  it("lets an administrator record anything", () => {
    expect(buildSettlementBody(draft(), { caller: boss }).errors).toEqual({});
  });

  it("lets any member record a payment to somebody outside the household", () => {
    const { body, errors } = buildSettlementBody(
      draft({ bookId: "g1", fromUserId: "u2", toUserId: "x1" }),
      { caller: ben, outside: new Set(["x1"]) },
    );
    expect(errors).toEqual({});
    expect(body).toMatchObject({ toParticipantId: "x1" });
  });

  it("checks the receiver a change names, not only the one the payment has", () => {
    const stored = settlement();
    const moved = { ...draftFromSettlement(stored, "CHF"), toUserId: "u3" };
    expect(
      buildSettlementUpdate(moved, stored, { caller: anna }).errors.toUserId,
    ).toBe(m.settlement_receiver_only());
    expect(
      buildSettlementUpdate(moved, stored, { caller: boss }).errors,
    ).toEqual({});
  });

  it("does not ask for a rule where nobody says who is recording", () => {
    expect(buildSettlementBody(draft(), {}).errors).toEqual({});
  });

  it("knows the refusal of the server by its code, not by its status", () => {
    const refusal = new ApiError("forbidden", "no", {
      details: { code: "settlement_receiver_only" },
    });
    expect(isReceiverOnlyRefusal(refusal)).toBe(true);
    expect(isReceiverOnlyRefusal(new ApiError("forbidden", "no"))).toBe(false);
    expect(
      isReceiverOnlyRefusal(
        new ApiError("conflict", "no", {
          details: { code: "settlement_receiver_only" },
        }),
      ),
    ).toBe(false);
    expect(isReceiverOnlyRefusal(new Error("no"))).toBe(false);
  });

  it("offers change and delete as the server says, and to everybody from an older one", () => {
    expect(canEditPayment(settlement({ canEdit: true }))).toBe(true);
    expect(canEditPayment(settlement({ canEdit: false }))).toBe(false);
    expect(canEditPayment(settlement())).toBe(true);
  });
});
