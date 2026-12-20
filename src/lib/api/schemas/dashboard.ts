import { z } from "zod";
import { DUE_KINDS, PREPARATION_STATES, TASK_CATEGORIES } from "../enums";
import { dateSchema, inputDateSchema, isoTimestampSchema } from "./common";
import { dashboardBudgetAlertsSchema } from "./cost-budgets";
import { dashboardBalancesSchema, dashboardCostsSchema } from "./costs";
import { defectSeveritySchema, defectStatusSchema } from "./defects";
import { orderNowItemSchema } from "./parts";
import { warrantyStatusSchema } from "./warranties";
import {
  completionSchema,
  dueStatusSchema,
  estimateSchema,
  nextAppointmentSchema,
  progressSchema,
  taskPrioritySchema,
} from "./tasks";

export const dashboardTaskSchema = z
  .object({
    taskId: z.string(),
    title: z.string(),
    category: z.enum(TASK_CATEGORIES),
    priority: taskPrioritySchema,
    assetId: z.string().nullable(),
    assetName: z.string().nullable(),
    roomId: z.string().nullable(),
    roomName: z.string().nullable(),
    /** The first of `assigneeUserIds`, or null: what clients that know one assignee read. */
    assigneeUserId: z.string().nullable(),
    assigneeName: z.string().nullable(),
    /** Everyone the task is the responsibility of now (see `currentAssigneeUserIds` of a task's state). Always sent; optional so clients still read servers before it existed. */
    assigneeUserIds: z.array(z.string()).optional(),
    /** Their display names, in the same order. */
    assigneeNames: z.array(z.string()).optional(),
    status: dueStatusSchema,
    dueKind: z.enum(DUE_KINDS),
    /** Due date, or the estimate's date for estimated tasks; null for signal-based ones. */
    date: dateSchema.nullable(),
    estimated: z.boolean(),
    estimate: estimateSchema.nullable(),
    progress: progressSchema.nullable(),
    /** Open notes on the task's asset, to mention at this appointment; 0 without an asset. */
    openNoteCount: z.number().int(),
    /** How many steps say how to do the task; 0 when it has none. */
    stepCount: z.number().int().optional(),
    /**
     * The vehicle whose odometer the task counts on (a counter on `odometer:<asset id>`), else null: a
     * completion asks for the reading first, without fetching the task to find out.
     */
    odometerAssetId: z.string().nullable(),
    /** The earliest planned appointment of the task (see `/appointments`); null when there is none. */
    nextAppointment: nextAppointmentSchema.nullable(),
    /**
     * The occurrence the row stands for (`occurrenceKey` of the task's state), so a client that completes it later, from a
     * queue, settles this one and not whichever is current by then. Always sent; optional so clients still read older servers.
     */
    occurrenceKey: z.string().optional(),
  })
  .meta({ id: "DashboardTask" });

export const dashboardPreparationSchema = z
  .object({
    taskId: z.string(),
    taskTitle: z.string(),
    prepId: z.string(),
    title: z.string(),
    state: z.enum(PREPARATION_STATES),
    date: dateSchema.nullable(),
  })
  .meta({ id: "DashboardPreparation" });

/** Every dashboard list item carries `id`, `title` and `date` (the date that matters for it). */
const dashboardItemFields = {
  id: z.string(),
  title: z.string(),
  date: dateSchema.nullable(),
};

/** An open defect; `date` is its deadline. */
export const dashboardDefectSchema = z
  .object({
    ...dashboardItemFields,
    number: z.number().int(),
    status: defectStatusSchema,
    severity: defectSeveritySchema,
    roomName: z.string().nullable(),
    assetName: z.string().nullable(),
  })
  .meta({ id: "DashboardDefect" });

/** An asset whose warranty is about to end or just ended; `date` is its last day. */
export const dashboardWarrantySchema = z
  .object({
    ...dashboardItemFields,
    assetId: z.string(),
    status: warrantyStatusSchema,
    daysLeft: z.number().int(),
  })
  .meta({ id: "DashboardWarranty" });

export const dashboardSchema = z
  .object({
    today: dateSchema,
    generatedAt: isoTimestampSchema,
    counts: z.object({
      overdue: z.number().int(),
      today: z.number().int(),
      thisWeek: z.number().int(),
      preparations: z.number().int(),
    }),
    upcoming: z.object({
      overdue: z.array(dashboardTaskSchema),
      today: z.array(dashboardTaskSchema),
      thisWeek: z.array(dashboardTaskSchema),
      later: z.array(dashboardTaskSchema),
      signalBased: z.array(dashboardTaskSchema),
    }),
    preparations: z.array(dashboardPreparationSchema),
    recentCompletions: z.array(completionSchema),
    openDefects: z.array(dashboardDefectSchema),
    expiringWarranties: z.array(dashboardWarrantySchema),
    orderNow: z.array(orderNowItemSchema),
    /** The year's expenses, in total and per book. */
    costsYearToDate: dashboardCostsSchema,
    /**
     * Where the caller stands across all books: the balance and the first payments that would square everybody. Null
     * when it could not be worked out right now (logged), so the rest of the dashboard still opens.
     */
    balances: dashboardBalancesSchema.nullable(),
    /**
     * The budgets that are close to or over their amount this month and year (`GET /costs/budgets/status`): the counts and the
     * three most urgent. Null when it could not be worked out right now (logged), so the rest of the dashboard still opens.
     */
    budgetAlerts: dashboardBudgetAlertsSchema.nullable(),
    /** The caller's own offers from a connected finance app that wait for a decision; other members' offers are never counted. */
    pendingFinanceSuggestions: z.number().int().min(0),
    /** Cost entries, in any book and year, that a person still has to review (`GET /costs?reviewNeeded=true`). */
    reviewNeededCount: z.number().int().min(0),
    /** Tasks of the receipt queue that wait to be booked (`GET /ai-tasks/count?status=pending`), whoever uploaded them. */
    pendingReceiptCount: z.number().int().min(0),
  })
  .meta({ id: "Dashboard" });
export type Dashboard = z.infer<typeof dashboardSchema>;

export const DASHBOARD_HORIZON_DAYS = 60;
export const DASHBOARD_RECENT_COMPLETIONS = 10;

export const groupStatsSchema = z
  .object({
    done: z.number().int(),
    skipped: z.number().int(),
    onTime: z.number().int(),
    measurable: z.number().int(),
    onTimeShare: z.number().nullable(),
  })
  .meta({ id: "GroupStats" });

export const statsQuerySchema = z.object({
  from: inputDateSchema.optional(),
  to: inputDateSchema.optional(),
});

/** `byUser` is keyed by user id (`_unassigned` for completions without one), `byCategory` by task category. */
export const statsSchema = z
  .object({
    from: dateSchema,
    to: dateSchema,
    total: groupStatsSchema,
    byUser: z.record(z.string(), groupStatsSchema),
    byCategory: z.record(z.string(), groupStatsSchema),
  })
  .meta({ id: "Stats" });
export type Stats = z.infer<typeof statsSchema>;
