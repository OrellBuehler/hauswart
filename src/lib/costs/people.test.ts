import { describe, expect, it } from "vitest";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import type { CostEntry } from "#lib/api/schemas/costs.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  bearersOf,
  choosablePeople,
  entryPersonIds,
  hasGroupBooks,
  idOfParty,
  isGroupBook,
  membersAsPeople,
  missingPeople,
  nameOfPerson,
  outsideIds,
  payersOf,
  peopleOf,
  personRef,
} from "./people";

const DIRECTORY = [
  { id: "u1", displayName: "Anna" },
  { id: "u2", displayName: "Ben" },
];

const participant = (
  id: string,
  name: string,
  over: Partial<NonNullable<CostBook["participants"]>[number]> = {},
) => ({
  id,
  userId: over.outside ? null : id,
  participantId: over.outside ? id : null,
  name,
  outside: false,
  archived: false,
  ...over,
});

describe("people of a book", () => {
  it("are the household's members without participants (an older server, or no book)", () => {
    expect(peopleOf(undefined, DIRECTORY)).toEqual(membersAsPeople(DIRECTORY));
    expect(peopleOf({}, DIRECTORY)).toEqual([
      { id: "u1", displayName: "Anna" },
      { id: "u2", displayName: "Ben" },
    ]);
    expect(peopleOf({ participants: [] }, DIRECTORY)).toHaveLength(2);
  });

  it("are the participants in the order the book gives them, outside people marked", () => {
    const people = peopleOf(
      {
        group: true,
        participants: [
          participant("u1", "Anna"),
          participant("x1", "Carla", { outside: true }),
          participant("x2", "Dario", { outside: true, archived: true }),
        ],
      },
      DIRECTORY,
    );
    expect(people).toEqual([
      { id: "u1", displayName: "Anna" },
      { id: "x1", displayName: "Carla", outside: true },
      { id: "x2", displayName: "Dario", outside: true, archived: true },
    ]);
    expect(outsideIds(people)).toEqual(new Set(["x1", "x2"]));
  });

  it("are the directory's members, in its order, for an ordinary book: its participants are the same people in id order", () => {
    expect(
      peopleOf(
        {
          group: false,
          participants: [participant("u2", "Ben"), participant("u1", "Anna")],
        },
        DIRECTORY,
      ).map((p) => p.id),
    ).toEqual(["u1", "u2"]);
  });

  it("gets a placeholder name for somebody without one", () => {
    const [person] = peopleOf(
      { group: true, participants: [participant("u1", "x", { name: null })] },
      DIRECTORY,
    );
    expect(person?.displayName).toBe(m.cost_person_unknown());
  });

  it("offers no archived person, except the ones an entry has", () => {
    const people = [
      { id: "u1", displayName: "Anna" },
      { id: "x2", displayName: "Dario", outside: true, archived: true },
    ];
    expect(choosablePeople(people).map((p) => p.id)).toEqual(["u1"]);
    expect(choosablePeople(people, new Set(["x2"])).map((p) => p.id)).toEqual([
      "u1",
      "x2",
    ]);
  });

  it("say who is not in a book", () => {
    expect(
      missingPeople(["u1", "x1", "u9"], [{ id: "u1", displayName: "Anna" }]),
    ).toEqual(["x1", "u9"]);
  });

  it("name a person, or say they are unknown", () => {
    const people = membersAsPeople(DIRECTORY);
    expect(nameOfPerson(people, "u2")).toBe("Ben");
    expect(nameOfPerson(people, "zz")).toBe(m.cost_person_unknown());
  });
});

describe("how a request names somebody", () => {
  it("is userId for a member and participantId for somebody outside", () => {
    const outside = new Set(["x1"]);
    expect(personRef("u1", outside)).toEqual({ userId: "u1" });
    expect(personRef("x1", outside)).toEqual({ participantId: "x1" });
  });

  it("reads the id of a party", () => {
    expect(idOfParty({ userId: "u1", participantId: null })).toBe("u1");
    expect(idOfParty({ userId: null, participantId: "x1" })).toBe("x1");
    expect(idOfParty({})).toBe("");
  });
});

describe("group books", () => {
  it("are told by group", () => {
    expect(isGroupBook({ group: true })).toBe(true);
    expect(isGroupBook({ group: false })).toBe(false);
    expect(isGroupBook({})).toBe(false);
    expect(isGroupBook(undefined)).toBe(false);
    expect(hasGroupBooks([{ group: false }, { group: true }])).toBe(true);
    expect(hasGroupBooks([{}, { group: false }])).toBe(false);
  });
});

describe("an entry's people", () => {
  const entry = {
    shares: [
      { userId: "u1", userName: "Anna", shareBps: 10000, amountMinor: 1 },
    ],
    paidByUserId: "u1",
    paidByName: "Anna",
    amountMinor: 1000,
  } as Pick<
    CostEntry,
    "shares" | "paidByUserId" | "paidByName" | "amountMinor"
  >;

  it("come from bearers and payers when the server has them", () => {
    const full = {
      ...entry,
      bearers: [
        {
          userId: null,
          participantId: "x1",
          name: "Carla",
          outside: true,
          shareBps: 10000,
          amountMinor: 1000,
          convertedAmountMinor: null,
        },
      ],
      payers: [
        {
          userId: "u2",
          participantId: null,
          name: "Ben",
          outside: false,
          amountMinor: 1000,
          convertedAmountMinor: null,
        },
      ],
    };
    expect(bearersOf(full)[0]?.participantId).toBe("x1");
    expect(payersOf(full)[0]?.userId).toBe("u2");
    expect([...entryPersonIds(full)].sort()).toEqual(["u1", "u2", "x1"]);
  });

  it("come from shares and paidByUserId for a server from before group books", () => {
    expect(bearersOf(entry)).toEqual([
      {
        userId: "u1",
        participantId: null,
        name: "Anna",
        outside: false,
        shareBps: 10000,
        amountMinor: 1,
        convertedAmountMinor: null,
      },
    ]);
    expect(payersOf(entry)).toEqual([
      {
        userId: "u1",
        participantId: null,
        name: "Anna",
        outside: false,
        amountMinor: 1000,
        convertedAmountMinor: null,
      },
    ]);
    expect(payersOf({ ...entry, paidByUserId: null })).toEqual([]);
  });
});
