import { describe, expect, it } from "vitest";
import type { CostSplitMode } from "#lib/api/enums.ts";
import {
  customSplitView,
  withInput,
  type CustomSplitInputs,
} from "./custom-split";
import { choiceOf, splitChoices, withChoice } from "./split-choice";

const ctx = { amountMinor: 20_000, userIds: ["u1", "u2"], currency: "CHF" };
const untouched: CustomSplitInputs = {
  splitBy: "percent",
  percents: {},
  amounts: {},
  parts: {},
  typedIn: "",
};
const ownership = [
  { userId: "u1", shareBps: 7_000 },
  { userId: "u2", shareBps: 3_000 },
];
const from = (
  mode: CostSplitMode,
  over: Partial<Parameters<typeof withChoice>[1]> = {},
) => ({
  mode,
  inputs: untouched,
  participants: ["u1", "u2"],
  ownership,
  ...over,
});

describe("the ways to divide an entry", () => {
  it("are one list, with the ways of a custom split beside the others", () => {
    expect(splitChoices({ ownership: true, amounts: true })).toEqual([
      "ownership",
      "equal",
      "percent",
      "amount",
      "parts",
      "none",
    ]);
  });

  it("leave out ownership for a group book, and amounts where the server takes percentages only", () => {
    expect(splitChoices({ ownership: false, amounts: true })).not.toContain(
      "ownership",
    );
    expect(splitChoices({ ownership: true, amounts: false })).toEqual([
      "ownership",
      "equal",
      "percent",
      "none",
    ]);
  });

  it("name what an entry has", () => {
    expect(choiceOf("equal", "amount")).toBe("equal");
    expect(choiceOf("custom", "amount")).toBe("amount");
    expect(choiceOf("custom", "percent")).toBe("percent");
  });
});

describe("picking a way", () => {
  it("starts percentages from the ownership shares that were on screen", () => {
    const { mode, inputs } = withChoice("percent", from("ownership"), ctx);
    expect(mode).toBe("custom");
    expect(inputs).toMatchObject({
      splitBy: "percent",
      percents: { u1: "70", u2: "30" },
    });
  });

  it("starts amounts from what the split came to", () => {
    const { inputs } = withChoice("amount", from("ownership"), ctx);
    expect(inputs).toMatchObject({
      splitBy: "amount",
      amounts: { u1: "140.00", u2: "60.00" },
    });
  });

  it("starts from the people ticked in an equal split", () => {
    const { inputs } = withChoice(
      "percent",
      from("equal", { participants: ["u2"] }),
      ctx,
    );
    expect(inputs.percents).toEqual({ u1: "", u2: "100" });
  });

  it("comes back to what the person typed", () => {
    const typed = withInput(
      withInput({ ...untouched, splitBy: "percent" }, "u1", "25", ctx),
      "u2",
      "75",
      ctx,
    );
    const shared = withChoice("equal", from("custom", { inputs: typed }), ctx);
    expect(shared.mode).toBe("equal");
    const back = withChoice("percent", from("equal", shared), ctx);
    expect(back.inputs.percents).toEqual({ u1: "25", u2: "75" });
  });

  it("gives a split that can be saved as it is", () => {
    for (const choice of ["percent", "amount"] as const) {
      const { inputs } = withChoice(choice, from("ownership"), ctx);
      expect(customSplitView(inputs, ctx).status?.tone).toBe("ok");
    }
  });
});
