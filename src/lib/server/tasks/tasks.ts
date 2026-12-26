import { and, eq, inArray, isNull, not, or, sql, type SQL } from "drizzle-orm";
import type { DueStatus } from "#lib/tasks/engine/index.ts";
import {
  duePeriodOf,
  evaluateTask,
  shownDate,
  triggerSchema,
  type Trigger,
} from "#lib/tasks/engine/index.ts";
import { zonedTimeToInstant } from "#lib/dates.ts";
import type { DuePeriod, TaskCategory } from "#lib/api/enums.ts";
import type {
  CreateTaskRequest,
  NextAppointment,
  UpdateTaskRequest,
} from "#lib/api/schemas/tasks.ts";
import {
  nextAppointmentSql,
  parseNextAppointment,
} from "#lib/server/appointments/next.ts";
import { openNoteCountSql } from "#lib/server/asset-notes/counts.ts";
import { commentCountSql } from "#lib/server/comments/counts.ts";
import {
  assets,
  rooms,
  taskState,
  taskSteps,
  tasks,
  users,
} from "#lib/server/db.ts";
import { parseStored } from "#lib/server/json.ts";
import { getHousehold } from "#lib/server/household/household.ts";
import { paginateArray } from "#lib/server/pagination.ts";
import {
  conflict,
  invalidField,
  isUniqueViolation,
  notFound,
  type ServiceContext,
} from "#lib/server/service.ts";
import { removeOwnedAttachments } from "#lib/server/attachments/attachments.ts";
import { signalNeedsChanged } from "#lib/server/signals/watch.ts";
import { assignedToSql } from "./assignees";
import { clockAt, evaluateTaskById } from "./evaluator";
import { hasStepsSql, stepCountSql } from "./step-counts";
import { toStateRecord, type StateRow, type TaskStateRecord } from "./state";
import type { DueResult } from "#lib/tasks/engine/index.ts";

export type TaskRow = typeof tasks.$inferSelect;

export interface TaskRecord extends Omit<TaskRow, "trigger"> {
  trigger: Trigger;
  assetName: string | null;
  roomName: string | null;
  commentCount: number;
  /** Open notes on the task's asset (0 without an asset). */
  openNoteCount: number;
  /** How many steps say how to do the task (see `steps.ts`). */
  stepCount: number;
  /** The earliest planned appointment of the task, if any (see `appointments/next.ts`). */
  nextAppointment: NextAppointment | null;
  state: TaskStateRecord | null;
}

type Joined = {
  task: TaskRow;
  assetName: string | null;
  roomName: string | null;
  commentCount: number;
  openNoteCount: number;
  stepCount: number;
  nextAppointment: string | null;
  state: StateRow | null;
};

const selectTasks = (db: ServiceContext["db"]) =>
  db
    .select({
      task: tasks,
      assetName: assets.name,
      roomName: rooms.name,
      commentCount: commentCountSql("task", tasks.id),
      openNoteCount: openNoteCountSql(tasks.assetId),
      stepCount: stepCountSql(tasks.id),
      nextAppointment: nextAppointmentSql(tasks.id),
      state: taskState,
    })
    .from(tasks)
    .leftJoin(assets, eq(tasks.assetId, assets.id))
    .leftJoin(rooms, eq(tasks.roomId, rooms.id))
    .leftJoin(taskState, eq(taskState.taskId, tasks.id));

function toRecord({
  task,
  assetName,
  roomName,
  commentCount,
  openNoteCount,
  stepCount,
  nextAppointment,
  state,
}: Joined): TaskRecord {
  return {
    ...task,
    trigger: parseStored(triggerSchema, task.trigger, "task trigger"),
    assetName,
    roomName,
    commentCount: Number(commentCount),
    openNoteCount: Number(openNoteCount),
    stepCount: Number(stepCount),
    nextAppointment: parseNextAppointment(nextAppointment),
    state: state ? toStateRecord(state) : null,
  };
}

export interface TaskFilter {
  status?: DueStatus;
  category?: TaskCategory;
  assetId?: string;
  roomId?: string;
  /** `me` or a user id. */
  assignee?: string;
  q?: string;
  includeArchived?: boolean;
  externalSource?: string;
  externalRef?: string;
  /** `true`: only tasks with steps, `false`: only tasks without. */
  hasSteps?: boolean;
  /** The tasks a count of the dashboard stands for. */
  due?: DuePeriod;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Overdue first, then by due date; tasks without a date (signal-based) last.
const STATUS_RANK: Record<DueStatus, number> = {
  overdue: 0,
  due: 1,
  open: 2,
  ok: 3,
  unknown: 4,
  snoozed: 5,
};

function compareTasks(a: TaskRecord, b: TaskRecord): number {
  const dateA = (a.state && shownDate(a.state)) ?? "9999-12-31";
  const dateB = (b.state && shownDate(b.state)) ?? "9999-12-31";
  return (
    STATUS_RANK[a.state?.status ?? "unknown"] -
      STATUS_RANK[b.state?.status ?? "unknown"] ||
    (dateA < dateB ? -1 : dateA > dateB ? 1 : 0) ||
    a.title.localeCompare(b.title, "de") ||
    (a.id < b.id ? -1 : 1)
  );
}

export function listTasks(
  ctx: ServiceContext,
  filter: TaskFilter,
  page: { cursor?: string; limit: number },
  viewerId: string,
) {
  const where: SQL[] = [];
  if (!filter.includeArchived) where.push(isNull(tasks.archivedAt));
  if (filter.category) where.push(eq(tasks.category, filter.category));
  if (filter.assetId) where.push(eq(tasks.assetId, filter.assetId));
  if (filter.roomId) where.push(eq(tasks.roomId, filter.roomId));
  if (filter.status) where.push(eq(taskState.status, filter.status));
  if (filter.assignee) {
    where.push(
      assignedToSql(filter.assignee === "me" ? viewerId : filter.assignee),
    );
  }
  if (filter.externalSource) {
    where.push(eq(tasks.externalSource, filter.externalSource));
  }
  if (filter.externalRef) where.push(eq(tasks.externalRef, filter.externalRef));
  if (filter.hasSteps !== undefined) {
    where.push(
      filter.hasSteps ? hasStepsSql(tasks.id) : not(hasStepsSql(tasks.id)),
    );
  }
  if (filter.q) {
    const pattern = `%${escapeLike(filter.q.toLowerCase())}%`;
    where.push(
      or(
        sql`lower(${tasks.title}) like ${pattern} escape '\\'`,
        sql`lower(${tasks.descriptionMd}) like ${pattern} escape '\\'`,
      ) as SQL,
    );
  }
  const { today } = clockAt(ctx.now);
  const rows = selectTasks(ctx.db)
    .where(and(...where))
    .all()
    .map(toRecord)
    .filter(
      ({ state }) =>
        !filter.due || (state && duePeriodOf(state, today) === filter.due),
    )
    .sort(compareTasks);
  return paginateArray(rows, page.cursor, page.limit);
}

export function findTask(
  ctx: Pick<ServiceContext, "db">,
  id: string,
): TaskRecord | undefined {
  const row = selectTasks(ctx.db).where(eq(tasks.id, id)).get();
  return row && toRecord(row);
}

export function getTask(
  ctx: Pick<ServiceContext, "db">,
  id: string,
): TaskRecord {
  const task = findTask(ctx, id);
  if (!task) throw notFound("Task");
  return task;
}

function assertExists(
  ctx: Pick<ServiceContext, "db">,
  table: typeof assets | typeof rooms,
  id: string | null | undefined,
  field: string,
  label: string,
) {
  if (!id) return;
  const hit = ctx.db
    .select({ id: table.id })
    .from(table)
    .where(eq(table.id, id))
    .get();
  if (!hit) throw invalidField(field, `${label} does not exist`);
}

interface Assignment {
  assignMode: TaskRow["assignMode"];
  assigneeUserIds: string[];
  rotationOrder: string[];
}

/** What a stored assignment is, as the fields of the row (`assigneeUserId` being the first assignee). */
type AssignmentColumns = Assignment & { assigneeUserId: string | null };

/**
 * The assignment fields must agree with the mode: "fixed" needs at least one user (no duplicates, each a user), "rotate"
 * needs at least one; fields of the other modes are cleared so a stale assignee never lingers. `field` is what an error
 * on the assignees is reported on: the list when the request used it, else the single field older clients know.
 */
function normalizeAssignment(
  ctx: Pick<ServiceContext, "db">,
  value: Assignment,
  field: "assigneeUserId" | "assigneeUserIds" = "assigneeUserIds",
): AssignmentColumns {
  const known = (ids: string[]) => {
    if (ids.length === 0) return;
    const found = new Set(
      ctx.db
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.id, ids))
        .all()
        .map((u) => u.id),
    );
    const missing = ids.find((id) => !found.has(id));
    return missing;
  };
  if (value.assignMode === "none") {
    return {
      assignMode: "none",
      assigneeUserId: null,
      assigneeUserIds: [],
      rotationOrder: [],
    };
  }
  if (value.assignMode === "fixed") {
    const ids = value.assigneeUserIds;
    if (ids.length === 0) {
      throw invalidField(field, "Required when assignMode is fixed");
    }
    if (new Set(ids).size !== ids.length) {
      throw invalidField(field, "The same user is listed twice");
    }
    if (known(ids) !== undefined) {
      throw invalidField(field, "User does not exist");
    }
    return {
      assignMode: "fixed",
      assigneeUserId: ids[0] as string,
      assigneeUserIds: [...ids],
      rotationOrder: [],
    };
  }
  const order = [...new Set(value.rotationOrder)];
  if (order.length === 0) {
    throw invalidField(
      "rotationOrder",
      "Needs at least one user when assignMode is rotate",
    );
  }
  if (known(order) !== undefined) {
    throw invalidField("rotationOrder", "User does not exist");
  }
  return {
    assignMode: "rotate",
    assigneeUserId: null,
    assigneeUserIds: [],
    rotationOrder: order,
  };
}

/**
 * The assignees a request asks for, `assigneeUserIds` winning over the older single `assigneeUserId` when both are
 * sent. `current` is the task as it is (an update); without it, the request stands alone (a create).
 *
 * An older client edits a task it only knows one assignee of and sends that one back with every save. Naming the first
 * assignee of a task that is fixed and has several therefore changes nothing, so saving the rest of the task from such
 * a client never removes the others; naming anybody else makes that person the only assignee.
 */
export function requestedAssignees(
  request: { assigneeUserId?: string | null; assigneeUserIds?: string[] },
  current?: Pick<TaskRow, "assignMode" | "assigneeUserIds">,
): string[] {
  if (request.assigneeUserIds !== undefined) return request.assigneeUserIds;
  if (request.assigneeUserId === undefined)
    return current?.assigneeUserIds ?? [];
  const single = request.assigneeUserId;
  if (single === null) return [];
  if (
    current?.assignMode === "fixed" &&
    current.assigneeUserIds[0] === single
  ) {
    return current.assigneeUserIds;
  }
  return [single];
}

/** Which field of the request an error about the assignees belongs to. */
function assigneeFieldOf(request: {
  assigneeUserIds?: string[];
}): "assigneeUserId" | "assigneeUserIds" {
  return request.assigneeUserIds === undefined
    ? "assigneeUserId"
    : "assigneeUserIds";
}

export async function createTask(
  ctx: ServiceContext,
  input: CreateTaskRequest,
  createdBy: string | null,
): Promise<TaskRecord> {
  assertExists(ctx, assets, input.assetId, "assetId", "Asset");
  assertExists(ctx, rooms, input.roomId, "roomId", "Room");
  const assignment = normalizeAssignment(
    ctx,
    {
      assignMode: input.assignMode,
      assigneeUserIds: requestedAssignees(input),
      rotationOrder: input.rotationOrder,
    },
    assigneeFieldOf(input),
  );
  let id: string;
  try {
    id = ctx.db
      .insert(tasks)
      .values({
        title: input.title,
        descriptionMd: input.descriptionMd,
        category: input.category,
        priority: input.priority,
        effortMinutes: input.effortMinutes ?? null,
        assetId: input.assetId ?? null,
        roomId: input.roomId ?? null,
        trigger: input.trigger,
        ...assignment,
        rotationStrategy: input.rotationStrategy,
        notifyMode: input.notifyMode,
        graceDays: input.graceDays,
        dueSoonDays: input.dueSoonDays ?? null,
        source: input.source,
        externalSource: input.externalSource ?? null,
        externalRef: input.externalRef ?? null,
        externalUrl: input.externalUrl ?? null,
        createdBy,
        // The instant the request works as of, like every completion: the engine counts time from it.
        createdAt: new Date(ctx.now),
      })
      .returning({ id: tasks.id })
      .get().id;
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict("A task with this external reference already exists");
    }
    throw err;
  }
  signalNeedsChanged(ctx);
  await evaluateTaskById(ctx, id);
  return getTask(ctx, id);
}

/** What a trigger's remembered observations (counter baseline, since when a condition holds) are about. */
function observationKey(trigger: Trigger): string {
  if (trigger.type === "counter_delta") return `c:${trigger.entityId}`;
  if (trigger.type === "state_condition") {
    return `s:${trigger.entityId}:${trigger.op}:${trigger.value}`;
  }
  return "";
}

export async function updateTask(
  ctx: ServiceContext,
  id: string,
  patch: UpdateTaskRequest,
): Promise<TaskRecord> {
  const current = getTask(ctx, id);
  if (patch.assetId !== undefined) {
    assertExists(ctx, assets, patch.assetId, "assetId", "Asset");
  }
  if (patch.roomId !== undefined) {
    assertExists(ctx, rooms, patch.roomId, "roomId", "Room");
  }
  const touchesAssignment =
    patch.assignMode !== undefined ||
    patch.assigneeUserId !== undefined ||
    patch.assigneeUserIds !== undefined ||
    patch.rotationOrder !== undefined;
  const assignment = touchesAssignment
    ? normalizeAssignment(
        ctx,
        {
          assignMode: patch.assignMode ?? current.assignMode,
          assigneeUserIds: requestedAssignees(patch, current),
          rotationOrder: patch.rotationOrder ?? current.rotationOrder,
        },
        assigneeFieldOf(patch),
      )
    : {};
  const { archived, ...fields } = patch;
  if (
    patch.trigger !== undefined &&
    observationKey(patch.trigger) !== observationKey(current.trigger)
  ) {
    // The baseline of another counter or the start of another condition would be wrong here.
    ctx.db
      .update(taskState)
      .set({ counterBaseline: null, activeSince: null, dueSince: null })
      .where(eq(taskState.taskId, id))
      .run();
  }
  ctx.db
    .update(tasks)
    .set({
      ...fields,
      ...assignment,
      ...(archived === undefined
        ? {}
        : {
            archivedAt: archived
              ? (current.archivedAt ?? new Date(ctx.now))
              : null,
          }),
    })
    .where(eq(tasks.id, id))
    .run();
  signalNeedsChanged(ctx);
  await evaluateTaskById(ctx, id);
  return getTask(ctx, id);
}

/**
 * Removes the task with its state, completions, preparations, steps, notifications and attachments, including the pictures
 * of its steps (the step rows go by cascade, the attachments have no foreign key to follow). Archive to keep the history.
 */
export function deleteTask(
  ctx: Pick<ServiceContext, "db" | "now">,
  id: string,
): void {
  const stepIds = ctx.db
    .select({ id: taskSteps.id })
    .from(taskSteps)
    .where(eq(taskSteps.taskId, id))
    .all()
    .map((row) => row.id);
  const result = ctx.db
    .delete(tasks)
    .where(eq(tasks.id, id))
    .returning({ id: tasks.id })
    .all();
  if (result.length === 0) throw notFound("Task");
  removeOwnedAttachments(ctx, "task", id);
  removeOwnedAttachments(ctx, "task_step", stepIds);
}

export interface PreviewOptions {
  today?: string;
  graceDays?: number;
  dueSoonDays?: number;
}

/** What the engine says about a trigger that has never been completed; nothing is stored. */
export function previewTrigger(
  ctx: ServiceContext,
  trigger: Trigger,
  options: PreviewOptions = {},
): DueResult {
  const clock = clockAt(ctx.now);
  const today = options.today ?? clock.today;
  const now =
    options.today === undefined
      ? clock.now
      : zonedTimeToInstant(today, "12:00", clock.tz);
  return evaluateTask({
    trigger,
    completions: [],
    today,
    now,
    tz: clock.tz,
    graceDays: options.graceDays,
    dueSoonDays: options.dueSoonDays ?? getHousehold(ctx).settings.dueSoonDays,
  });
}
