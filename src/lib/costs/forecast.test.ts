import { describe, expect, it } from "vitest";
import type {
  CostForecast,
  CostForecastItem,
  CostForecastMonth,
} from "#lib/api/schemas/cost-forecast.ts";
import {
  basisText,
  certaintyOf,
  chartTop,
  firstMonth,
  forecastGroups,
  forecastItemHref,
  leftOutText,
  lifeText,
  monthPart,
  monthSummary,
  paymentsOf,
  rhythmText,
} from "./forecast";

const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");

const pay = (date: string, amountMinor: number | null, certain = true) => ({
  date,
  amountMinor,
  certain,
});

const item = (over: Partial<CostForecastItem> = {}): CostForecastItem => ({
  source: "recurring",
  ref: "r1",
  title: "Internet",
  payee: "Muster Telekom",
  area: "regular",
  category: "subscriptions",
  state: "counted",
  duplicateOf: null,
  choice: null,
  basis: "fixed",
  basedOn: null,
  currency: "CHF",
  amountMinor: 5000,
  payments: [pay("2027-01-01", 5000), pay("2027-02-01", 5000)],
  totalMinor: 10000,
  assetId: null,
  assetName: null,
  entryId: null,
  life: null,
  ...over,
});

const month = (
  key: string,
  certainMinor = 0,
  estimatedMinor = 0,
  over: Partial<CostForecastMonth> = {},
): CostForecastMonth => ({
  month: key,
  from: `${key}-01`,
  to: `${key}-28`,
  certainMinor,
  estimatedMinor,
  ...over,
});

const forecast = (over: Partial<CostForecast> = {}): CostForecast => ({
  from: "2026-12-29",
  to: "2027-12-28",
  currency: "CHF",
  certainMinor: 0,
  estimatedMinor: 0,
  possibleMinor: 0,
  months: [month("2026-12"), month("2027-01")],
  areas: [],
  items: [],
  assetsWithoutDate: [],
  ...over,
});

describe("forecastGroups", () => {
  it("puts the area and the line that cost most first, and what does not count apart", () => {
    const groups = forecastGroups(
      forecast({
        areas: [
          { area: "insurance", certainMinor: 30000, estimatedMinor: 0 },
          { area: "regular", certainMinor: 10000, estimatedMinor: 60000 },
        ],
        items: [
          item({ ref: "small", totalMinor: 10000 }),
          item({ ref: "large", totalMinor: 60000 }),
          item({ ref: "policy", area: "insurance", totalMinor: 30000 }),
          item({ ref: "old", area: "replacement", state: "possible" }),
          item({ ref: "price", area: "replacement", state: "no_amount" }),
          item({ ref: "twice", state: "duplicate" }),
          item({ ref: "out", state: "excluded" }),
          item({ ref: "eur", state: "other_currency" }),
          item({ ref: "principal", state: "not_expense" }),
        ],
      }),
    );
    expect(
      groups.areas.map((a) => [
        a.area,
        a.totalMinor,
        a.items.map((i) => i.ref),
      ]),
    ).toEqual([
      ["regular", 70000, ["large", "small"]],
      ["insurance", 30000, ["policy"]],
    ]);
    expect(groups.possible.map((i) => i.ref)).toEqual(["old"]);
    expect(groups.noAmount.map((i) => i.ref)).toEqual(["price"]);
    expect(groups.leftOut.map((i) => i.ref)).toEqual([
      "twice",
      "out",
      "eur",
      "principal",
    ]);
  });
});

describe("the months", () => {
  it("lists what is paid in one by date, without what does not count", () => {
    const f = forecast({
      items: [
        item({
          ref: "b",
          payments: [pay("2027-01-20", 100), pay("2027-02-01", 1)],
        }),
        item({ ref: "a", payments: [pay("2027-01-05", 300, false)] }),
        item({
          ref: "x",
          state: "duplicate",
          payments: [pay("2027-01-06", 1)],
        }),
      ],
    });
    expect(
      paymentsOf(f, "2027-01").map((p) => [p.item.ref, p.date, p.certain]),
    ).toEqual([
      ["a", "2027-01-05", false],
      ["b", "2027-01-20", true],
    ]);
    expect(paymentsOf(f, "2027-03")).toEqual([]);
  });

  it("opens with the first month that has a payment", () => {
    expect(firstMonth([month("2026-12"), month("2027-01", 0, 5)])).toBe(
      "2027-01",
    );
    expect(firstMonth([month("2026-12"), month("2027-01")])).toBe("2026-12");
  });

  it("draws the top line at a round amount that no month is above", () => {
    expect(chartTop([month("2027-01", 41000, 2000)])).toBe(50000);
    expect(chartTop([month("2027-01", 100000)])).toBe(100000);
    expect(chartTop([month("2027-01", 110000)])).toBe(150000);
    expect(chartTop([month("2027-01", 90100)])).toBe(100000);
    expect(chartTop([month("2027-01")])).toBe(0);
  });

  it("says which part of the first and the last month is meant", () => {
    expect(
      monthPart(
        month("2026-12", 0, 0, { from: "2026-12-29", to: "2026-12-31" }),
      ),
    ).toMatch(/^ab 29/);
    expect(monthPart(month("2027-12", 0, 0, { to: "2027-12-28" }))).toMatch(
      /^bis 28/,
    );
    expect(monthPart(month("2027-02"))).toBe("");
  });

  it("words a month with what is estimated in it", () => {
    expect(plain(monthSummary(month("2027-01", 5000), "CHF"))).toBe(
      "Januar 2027: CHF 50.00, alles fest vereinbart",
    );
    expect(plain(monthSummary(month("2027-01", 5000, 2000), "CHF"))).toBe(
      "Januar 2027: CHF 70.00, davon CHF 20.00 geschätzt",
    );
    expect(monthSummary(month("2027-01"), "CHF")).toBe(
      "Januar 2027: nichts erwartet",
    );
  });
});

describe("the words for a line", () => {
  it("tells what is agreed from what is estimated", () => {
    const estimated = [pay("2027-01-01", 5000, false)];
    const mixed = [pay("2027-01-01", 5000), pay("2027-07-01", 5000, false)];
    expect(certaintyOf(item())).toBe("certain");
    expect(certaintyOf(item({ payments: mixed }))).toBe("mixed");
    expect(certaintyOf(item({ payments: [] }))).toBe("estimated");
    expect(basisText(item())).toBe("Fest vereinbart");
    expect(basisText(item({ source: "bill" }))).toBe("Offene Rechnung");
    expect(basisText(item({ payments: mixed }))).toBe(
      "Teils geschätzt nach der heutigen Prämie",
    );
    const guess = (over: Partial<CostForecastItem>) =>
      basisText(item({ payments: estimated, ...over }));
    expect(guess({ basis: "past_payments", basedOn: 3 })).toBe(
      "Geschätzt nach den letzten 3 Zahlungen",
    );
    expect(guess({ basis: "past_costs", basedOn: 1 })).toBe(
      "Geschätzt nach den Kosten vom letzten Mal",
    );
    expect(guess({ basis: "purchase_price" })).toBe(
      "Geschätzt nach dem damaligen Kaufpreis",
    );
    expect(guess({ basis: "unknown", amountMinor: null })).toBe(
      "Preis unbekannt",
    );
  });

  it("says when it is paid", () => {
    expect(plain(rhythmText(item()))).toMatch(
      /^2 × CHF 50\.00, nächste am .*2027$/,
    );
    expect(rhythmText(item({ payments: [pay("2027-01-01", 1)] }))).toMatch(
      /^am .*2027$/,
    );
    expect(
      rhythmText(
        item({ payments: [pay("2027-01-01", 1), pay("2027-02-01", 2)] }),
      ),
    ).toMatch(/^2 Zahlungen, nächste am/);
    expect(
      rhythmText(
        item({
          source: "replacement",
          payments: [pay("2027-03-14", 90000, false)],
        }),
      ),
    ).toBe("etwa März 2027");
    expect(rhythmText(item({ payments: [] }))).toBe("");
  });

  it("says how long a device lasts and who says so", () => {
    const life = { since: "2010-03-01", years: 15, until: "2025-03-01" };
    expect(lifeText(item({ life: { ...life, entered: false } }))).toContain(
      "hält üblicherweise 15 Jahre",
    );
    expect(lifeText(item({ life: { ...life, entered: true } }))).toContain(
      "erwartete Lebensdauer 15 Jahre",
    );
    expect(lifeText(item())).toBe("");
  });

  it("says why a line does not count", () => {
    expect(
      leftOutText(
        item({
          state: "duplicate",
          duplicateOf: { source: "insurance", ref: "p", title: "Hausrat" },
        }),
      ),
    ).toBe("Schon enthalten in «Hausrat» (Versicherung)");
    expect(
      leftOutText(item({ state: "other_currency", currency: "EUR" })),
    ).toContain("EUR");
    expect(leftOutText(item({ state: "excluded" }))).not.toBe("");
    expect(leftOutText(item({ state: "not_expense" }))).not.toBe("");
    expect(leftOutText(item())).toBe("");
  });

  it("leads to where the line comes from", () => {
    const href = (over: Partial<CostForecastItem>) =>
      forecastItemHref(item({ ref: "x1", entryId: "e1", ...over }));
    expect(href({ source: "recurring" })).toBe("/costs/recurring/x1");
    expect(href({ source: "insurance" })).toBe("/insurance/x1");
    expect(href({ source: "history" })).toBe("/costs/e1");
    expect(href({ source: "replacement" })).toBe("/assets/x1");
    expect(href({ source: "task" })).toBe("/tasks/x1");
    expect(href({ source: "bill" })).toBe("/tasks/x1");
  });
});
