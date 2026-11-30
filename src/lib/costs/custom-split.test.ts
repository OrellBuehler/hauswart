import { describe, expect, it } from "vitest";
import { MAX_COST_MINOR } from "#lib/api/schemas/costs.ts";
import { formatMoney } from "#lib/format-money.ts";
import { m } from "#lib/paraglide/messages.js";
import { sharesFromAmounts as serverSharesFromAmounts } from "#lib/server/costs/split.ts";
import {
  checkShareAmounts,
  customSplitError,
  customSplitView,
  normalized,
  restFor,
  shareAmountsStatus,
  sharesFromAmounts,
  spread,
  switchedTo,
  withInput,
  withRest,
  type CustomSplitInputs,
  type SplitContext,
} from "./custom-split";

/*
 * The same cases as the apps' CustomSplitTest.kt (mobile/shared/src/commonTest/.../costsplit), so the web and the apps
 * cannot drift apart. Two cases of the apps have no web counterpart: the web always talks to its own server, so there is
 * no "this server cannot store amounts" warning.
 */

const PEOPLE = ["u1", "u2"];
const THREE = ["u1", "u2", "u3"];

const chf = (minor: number) => formatMoney(minor, "CHF");

const ctx = (
  amountMinor: number | undefined,
  userIds: readonly string[] = PEOPLE,
  currency = "CHF",
): SplitContext => ({ amountMinor, userIds, currency });

const inputs = (over: Partial<CustomSplitInputs> = {}): CustomSplitInputs => ({
  splitBy: "percent",
  percents: {},
  amounts: {},
  typedIn: "",
  ...over,
});

const amounts = (values: Record<string, string> = {}) =>
  inputs({ splitBy: "amount", amounts: values, typedIn: "amount" });
const percents = (values: Record<string, string>) =>
  inputs({ splitBy: "percent", percents: values, typedIn: "percent" });

const type = (
  from: CustomSplitInputs,
  userId: string,
  text: string,
  amount: number | undefined,
) => withInput(from, userId, text, ctx(amount));
const switchTo = (
  from: CustomSplitInputs,
  to: string,
  amount: number | undefined,
) => switchedTo(from, to, ctx(amount));

describe("checkShareAmounts", () => {
  it("reads amounts in minor units of the currency", () => {
    const checked = checkShareAmounts(
      { u1: "33.33", u2: "66.67" },
      PEOPLE,
      10000,
      "CHF",
    );
    expect(checked.items).toEqual([
      { userId: "u1", amountMinor: 3333 },
      { userId: "u2", amountMinor: 6667 },
    ]);
    expect(checked.error).toBeUndefined();
    const yen = checkShareAmounts(
      { u1: "1'000", u2: "234" },
      PEOPLE,
      1234,
      "JPY",
    );
    expect(yen.items.map((i) => i.amountMinor)).toEqual([1000, 234]);
    expect(yen.error).toBeUndefined();
    expect(checkShareAmounts({ u1: "12.5" }, PEOPLE, 1250, "JPY").error).toBe(
      m.cost_amount_invalid({ decimals: 0 }),
    );
  });

  it("reads, spreads and completes a currency with three decimals", () => {
    const kwd = checkShareAmounts(
      { u1: "3.334", u2: "6.666" },
      PEOPLE,
      10000,
      "KWD",
    );
    expect(kwd.items.map((i) => i.amountMinor)).toEqual([3334, 6666]);
    expect(kwd.error).toBeUndefined();
    expect(
      checkShareAmounts({ u1: "1.2345" }, PEOPLE, 10000, "KWD").error,
    ).toBe(m.cost_amount_invalid({ decimals: 3 }));
    const three = ctx(10000, THREE, "KWD");
    const spreadOut = spread(inputs({ splitBy: "amount" }), three);
    expect(spreadOut.amounts).toEqual({
      u1: "3.334",
      u2: "3.333",
      u3: "3.333",
    });
    const open = withInput(spreadOut, "u3", "", three);
    expect(restFor(open, "u3", three)).toBe(3333);
    expect(withRest(open, "u3", three).amounts.u3).toBe("3.333");
    expect(customSplitView(open, three).fields[2]?.restMinor).toBe(3333);
  });

  it("takes blank or zero for bearing nothing and checks the rest", () => {
    const oneBears = checkShareAmounts(
      { u1: "", u2: "0.00" },
      [...THREE, "u4"],
      500,
      "CHF",
    );
    expect(oneBears.error).toBe(m.cost_shares_empty());
    const alone = checkShareAmounts(
      { u1: " 5. ", u2: "0" },
      PEOPLE,
      500,
      "CHF",
    );
    expect(alone.items).toEqual([{ userId: "u1", amountMinor: 500 }]);
    expect(alone.error).toBeUndefined();
    for (const text of ["abc", "1.234", "5-"]) {
      const bad = checkShareAmounts({ u1: text, u2: "5" }, PEOPLE, 500, "CHF");
      expect([text, bad.error]).toEqual([
        text,
        m.cost_amount_invalid({ decimals: 2 }),
      ]);
      expect(bad.invalid).toBe(true);
    }
  });

  it("says what is wrong with a negative or a too large part", () => {
    const negative = checkShareAmounts(
      { u1: "-5", u2: "5" },
      PEOPLE,
      500,
      "CHF",
    );
    expect(negative.error).toBe(m.cost_share_amounts_negative());
    expect(negative.invalid).toBe(true);
    // Up to 15 digits before the point are read, as the app does, and a part over the cap is too large, not unreadable.
    for (const text of ["1000000001", "999999999999999"]) {
      expect(checkShareAmounts({ u1: text }, PEOPLE, 500, "CHF").error).toBe(
        m.cost_amount_too_large({ max: chf(MAX_COST_MINOR) }),
      );
    }
    expect(
      checkShareAmounts({ u1: "1000000000000000" }, PEOPLE, 500, "CHF").error,
    ).toBe(m.cost_amount_invalid({ decimals: 2 }));
    const large = checkShareAmounts({ u1: "1000000001" }, PEOPLE, 500, "CHF");
    expect(large.error).toBe(
      m.cost_amount_too_large({ max: chf(MAX_COST_MINOR) }),
    );
    expect(large.invalid).toBe(true);
    expect(
      checkShareAmounts({ u1: "-5", u2: "x" }, PEOPLE, 500, "CHF").error,
    ).toBe(m.cost_amount_invalid({ decimals: 2 }));
  });

  it("needs the parts to add up to the absolute amount", () => {
    const short = checkShareAmounts(
      { u1: "30", u2: "60" },
      PEOPLE,
      10000,
      "CHF",
    );
    expect(short.error).toBe(
      m.cost_share_amounts_sum({ total: chf(9000), amount: chf(10000) }),
    );
    const refund = checkShareAmounts(
      { u1: "30", u2: "70" },
      PEOPLE,
      -10000,
      "CHF",
    );
    expect(refund.error).toBeUndefined();
    expect(refund.items.map((i) => i.amountMinor)).toEqual([3000, 7000]);
    const unknown = checkShareAmounts({ u1: "30" }, PEOPLE, undefined, "CHF");
    expect(unknown.error).toBeUndefined();
    expect(unknown.targetMinor).toBeUndefined();
  });

  it("reads amounts of a currency that is still being typed with two decimals", () => {
    const checked = checkShareAmounts({ u1: "5.50" }, PEOPLE, undefined, "CH");
    expect(checked.items).toEqual([{ userId: "u1", amountMinor: 550 }]);
  });
});

describe("shareAmountsStatus", () => {
  const status = (a: string, b: string, amount: number | undefined) =>
    shareAmountsStatus(
      checkShareAmounts({ u1: a, u2: b }, PEOPLE, amount, "CHF"),
      "CHF",
    );

  it.each<[string, string, number | undefined, string | undefined, string]>([
    [
      "50",
      "25",
      10000,
      m.cost_share_amounts_missing({ amount: chf(2500) }),
      "bad",
    ],
    [
      "50",
      "50.01",
      10000,
      m.cost_share_amounts_over({ amount: chf(1) }),
      "bad",
    ],
    [
      "50",
      "50",
      10000,
      m.cost_share_amounts_total_ok({ amount: chf(10000) }),
      "ok",
    ],
    ["x", "50", 10000, m.cost_amount_invalid({ decimals: 2 }), "bad"],
    ["", "", 10000, m.cost_shares_empty(), "bad"],
    ["50", "50", undefined, undefined, ""],
  ])("%s and %s of %s", (a, b, amount, text, tone) => {
    const shown = status(a, b, amount);
    expect(shown?.text).toBe(text);
    expect(shown?.tone ?? "").toBe(tone);
  });
});

describe("spread", () => {
  it("adds up to the cent and counts as typed", () => {
    const three = ctx(10000, THREE);
    const spreadOut = spread(inputs({ splitBy: "amount" }), three);
    expect(spreadOut.amounts).toEqual({
      u1: "33.34",
      u2: "33.33",
      u3: "33.33",
    });
    expect(spreadOut.typedIn).toBe("amount");
    expect(spread(amounts(), ctx(-1)).amounts).toEqual({ u1: "0.01", u2: "" });
    expect(spread(amounts(), ctx(100, THREE, "JPY")).amounts).toEqual({
      u1: "34",
      u2: "33",
      u3: "33",
    });
    expect(spread(amounts({ u1: "5" }), ctx(undefined))).toEqual(
      amounts({ u1: "5" }),
    );
    const percent = spread(inputs({ percents: { u1: "70" } }), ctx(undefined));
    expect(percent.percents).toEqual({ u1: "50", u2: "50" });
    expect(percent.typedIn).toBe("percent");
  });
});

describe("sharesFromAmounts", () => {
  // The apps' table (CustomSplitTest.kt `basisPointsFollowTheServer`), reserve rounds included.
  it.each<[number[], number[]]>([
    [
      [33333, 66667],
      [3333, 6667],
    ],
    [
      [100, 100, 100],
      [3334, 3333, 3333],
    ],
    [
      [1, 99_999_999],
      [1, 9999],
    ],
    [
      [1, 1, 999_998],
      [1, 1, 9998],
    ],
    [[4250], [10000]],
    [
      [1, 50_000_000, 50_000_000],
      [1, 5000, 4999],
    ],
    [
      [50_000_000, 1, 50_000_000],
      [5000, 1, 4999],
    ],
    [
      [3333, 3334, 3334],
      [3333, 3334, 3333],
    ],
    [
      [500_001, 499_998, 1],
      [5000, 4999, 1],
    ],
    [
      [23_691, 1, 1],
      [9998, 1, 1],
    ],
  ])("follows the server for %j", (parts, bps) => {
    const items = parts.map((amountMinor, i) => ({
      userId: `u${i + 1}`,
      amountMinor,
    }));
    const shares = sharesFromAmounts(items);
    expect(shares.map((s) => s.shareBps)).toEqual(bps);
    expect(shares.reduce((sum, s) => sum + s.shareBps, 0)).toBe(10000);
    expect(
      serverSharesFromAmounts(items).map(({ userId, shareBps }) => ({
        userId,
        shareBps,
      })),
    ).toEqual(shares);
  });

  it("orders the people by id and answers nothing for nobody", () => {
    expect(
      sharesFromAmounts([
        { userId: "u2", amountMinor: 99_999_999 },
        { userId: "u1", amountMinor: 1 },
      ]),
    ).toEqual([
      { userId: "u1", shareBps: 1 },
      { userId: "u2", shareBps: 9999 },
    ]);
    expect(sharesFromAmounts([])).toEqual([]);
  });
});

describe("switching between percent and amount", () => {
  it("turns percentages into the amounts the server would book", () => {
    const switched = switchTo(
      percents({ u1: "70", u2: "30" }),
      "amount",
      10001,
    );
    expect(switched.splitBy).toBe("amount");
    expect(switched.amounts).toEqual({ u1: "70.01", u2: "30.00" });
    expect(switched.percents).toEqual({ u1: "70", u2: "30" });
    expect(switched.typedIn).toBe("percent");
    const refund = switchTo(percents({ u1: "100" }), "amount", -2500);
    expect(refund.amounts).toEqual({ u1: "25.00", u2: "" });
  });

  it("leaves the amounts as they are for percentages that do not add up or without an amount", () => {
    expect(
      switchTo(percents({ u1: "70", u2: "20" }), "amount", 10000).amounts,
    ).toEqual({});
    const noAmount = switchTo(
      percents({ u1: "70", u2: "30" }),
      "amount",
      undefined,
    );
    expect(noAmount.splitBy).toBe("amount");
    expect(noAmount.amounts).toEqual({});
    expect(normalized(noAmount, ctx(20000)).amounts).toEqual({
      u1: "140.00",
      u2: "60.00",
    });
  });

  it("lets amounts nobody typed follow the amount of the entry", () => {
    const prefilled = switchTo(
      percents({ u1: "70", u2: "30" }),
      "amount",
      10000,
    );
    const view = customSplitView(prefilled, ctx(20000));
    expect(view.fields.map((f) => f.value)).toEqual(["140.00", "60.00"]);
    expect(view.ok).toBe(true);
    expect(customSplitError(prefilled, ctx(20000))).toBeUndefined();
    const typed = type(prefilled, "u1", "150", 20000);
    expect(typed.amounts).toEqual({ u1: "150", u2: "60.00" });
    expect(typed.typedIn).toBe("amount");
    expect(normalized(typed, ctx(30000)).amounts).toEqual({
      u1: "150",
      u2: "60.00",
    });
    expect(customSplitView(typed, ctx(30000)).status?.text).toBe(
      m.cost_share_amounts_missing({ amount: chf(9000) }),
    );
  });

  it("refills the way the person did not type into", () => {
    const typed = type(type(inputs(), "u1", "70", 10000), "u2", "30", 10000);
    const byAmount = switchTo(typed, "amount", 10000);
    expect(byAmount.amounts).toEqual({ u1: "70.00", u2: "30.00" });
    const back = switchTo(byAmount, "percent", 20000);
    expect(back.percents).toEqual({ u1: "70", u2: "30" });
    expect(switchTo(back, "amount", 20000).amounts).toEqual({
      u1: "140.00",
      u2: "60.00",
    });
  });

  it("lets the latest typing win where it converts exactly", () => {
    const percent = type(type(inputs(), "u1", "70", 10000), "u2", "30", 10000);
    const amount = type(
      type(switchTo(percent, "amount", 10000), "u1", "65", 10000),
      "u2",
      "35",
      10000,
    );
    const back = switchTo(amount, "percent", 10000);
    expect(back.percents).toEqual({ u1: "65", u2: "35" });
    expect(back.typedIn).toBe("amount");
    expect(switchTo(back, "amount", 10000).amounts).toEqual({
      u1: "65",
      u2: "35",
    });
  });

  it("keeps amounts percentages cannot hold and says so", () => {
    const typed = inputs({
      splitBy: "amount",
      percents: { u1: "50", u2: "50" },
      amounts: { u1: "333.33", u2: "666.67" },
      typedIn: "amount",
    });
    const inexact = switchTo(typed, "percent", 100000);
    expect(inexact.splitBy).toBe("percent");
    expect(inexact.percents).toEqual({ u1: "50", u2: "50" });
    expect(customSplitView(inexact, ctx(100000)).note).toBe(true);
    expect(switchTo(inexact, "amount", 100000).amounts).toEqual(typed.amounts);
    const retyped = type(type(inexact, "u1", "40", 100000), "u2", "60", 100000);
    expect(customSplitView(retyped, ctx(100000)).note).toBe(false);
    expect(switchTo(retyped, "amount", 100000).amounts).toEqual({
      u1: "400.00",
      u2: "600.00",
    });
  });

  it("keeps the way the person typed into", () => {
    const typed = inputs({
      splitBy: "percent",
      percents: { u1: "50", u2: "50" },
      amounts: { u1: "20", u2: "80" },
      typedIn: "amount",
    });
    expect(switchTo(typed, "amount", 10000).amounts).toEqual({
      u1: "20",
      u2: "80",
    });
    expect(
      switchTo({ ...typed, typedIn: "" }, "amount", 10000).amounts,
    ).toEqual({ u1: "50.00", u2: "50.00" });
    expect(switchTo(typed, "percent", 10000)).toEqual(typed);
    expect(switchTo(typed, "shares", 10000)).toEqual(typed);
  });
});

describe("the rest", () => {
  it("is offered on an empty field", () => {
    const three = ctx(10000, THREE);
    const typed = amounts({ u1: "30", u2: "", u3: "0" });
    expect(restFor(typed, "u2", three)).toBe(7000);
    expect(restFor(typed, "u3", three)).toBe(7000);
    expect(restFor(typed, "u1", three)).toBeUndefined();
    const filled = withRest(typed, "u2", three);
    expect(filled.amounts.u2).toBe("70.00");
    expect(filled.typedIn).toBe("amount");
    expect(restFor(amounts({ u1: "100" }), "u2", ctx(10000))).toBeUndefined();
    expect(restFor(amounts({ u1: "x" }), "u2", ctx(10000))).toBeUndefined();
    expect(
      restFor(amounts({ u1: "30" }), "u2", ctx(undefined)),
    ).toBeUndefined();
    expect(restFor(percents({ u1: "30" }), "u2", ctx(10000))).toBeUndefined();
    expect(withRest(typed, "u1", three)).toEqual(typed);
  });
});

describe("customSplitView", () => {
  it("shows each field for the way it is typed", () => {
    const percent = customSplitView(
      percents({ u1: "75", u2: "20" }),
      ctx(1000),
    );
    expect(percent.fields.map((f) => f.value)).toEqual(["75", "20"]);
    expect(percent.status?.text).toBe(m.cost_shares_missing({ percent: "5" }));
    expect(percent.ok).toBe(false);
    expect(percent.byAmount).toBe(false);
    expect(percent.canSpread).toBe(true);
    expect(percent.fields.every((f) => f.restMinor === undefined)).toBe(true);

    const amount = customSplitView(amounts({ u1: "7.50" }), ctx(1000));
    expect(amount.byAmount).toBe(true);
    expect(amount.fields.map((f) => f.value)).toEqual(["7.50", ""]);
    expect(amount.fields[1]?.restMinor).toBe(250);
    expect(amount.status?.text).toBe(
      m.cost_share_amounts_missing({ amount: chf(250) }),
    );
    const done = customSplitView(
      amounts({ u1: "7.50", u2: "2.50" }),
      ctx(1000),
    );
    expect(done.ok).toBe(true);
    const noAmount = customSplitView(amounts({ u1: "7.50" }), ctx(undefined));
    expect(noAmount.canSpread).toBe(false);
    expect(noAmount.ok).toBe(false);
    expect(noAmount.status).toBeUndefined();
  });

  it("shows the percent each typed amount stands for once they add up", () => {
    const view = customSplitView(
      amounts({ u1: "333.33", u2: "666.67" }),
      ctx(100000),
    );
    expect(Object.fromEntries(view.bps)).toEqual({ u1: 3333, u2: 6667 });
    expect(
      customSplitView(amounts({ u1: "333.33" }), ctx(100000)).bps.size,
    ).toBe(0);
  });
});

describe("customSplitError", () => {
  it("names the field the server would name", () => {
    expect(
      customSplitError(percents({ u1: "70", u2: "20" }), ctx(100)),
    ).toEqual({ field: "shares", message: m.cost_shares_sum({ total: "90" }) });
    expect(
      customSplitError(amounts({ u1: "0.70", u2: "0.20" }), ctx(100)),
    ).toEqual({
      field: "shareAmounts",
      message: m.cost_share_amounts_sum({ total: chf(90), amount: chf(100) }),
    });
    expect(
      customSplitError(amounts({ u1: "0.70", u2: "0.30" }), ctx(100)),
    ).toBeUndefined();
  });
});

describe("percentStatus, as the app words it", () => {
  const status = (values: Record<string, string>) =>
    customSplitView(percents(values), ctx(1000, THREE)).status?.text;

  it.each<[Record<string, string>, string]>([
    [{}, m.cost_shares_empty()],
    [{ u1: "75", u2: "20" }, m.cost_shares_missing({ percent: "5" })],
    [{ u1: "70", u2: "40" }, m.cost_shares_over({ percent: "10" })],
    [{ u1: "abc", u2: "30" }, m.cost_shares_missing({ percent: "70" })],
    [{ u1: "abc" }, m.cost_shares_invalid()],
    [{ u1: "50", u2: "50" }, m.cost_shares_total_ok()],
  ])("%j", (values, text) => {
    expect(status(values)).toBe(text);
  });
});

describe("each field says whether it can be read", () => {
  it("marks unreadable percentages and amounts, not blank or zero ones", () => {
    expect(
      customSplitView(
        percents({ u1: "abc", u2: "0", u3: "" }),
        ctx(1000, THREE),
      ).fields.map((f) => f.invalid),
    ).toEqual([true, false, false]);
    expect(
      customSplitView(
        amounts({ u1: "x", u2: "-5", u3: "5" }),
        ctx(1000, THREE),
      ).fields.map((f) => f.invalid),
    ).toEqual([true, true, false]);
  });
});
