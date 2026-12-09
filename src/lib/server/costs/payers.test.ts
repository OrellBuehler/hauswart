import { describe, expect, it } from "vitest";
import {
  hasPayerRows,
  mainMember,
  payersOf,
  scalePayers,
  storedPayers,
} from "./payers";
import { bookEntry, convertParts, householdSpend, newLedger } from "./ledger";
import type { Roster } from "./people";
import { resolvePayers, validatePayers } from "./payers";

const member = (id: string, amountMinor: number) => ({
  userId: id,
  amountMinor,
});
const outside = (id: string, amountMinor: number) => ({
  userId: id,
  outside: true as const,
  amountMinor,
});

describe("payersOf", () => {
  it.each([
    {
      name: "nobody",
      entry: { amountMinor: 500, paidByUserId: null },
      rows: undefined,
      expected: [],
    },
    {
      name: "the member of the column paid all of it",
      entry: { amountMinor: 500, paidByUserId: "u1" },
      rows: undefined,
      expected: [member("u1", 500)],
    },
    {
      name: "a refund is a positive magnitude too",
      entry: { amountMinor: -500, paidByUserId: "u1" },
      rows: [],
      expected: [member("u1", 500)],
    },
    {
      name: "rows win over the column, in id order",
      entry: { amountMinor: 1000, paidByUserId: "u9" },
      rows: [member("u2", 400), member("u1", 600)],
      expected: [member("u1", 600), member("u2", 400)],
    },
  ])("answers $name", ({ entry, rows, expected }) => {
    expect(payersOf(entry, rows)).toEqual(expected);
  });
});

describe("storedPayers", () => {
  it.each([
    { name: "nobody", payers: [], column: null, rows: 0 },
    {
      name: "one member is the column alone",
      payers: [member("u1", 500)],
      column: "u1",
      rows: 0,
    },
    {
      name: "two members are rows and the column names who paid most",
      payers: [member("u1", 400), member("u2", 600)],
      column: "u2",
      rows: 2,
    },
    {
      name: "a tie goes to the earlier id",
      payers: [member("u2", 500), member("u1", 500)],
      column: "u1",
      rows: 2,
    },
    {
      name: "one outside person is a row and the column stays empty",
      payers: [outside("p1", 500)],
      column: null,
      rows: 1,
    },
    {
      name: "a member and an outside person: the member in the column",
      payers: [outside("p1", 900), member("u1", 100)],
      column: "u1",
      rows: 2,
    },
  ])("keeps $name", ({ payers, column, rows }) => {
    const stored = storedPayers(payers);
    expect(stored.paidByUserId).toBe(column);
    expect(stored.rows).toHaveLength(rows);
    expect(hasPayerRows(payers)).toBe(rows > 0);
  });

  it("names the main member of payers without any member as nobody", () => {
    expect(mainMember([outside("p1", 1), outside("p2", 2)])).toBeNull();
  });
});

describe("scalePayers", () => {
  it.each([
    {
      name: "60/40 of 100.00 to 50.00",
      payers: [member("a", 6000), member("b", 4000)],
      to: 5000,
      expected: [3000, 2000],
    },
    {
      name: "an odd amount: the remainder to the larger part",
      payers: [member("a", 6000), member("b", 4000)],
      to: 1001,
      expected: [601, 400],
    },
    {
      name: "thirds of 1.00 to 0.10",
      payers: [member("a", 3334), member("b", 3333), member("c", 3333)],
      to: 10,
      expected: [4, 3, 3],
    },
    {
      name: "a payer who would pay nothing is left out",
      payers: [member("a", 9999), member("b", 1)],
      to: 100,
      expected: [100],
    },
    {
      name: "growing",
      payers: [member("a", 1), member("b", 1)],
      to: 7,
      expected: [4, 3],
    },
  ])("scales $name", ({ payers, to, expected }) => {
    const scaled = scalePayers(payers, to);
    expect(scaled.map((p) => p.amountMinor)).toEqual(expected);
    expect(scaled.reduce((s, p) => s + p.amountMinor, 0)).toBe(to);
  });
});

const ordinary: Roster = {
  bookId: null,
  group: false,
  all: new Map(
    ["u1", "u2"].map((id) => [
      id,
      {
        id,
        outside: false,
        name: id,
        ownershipBps: 5000,
        archived: false,
        sortOrder: 0,
        rowId: null,
      },
    ]),
  ),
};
const group: Roster = {
  bookId: "b",
  group: true,
  all: new Map([
    [
      "u1",
      {
        id: "u1",
        outside: false,
        name: "Anna",
        ownershipBps: 5000,
        archived: false,
        sortOrder: 0,
        rowId: "r1",
      },
    ],
    [
      "p1",
      {
        id: "p1",
        outside: true,
        name: "Carla",
        ownershipBps: 0,
        archived: false,
        sortOrder: 1,
        rowId: "p1",
      },
    ],
    [
      "p2",
      {
        id: "p2",
        outside: true,
        name: "Dario",
        ownershipBps: 0,
        archived: true,
        sortOrder: 2,
        rowId: "p2",
      },
    ],
  ]),
};

const fieldOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return Object.keys(
      ((err as { details?: { body?: { fieldErrors?: object } } }).details?.body
        ?.fieldErrors ?? {}) as object,
    )[0];
  }
  return "none";
};

describe("resolvePayers", () => {
  it.each([
    {
      name: "says nothing: undefined",
      roster: ordinary,
      request: {},
      expected: undefined,
    },
    {
      name: "null: nobody paid",
      roster: ordinary,
      request: { paidByUserId: null },
      expected: [],
    },
    {
      name: "one member paid all",
      roster: ordinary,
      request: { paidByUserId: "u1" },
      expected: [member("u1", 1000)],
    },
    {
      name: "an outside person paid all",
      roster: group,
      request: { paidByParticipantId: "p1" },
      expected: [outside("p1", 1000)],
    },
    {
      name: "payers 60/40",
      roster: ordinary,
      request: {
        payers: [
          { userId: "u2", amountMinor: 400 },
          { userId: "u1", amountMinor: 600 },
        ],
      },
      expected: [member("u1", 600), member("u2", 400)],
    },
  ])("takes a request that $name", ({ roster, request, expected }) => {
    expect(resolvePayers(roster, request, 1000)).toEqual(expected);
  });

  it("takes the magnitude of a refund", () => {
    expect(resolvePayers(ordinary, { paidByUserId: "u1" }, -1000)).toEqual([
      member("u1", 1000),
    ]);
    expect(
      resolvePayers(
        ordinary,
        { payers: [{ userId: "u1", amountMinor: 1000 }] },
        -1000,
      ),
    ).toEqual([member("u1", 1000)]);
  });

  it.each([
    {
      name: "payers that do not add up",
      roster: ordinary,
      request: {
        payers: [
          { userId: "u1", amountMinor: 600 },
          { userId: "u2", amountMinor: 300 },
        ],
      },
      field: "payers",
    },
    {
      name: "a payer twice",
      roster: ordinary,
      request: {
        payers: [
          { userId: "u1", amountMinor: 500 },
          { userId: "u1", amountMinor: 500 },
        ],
      },
      field: "payers",
    },
    {
      name: "a payer who is no member",
      roster: ordinary,
      request: { payers: [{ userId: "x", amountMinor: 1000 }] },
      field: "payers",
    },
    {
      name: "an outside payer in an ordinary book",
      roster: ordinary,
      request: { payers: [{ participantId: "p1", amountMinor: 1000 }] },
      field: "payers",
    },
    {
      name: "an unknown paidByUserId",
      roster: ordinary,
      request: { paidByUserId: "x" },
      field: "paidByUserId",
    },
    {
      name: "a paidByParticipantId in an ordinary book",
      roster: ordinary,
      request: { paidByParticipantId: "p1" },
      field: "paidByParticipantId",
    },
    {
      name: "a member the group does not have",
      roster: group,
      request: { paidByUserId: "u9" },
      field: "paidByUserId",
    },
    {
      name: "an archived person",
      roster: group,
      request: { paidByParticipantId: "p2" },
      field: "paidByParticipantId",
    },
    {
      name: "payers and paidByUserId together",
      roster: ordinary,
      request: {
        paidByUserId: "u1",
        payers: [{ userId: "u1", amountMinor: 1000 }],
      },
      field: "payers",
    },
    {
      name: "paidByUserId and paidByParticipantId together",
      roster: group,
      request: { paidByUserId: "u1", paidByParticipantId: "p1" },
      field: "paidByParticipantId",
    },
  ])("refuses $name", ({ roster, request, field }) => {
    expect(fieldOf(() => resolvePayers(roster, request, 1000))).toBe(field);
  });

  it("lets an entry keep its archived person", () => {
    expect(
      resolvePayers(
        group,
        { paidByParticipantId: "p2" },
        1000,
        new Set(["p2"]),
      ),
    ).toEqual([outside("p2", 1000)]);
  });

  it("validatePayers needs positive whole amounts", () => {
    expect(
      fieldOf(() =>
        validatePayers(
          ordinary,
          [
            { userId: "u1", amountMinor: 0 },
            { userId: "u2", amountMinor: 1000 },
          ],
          1000,
        ),
      ),
    ).toBe("payers");
    expect(
      fieldOf(() =>
        validatePayers(
          ordinary,
          [
            { userId: "u1", amountMinor: 1.5 },
            { userId: "u2", amountMinor: 998.5 },
          ],
          1000,
        ),
      ),
    ).toBe("payers");
  });
});

describe("the ledger with several payers", () => {
  const entry = {
    amountMinor: 10000,
    splitMode: "equal" as const,
    paidByUserId: "u1",
  };
  const half = [
    { userId: "u1", shareBps: 5000, shareMinor: null },
    { userId: "u2", shareBps: 5000, shareMinor: null },
  ];

  it("credits both payers what they paid (60/40 of 100.00 shared equally)", () => {
    const ledger = newLedger();
    bookEntry(ledger, entry, half, [member("u1", 6000), member("u2", 4000)]);
    expect(Object.fromEntries(ledger.paid)).toEqual({ u1: 6000, u2: 4000 });
    expect(Object.fromEntries(ledger.share)).toEqual({ u1: 5000, u2: 5000 });
  });

  it("books a refund the other way round", () => {
    const ledger = newLedger();
    bookEntry(ledger, { ...entry, amountMinor: -10000 }, half, [
      member("u1", 6000),
      member("u2", 4000),
    ]);
    expect(Object.fromEntries(ledger.paid)).toEqual({ u1: -6000, u2: -4000 });
  });

  it("counts an entry without any payer as unassigned", () => {
    const ledger = newLedger();
    bookEntry(ledger, { ...entry, paidByUserId: null }, half, []);
    expect(ledger.unassigned).toBe(1);
    expect(ledger.paid.size).toBe(0);
  });

  it("books what an outside person paid under their own id", () => {
    const ledger = newLedger();
    bookEntry(ledger, entry, half, [outside("p1", 10000)]);
    expect(Object.fromEntries(ledger.paid)).toEqual({ p1: 10000 });
  });
});

describe("the ledger with a conversion", () => {
  const half = [
    { userId: "u1", shareBps: 5000, shareMinor: null },
    { userId: "u2", shareBps: 5000, shareMinor: null },
  ];

  it.each([
    { name: "even", own: 10000, base: 9432, paid: 9432, parts: [4716, 4716] },
    {
      name: "odd: the remainder goes to the earlier id",
      own: 10001,
      base: 9433,
      paid: 9433,
      parts: [4717, 4716],
    },
    {
      name: "a refund",
      own: -10000,
      base: -9432,
      paid: -9432,
      parts: [-4716, -4716],
    },
  ])(
    "books $name by the converted amount, parts adding up exactly",
    ({ own, base, paid, parts }) => {
      const ledger = newLedger();
      bookEntry(
        ledger,
        {
          amountMinor: own,
          splitMode: "equal",
          paidByUserId: "u1",
          householdMinor: base,
        },
        half,
      );
      expect(ledger.paid.get("u1")).toBe(paid);
      expect([ledger.share.get("u1"), ledger.share.get("u2")]).toEqual(parts);
      expect(
        (ledger.share.get("u1") ?? 0) + (ledger.share.get("u2") ?? 0),
      ).toBe(paid);
    },
  );

  it("splits payers of a converted entry in proportion, adding up to the converted amount", () => {
    const ledger = newLedger();
    bookEntry(
      ledger,
      {
        amountMinor: 10000,
        splitMode: "equal",
        paidByUserId: "u1",
        householdMinor: 9433,
      },
      half,
      [member("u1", 6000), member("u2", 4000)],
    );
    const paid = [ledger.paid.get("u1"), ledger.paid.get("u2")];
    expect(paid).toEqual([5660, 3773]);
    expect((paid[0] ?? 0) + (paid[1] ?? 0)).toBe(9433);
  });

  it("convertParts follows the sign of the target and always adds up", () => {
    expect(convertParts([5000, 5000], 101)).toEqual([51, 50]);
    expect(convertParts([5000, 5000], -101)).toEqual([-51, -50]);
    expect(convertParts([3, 1], 0)).toEqual([0, 0]);
    expect(convertParts([], 500)).toEqual([]);
  });
});

describe("householdSpend", () => {
  const entry = {
    amountMinor: 10000,
    splitMode: "equal" as const,
    paidByUserId: "u1",
  };
  const shares = [
    { userId: "p1", outside: true as const, shareBps: 2500, shareMinor: null },
    { userId: "p2", outside: true as const, shareBps: 2500, shareMinor: null },
    { userId: "u1", shareBps: 2500, shareMinor: null },
    { userId: "u2", shareBps: 2500, shareMinor: null },
  ];

  it("is the whole amount in an ordinary book", () => {
    expect(householdSpend(entry, shares, false)).toBe(10000);
  });

  it("is what the household's members bear in a group book", () => {
    expect(householdSpend(entry, shares, true)).toBe(5000);
  });

  it("is what the members bear of the converted amount (the odd cent goes to the earlier id, here an outside person)", () => {
    expect(
      householdSpend({ ...entry, householdMinor: 9433 }, shares, true),
    ).toBe(4716);
  });

  it("gives the odd cent to a member when the member's id is the earlier one", () => {
    const memberFirst = [
      { userId: "a1", shareBps: 5000, shareMinor: null },
      {
        userId: "z1",
        outside: true as const,
        shareBps: 5000,
        shareMinor: null,
      },
    ];
    expect(
      householdSpend({ ...entry, householdMinor: 9433 }, memberFirst, true),
    ).toBe(4717);
  });

  it("is all of an entry that is not split", () => {
    expect(householdSpend({ ...entry, splitMode: "none" }, [], true)).toBe(
      10000,
    );
  });

  it("is nothing for an entry only outside people bear", () => {
    expect(
      householdSpend(
        entry,
        [{ userId: "p1", outside: true, shareBps: 10000, shareMinor: null }],
        true,
      ),
    ).toBe(0);
  });
});
