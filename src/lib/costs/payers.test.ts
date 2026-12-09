import { describe, expect, it } from "vitest";
import { formatMoney } from "#lib/format-money.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  checkPayers,
  emptyPayerInputs,
  inputsOfPayers,
  mainPayer,
  payerCreate,
  payerRestFor,
  payerUpdate,
  payerView,
  severalFrom,
  shownPayerTexts,
  withPayerInput,
  withPayerRest,
  type PayerContext,
} from "./payers";

/*
 * Several payers: an amount per person that must add up to the amount of the entry. Until somebody types, the fields follow
 * the amount in the proportions the entry has (one person who pays all of it, or what its payers paid), so a corrected amount
 * does not leave a status line that says "missing" about something nobody touched.
 */

const IDS = ["a", "b", "c"];
const ctx = (
  amountMinor: number | undefined,
  currency = "CHF",
): PayerContext => ({ amountMinor, ids: IDS, currency });

describe("the fields before anybody types", () => {
  it("show the payer so far paying all of it", () => {
    expect(shownPayerTexts(severalFrom("a"), ctx(10000))).toEqual({
      a: "100.00",
    });
  });

  it("follow a corrected amount", () => {
    expect(shownPayerTexts(severalFrom("a"), ctx(8000))).toEqual({
      a: "80.00",
    });
  });

  it("show what the payers of an entry paid, scaled to the amount", () => {
    const inputs = inputsOfPayers([
      { id: "a", amountMinor: 6000 },
      { id: "b", amountMinor: 4000 },
    ]);
    expect(shownPayerTexts(inputs, ctx(10000))).toEqual({
      a: "60.00",
      b: "40.00",
    });
    expect(shownPayerTexts(inputs, ctx(20000))).toEqual({
      a: "120.00",
      b: "80.00",
    });
  });

  it("show nothing while the amount is unknown", () => {
    expect(shownPayerTexts(severalFrom("a"), ctx(undefined))).toEqual({});
    expect(shownPayerTexts(emptyPayerInputs(), ctx(10000))).toEqual({});
  });

  it("scale a refund by its size", () => {
    expect(shownPayerTexts(severalFrom("a"), ctx(-10000))).toEqual({
      a: "100.00",
    });
  });

  it("use the minor units of the currency", () => {
    expect(shownPayerTexts(severalFrom("a"), ctx(1500, "JPY"))).toEqual({
      a: "1500",
    });
  });
});

describe("typing", () => {
  it("makes what is shown theirs, so a later amount no longer moves it", () => {
    const typed = withPayerInput(severalFrom("a"), "a", "60.00", ctx(10000));
    expect(typed.typed).toBe(true);
    expect(typed.texts).toEqual({ a: "60.00" });
    expect(shownPayerTexts(typed, ctx(20000))).toEqual({ a: "60.00" });
  });

  it("keeps the other people's texts", () => {
    let inputs = withPayerInput(severalFrom("a"), "a", "60.00", ctx(10000));
    inputs = withPayerInput(inputs, "b", "40.00", ctx(10000));
    expect(inputs.texts).toEqual({ a: "60.00", b: "40.00" });
  });
});

describe("checking", () => {
  const typed = (texts: Record<string, string>) => ({
    ...emptyPayerInputs(),
    texts,
    typed: true,
  });

  it("accepts amounts that add up and lists the people who paid something", () => {
    const checked = checkPayers(
      typed({ a: "60.00", b: "40", c: "" }),
      ctx(10000),
    );
    expect(checked.error).toBeUndefined();
    expect(checked.items).toEqual([
      { userId: "a", amountMinor: 6000 },
      { userId: "b", amountMinor: 4000 },
    ]);
    expect(checked.totalMinor).toBe(10000);
  });

  it("leaves out 0 and blank", () => {
    const checked = checkPayers(
      typed({ a: "100", b: "0", c: " " }),
      ctx(10000),
    );
    expect(checked.items).toEqual([{ userId: "a", amountMinor: 10000 }]);
  });

  it("says what is missing and what is too much", () => {
    expect(payerView(typed({ a: "60.00" }), ctx(10000)).status?.text).toBe(
      m.cost_share_amounts_missing({ amount: formatMoney(4000, "CHF") }),
    );
    expect(
      payerView(typed({ a: "60.00", b: "50.00" }), ctx(10000)).status?.text,
    ).toBe(m.cost_share_amounts_over({ amount: formatMoney(1000, "CHF") }));
    const ok = payerView(typed({ a: "60.00", b: "40.00" }), ctx(10000));
    expect(ok.status).toEqual({
      tone: "ok",
      text: m.cost_share_amounts_total_ok({
        amount: formatMoney(10000, "CHF"),
      }),
    });
    expect(ok.ok).toBe(true);
  });

  it("is not ok while the amounts do not add up", () => {
    expect(payerView(typed({ a: "60.00" }), ctx(10000)).ok).toBe(false);
  });

  it("wants somebody to have paid", () => {
    expect(checkPayers(typed({}), ctx(10000)).error).toBe(
      m.cost_payers_empty(),
    );
  });

  it("refuses amounts that are not amounts, negative or too large", () => {
    expect(checkPayers(typed({ a: "x" }), ctx(10000)).invalid).toBe(true);
    expect(checkPayers(typed({ a: "-5" }), ctx(10000)).error).toBe(
      m.cost_share_amounts_negative(),
    );
    expect(
      checkPayers(typed({ a: "99999999999999" }), ctx(10000)).invalid,
    ).toBe(true);
    expect(
      payerView(typed({ a: "1.234" }), ctx(10000)).fields[0]?.invalid,
    ).toBe(true);
  });

  it("adds up to the size of a refund", () => {
    expect(
      checkPayers(typed({ a: "60.00", b: "40.00" }), ctx(-10000)).error,
    ).toBeUndefined();
  });

  it("has no status while the amount is unknown", () => {
    expect(
      payerView(typed({ a: "60.00" }), ctx(undefined)).status,
    ).toBeUndefined();
  });
});

describe("taking the rest", () => {
  const typed = (texts: Record<string, string>) => ({
    ...emptyPayerInputs(),
    texts,
    typed: true,
  });

  it("offers what is still open to a person whose field is empty", () => {
    expect(payerRestFor(typed({ a: "60.00" }), "b", ctx(10000))).toBe(4000);
    expect(payerRestFor(typed({ a: "60.00", b: "0" }), "b", ctx(10000))).toBe(
      4000,
    );
  });

  it("offers nothing to somebody who typed an amount, when nothing is open or when a field is unreadable", () => {
    expect(payerRestFor(typed({ a: "60.00", b: "5" }), "b", ctx(10000))).toBe(
      undefined,
    );
    expect(payerRestFor(typed({ a: "100.00" }), "b", ctx(10000))).toBe(
      undefined,
    );
    expect(payerRestFor(typed({ a: "x" }), "b", ctx(10000))).toBe(undefined);
    expect(payerRestFor(typed({ a: "60.00" }), "b", ctx(undefined))).toBe(
      undefined,
    );
  });

  it("fills the field", () => {
    const next = withPayerRest(typed({ a: "60.00" }), "b", ctx(10000));
    expect(next.texts).toEqual({ a: "60.00", b: "40.00" });
    expect(payerView(next, ctx(10000)).ok).toBe(true);
  });

  it("changes nothing when there is nothing to take", () => {
    const inputs = typed({ a: "100.00" });
    expect(withPayerRest(inputs, "b", ctx(10000))).toBe(inputs);
  });
});

describe("the person who paid most", () => {
  const typed = (texts: Record<string, string>) => ({
    ...emptyPayerInputs(),
    texts,
    typed: true,
  });

  it.each([
    [{ a: "40", b: "60" }, "b"],
    [{ a: "50", b: "50" }, "a"],
    [{ c: "50", b: "50" }, "b"],
    [{}, ""],
  ])("%j: %j", (texts, expected) => {
    expect(mainPayer(typed(texts), ctx(10000))).toBe(expected);
  });
});

describe("the request of a new entry", () => {
  const base = { outside: new Set(["x"]), amountMinor: 10000 };

  it("names one payer by userId, one from outside by participantId, nobody by null", () => {
    expect(
      payerCreate({ ...base, mode: "one", paidBy: "a", rows: [] }),
    ).toEqual({ paidByUserId: "a" });
    expect(
      payerCreate({ ...base, mode: "one", paidBy: "x", rows: [] }),
    ).toEqual({ paidByParticipantId: "x" });
    expect(payerCreate({ ...base, mode: "one", paidBy: "", rows: [] })).toEqual(
      { paidByUserId: null },
    );
  });

  it("sends several payers as payers", () => {
    expect(
      payerCreate({
        ...base,
        mode: "several",
        paidBy: "",
        rows: [
          { userId: "a", amountMinor: 6000 },
          { userId: "x", amountMinor: 4000 },
        ],
      }),
    ).toEqual({
      payers: [
        { userId: "a", amountMinor: 6000 },
        { participantId: "x", amountMinor: 4000 },
      ],
    });
  });

  it("sends the only person who paid among several as one payer", () => {
    expect(
      payerCreate({
        ...base,
        mode: "several",
        paidBy: "",
        rows: [{ userId: "a", amountMinor: 10000 }],
      }),
    ).toEqual({ paidByUserId: "a" });
  });
});

describe("the request of a change", () => {
  const base = { outside: new Set<string>(), amountMinor: 10000 };
  const sixtyForty = [
    { id: "a", amountMinor: 6000 },
    { id: "b", amountMinor: 4000 },
  ];
  const one = [{ id: "a", amountMinor: 10000 }];

  it("sends nothing for payers as they are, in either mode", () => {
    expect(
      payerUpdate(
        {
          ...base,
          mode: "several",
          paidBy: "",
          rows: [
            { userId: "b", amountMinor: 4000 },
            { userId: "a", amountMinor: 6000 },
          ],
        },
        sixtyForty,
      ),
    ).toEqual({});
    expect(
      payerUpdate({ ...base, mode: "one", paidBy: "a", rows: [] }, one),
    ).toEqual({});
  });

  it("sends changed payers", () => {
    expect(
      payerUpdate(
        {
          ...base,
          mode: "several",
          paidBy: "",
          rows: [
            { userId: "a", amountMinor: 7000 },
            { userId: "b", amountMinor: 3000 },
          ],
        },
        sixtyForty,
      ),
    ).toEqual({
      payers: [
        { userId: "a", amountMinor: 7000 },
        { userId: "b", amountMinor: 3000 },
      ],
    });
  });

  it("turns a single payer into several", () => {
    expect(
      payerUpdate(
        {
          ...base,
          mode: "several",
          paidBy: "",
          rows: [
            { userId: "a", amountMinor: 6000 },
            { userId: "b", amountMinor: 4000 },
          ],
        },
        one,
      ),
    ).toEqual({
      payers: [
        { userId: "a", amountMinor: 6000 },
        { userId: "b", amountMinor: 4000 },
      ],
    });
  });

  it("makes one person the only payer of an entry that has several as payers of one (an echoed paidByUserId would change nothing)", () => {
    expect(
      payerUpdate({ ...base, mode: "one", paidBy: "a", rows: [] }, sixtyForty),
    ).toEqual({ payers: [{ userId: "a", amountMinor: 10000 }] });
  });

  it("clears the payer of an entry with several payers with null", () => {
    expect(
      payerUpdate({ ...base, mode: "one", paidBy: "", rows: [] }, sixtyForty),
    ).toEqual({ paidByUserId: null });
  });

  it("changes the one payer, and clears it", () => {
    expect(
      payerUpdate({ ...base, mode: "one", paidBy: "b", rows: [] }, one),
    ).toEqual({ paidByUserId: "b" });
    expect(
      payerUpdate({ ...base, mode: "one", paidBy: "", rows: [] }, one),
    ).toEqual({ paidByUserId: null });
    expect(
      payerUpdate({ ...base, mode: "one", paidBy: "a", rows: [] }, []),
    ).toEqual({ paidByUserId: "a" });
  });

  it("names a person from outside by participantId", () => {
    expect(
      payerUpdate(
        {
          ...base,
          outside: new Set(["x"]),
          mode: "one",
          paidBy: "x",
          rows: [],
        },
        one,
      ),
    ).toEqual({ paidByParticipantId: "x" });
  });
});
