import type { Component } from "svelte";
import { resolve } from "$app/paths";
import ReceiptIcon from "@lucide/svelte/icons/receipt";
import RefreshIcon from "@lucide/svelte/icons/refresh-cw";
import RepeatIcon from "@lucide/svelte/icons/repeat";
import ShieldIcon from "@lucide/svelte/icons/shield";
import WrenchIcon from "@lucide/svelte/icons/wrench";
import type {
  CostForecastArea,
  CostForecastSource,
  CostForecastState,
} from "#lib/api/enums.ts";
import type {
  CostForecast,
  CostForecastItem,
  CostForecastMonth,
} from "#lib/api/schemas/cost-forecast.ts";
import { monthEnd } from "#lib/dates.ts";
import { formatDay, monthName } from "#lib/format.ts";
import { formatMoney } from "#lib/format-money.ts";
import { assetHref, insuranceHref, taskHref } from "#lib/links.ts";
import { m } from "#lib/paraglide/messages.js";

export const forecastAreaLabels: Record<CostForecastArea, () => string> = {
  insurance: () => m.forecast_area_insurance(),
  regular: () => m.forecast_area_regular(),
  maintenance: () => m.forecast_area_maintenance(),
  replacement: () => m.forecast_area_replacement(),
  bills: () => m.forecast_area_bills(),
};

export const forecastAreaIcons: Record<CostForecastArea, Component> = {
  insurance: ShieldIcon,
  regular: RepeatIcon,
  maintenance: WrenchIcon,
  replacement: RefreshIcon,
  bills: ReceiptIcon,
};

export const forecastSourceLabels: Record<CostForecastSource, () => string> = {
  recurring: () => m.forecast_source_recurring(),
  insurance: () => m.forecast_source_insurance(),
  bill: () => m.forecast_source_bill(),
  history: () => m.forecast_source_history(),
  task: () => m.forecast_source_task(),
  replacement: () => m.forecast_source_replacement(),
};

/** How sure an amount is: agreed, a guess, or agreed for some of the payments only. */
export type Certainty = "certain" | "estimated" | "mixed";

export function certaintyOf(item: CostForecastItem): Certainty {
  const certain = item.payments.filter((p) => p.certain).length;
  if (certain === 0) return "estimated";
  return certain === item.payments.length ? "certain" : "mixed";
}

export type ForecastArea = {
  area: CostForecastArea;
  totalMinor: number;
  items: CostForecastItem[];
};

/** The lines of the page: what counts by area, the devices without a date or a price, and what is left out. */
export function forecastGroups(forecast: CostForecast): {
  areas: ForecastArea[];
  possible: CostForecastItem[];
  noAmount: CostForecastItem[];
  leftOut: CostForecastItem[];
} {
  const of = (...states: CostForecastState[]) =>
    forecast.items.filter((item) => states.includes(item.state));
  const counted = of("counted");
  return {
    areas: forecast.areas
      .map(({ area, certainMinor, estimatedMinor }) => ({
        area,
        totalMinor: certainMinor + estimatedMinor,
        items: counted
          .filter((item) => item.area === area)
          .sort((a, b) => b.totalMinor - a.totalMinor),
      }))
      .sort((a, b) => b.totalMinor - a.totalMinor),
    possible: of("possible"),
    noAmount: of("no_amount"),
    leftOut: of("duplicate", "excluded", "other_currency", "not_expense"),
  };
}

export type MonthPayment = {
  key: string;
  item: CostForecastItem;
  date: string;
  amountMinor: number;
  certain: boolean;
};

/** What is paid in a month (`YYYY-MM`), by date. */
export function paymentsOf(
  forecast: CostForecast,
  month: string,
): MonthPayment[] {
  return forecast.items
    .filter((item) => item.state === "counted")
    .flatMap((item) =>
      item.payments.map((payment, index) => ({
        key: `${item.source}:${item.ref}:${index}`,
        item,
        date: payment.date,
        amountMinor: payment.amountMinor ?? 0,
        certain: payment.certain,
      })),
    )
    .filter((payment) => payment.date.startsWith(month))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date, "en") || b.amountMinor - a.amountMinor,
    );
}

export const monthTotal = (month: CostForecastMonth) =>
  month.certainMinor + month.estimatedMinor;

/** The month the page opens with: the first one with a payment, or else the first. */
export function firstMonth(months: CostForecastMonth[]): string {
  return (months.find((month) => monthTotal(month) > 0) ?? months[0])!.month;
}

/** A round amount at or above the highest month: the line at the top of the chart. */
export function chartTop(months: CostForecastMonth[]): number {
  const highest = Math.max(0, ...months.map(monthTotal));
  if (highest === 0) return 0;
  const power = 10 ** Math.floor(Math.log10(highest));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10]
    .map((step) => Math.round(step * power))
    .find((top) => top >= highest)!;
}

/** "Januar 2027", of a month or a date in it. */
export function monthTitle(month: string): string {
  return `${monthName(Number(month.slice(5, 7)))} ${month.slice(0, 4)}`;
}

/** The part of a month that is inside the forecast, for the first and the last one: "ab 29. Dez. 2026". */
export function monthPart(month: CostForecastMonth): string {
  if (!month.from.endsWith("-01"))
    return m.forecast_month_from({ date: formatDay(month.from) });
  return month.to === monthEnd(month.to)
    ? ""
    : m.forecast_month_to({ date: formatDay(month.to) });
}

/** A month in words, for its column in the chart. */
export function monthSummary(
  month: CostForecastMonth,
  currency: string,
): string {
  const title = monthTitle(month.month);
  const total = monthTotal(month);
  if (total === 0) return m.forecast_month_nothing({ month: title });
  const amount = formatMoney(total, currency);
  return month.estimatedMinor === 0
    ? m.forecast_month_certain({ month: title, amount })
    : m.forecast_month_estimated({
        month: title,
        amount,
        estimated: formatMoney(month.estimatedMinor, currency),
      });
}

/** What the amount of a line is based on: "Geschätzt nach den letzten 3 Zahlungen". */
export function basisText(item: CostForecastItem): string {
  const certainty = certaintyOf(item);
  if (certainty === "certain") {
    return item.source === "bill"
      ? m.forecast_basis_bill()
      : m.forecast_certain();
  }
  const count = item.basedOn ?? 1;
  const from = {
    fixed: () => m.forecast_basis_premium(),
    expected: () => m.forecast_basis_expected(),
    past_payments: () => m.forecast_basis_past_payments({ count }),
    past_costs: () => m.forecast_basis_past_costs({ count }),
    parts: () => m.forecast_basis_parts(),
    purchase_price: () => m.forecast_basis_purchase_price(),
    unknown: () => "",
  }[item.basis]();
  if (from === "") return m.forecast_basis_unknown();
  return certainty === "mixed"
    ? m.forecast_partly_estimated_from({ from })
    : m.forecast_estimated_from({ from });
}

/** When it is paid: "12 × CHF 50.00, nächste 1. Jan. 2027". */
export function rhythmText(item: CostForecastItem): string {
  const [first] = item.payments;
  if (!first) return "";
  if (item.source === "replacement")
    return m.forecast_about({ month: monthTitle(first.date) });
  const date = formatDay(first.date);
  const count = item.payments.length;
  if (count === 1) return m.forecast_once({ date });
  return item.payments.every((p) => p.amountMinor === first.amountMinor)
    ? m.forecast_times({
        count,
        amount: formatMoney(first.amountMinor ?? 0, item.currency),
        date,
      })
    : m.forecast_payments({ count, date });
}

/** How old a device is and how long it lasts: "Seit 1. März 2010, hält üblicherweise 15 Jahre". */
export function lifeText(item: CostForecastItem): string {
  if (!item.life) return "";
  const input = {
    since: formatDay(item.life.since),
    count: item.life.years,
  };
  return item.life.entered
    ? m.forecast_life_entered(input)
    : m.forecast_life_usual(input);
}

/** Why a line is in no total. */
export function leftOutText(item: CostForecastItem): string {
  switch (item.state) {
    case "duplicate":
      return item.duplicateOf
        ? m.forecast_reason_duplicate({
            title: item.duplicateOf.title,
            source: forecastSourceLabels[item.duplicateOf.source](),
          })
        : "";
    case "excluded":
      return m.forecast_reason_excluded();
    case "other_currency":
      return m.forecast_reason_other_currency({ currency: item.currency });
    case "not_expense":
      return m.forecast_reason_not_expense();
    default:
      return "";
  }
}

/** The page a line comes from. */
export function forecastItemHref(item: CostForecastItem) {
  switch (item.source) {
    case "recurring":
      return resolve(`costs/recurring/${encodeURIComponent(item.ref)}`);
    case "insurance":
      return insuranceHref(item.ref);
    case "history":
      return resolve(`costs/${encodeURIComponent(item.entryId ?? "")}`);
    case "replacement":
      return assetHref(item.ref);
    default:
      return taskHref(item.ref);
  }
}

/** Lines the household can correct right here: what a task costs, how long a device lasts and what a new one costs. */
export function hasForecastValues(item: CostForecastItem): boolean {
  return item.source === "replacement" || item.source === "task";
}
