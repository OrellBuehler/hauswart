import type { z } from "zod";
import { zonedTimeToInstant } from "#lib/dates.ts";
import { createAssetRequestSchema } from "#lib/api/schemas/assets.ts";
import { createTaskRequestSchema } from "#lib/api/schemas/tasks.ts";
import { createAsset, createTask, type CoreContext } from "./core.ts";
import { getDB, notifications } from "./db.ts";

export const TEST_TZ = "Europe/Zurich";

/** The instant of a wall-clock time in the household zone, e.g. `at("2026-06-15", "09:30")`. */
export function at(date: string, time = "12:00"): number {
  return zonedTimeToInstant(date, time, TEST_TZ);
}

/** Monday, 2026-06-15, noon in Zurich. */
export const NOW = at("2026-06-15");

export const ctxAt = (now: number = NOW): CoreContext => ({ now });

type TaskOverrides = z.input<typeof createTaskRequestSchema>;

/** Task input as the API would hand it to the service: defaults filled in by the schema. */
export function taskInput(
  overrides: Partial<TaskOverrides> = {},
): z.output<typeof createTaskRequestSchema> {
  return createTaskRequestSchema.parse({
    title: "Filter wechseln",
    trigger: {
      v: 1,
      type: "interval",
      every: 3,
      unit: "month",
      anchor: "completion",
      startDate: "2026-06-20",
    },
    ...overrides,
  });
}

export function makeTask(
  ctx: CoreContext,
  overrides: Partial<TaskOverrides> = {},
  createdBy: string | null = null,
): Promise<{ id: string }> {
  return createTask(ctx, taskInput(overrides), createdBy);
}

export const makeAsset = (
  ctx: CoreContext,
  overrides: Partial<z.input<typeof createAssetRequestSchema>> = {},
) =>
  createAsset(
    ctx,
    createAssetRequestSchema.parse({ name: "Dishwasher", ...overrides }),
  );

export const weekly = (startDate: string, byWeekday: number[] = [1]) => ({
  v: 1 as const,
  type: "calendar" as const,
  freq: "weekly" as const,
  interval: 1,
  byWeekday,
  startDate,
});

export const everyDays = (
  every: number,
  startDate: string,
  anchor: "completion" | "schedule" = "completion",
) => ({
  v: 1 as const,
  type: "interval" as const,
  every,
  unit: "day" as const,
  anchor,
  startDate,
});

/** A notification as the server would have written it, for a person or (null) the whole household. */
export function addNotification(
  { params, ...values }: typeof notifications.$inferInsert & { params: object },
  now: number = Date.now(),
) {
  return getDB()
    .insert(notifications)
    .values({
      ...values,
      paramsJson: params as Record<string, string | number>,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })
    .returning()
    .get();
}
