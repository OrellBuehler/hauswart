import { describe, expect, it } from "vitest";
import { m } from "#lib/paraglide/messages.js";
import {
  checkParts,
  checkedAmountsOf,
  customSplitError,
  customSplitView,
  MAX_PARTS,
  partsToAmounts,
  reducedParts,
  spread,
  switchedTo,
  withInput,
  type CustomSplitInputs,
  type SplitContext,
} from "./custom-split";

/*
 * Parts ("2 : 1 : 0") are a way to type a custom split: they are worked out into exact amounts and sent as `shareAmounts`,
 * the server stores amounts or percentages only. What the form shows per person is what the request carries.
 */

const THREE = ["a", "b", "c"];

const ctx = (
  amountMinor: number | undefined,
  userIds: readonly string[] = THREE,
  currency = "CHF",
): SplitContext => ({ amountMinor, userIds, currency });

const parts = (
  values: Record<string, string>,
  over: Partial<CustomSplitInputs> = {},
): CustomSplitInputs => ({
  splitBy: "parts",
  percents: {},
  amounts: {},
  parts: values,
  typedIn: "parts",
  ...over,
});

describe("partsToAmounts", () => {
  it.each<[string, { userId: string; parts: number }[], number, number[]]>([
    ["2 : 1 of 100.00", [p("a", 2), p("b", 1)], 10000, [6667, 3333]],
    ["1 : 1 of 100.00 is even", [p("a", 1), p("b", 1)], 10000, [5000, 5000]],
    [
      "an odd cent goes to the earlier id on a tie",
      [p("a", 1), p("b", 1)],
      10001,
      [5001, 5000],
    ],
    [
      "1 : 1 : 1 of 100.00",
      [p("a", 1), p("b", 1), p("c", 1)],
      10000,
      [3334, 3333, 3333],
    ],
    [
      "the ids are ordered by code unit, whatever order they come in",
      [p("b", 1), p("a", 1), p("c", 1)],
      10000,
      [3333, 3334, 3333],
    ],
    ["a single person bears all of it", [p("a", 5)], 4250, [4250]],
    ["3 : 2 of 0.10 (no cent is lost)", [p("a", 3), p("b", 2)], 10, [6, 4]],
    [
      "a person whose part comes to nothing is left out",
      [p("a", 1000000), p("b", 1)],
      1,
      [1],
    ],
  ])("%s", (_name, input, target, expected) => {
    const result = partsToAmounts(input, target);
    expect(result.map((r) => r.amountMinor)).toEqual(expected);
    expect(result.reduce((sum, r) => sum + r.amountMinor, 0)).toBe(target);
  });

  it("adds up to the amount to the cent for any proportion", () => {
    for (const target of [1, 7, 99, 10000, 33333, 123456789]) {
      for (const weights of [
        [1, 1, 1],
        [7, 2, 1],
        [1, 3, 5],
        [100, 1, 1],
      ]) {
        const result = partsToAmounts(
          weights.map((w, i) => p(THREE[i] as string, w)),
          target,
        );
        expect(result.reduce((sum, r) => sum + r.amountMinor, 0)).toBe(target);
      }
    }
  });

  function p(userId: string, parts: number) {
    return { userId, parts };
  }
});

describe("checkParts", () => {
  it("reads whole numbers, blank and 0 bear nothing", () => {
    const checked = checkParts({ a: "2", b: "1", c: "0" }, THREE, 10000);
    expect(checked.error).toBeUndefined();
    expect(checked.totalParts).toBe(3);
    expect(checked.parts).toEqual([
      { userId: "a", parts: 2 },
      { userId: "b", parts: 1 },
    ]);
    expect(checked.items).toEqual([
      { userId: "a", amountMinor: 6667 },
      { userId: "b", amountMinor: 3333 },
    ]);
    expect(checkParts({ a: "2", b: "", c: " " }, THREE, 10000).parts).toEqual([
      { userId: "a", parts: 2 },
    ]);
  });

  it.each(["1.5", "1,5", "-1", "abc", "1e3", "12345678", "1 000"])(
    "refuses %j",
    (text) => {
      const checked = checkParts({ a: text, b: "1" }, THREE, 10000);
      expect(checked.invalid).toBe(true);
      expect(checked.error).toBe(m.cost_share_parts_invalid());
      expect(checked.items).toEqual([]);
    },
  );

  it("refuses more than the most a person can take", () => {
    expect(
      checkParts({ a: String(MAX_PARTS + 1), b: "1" }, THREE, 100).invalid,
    ).toBe(true);
    expect(
      checkParts({ a: String(MAX_PARTS), b: "1" }, THREE, 100).invalid,
    ).toBe(false);
  });

  it("wants somebody to bear something", () => {
    expect(checkParts({ a: "0", b: "" }, THREE, 10000).error).toBe(
      m.cost_shares_empty(),
    );
    expect(checkParts({}, THREE, 10000).error).toBe(m.cost_shares_empty());
  });

  it("works out nothing while the amount is not known, and does not complain about that", () => {
    const checked = checkParts({ a: "2", b: "1" }, THREE, undefined);
    expect(checked.error).toBeUndefined();
    expect(checked.items).toEqual([]);
    expect(checked.targetMinor).toBeUndefined();
  });

  it("splits the size of a refund, not its sign", () => {
    expect(
      checkParts({ a: "2", b: "1" }, THREE, -10000).items.map(
        (i) => i.amountMinor,
      ),
    ).toEqual([6667, 3333]);
  });
});

describe("reducedParts", () => {
  it.each<[number[], number[] | undefined]>([
    [
      [6000, 4000],
      [3, 2],
    ],
    [
      [4250, 5750],
      [17, 23],
    ],
    [
      [5000, 5000],
      [1, 1],
    ],
    [[10000], [1]],
    [[3333, 6667], undefined],
    [[], undefined],
  ])("%j -> %j", (values, expected) => {
    expect(reducedParts(values)).toEqual(expected);
  });
});

describe("switching to parts", () => {
  const percent = (
    values: Record<string, string>,
    over: Partial<CustomSplitInputs> = {},
  ): CustomSplitInputs => ({
    splitBy: "percent",
    percents: values,
    amounts: {},
    typedIn: "percent",
    ...over,
  });

  it("starts from the proportion of the percentages where that is a small ratio", () => {
    const switched = switchedTo(
      percent({ a: "60", b: "40", c: "" }),
      "parts",
      ctx(10000),
    );
    expect(switched.splitBy).toBe("parts");
    expect(switched.parts).toEqual({ a: "3", b: "2", c: "" });
  });

  it("starts from one part each when the proportion does not reduce", () => {
    const switched = switchedTo(
      percent({ a: "33.33", b: "66.67" }),
      "parts",
      ctx(10000, ["a", "b"]),
    );
    expect(switched.parts).toEqual({ a: "1", b: "1" });
  });

  it("starts from the proportion of typed amounts", () => {
    const amounts: CustomSplitInputs = {
      splitBy: "amount",
      percents: {},
      amounts: { a: "42.50", b: "57.50" },
      typedIn: "amount",
    };
    expect(switchedTo(amounts, "parts", ctx(10000, ["a", "b"])).parts).toEqual({
      a: "17",
      b: "23",
    });
  });

  it("keeps the parts the person typed when they come back to it", () => {
    const typed = parts({ a: "2", b: "1", c: "" });
    const away = switchedTo(typed, "amount", ctx(10000));
    const back = switchedTo(away, "parts", ctx(10000));
    expect(back.parts).toEqual({ a: "2", b: "1", c: "" });
  });

  it("leaves typed parts as the amounts they come to", () => {
    const left = switchedTo(parts({ a: "2", b: "1" }), "amount", ctx(10000));
    expect(left.splitBy).toBe("amount");
    expect(left.typedIn).toBe("amount");
    expect(left.amounts).toEqual({ a: "66.67", b: "33.33", c: "" });
  });

  it("leaves parts that were only a start without changing what the person typed before", () => {
    const start = switchedTo(
      percent({ a: "60", b: "40" }),
      "parts",
      ctx(10000, ["a", "b"]),
    );
    expect(start.typedIn).toBe("percent");
    const back = switchedTo(start, "percent", ctx(10000, ["a", "b"]));
    expect(back.percents).toEqual({ a: "60", b: "40" });
    expect(back.typedIn).toBe("percent");
  });
});

describe("typing parts", () => {
  it("is theirs from then on", () => {
    const next = withInput(parts({ a: "1", b: "1" }), "a", "2", ctx(10000));
    expect(next.parts).toEqual({ a: "2", b: "1" });
    expect(next.typedIn).toBe("parts");
  });

  it("spreads everybody one part", () => {
    expect(spread(parts({ a: "5" }), ctx(10000)).parts).toEqual({
      a: "1",
      b: "1",
      c: "1",
    });
  });
});

describe("the view", () => {
  it("previews each person's part to the cent and says how many parts there are", () => {
    const view = customSplitView(parts({ a: "2", b: "1", c: "0" }), ctx(10000));
    expect(view.byParts).toBe(true);
    expect(view.ok).toBe(true);
    expect(view.previews.get("a")).toBe(6667);
    expect(view.previews.get("b")).toBe(3333);
    expect(view.previews.has("c")).toBe(false);
    expect(view.status).toEqual({
      tone: "ok",
      text: m.cost_share_parts_total({ count: 3 }),
    });
    expect(view.fields.map((f) => f.invalid)).toEqual([false, false, false]);
  });

  it("marks an unreadable field and cannot be saved", () => {
    const view = customSplitView(parts({ a: "1.5", b: "1" }), ctx(10000));
    expect(view.ok).toBe(false);
    expect(view.fields[0]?.invalid).toBe(true);
    expect(view.status?.tone).toBe("bad");
    expect(view.previews.size).toBe(0);
  });

  it("is not saveable while the amount is unknown but shows the parts", () => {
    const view = customSplitView(parts({ a: "2", b: "1" }), ctx(undefined));
    expect(view.ok).toBe(false);
    expect(view.previews.size).toBe(0);
    expect(view.status?.tone).toBe("ok");
  });
});

describe("what is sent", () => {
  it("is the amounts, checked against the amount as it stands", () => {
    const checked = checkedAmountsOf(parts({ a: "2", b: "1" }), ctx(10000));
    expect(checked.items).toEqual([
      { userId: "a", amountMinor: 6667 },
      { userId: "b", amountMinor: 3333 },
    ]);
    expect(checked.totalMinor).toBe(10000);
  });

  it("names the field the server would", () => {
    expect(customSplitError(parts({ a: "x", b: "1" }), ctx(10000))?.field).toBe(
      "shareAmounts",
    );
    expect(
      customSplitError(parts({ a: "2", b: "1" }), ctx(10000)),
    ).toBeUndefined();
  });
});
