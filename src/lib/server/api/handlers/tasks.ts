import type { CompletionSource } from "#lib/api/enums.ts";
import type { endpoints } from "#lib/api/registry.ts";
import { RECENT_COMPLETIONS_IN_DETAIL } from "#lib/api/schemas/tasks.ts";
import type { Principal } from "#lib/server/auth/types.ts";
import {
  completeTask,
  listCompletions,
  recentCompletionsOf,
  snoozeTask,
  undoCompletion,
} from "#lib/server/tasks/completions.ts";
import {
  createTask,
  deleteTask,
  getTask,
  listTasks,
  previewTrigger,
  updateTask,
  type TaskRecord,
} from "#lib/server/tasks/tasks.ts";
import { billUrlVisibility } from "#lib/server/finance/bill-tasks.ts";
import {
  odometerAssetOfCompletion,
  refreshOdometerReaders,
} from "#lib/server/vehicles/odometer.ts";
import { listPreparations } from "#lib/server/tasks/preparations.ts";
import { getTaskSteps, replaceTaskSteps } from "#lib/server/tasks/steps.ts";
import {
  checkCompletionLog,
  entryOfCompletion,
  logCompletion,
} from "#lib/server/service-log/service-log.ts";
import { withNoteHtml } from "#lib/server/docs/note-html.ts";
import { reply, type Handler } from "../bind";
import type { AuthedContext } from "../context";
import {
  wireCompletion,
  wirePreparation,
  wireServiceLogEntry,
  wireTask,
  wireTaskSteps,
} from "../wire";

/**
 * Who did it, as the record will say. A browser session is `manual` unless it
 * says it came from a QR scan or a notification; a token is attributed by what
 * it is (an MCP server, a home-automation hub, otherwise a client of the API) and
 * cannot claim to be a person at a QR code.
 */
export function completionSourceFor(
  principal: Principal,
  requested?: "manual" | "qr" | "notification",
): CompletionSource {
  if (principal.auth === "session") return requested ?? "manual";
  switch (principal.token.kind) {
    case "mcp":
      return "mcp";
    case "ha":
      return "ha";
    default:
      return "api";
  }
}

/** `wireTask` for this caller: the finance address of somebody else's bill task stays hidden. */
export function wireTaskFor(ctx: AuthedContext) {
  const visible = billUrlVisibility(ctx, ctx.user.id);
  return (task: TaskRecord) => wireTask(task, visible);
}

/** `wireTaskFor` plus the HTML of the description, for the answers that carry one task for display. */
const detailFor = (ctx: AuthedContext) => {
  const wire = wireTaskFor(ctx);
  return (task: TaskRecord) =>
    withNoteHtml(wire(task), { descriptionHtml: task.descriptionMd });
};

export const list: Handler<typeof endpoints.tasksList> = ({ ctx, query }) => {
  const { cursor, limit, ...filter } = query;
  const page = listTasks(ctx, filter, { cursor, limit }, ctx.user.id);
  return {
    items: page.items.map(wireTaskFor(ctx)),
    nextCursor: page.nextCursor,
  };
};

export const create: Handler<typeof endpoints.tasksCreate> = async ({
  ctx,
  body,
}) => detailFor(ctx)(await createTask(ctx, body, ctx.user.id));

export const preview: Handler<typeof endpoints.tasksPreview> = ({
  ctx,
  body,
}) =>
  previewTrigger(ctx, body.trigger, {
    today: body.today,
    graceDays: body.graceDays,
    dueSoonDays: body.dueSoonDays,
  });

export const get: Handler<typeof endpoints.tasksGet> = async ({
  ctx,
  params,
}) => {
  const task = getTask(ctx, params.id);
  const { steps, stepsSource } = wireTaskSteps(getTaskSteps(ctx, task.id));
  return {
    ...(await detailFor(ctx)(task)),
    preparations: (await listPreparations(ctx, task.id)).map(wirePreparation),
    recentCompletions: recentCompletionsOf(
      ctx,
      task.id,
      RECENT_COMPLETIONS_IN_DETAIL,
    ).map(wireCompletion),
    steps,
    stepsSource,
  };
};

export const putSteps: Handler<typeof endpoints.tasksStepsPut> = ({
  ctx,
  params,
  body,
}) => wireTaskSteps(replaceTaskSteps(ctx, params.id, body));

export const update: Handler<typeof endpoints.tasksUpdate> = async ({
  ctx,
  params,
  body,
}) => detailFor(ctx)(await updateTask(ctx, params.id, body));

export const remove: Handler<typeof endpoints.tasksDelete> = ({
  ctx,
  params,
}) => {
  deleteTask(ctx, params.id);
  return null;
};

export const complete: Handler<typeof endpoints.tasksComplete> = async ({
  ctx,
  params,
  body,
}) => {
  // The service log request is checked first: a bad one must not leave a half-done completion.
  if (body.serviceLog) {
    checkCompletionLog(ctx, getTask(ctx, params.id), body.serviceLog);
  }
  const result = await completeTask(ctx, params.id, {
    kind: "done",
    source: completionSourceFor(ctx.principal, body.source),
    userId: ctx.user.id,
    note: body.note,
    occurrenceKey: body.occurrenceKey,
    completedAt: body.completedAt ? Date.parse(body.completedAt) : undefined,
    idempotencyKey: body.idempotencyKey,
    counterValue: body.counterValue,
  });
  // The completion may have recorded an odometer reading: the other tasks on that odometer follow now.
  const odometerOf = result.replayed
    ? null
    : odometerAssetOfCompletion(ctx, result.completion.id);
  if (odometerOf) await refreshOdometerReaders(ctx, odometerOf);
  const entry =
    body.serviceLog && result.task.assetId && !result.replayed
      ? logCompletion(
          ctx,
          result.completion.id,
          { assetId: result.task.assetId, title: result.task.title },
          body.serviceLog,
          result.completion.completedDate,
          ctx.user.id,
        )
      : result.replayed
        ? entryOfCompletion(ctx, result.completion.id)
        : null;
  const out = {
    completion: wireCompletion(result.completion),
    // Read again once the entry is written: it may have resolved notes (the open note count).
    task: wireTaskFor(ctx)(entry ? getTask(ctx, params.id) : result.task),
    serviceLog: entry ? wireServiceLogEntry(entry) : null,
  };
  return result.replayed ? reply(200, out) : out;
};

export const skip: Handler<typeof endpoints.tasksSkip> = async ({
  ctx,
  params,
  body,
}) => {
  const result = await completeTask(ctx, params.id, {
    kind: "skipped",
    source: completionSourceFor(ctx.principal, body.source),
    userId: ctx.user.id,
    note: body.note,
    occurrenceKey: body.occurrenceKey,
    completedAt: body.completedAt ? Date.parse(body.completedAt) : undefined,
    idempotencyKey: body.idempotencyKey,
  });
  const out = {
    completion: wireCompletion(result.completion),
    task: wireTaskFor(ctx)(result.task),
    serviceLog: null,
  };
  return result.replayed ? reply(200, out) : out;
};

export const snooze: Handler<typeof endpoints.tasksSnooze> = async ({
  ctx,
  params,
  body,
}) => wireTaskFor(ctx)(await snoozeTask(ctx, params.id, body.until));

export const listAllCompletions: Handler<typeof endpoints.completionsList> = ({
  ctx,
  query,
}) => {
  const { cursor, limit, ...filter } = query;
  const page = listCompletions(ctx, filter, { cursor, limit });
  return {
    items: page.items.map(wireCompletion),
    nextCursor: page.nextCursor,
  };
};

export const undo: Handler<typeof endpoints.completionsUndo> = async ({
  ctx,
  params,
}) => {
  const odometerOf = odometerAssetOfCompletion(ctx, params.id);
  await undoCompletion(ctx, params.id, ctx.user.id);
  // Its reading went with it: the other tasks on that odometer follow now.
  if (odometerOf) await refreshOdometerReaders(ctx, odometerOf);
  return null;
};
