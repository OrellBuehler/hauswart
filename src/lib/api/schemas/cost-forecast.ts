import { z } from "zod";
import {
  COST_FORECAST_AREAS,
  COST_FORECAST_BASES,
  COST_FORECAST_CHOICES,
  COST_FORECAST_SOURCES,
  COST_FORECAST_STATES,
} from "../enums";
import { dateSchema } from "./common";
import { costCategorySchema } from "./costs";

export const costForecastSourceSchema = z.enum(COST_FORECAST_SOURCES);
export const costForecastAreaSchema = z.enum(COST_FORECAST_AREAS);
export const costForecastChoiceValueSchema = z.enum(COST_FORECAST_CHOICES);

/** One payment of a line. */
export const costForecastPaymentSchema = z
  .object({
    /** Never before today: what is overdue is expected today. */
    date: dateSchema,
    /** Minor units of the line's `currency`; null when nobody knows. */
    amountMinor: z.number().int().nullable(),
    /** The amount is agreed (a recurring cost, a premium of the current term, a bill), not a guess. */
    certain: z.boolean(),
  })
  .meta({ id: "CostForecastPayment" });

/** The device behind a line of the source `replacement`. */
export const costForecastLifeSchema = z
  .object({
    /** The day it was installed, or else bought. */
    since: dateSchema,
    years: z.number().int(),
    /** The household entered the years; else they are what is usual for such a device. */
    entered: z.boolean(),
    /** When it reaches that age, or the day after its warranty ends when that is later. */
    until: dateSchema,
  })
  .meta({ id: "CostForecastLife" });

export const costForecastItemSchema = z
  .object({
    source: costForecastSourceSchema,
    /**
     * With `source` the identity of the line: the id of the recurring cost, the policy, the task (`bill` and `task`) or the
     * asset; for `history` an opaque key.
     */
    ref: z.string(),
    title: z.string(),
    /** Who gets the money: the payee or the insurer; null when unknown. */
    payee: z.string().nullable(),
    area: costForecastAreaSchema,
    /** The cost category, for the sources that have one. */
    category: costCategorySchema.nullable(),
    state: z.enum(COST_FORECAST_STATES),
    /** The line that has the same payment in it; only with the state `duplicate`. */
    duplicateOf: z
      .object({
        source: costForecastSourceSchema,
        ref: z.string(),
        title: z.string(),
      })
      .nullable(),
    /** What the household decided about this line (`PUT /costs/forecast/choices`); null = nothing. */
    choice: costForecastChoiceValueSchema.nullable(),
    basis: z.enum(COST_FORECAST_BASES),
    /** How many payments or completions the amount is the average of; null for every other basis. */
    basedOn: z.number().int().nullable(),
    currency: z.string(),
    /** One payment, in minor units of `currency`; the household's part in a cost book with people from outside. */
    amountMinor: z.number().int().nullable(),
    /** By date; empty for `possible`, which has no date. */
    payments: z.array(costForecastPaymentSchema),
    /** What `payments` add up to. */
    totalMinor: z.number().int(),
    assetId: z.string().nullable(),
    assetName: z.string().nullable(),
    /** The newest booked entry behind a line of the source `history`. */
    entryId: z.string().nullable(),
    life: costForecastLifeSchema.nullable(),
  })
  .meta({ id: "CostForecastItem" });
export type CostForecastItem = z.infer<typeof costForecastItemSchema>;

export const costForecastMonthSchema = z
  .object({
    /** `YYYY-MM`. */
    month: z.string(),
    /** The days of the month inside the forecast: the first and the last month are usually cut. */
    from: dateSchema,
    to: dateSchema,
    certainMinor: z.number().int(),
    estimatedMinor: z.number().int(),
  })
  .meta({ id: "CostForecastMonth" });
export type CostForecastMonth = z.infer<typeof costForecastMonthSchema>;

export const costForecastSchema = z
  .object({
    /** Today; exactly one year with `to`, so what is paid once a year is in it once. */
    from: dateSchema,
    to: dateSchema,
    /** The household's; every total is in it. */
    currency: z.string(),
    certainMinor: z.number().int(),
    estimatedMinor: z.number().int(),
    /** What the devices past their expected life would cost together; in no other total. */
    possibleMinor: z.number().int(),
    /** Every calendar month from `from` to `to`, also those without a payment. */
    months: z.array(costForecastMonthSchema),
    /** Only the areas with a counted line. */
    areas: z.array(
      z.object({
        area: costForecastAreaSchema,
        certainMinor: z.number().int(),
        estimatedMinor: z.number().int(),
      }),
    ),
    /** The next payment first; the ones without a date last. */
    items: z.array(costForecastItemSchema),
    /** Devices whose usual life is known but not since when they are in use, so nobody can say when they are due. */
    assetsWithoutDate: z.array(z.object({ id: z.string(), name: z.string() })),
  })
  .meta({ id: "CostForecast" });
export type CostForecast = z.infer<typeof costForecastSchema>;

/** `choice: null` takes the decision back. */
export const setCostForecastChoiceRequestSchema = z.strictObject({
  source: costForecastSourceSchema,
  ref: z.string().min(1).max(64),
  choice: costForecastChoiceValueSchema.nullable(),
});
export type SetCostForecastChoiceRequest = z.output<
  typeof setCostForecastChoiceRequestSchema
>;
export const costForecastChoiceSchema = z
  .object({
    source: costForecastSourceSchema,
    ref: z.string(),
    choice: costForecastChoiceValueSchema.nullable(),
  })
  .meta({ id: "CostForecastDecision" });
