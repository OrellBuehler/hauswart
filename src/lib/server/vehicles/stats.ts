import { and, eq, sql } from "drizzle-orm";
import type { CostCategory, FuelUnit } from "#lib/api/enums.ts";
import { householdAmount } from "#lib/costs/exchange.ts";
import { yearRange } from "#lib/server/costs/costs.ts";
import { groupBookIds } from "#lib/server/costs/people.ts";
import { groupBookSpend } from "#lib/server/costs/spend.ts";
import { dateInZone, householdTimeZone } from "#lib/server/config.ts";
import { costEntries, fuelLogs, odometerReadings } from "#lib/server/db.ts";
import { getHousehold } from "#lib/server/household/household.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import {
  getUpcomingTasks,
  type DashboardTaskRecord,
} from "#lib/server/tasks/dashboard.ts";
import {
  averageConsumption,
  pricePerUnitMinor,
  type Stretch,
} from "#lib/vehicles/fuel.ts";
import {
  distanceBetween,
  distanceByMonth,
  monthsBetween,
  round1,
} from "#lib/vehicles/stats.ts";
import { stretchesOf } from "./fuel-logs";
import { assertVehicleForRead } from "./kind";
import { odometerUnitOf } from "./summary";
import { mountedTireSet, type TireSetDetailRecord } from "./tires";

export const LAST_CONSUMPTION_VALUES = 10;
export const PRICE_TREND_FILLS = 24;
export const NEXT_TASKS = 5;

export interface VehicleStatsRecord {
  assetId: string;
  year: number | null;
  from: string | null;
  to: string | null;
  today: string;
  odometerUnit: "km" | "mi";
  distance: number;
  distanceByMonth: { month: string; distance: number }[];
  costs: {
    currency: string;
    totalMinor: number;
    count: number;
    otherCurrencyCount: number;
    byCategory: { category: CostCategory; totalMinor: number; count: number }[];
  };
  costPerDistanceMinor: number | null;
  consumption: {
    unit: FuelUnit;
    averagePer100: number | null;
    stretchCount: number;
    last: {
      fillId: string;
      date: string;
      distance: number;
      quantity: number;
      consumptionPer100: number;
    }[];
  }[];
  priceTrend: {
    fillId: string;
    date: string;
    unit: FuelUnit;
    pricePerUnitMinor: number;
  }[];
  tireSet: TireSetDetailRecord | null;
  nextTasks: DashboardTaskRecord[];
}

/**
 * A vehicle in numbers, for a year or for all time: how far it was driven (from the odometer
 * readings, in total and per month), what it cost (every cost entry of the vehicle that counts as an
 * expense, in the household currency, by category) and per distance unit, how much it uses (the
 * full-to-full stretches closed in the period: the average and the last ten) and what the fuel cost
 * per unit, the tires it runs on and its next tasks. An asset that is no vehicle has no statistics (404).
 */
export async function vehicleStats(
  ctx: ServiceContext,
  assetId: string,
  year: number | undefined,
): Promise<VehicleStatsRecord> {
  assertVehicleForRead(ctx.db, assetId);

  const { currency } = getHousehold(ctx);
  const readings = ctx.db
    .select({ date: odometerReadings.date, value: odometerReadings.value })
    .from(odometerReadings)
    .where(eq(odometerReadings.assetId, assetId))
    .all();
  const dates = readings.map((r) => r.date).sort();
  const span = year === undefined ? null : yearRange(year);
  const from = span ? span.from : (dates[0] ?? null);
  const to = span ? span.to : (dates[dates.length - 1] ?? null);
  const inPeriod = (date: string) =>
    (from === null || date >= from) && (to === null || date <= to);

  const months =
    from && to ? monthsBetween(from.slice(0, 7), to.slice(0, 7)) : [];
  const distance = from && to ? distanceBetween(readings, from, to) : 0;

  const scope = and(
    eq(costEntries.assetId, assetId),
    span ? sql`${costEntries.date} >= ${span.from}` : undefined,
    span ? sql`${costEntries.date} <= ${span.to}` : undefined,
  );
  const groups = groupBookIds(ctx);
  const entries = ctx.db
    .select({
      bookId: costEntries.bookId,
      amountMinor: costEntries.amountMinor,
      currency: costEntries.currency,
      baseAmountMinor: costEntries.baseAmountMinor,
      baseCurrency: costEntries.baseCurrency,
      category: costEntries.category,
      date: costEntries.date,
      countsAsExpense: costEntries.countsAsExpense,
    })
    .from(costEntries)
    .where(scope)
    .all();
  let total = 0;
  let count = 0;
  let otherCurrency = 0;
  const categories = new Map<
    CostCategory,
    { totalMinor: number; count: number }
  >();
  // An entry in another currency counts by the conversion frozen with it; one of a group book (people outside the
  // household) by what the household's members bear of it.
  const counted: {
    category: CostCategory;
    countsAsExpense: boolean;
    amountMinor: number;
  }[] = groupBookSpend(ctx.db, currency, scope).map((g) => ({
    category: g.category,
    countsAsExpense: g.countsAsExpense,
    amountMinor: g.spendMinor,
  }));
  for (const entry of entries) {
    // A group book's entry was counted above by what the members bear; one in another currency without a conversion has
    // no amount in the household currency to take a part of, so it is one of the rows `otherCurrencyCount` counts.
    if (groups.has(entry.bookId)) {
      if (householdAmount(entry, currency) === null) otherCurrency += 1;
      continue;
    }
    const amountMinor = householdAmount(entry, currency);
    if (amountMinor === null) {
      otherCurrency += 1;
      continue;
    }
    counted.push({
      category: entry.category,
      countsAsExpense: entry.countsAsExpense,
      amountMinor,
    });
  }
  for (const entry of counted) {
    if (!entry.countsAsExpense) continue;
    total += entry.amountMinor;
    count += 1;
    const tally = categories.get(entry.category) ?? { totalMinor: 0, count: 0 };
    tally.totalMinor += entry.amountMinor;
    tally.count += 1;
    categories.set(entry.category, tally);
  }

  const stretches = stretchesOf(ctx, assetId).filter((s) => inPeriod(s.date));
  const units = [...new Set(stretches.map((s) => s.unit))].sort();
  const consumption = units.map((unit) => {
    const own: Stretch[] = stretches.filter((s) => s.unit === unit);
    return {
      unit,
      averagePer100: averageConsumption(own),
      stretchCount: own.length,
      last: own.slice(-LAST_CONSUMPTION_VALUES).map((s) => ({
        fillId: s.fillId,
        date: s.date,
        distance: s.distance,
        quantity: s.quantity,
        consumptionPer100: s.consumptionPer100,
      })),
    };
  });

  const priceTrend = ctx.db
    .select()
    .from(fuelLogs)
    .where(and(eq(fuelLogs.assetId, assetId), eq(fuelLogs.currency, currency)))
    .all()
    .filter((f) => inPeriod(f.date))
    .sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : a.odometer - b.odometer,
    )
    .flatMap((f) => {
      const price = pricePerUnitMinor(f);
      return price === null
        ? []
        : [
            {
              fillId: f.id,
              date: f.date,
              unit: f.unit,
              pricePerUnitMinor: price,
            },
          ];
    })
    .slice(-PRICE_TREND_FILLS);

  const upcoming = await getUpcomingTasks(ctx, { assetId });
  const nextTasks = [
    ...upcoming.upcoming.overdue,
    ...upcoming.upcoming.today,
    ...upcoming.upcoming.thisWeek,
    ...upcoming.upcoming.later,
    ...upcoming.upcoming.signalBased,
  ].slice(0, NEXT_TASKS);

  return {
    assetId,
    year: year ?? null,
    from,
    to,
    today: dateInZone(ctx.now, householdTimeZone()),
    odometerUnit: odometerUnitOf(ctx.db, assetId),
    distance: round1(distance),
    distanceByMonth: distanceByMonth(readings, months).map((m) => ({
      month: m.month,
      distance: round1(m.distance),
    })),
    costs: {
      currency,
      totalMinor: total,
      count,
      otherCurrencyCount: otherCurrency,
      byCategory: [...categories]
        .map(([category, t]) => ({ category, ...t }))
        .sort(
          (a, b) =>
            b.totalMinor - a.totalMinor || a.category.localeCompare(b.category),
        ),
    },
    costPerDistanceMinor: distance > 0 ? total / distance : null,
    consumption,
    priceTrend,
    tireSet: mountedTireSet(ctx, assetId),
    nextTasks,
  };
}
