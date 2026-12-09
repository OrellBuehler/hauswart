import { describe, expect, it } from "vitest";
import { newDraft, type CostDraft } from "./form";
import {
  checkPayers,
  emptyPayerInputs,
  inputsOfPayers,
  severalFrom,
} from "./payers";
import { reconcilePeople } from "./book-change";
import type { CostPerson } from "./people";

/*
 * Another book has other people: a group book its own, an ordinary one every member. The form keeps what still fits and
 * names what it dropped, instead of sending names the server refuses.
 */

const anna: CostPerson = { id: "u1", displayName: "Anna" };
const ben: CostPerson = { id: "u2", displayName: "Ben" };
const carla: CostPerson = { id: "x1", displayName: "Carla", outside: true };
const dario: CostPerson = {
  id: "x2",
  displayName: "Dario",
  outside: true,
  archived: true,
};
const household = [anna, ben];
const weekend = [anna, carla, dario];

function draft(over: Partial<CostDraft> = {}): CostDraft {
  return {
    ...newDraft({
      today: "2026-10-07",
      currency: "CHF",
      paidByUserId: "u1",
      userIds: ["u1", "u2"],
    }),
    title: "Hütte",
    amount: "100.00",
    ...over,
  };
}

const move = (
  d: CostDraft,
  from: CostPerson[],
  to: CostPerson[],
  over: Partial<Parameters<typeof reconcilePeople>[1]> = {},
) =>
  reconcilePeople(d, {
    from,
    to,
    group: to.some((p) => p.outside),
    fallbackPayer: "u1",
    isNew: true,
    ...over,
  });

describe("a book with the same people", () => {
  it("changes nothing", () => {
    const d = draft({ splitMode: "equal" });
    const result = move(d, household, household);
    expect(result.dropped).toEqual([]);
    expect(result.draft.paidByUserId).toBe("u1");
    expect(result.draft.participants).toEqual(["u1", "u2"]);
    expect(result.draft.splitMode).toBe("equal");
    expect(result.ownershipLost).toBe(false);
  });
});

describe("the payer", () => {
  it("stays when the new book has them", () => {
    expect(
      move(draft({ paidByUserId: "u2" }), household, [ben, carla]).draft
        .paidByUserId,
    ).toBe("u2");
  });

  it("falls back to the person adding the entry when the new book lacks the payer, and says so", () => {
    const result = move(draft({ paidByUserId: "u2" }), household, [
      anna,
      carla,
    ]);
    expect(result.draft.paidByUserId).toBe("u1");
    expect(result.dropped).toEqual(["u2"]);
  });

  it("is not handed to the person editing an existing entry: nobody pays it until they choose, and the note names who was dropped", () => {
    const result = move(
      draft({ paidByUserId: "u2" }),
      household,
      [anna, carla],
      { isNew: false, fallbackPayer: "u1" },
    );
    expect(result.draft.paidByUserId).toBe("");
    expect(result.dropped).toEqual(["u2"]);
  });

  it("falls back to nobody when the fallback is not in the book either", () => {
    const result = move(
      draft({ paidByUserId: "u2" }),
      household,
      [carla, dario],
      {
        fallbackPayer: "u1",
      },
    );
    expect(result.draft.paidByUserId).toBe("");
    expect(result.dropped).toEqual(["u2"]);
  });

  it("is nobody already: nothing to drop", () => {
    expect(
      move(draft({ paidByUserId: "" }), household, weekend).dropped,
    ).toEqual([]);
  });

  it("drops several payers who are not in the book, keeping the others' amounts", () => {
    const result = move(
      draft({
        payerMode: "several",
        payers: {
          texts: { u1: "60.00", u2: "40.00" },
          typed: true,
          seed: {},
        },
      }),
      household,
      [anna, carla],
    );
    expect(result.draft.payers.texts).toEqual({ u1: "60.00" });
    expect(result.dropped).toEqual(["u2"]);
  });

  it("drops a payer of the start, who paid all of it, who is gone", () => {
    const result = move(
      draft({ payerMode: "several", payers: severalFrom("u2") }),
      household,
      [anna, carla],
    );
    expect(result.draft.payers.seed).toEqual({});
    expect(result.dropped).toEqual(["u2"]);
  });

  it("does not hand the rest to a payer who stays when the amounts of an entry were not typed over: they stay as they were and the status asks", () => {
    const result = move(
      draft({
        amount: "100.01",
        payerMode: "several",
        payers: inputsOfPayers([
          { id: "u1", amountMinor: 6_001 },
          { id: "u2", amountMinor: 4_000 },
        ]),
      }),
      household,
      [anna, carla],
      { isNew: false },
    );
    expect(result.dropped).toEqual(["u2"]);
    const checked = checkPayers(result.draft.payers, {
      amountMinor: 10_001,
      ids: ["u1", "x1"],
      currency: "CHF",
    });
    expect(checked.totalMinor).toBe(6_001);
    expect(checked.error).toBeDefined();
  });

  it("keeps the amounts that follow the entry while nobody of them is dropped", () => {
    const result = move(
      draft({
        amount: "100.01",
        payerMode: "several",
        payers: inputsOfPayers([
          { id: "u1", amountMinor: 6_001 },
          { id: "u2", amountMinor: 4_000 },
        ]),
      }),
      household,
      [anna, ben, carla],
      { isNew: false },
    );
    expect(result.dropped).toEqual([]);
    expect(result.draft.payers.typed).toBe(false);
  });

  it("does not name a payer with nothing typed for them", () => {
    const result = move(
      draft({
        payerMode: "several",
        payers: { ...emptyPayerInputs(), texts: { u2: "" }, typed: true },
      }),
      household,
      [anna, carla],
    );
    expect(result.dropped).toEqual([]);
  });
});

describe("an equal split", () => {
  it("among everybody becomes among everybody of the new book, archived people left out", () => {
    const result = move(
      draft({ splitMode: "equal", participants: ["u1", "u2"] }),
      household,
      weekend,
    );
    expect(result.draft.participants).toEqual(["u1", "x1"]);
    // Ben bore it and is not in the weekend.
    expect(result.dropped).toEqual(["u2"]);
  });

  it("among some keeps those who are there and names the others", () => {
    const four = [anna, ben, carla, { id: "x3", displayName: "Eva" }];
    const result = move(
      draft({ splitMode: "equal", participants: ["u1", "x1"] }),
      four,
      [anna, ben],
    );
    expect(result.draft.participants).toEqual(["u1"]);
    expect(result.dropped).toEqual(["x1"]);
  });
});

describe("an existing entry that is split equally", () => {
  const four = [anna, ben, carla, { id: "x3", displayName: "Eva" }];

  it("does not make the people of the new book bear a household entry: it keeps who bore it", () => {
    const result = move(
      draft({ splitMode: "equal", participants: ["u1", "u2"] }),
      household,
      four,
      { isNew: false },
    );
    expect(result.draft.participants).toEqual(["u1", "u2"]);
    expect(result.dropped).toEqual([]);
  });

  it("keeps those of the old people who are in the new book and names the others", () => {
    const result = move(
      draft({ splitMode: "equal", participants: ["u1", "u2"] }),
      household,
      [anna, carla],
      { isNew: false },
    );
    expect(result.draft.participants).toEqual(["u1"]);
    expect(result.dropped).toEqual(["u2"]);
  });

  it("is a new entry's choice to make among everybody of the new book", () => {
    const result = move(
      draft({ splitMode: "equal", participants: ["u1", "u2"] }),
      household,
      four,
      { isNew: true },
    );
    expect(result.draft.participants).toEqual(["u1", "u2", "x1", "x3"]);
  });
});

describe("a custom split", () => {
  it("keeps the texts of people who are still there and names the dropped people who had one", () => {
    const result = move(
      draft({
        splitMode: "custom",
        shares: { u1: "50", u2: "50" },
        sharesTypedIn: "percent",
      }),
      household,
      [anna, carla],
    );
    expect(result.draft.shares).toEqual({ u1: "50" });
    expect(result.dropped).toEqual(["u2"]);
  });

  it("does not name a person whose text was empty", () => {
    const result = move(
      draft({
        splitMode: "custom",
        shares: { u1: "100", u2: "" },
        sharesTypedIn: "percent",
      }),
      household,
      [anna, carla],
    );
    expect(result.dropped).toEqual([]);
  });

  it("names people by the way the split is typed", () => {
    const result = move(
      draft({
        splitMode: "custom",
        customSplitBy: "parts",
        shareParts: { u1: "2", u2: "1" },
        sharesTypedIn: "parts",
      }),
      household,
      [anna, carla],
    );
    expect(result.draft.shareParts).toEqual({ u1: "2" });
    expect(result.dropped).toEqual(["u2"]);
  });

  it("starts an untouched percent split over among the new people on a new entry", () => {
    const result = move(
      draft({ splitMode: "custom", sharesTypedIn: "" }),
      household,
      weekend,
    );
    expect(Object.keys(result.draft.shares).sort()).toEqual(["u1", "x1", "x2"]);
  });
});

describe("a group book has no split by ownership", () => {
  it("goes over to an equal split among everybody of the book, and says so", () => {
    const result = move(draft({ splitMode: "ownership" }), household, weekend);
    expect(result.ownershipLost).toBe(true);
    expect(result.draft.splitMode).toBe("equal");
    expect(result.draft.participants).toEqual(["u1", "x1"]);
  });

  it("keeps the members who bore an existing entry, and no person from outside bears it", () => {
    const result = move(
      draft({ splitMode: "ownership", participants: ["u1", "u2"] }),
      household,
      [anna, ben, carla],
      { isNew: false },
    );
    expect(result.ownershipLost).toBe(true);
    expect(result.draft.splitMode).toBe("equal");
    expect(result.draft.participants).toEqual(["u1", "u2"]);
  });

  it("is no loss for an ordinary book", () => {
    expect(
      move(draft({ splitMode: "ownership" }), weekend, household).ownershipLost,
    ).toBe(false);
  });
});
