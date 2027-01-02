import { describe, expect, it } from "vitest";
import { equalShareItems, ownershipShareItems } from "./shares";

describe("the shares the server would freeze", () => {
  it("gives the remainder of an equal split to the first ids, whatever order the people come in", () => {
    expect(equalShareItems(["u3", "u1", "u2"])).toEqual([
      { userId: "u1", shareBps: 3334 },
      { userId: "u2", shareBps: 3333 },
      { userId: "u3", shareBps: 3333 },
    ]);
    expect(equalShareItems([])).toEqual([]);
  });

  it.each([
    {
      name: "weighs people by what they own",
      people: [
        { id: "u1", ownershipBps: 7_000 },
        { id: "u2", ownershipBps: 3_000 },
      ],
      shares: { u1: 7_000, u2: 3_000 },
    },
    {
      name: "brings ownership that does not add up to 100 % to the whole",
      people: [
        { id: "u1", ownershipBps: 2_000 },
        { id: "u2", ownershipBps: 2_000 },
      ],
      shares: { u1: 5_000, u2: 5_000 },
    },
    {
      name: "leaves out a person who owns nothing",
      people: [
        { id: "u1", ownershipBps: 10_000 },
        { id: "u2", ownershipBps: 0 },
      ],
      shares: { u1: 10_000 },
    },
    {
      name: "is equal when nobody owns anything",
      people: [{ id: "u1", ownershipBps: 0 }, { id: "u2" }],
      shares: { u1: 5_000, u2: 5_000 },
    },
  ])("$name", ({ people, shares }) => {
    expect(
      Object.fromEntries(
        ownershipShareItems(people).map((s) => [s.userId, s.shareBps]),
      ),
    ).toEqual(shares);
  });
});
