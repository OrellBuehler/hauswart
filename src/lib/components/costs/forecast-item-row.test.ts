import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { CostForecastItem } from "#lib/api/schemas/cost-forecast.ts";
import ForecastItemRow from "./forecast-item-row.svelte";

const device: CostForecastItem = {
  source: "replacement",
  ref: "a1",
  title: "Kühlschrank",
  payee: null,
  area: "replacement",
  category: null,
  state: "counted",
  duplicateOf: null,
  choice: null,
  basis: "expected",
  basedOn: null,
  currency: "CHF",
  amountMinor: 90000,
  payments: [{ date: "2027-03-01", amountMinor: 90000, certain: false }],
  totalMinor: 90000,
  assetId: "a1",
  assetName: "Kühlschrank",
  entryId: null,
  life: {
    since: "2017-03-01",
    years: 10,
    entered: false,
    until: "2027-03-01",
  },
};

const html = (over: Partial<CostForecastItem>, may = true) =>
  render(ForecastItemRow as never, {
    props: {
      item: { ...device, ...over },
      onchoose: may ? () => {} : undefined,
      onedit: may ? () => {} : undefined,
    } as never,
  }).body.replace(/[\u00a0\u202f]/g, " ");

describe("ForecastItemRow", () => {
  it("shows the amount, what it is based on and the life of the device", () => {
    const body = html({});
    expect(body).toContain('href="/assets/a1"');
    expect(body).toContain("CHF 900.00");
    expect(body).toContain("Geschätzt nach dem eingetragenen Betrag");
    expect(body).toContain("hält üblicherweise 10 Jahre");
    expect(body).toContain("Aktionen für Kühlschrank");
  });

  it("asks for a price that is missing", () => {
    const missing = {
      state: "no_amount",
      amountMinor: null,
      totalMinor: 0,
      basis: "unknown",
    } as const;
    expect(html(missing)).toContain("Preis eintragen");
    expect(html(missing, false)).not.toContain("Preis eintragen");
  });

  it("shows the price of a device that may fail any day, though nothing is dated", () => {
    expect(html({ state: "possible", payments: [], totalMinor: 0 })).toContain(
      "CHF 900.00",
    );
  });

  it("says why a line does not count and lets the household decide otherwise", () => {
    const duplicate = {
      state: "duplicate",
      duplicateOf: { source: "task", ref: "t1", title: "Kühlschrank ersetzen" },
    } as const;
    const body = html(duplicate);
    expect(body).toContain("Schon enthalten in «Kühlschrank ersetzen»");
    expect(body).toContain("Trotzdem zählen");
    expect(html({ state: "excluded" })).toContain("Wieder mitzählen");
    expect(html(duplicate, false)).not.toContain("Trotzdem zählen");
  });

  it("offers no menu to somebody who may only read", () => {
    expect(html({}, false)).not.toContain("Aktionen für");
  });
});
