import { describe, expect, it } from "vitest";
import type { CostEntry } from "#lib/api/schemas/costs.ts";
import { m } from "#lib/paraglide/messages.js";
import { withConverted, withRate, emptyExchange } from "./exchange-form";
import {
  buildCreateBody,
  buildUpdateBody,
  draftFromEntry,
  type BuildOptions,
  newDraft,
  withCustomSplit,
  type CostDraft,
} from "./form";
import { severalFrom, withPayerInput } from "./payers";

/*
 * What the cost form sends once a book can have people outside the household, an entry can have several payers and an
 * amount can be in another currency. The people are one id space (`u1`, `u2`, `x1` ...); `outside` names the ones that go
 * by `participantId`.
 */

const PEOPLE = ["u1", "u2", "x1", "x2"];
const OUTSIDE = new Set(["x1", "x2"]);
const OPTIONS: BuildOptions = { outside: OUTSIDE, household: "CHF" };

function draft(over: Partial<CostDraft> = {}): CostDraft {
  return {
    ...newDraft({
      today: "2026-10-07",
      currency: "CHF",
      paidByUserId: "u1",
      userIds: PEOPLE,
    }),
    title: "Hütte",
    amount: "100.00",
    category: "travel",
    splitMode: "equal",
    ...over,
  };
}

const person = (id: string, outside: boolean, name: string) => ({
  userId: outside ? null : id,
  participantId: outside ? id : null,
  name,
  outside,
});

function entry(over: Partial<CostEntry> = {}): CostEntry {
  return {
    id: "c1",
    bookId: "b1",
    bookName: "Skiweekend",
    bookTaxRelevant: false,
    date: "2026-10-01",
    title: "Hütte",
    amountMinor: 10000,
    currency: "CHF",
    category: "travel",
    assetId: null,
    assetName: null,
    roomId: null,
    roomName: null,
    defectId: null,
    defectNumber: null,
    defectTitle: null,
    serviceLogId: null,
    serviceLogTitle: null,
    payee: null,
    notes: null,
    paidByUserId: "u1",
    paidByName: "Anna",
    splitMode: "equal",
    shares: [
      { userId: "u1", userName: "Anna", shareBps: 5000, amountMinor: 5000 },
      { userId: "u2", userName: "Ben", shareBps: 5000, amountMinor: 5000 },
    ],
    bearers: [
      {
        ...person("u1", false, "Anna"),
        shareBps: 5000,
        amountMinor: 5000,
        convertedAmountMinor: null,
      },
      {
        ...person("u2", false, "Ben"),
        shareBps: 5000,
        amountMinor: 5000,
        convertedAmountMinor: null,
      },
    ],
    payers: [
      {
        ...person("u1", false, "Anna"),
        amountMinor: 10000,
        convertedAmountMinor: null,
      },
    ],
    tags: [],
    countsAsExpense: true,
    deductible: "unknown",
    source: "manual",
    providerUrl: null,
    fuelLogId: null,
    reviewNeeded: false,
    reviewedAt: null,
    reviewedByUserId: null,
    receiptTaskId: null,
    financeLinked: false,
    recurrenceId: null,
    commentCount: 0,
    createdBy: "u1",
    createdAt: "2026-10-01T08:00:00.000Z",
    updatedAt: "2026-10-01T08:00:00.000Z",
    ...over,
  };
}

const sixtyForty = () =>
  entry({
    paidByUserId: "u1",
    payers: [
      {
        ...person("u1", false, "Anna"),
        amountMinor: 6000,
        convertedAmountMinor: null,
      },
      {
        ...person("u2", false, "Ben"),
        amountMinor: 4000,
        convertedAmountMinor: null,
      },
    ],
  });

const create = (d: CostDraft, options = OPTIONS) =>
  buildCreateBody(d, PEOPLE, [], options);
const update = (
  d: CostDraft,
  e: CostEntry,
  people = PEOPLE,
  options = OPTIONS,
) => buildUpdateBody(d, e, people, [], options);

describe("creating: who paid", () => {
  it("sends one payer as paidByUserId, as before", () => {
    const { body, errors } = create(draft());
    expect(errors).toEqual({});
    expect(body).toMatchObject({ paidByUserId: "u1" });
    expect(body).not.toHaveProperty("payers");
  });

  it("sends one person from outside as paidByParticipantId", () => {
    const { body } = create(draft({ paidByUserId: "x1" }));
    expect(body).toMatchObject({ paidByParticipantId: "x1" });
    expect(body).not.toHaveProperty("paidByUserId");
  });

  it("sends nobody as paidByUserId null", () => {
    expect(create(draft({ paidByUserId: "" })).body).toMatchObject({
      paidByUserId: null,
    });
  });

  it("sends several payers as payers, a member by userId and somebody outside by participantId", () => {
    const base = draft({ payerMode: "several", paidByUserId: "" });
    const typed = withPayerInput(
      withPayerInput(severalFrom("u1"), "u1", "60.00", ctxFor(base)),
      "x1",
      "40.00",
      ctxFor(base),
    );
    const { body, errors } = create({ ...base, payers: typed });
    expect(errors).toEqual({});
    expect(body).toMatchObject({
      payers: [
        { userId: "u1", amountMinor: 6000 },
        { participantId: "x1", amountMinor: 4000 },
      ],
    });
    expect(body).not.toHaveProperty("paidByUserId");
  });

  it("says what is missing instead of sending payers that do not add up", () => {
    const base = draft({ payerMode: "several", paidByUserId: "" });
    const typed = withPayerInput(
      withPayerInput(severalFrom("u1"), "u1", "60.00", ctxFor(base)),
      "u2",
      "30.00",
      ctxFor(base),
    );
    const { body, errors } = create({ ...base, payers: typed });
    expect(body).toBeUndefined();
    expect(errors.payers).toBeTruthy();
  });

  it("sends the payer of several who paid all of it as one payer", () => {
    const base = draft({ payerMode: "several", paidByUserId: "" });
    const typed = withPayerInput(
      severalFrom("u2"),
      "u2",
      "100.00",
      ctxFor(base),
    );
    expect(create({ ...base, payers: typed }).body).toMatchObject({
      paidByUserId: "u2",
    });
  });

  it("follows the amount until somebody typed: the payer of the start pays all of it", () => {
    const base = draft({
      payerMode: "several",
      paidByUserId: "",
      payers: severalFrom("u1"),
      amount: "80.00",
    });
    expect(create(base).body).toMatchObject({ paidByUserId: "u1" });
  });

  function ctxFor(d: CostDraft) {
    return { amountMinor: 10000, ids: PEOPLE, currency: d.currency };
  }
});

describe("creating: who bears it", () => {
  it("narrows an equal split among members and people outside the household", () => {
    const { body } = create(draft({ participants: ["u1", "x1", "x2"] }));
    expect(body).toMatchObject({
      splitMode: "equal",
      participantIds: ["u1"],
      outsideParticipantIds: ["x1", "x2"],
    });
  });

  it("sends no list for everybody", () => {
    const { body } = create(draft());
    expect(body).not.toHaveProperty("participantIds");
    expect(body).not.toHaveProperty("outsideParticipantIds");
  });

  it("names an archived person who is ticked even when everybody is", () => {
    const { body } = create(draft(), { ...OPTIONS, archived: new Set(["x2"]) });
    expect(body).toMatchObject({
      participantIds: ["u1", "u2"],
      outsideParticipantIds: ["x1", "x2"],
    });
  });

  it("sends percentages by userId or participantId", () => {
    const base = draft({
      splitMode: "custom",
      shares: { u1: "50", x1: "30", x2: "20" },
      sharesTypedIn: "percent",
    });
    expect(create(base).body).toMatchObject({
      shares: [
        { userId: "u1", shareBps: 5000 },
        { participantId: "x1", shareBps: 3000 },
        { participantId: "x2", shareBps: 2000 },
      ],
    });
  });

  it("sends parts as the amounts they come to, never as shares", () => {
    const split = withCustomSplit(draft({ splitMode: "custom" }), {
      splitBy: "parts",
      percents: {},
      amounts: {},
      parts: { u1: "2", x1: "1", u2: "0" },
      typedIn: "parts",
    });
    const { body, errors } = create(split);
    expect(errors).toEqual({});
    expect(body).toMatchObject({
      splitMode: "custom",
      shareAmounts: [
        { userId: "u1", amountMinor: 6667 },
        { participantId: "x1", amountMinor: 3333 },
      ],
    });
    expect(body).not.toHaveProperty("shares");
  });

  it("refuses parts that are not whole numbers on shareAmounts", () => {
    const split = withCustomSplit(draft({ splitMode: "custom" }), {
      splitBy: "parts",
      percents: {},
      amounts: {},
      parts: { u1: "1.5", x1: "1" },
      typedIn: "parts",
    });
    const { body, errors } = create(split);
    expect(body).toBeUndefined();
    expect(errors.shareAmounts).toBe(m.cost_share_parts_invalid());
  });
});

describe("creating: another currency", () => {
  const eur = (over: Partial<CostDraft> = {}) =>
    draft({ currency: "EUR", amount: "100.00", ...over });

  it("sends the rate when it was typed last", () => {
    expect(create(eur({ exchange: withRate("0,9432") })).body).toMatchObject({
      exchangeRate: "0.9432",
    });
  });

  it("sends the converted amount when that was typed last", () => {
    const { body } = create(eur({ exchange: withConverted("94.33") }));
    expect(body).toMatchObject({ convertedAmountMinor: 9433 });
    expect(body).not.toHaveProperty("exchangeRate");
  });

  it("sends none when nothing is typed: the entry then does not count", () => {
    const { body } = create(eur());
    expect(body).not.toHaveProperty("exchangeRate");
    expect(body).not.toHaveProperty("convertedAmountMinor");
  });

  it("sends none for the household's own currency, whatever the fields hold", () => {
    const { body } = create(
      draft({ currency: "CHF", exchange: withRate("0.9432") }),
    );
    expect(body).not.toHaveProperty("exchangeRate");
  });

  it("names the field of a rate that cannot be", () => {
    const { body, errors } = create(eur({ exchange: withRate("abc") }));
    expect(body).toBeUndefined();
    expect(errors.exchangeRate).toBeTruthy();
  });

  it("names the field of a converted amount that is zero", () => {
    const { errors } = create(eur({ exchange: withConverted("0") }));
    expect(errors.convertedAmountMinor).toBe(
      m.cost_exchange_converted_positive(),
    );
  });
});

describe("changing: who paid", () => {
  it("sends nothing for an entry nobody touched, several payers included", () => {
    const e = sixtyForty();
    const d = draftFromEntry(e, PEOPLE, "CHF");
    expect(d.payerMode).toBe("several");
    expect(update(d, e).body).toEqual({});
  });

  it("sends payers when a payer's amount changed", () => {
    const e = sixtyForty();
    let d = draftFromEntry(e, PEOPLE, "CHF");
    d = {
      ...d,
      payers: withPayerInput(d.payers, "u1", "70.00", {
        amountMinor: 10000,
        ids: PEOPLE,
        currency: "CHF",
      }),
    };
    d = {
      ...d,
      payers: withPayerInput(d.payers, "u2", "30.00", {
        amountMinor: 10000,
        ids: PEOPLE,
        currency: "CHF",
      }),
    };
    expect(update(d, e).body).toEqual({
      payers: [
        { userId: "u1", amountMinor: 7000 },
        { userId: "u2", amountMinor: 3000 },
      ],
    });
  });

  it("sends payers again, scaled, when the amount of a several-payer entry changed", () => {
    const e = sixtyForty();
    const d = { ...draftFromEntry(e, PEOPLE, "CHF"), amount: "200.00" };
    expect(update(d, e).body).toMatchObject({
      amountMinor: 20000,
      payers: [
        { userId: "u1", amountMinor: 12000 },
        { userId: "u2", amountMinor: 8000 },
      ],
    });
  });

  it("makes one person the only payer with a payers list of one, not paidByUserId (which is echoed)", () => {
    const e = sixtyForty();
    const d: CostDraft = {
      ...draftFromEntry(e, PEOPLE, "CHF"),
      payerMode: "one",
      paidByUserId: "u1",
    };
    expect(update(d, e).body).toEqual({
      payers: [{ userId: "u1", amountMinor: 10000 }],
    });
  });

  it("clears nobody-paid with paidByUserId null", () => {
    const e = sixtyForty();
    const d: CostDraft = {
      ...draftFromEntry(e, PEOPLE, "CHF"),
      payerMode: "one",
      paidByUserId: "",
    };
    expect(update(d, e).body).toEqual({ paidByUserId: null });
  });

  it("changes the one payer by userId or participantId", () => {
    const e = entry();
    const base = draftFromEntry(e, PEOPLE, "CHF");
    expect(update({ ...base, paidByUserId: "u2" }, e).body).toEqual({
      paidByUserId: "u2",
    });
    expect(update({ ...base, paidByUserId: "x1" }, e).body).toEqual({
      paidByParticipantId: "x1",
    });
  });

  it("sends nothing for an entry paid by one person from outside", () => {
    const e = entry({
      paidByUserId: null,
      payers: [
        {
          ...person("x1", true, "Carla"),
          amountMinor: 10000,
          convertedAmountMinor: null,
        },
      ],
    });
    const d = draftFromEntry(e, PEOPLE, "CHF");
    expect(d.paidByUserId).toBe("x1");
    expect(update(d, e).body).toEqual({});
  });

  it("reads an entry from a server before several payers as paid by the one person", () => {
    const { payers: _payers, bearers: _bearers, ...older } = entry();
    void _payers;
    void _bearers;
    const d = draftFromEntry(older, PEOPLE, "CHF");
    expect(d.payerMode).toBe("one");
    expect(d.paidByUserId).toBe("u1");
    expect(update(d, older).body).toEqual({});
  });
});

describe("changing: who bears it", () => {
  const withOutside = () =>
    entry({
      splitMode: "custom",
      customSplitBy: "amount",
      shares: [
        { userId: "u1", userName: "Anna", shareBps: 5000, amountMinor: 5000 },
      ],
      bearers: [
        {
          ...person("u1", false, "Anna"),
          shareBps: 5000,
          amountMinor: 5000,
          convertedAmountMinor: null,
        },
        {
          ...person("x1", true, "Carla"),
          shareBps: 5000,
          amountMinor: 5000,
          convertedAmountMinor: null,
        },
      ],
    });

  it("sends nothing for an entry with a person from outside that nobody touched (shares lists members only)", () => {
    const e = withOutside();
    const d = draftFromEntry(e, PEOPLE, "CHF");
    expect(d.customSplitBy).toBe("amount");
    expect(d.shareAmounts.x1).toBe("50.00");
    expect(update(d, e).body).toEqual({});
  });

  it("sends the amounts by participantId when one changed", () => {
    const e = withOutside();
    const d = draftFromEntry(e, PEOPLE, "CHF");
    const next = {
      ...d,
      shareAmounts: { ...d.shareAmounts, u1: "60.00", x1: "40.00" },
    };
    expect(update(next, e).body).toEqual({
      shareAmounts: [
        { userId: "u1", amountMinor: 6000 },
        { participantId: "x1", amountMinor: 4000 },
      ],
    });
  });

  it("sends the equal split again when the people ticked changed, naming people outside the household", () => {
    const e = entry({
      bearers: [
        {
          ...person("u1", false, "Anna"),
          shareBps: 5000,
          amountMinor: 5000,
          convertedAmountMinor: null,
        },
        {
          ...person("x1", true, "Carla"),
          shareBps: 5000,
          amountMinor: 5000,
          convertedAmountMinor: null,
        },
      ],
    });
    const d = draftFromEntry(e, PEOPLE, "CHF");
    expect(d.participants).toEqual(["u1", "x1"]);
    expect(update(d, e).body).toEqual({});
    const next = { ...d, participants: ["u1", "x1", "x2"] };
    expect(update(next, e).body).toEqual({
      splitMode: "equal",
      participantIds: ["u1"],
      outsideParticipantIds: ["x1", "x2"],
    });
  });

  it("sends the equal split again when the entry moves to a book that lacks somebody who bore it (else the server refuses the move)", () => {
    // The entry is split between u1, u2 and x1; the new book has u1 and u2 only: x1 is no longer there.
    const e = entry({
      bearers: ["u1", "u2", "x1"].map((id) => ({
        ...person(id, id === "x1", id),
        shareBps: 3333,
        amountMinor: 3333,
        convertedAmountMinor: null,
      })),
    });
    const people = ["u1", "u2"];
    const d = {
      ...draftFromEntry(e, people, "CHF"),
      bookId: "b2",
    };
    expect(d.participants).toEqual(["u1", "u2"]);
    expect(
      buildUpdateBody(d, e, people, [], { household: "CHF" }).body,
    ).toEqual({
      bookId: "b2",
      // Everybody of the new book: the server divides among the people it has, so no list is sent.
      splitMode: "equal",
    });
  });
});

describe("changing: another currency", () => {
  const eurEntry = (over: Partial<CostEntry> = {}) =>
    entry({
      currency: "EUR",
      amountMinor: 10000,
      exchangeRate: "0.9432",
      convertedAmountMinor: 9432,
      convertedCurrency: "CHF",
      ...over,
    });

  it("sends nothing for a conversion nobody touched", () => {
    const e = eurEntry();
    const d = draftFromEntry(e, PEOPLE, "CHF");
    expect(d.exchange.rate).toBe("0.9432");
    expect(update(d, e).body).toEqual({});
  });

  it("clears the conversion when the person emptied the rate", () => {
    const e = eurEntry();
    const d = { ...draftFromEntry(e, PEOPLE, "CHF"), exchange: withRate("") };
    expect(update(d, e).body).toEqual({ exchangeRate: null });
  });

  it("sends the new rate", () => {
    const e = eurEntry();
    const d = {
      ...draftFromEntry(e, PEOPLE, "CHF"),
      exchange: withRate("0.95"),
    };
    expect(update(d, e).body).toEqual({ exchangeRate: "0.95" });
  });

  it("sends the converted amount when that was typed", () => {
    const e = eurEntry();
    const d = {
      ...draftFromEntry(e, PEOPLE, "CHF"),
      exchange: withConverted("95.00"),
    };
    expect(update(d, e).body).toEqual({ convertedAmountMinor: 9500 });
  });

  it("does not send a typed rate that is the stored one again", () => {
    const e = eurEntry();
    const d = {
      ...draftFromEntry(e, PEOPLE, "CHF"),
      exchange: withRate("0.9432"),
    };
    expect(update(d, e).body).toEqual({});
  });

  it("lets the server carry the rate over when only the amount changed", () => {
    const e = eurEntry();
    const d = { ...draftFromEntry(e, PEOPLE, "CHF"), amount: "200.00" };
    expect(update(d, e).body).toEqual({ amountMinor: 20000 });
  });

  it("sends the conversion typed for a new currency", () => {
    const e = entry();
    const d = {
      ...draftFromEntry(e, PEOPLE, "CHF"),
      currency: "EUR",
      exchange: withRate("0.94"),
    };
    expect(update(d, e).body).toEqual({
      currency: "EUR",
      exchangeRate: "0.94",
    });
  });

  it("never sends a conversion for the household's currency", () => {
    const e = eurEntry();
    const d = {
      ...draftFromEntry(e, PEOPLE, "CHF"),
      currency: "CHF",
      exchange: emptyExchange(),
    };
    expect(update(d, e).body).toEqual({ currency: "CHF" });
  });

  it("keeps a fuel log entry's amount and currency out of the conversion", () => {
    const e = eurEntry({ fuelLogId: "f1" });
    const d = {
      ...draftFromEntry(e, PEOPLE, "CHF"),
      amount: "999.00",
      currency: "USD",
    };
    expect(update(d, e).body).toEqual({});
  });
});
