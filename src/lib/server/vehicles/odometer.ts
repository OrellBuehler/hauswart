import {
  and,
  eq,
  gt,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { z } from "zod";
import { ApiError } from "#lib/api/errors.ts";
import type { OdometerRefusalCode, OdometerSource } from "#lib/api/enums.ts";
import {
  MAX_ODOMETER_VALUE,
  type OdometerRefusalDetails,
} from "#lib/api/schemas/vehicles.ts";
import { isValidDate } from "#lib/dates.ts";
import { dateInZone, householdTimeZone } from "#lib/server/config.ts";
import {
  assets,
  fuelLogs,
  odometerReadings,
  serviceLog,
  taskCompletions,
  tireSetEvents,
  type DB,
} from "#lib/server/db.ts";
import { generateNotifications } from "#lib/server/notifications/generate.ts";
import { decodeCursor, pageOf } from "#lib/server/pagination.ts";
import {
  invalidField,
  notFound,
  type ServiceContext,
} from "#lib/server/service.ts";
import { settleSignalChanges } from "#lib/server/signals/ingest.ts";
import type { SignalChange } from "#lib/server/signals/service.ts";
import { tasksReading } from "#lib/server/signals/watch.ts";
import { evaluateTasks } from "#lib/server/tasks/evaluator.ts";
import { odometerSignalKey } from "#lib/vehicles/odometer.ts";
import { assertVehicleForRead } from "./kind";
import { syncOdometerSignal } from "./signal";
import { readingOrder } from "./summary";

type Ctx = Pick<ServiceContext, "db" | "now">;

export type OdometerRow = typeof odometerReadings.$inferSelect;

export interface OdometerInput {
  assetId: string;
  /** `YYYY-MM-DD`; not in the future. */
  date: string;
  value: number;
  source: OdometerSource;
  /** The record the reading comes from; saving the same source and record again changes that reading instead of adding one. */
  sourceId?: string | null;
  note?: string | null;
  createdBy?: string | null;
  /** Accept a value lower than the reading before (a replaced instrument cluster). */
  force?: boolean;
}

/** Which request field each kind of problem is reported on; the default is the odometer endpoint's own body. */
export interface OdometerFields {
  date: string;
  value: string;
  /** The field to blame when the asset is no vehicle; none means the request as a whole. */
  asset: string | null;
}

const OWN_FIELDS: OdometerFields = {
  date: "date",
  value: "value",
  asset: null,
};

export interface OdometerWrite {
  reading: OdometerRow;
  /** What changed in the signal the tasks read; empty when the newest value stayed. */
  changes: SignalChange[];
}

function notAVehicle(field: string | null): ApiError {
  const message = "Only vehicles have an odometer";
  return field
    ? invalidField(field, message)
    : new ApiError("invalid_request", message);
}

/**
 * The 400 for a reading that breaks the order of the readings: the usual field error (message
 * unchanged) plus `details.code`, `details.field` and the neighbouring reading in the way
 * (`OdometerRefusalDetails`), so a client never has to read the message.
 */
function outOfOrder(
  field: string,
  code: OdometerRefusalCode,
  neighbour: Pick<OdometerRow, "value" | "date">,
): ApiError {
  const message =
    code === "lower_than_previous"
      ? `Lower than the reading of ${neighbour.value} on ${neighbour.date}; send force to take it anyway`
      : `Higher than the later reading of ${neighbour.value} on ${neighbour.date}; send force to take it anyway`;
  const base = invalidField(field, message);
  const refusal: OdometerRefusalDetails = {
    code,
    field,
    reading: { value: neighbour.value, date: neighbour.date },
  };
  return new ApiError("invalid_request", base.message, {
    details: { ...(base.details as object), ...refusal },
  });
}

/**
 * The order rule of the readings, without writing anything: a value lower than the reading before (the latest one on or
 * before the date) or higher than the reading after (the first one on a later date) is the 400 on `field` (see
 * `outOfOrder`). `excludeId` leaves out the reading that is being changed.
 */
export function assertReadingInOrder(
  ctx: Pick<ServiceContext, "db">,
  { assetId, date, value }: { assetId: string; date: string; value: number },
  field: string,
  excludeId?: string,
): void {
  const neighbour = (side: SQL, direction: "asc" | "desc") =>
    ctx.db
      .select()
      .from(odometerReadings)
      .where(
        and(
          eq(odometerReadings.assetId, assetId),
          side,
          excludeId ? ne(odometerReadings.id, excludeId) : undefined,
        ),
      )
      .orderBy(...readingOrder(direction))
      .limit(1)
      .get();
  const before = neighbour(lte(odometerReadings.date, date), "desc");
  if (before && value < before.value) {
    throw outOfOrder(field, "lower_than_previous", before);
  }
  const after = neighbour(gt(odometerReadings.date, date), "asc");
  if (after && value > after.value) {
    throw outOfOrder(field, "higher_than_next", after);
  }
}

/**
 * Stores a reading and brings the signal the tasks read up to date, in one transaction (the
 * caller's, when it has one). Synchronous so completions and service log entries can write their
 * reading in their own transaction; the follow-up work (re-evaluating tasks, notifications) is
 * `settleOdometer`, which `recordOdometer` runs for you.
 *
 * A value lower than the reading before (the latest one on or before the date) or higher than the
 * reading after (the first one on a later date) is a 400 on the value field, unless `force`; its
 * `details.code` is `lower_than_previous` or `higher_than_next` (see `outOfOrder`). A reading with a
 * `sourceId` that already has one updates it.
 */
export function writeOdometer(
  ctx: Ctx,
  input: OdometerInput,
  fields: OdometerFields = OWN_FIELDS,
): OdometerWrite {
  return ctx.db.transaction((tx) => {
    const inner: Ctx = { ...ctx, db: tx as unknown as DB };
    const asset = inner.db
      .select({ kind: assets.kind })
      .from(assets)
      .where(eq(assets.id, input.assetId))
      .get();
    if (!asset) throw notFound("Asset");
    if (asset.kind !== "vehicle") throw notAVehicle(fields.asset);
    if (!isValidDate(input.date)) {
      throw invalidField(fields.date, "Expected a valid YYYY-MM-DD date");
    }
    if (input.date > dateInZone(ctx.now, householdTimeZone())) {
      throw invalidField(fields.date, "Must not be in the future");
    }
    if (
      !Number.isFinite(input.value) ||
      input.value < 0 ||
      input.value > MAX_ODOMETER_VALUE
    ) {
      throw invalidField(
        fields.value,
        `Must be a number from 0 to ${MAX_ODOMETER_VALUE}`,
      );
    }

    const existing = input.sourceId
      ? inner.db
          .select()
          .from(odometerReadings)
          .where(
            and(
              eq(odometerReadings.source, input.source),
              eq(odometerReadings.sourceId, input.sourceId),
            ),
          )
          .get()
      : undefined;

    if (!input.force) {
      assertReadingInOrder(inner, input, fields.value, existing?.id);
    }

    let reading: OdometerRow;
    if (existing) {
      reading = inner.db
        .update(odometerReadings)
        .set({
          assetId: input.assetId,
          date: input.date,
          value: input.value,
          ...(input.note === undefined ? {} : { note: input.note }),
        })
        .where(eq(odometerReadings.id, existing.id))
        .returning()
        .get();
    } else {
      reading = inner.db
        .insert(odometerReadings)
        .values({
          assetId: input.assetId,
          date: input.date,
          value: input.value,
          source: input.source,
          sourceId: input.sourceId ?? null,
          note: input.note ?? null,
          createdBy: input.createdBy ?? null,
          createdAt: new Date(ctx.now),
        })
        .returning()
        .get();
    }
    const changes = syncOdometerSignal(inner, input.assetId);
    // A reading that moved to another vehicle leaves the signal of the first one behind.
    if (existing && existing.assetId !== input.assetId) {
      changes.push(...syncOdometerSignal(inner, existing.assetId));
    }
    return { reading, changes };
  });
}

/**
 * What follows a change of readings: tasks that count on the odometer are re-evaluated (so due
 * dates and estimates move at once, not at the next tick) and what became due is announced.
 * `changes` are those `writeOdometer` returned; with them the full signal follow-up runs
 * (auto-complete rules, hint reactions), without only the re-evaluation.
 */
export async function settleOdometer(
  ctx: ServiceContext,
  assetId: string,
  changes: readonly SignalChange[] = [],
): Promise<void> {
  if (changes.length > 0) {
    await settleSignalChanges(ctx, changes);
    return;
  }
  await refreshOdometerReaders(ctx, assetId);
}

/** Re-evaluates the tasks whose trigger reads this vehicle's odometer and announces what became due. */
export async function refreshOdometerReaders(
  ctx: ServiceContext,
  assetId: string,
): Promise<void> {
  const ids = tasksReading(ctx, [odometerSignalKey(assetId)]);
  if (ids.length === 0) return;
  await evaluateTasks(ctx, ids);
  await generateNotifications(ctx);
}

/** The vehicle a completion recorded an odometer reading for, if it did. */
export function odometerAssetOfCompletion(
  ctx: Pick<ServiceContext, "db">,
  completionId: string,
): string | null {
  return (
    ctx.db
      .select({ assetId: odometerReadings.assetId })
      .from(odometerReadings)
      .where(
        and(
          eq(odometerReadings.source, "completion"),
          eq(odometerReadings.sourceId, completionId),
        ),
      )
      .get()?.assetId ?? null
  );
}

/**
 * Records an odometer reading of a vehicle and lets the tasks that count on it know. This is the
 * entry point for everything that learns the odometer on the side (fuel logs, tire changes, ...).
 */
export async function recordOdometer(
  ctx: ServiceContext,
  input: OdometerInput,
  fields: OdometerFields = OWN_FIELDS,
): Promise<OdometerRow> {
  const { reading, changes } = writeOdometer(ctx, input, fields);
  await settleOdometer(ctx, reading.assetId, changes);
  return reading;
}

function resync(
  ctx: Ctx,
  rows: readonly Pick<OdometerRow, "assetId">[],
): SignalChange[] {
  const changes: SignalChange[] = [];
  for (const assetId of new Set(rows.map((r) => r.assetId))) {
    changes.push(...syncOdometerSignal(ctx, assetId));
  }
  return changes;
}

/** Deletes a reading; the vehicle's newest one (if any) becomes the signal. */
export function removeReading(
  ctx: Ctx,
  id: string,
): { assetId: string; changes: SignalChange[] } {
  return ctx.db.transaction((tx) => {
    const inner: Ctx = { ...ctx, db: tx as unknown as DB };
    const row = inner.db
      .delete(odometerReadings)
      .where(eq(odometerReadings.id, id))
      .returning()
      .get();
    if (!row) throw notFound("Odometer reading");
    return { assetId: row.assetId, changes: resync(inner, [row]) };
  });
}

/** What a reading written on behalf of another record is called in a message. */
const OWNER_WORDS: Partial<Record<OdometerSource, string>> = {
  completion: "a task completion",
  service_log: "a service log entry",
  fuel_log: "a fuel log entry",
  tire_change: "a tire change",
};

/** Whether the record a reading was written for still exists (a deleted task takes its completions, not their readings). */
function ownerExists(
  db: Pick<DB, "select">,
  source: OdometerSource,
  sourceId: string,
): boolean {
  switch (source) {
    case "completion":
      return (
        db
          .select({ id: taskCompletions.id })
          .from(taskCompletions)
          .where(
            and(
              eq(taskCompletions.id, sourceId),
              isNull(taskCompletions.revokedAt),
            ),
          )
          .get() !== undefined
      );
    case "service_log":
      return (
        db
          .select({ id: serviceLog.id })
          .from(serviceLog)
          .where(eq(serviceLog.id, sourceId))
          .get() !== undefined
      );
    case "fuel_log":
      return (
        db
          .select({ id: fuelLogs.id })
          .from(fuelLogs)
          .where(eq(fuelLogs.id, sourceId))
          .get() !== undefined
      );
    case "tire_change":
      return (
        db
          .select({ id: tireSetEvents.id })
          .from(tireSetEvents)
          .where(eq(tireSetEvents.id, sourceId))
          .get() !== undefined
      );
    default:
      return false;
  }
}

/**
 * Deletes a reading a person typed in. One written for a completion, a service log entry, a fuel
 * log entry or a tire change belongs to that record and follows it (change or delete the record
 * instead): 409. A reading whose record is gone belongs to nobody and may go.
 */
export async function deleteOdometerReading(
  ctx: ServiceContext,
  id: string,
): Promise<void> {
  const reading = ctx.db
    .select({
      source: odometerReadings.source,
      sourceId: odometerReadings.sourceId,
    })
    .from(odometerReadings)
    .where(eq(odometerReadings.id, id))
    .get();
  if (!reading) throw notFound("Odometer reading");
  const owner = OWNER_WORDS[reading.source];
  if (
    owner &&
    reading.sourceId !== null &&
    ownerExists(ctx.db, reading.source, reading.sourceId)
  ) {
    throw new ApiError(
      "conflict",
      `This reading belongs to ${owner}; change or delete that record instead`,
      { details: { source: reading.source, sourceId: reading.sourceId } },
    );
  }
  const { assetId, changes } = removeReading(ctx, id);
  await settleOdometer(ctx, assetId, changes);
}

/** Deletes the readings a record wrote (its completion was undone, its service log entry deleted or cleared). */
export function removeReadingsOfSource(
  ctx: Ctx,
  source: OdometerSource,
  sourceId: string,
): SignalChange[] {
  return ctx.db.transaction((tx) => {
    const inner: Ctx = { ...ctx, db: tx as unknown as DB };
    const rows = inner.db
      .delete(odometerReadings)
      .where(
        and(
          eq(odometerReadings.source, source),
          eq(odometerReadings.sourceId, sourceId),
        ),
      )
      .returning()
      .all();
    return resync(inner, rows);
  });
}

const cursorSchema = z.object({
  d: z.string(),
  t: z.number().int(),
  r: z.number().int(),
});

/** Newest first by date, then by when it was entered; keyset pages on (date, createdAt, rowid). */
export function listReadings(
  ctx: Pick<ServiceContext, "db">,
  assetId: string,
  page: { cursor?: string; limit: number },
) {
  assertVehicleForRead(ctx.db, assetId);
  const where: SQL[] = [eq(odometerReadings.assetId, assetId)];
  if (page.cursor) {
    const at = decodeCursor(page.cursor, cursorSchema);
    where.push(
      or(
        lt(odometerReadings.date, at.d),
        and(
          eq(odometerReadings.date, at.d),
          or(
            lt(odometerReadings.createdAt, new Date(at.t)),
            and(
              eq(odometerReadings.createdAt, new Date(at.t)),
              lt(sql`${odometerReadings}.rowid`, at.r),
            ),
          ),
        ),
      ) as SQL,
    );
  }
  const rows = ctx.db
    .select({
      reading: odometerReadings,
      rowid: sql<number>`${odometerReadings}.rowid`,
    })
    .from(odometerReadings)
    .where(and(...where))
    .orderBy(...readingOrder("desc"))
    .limit(page.limit + 1)
    .all();
  const paged = pageOf(rows, page.limit, (r) => ({
    d: r.reading.date,
    t: r.reading.createdAt.getTime(),
    r: r.rowid,
  }));
  return {
    items: paged.items.map((r) => r.reading),
    nextCursor: paged.nextCursor,
  };
}
