import { and, eq, inArray, isNull } from "drizzle-orm";
import type { AiTaskClosedVia, NotificationTitleKey } from "#lib/api/enums.ts";
import { dateInZone, householdTimeZone } from "#lib/server/config.ts";
import { fuelLogs, users } from "#lib/server/db.ts";
import { notifyPerson } from "#lib/server/notifications/deliveries.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import { costTitle } from "#lib/server/vehicles/fuel-logs.ts";
import {
  completeAiTask,
  dismissAiTask,
  getAiTask,
  type AiTaskRecord,
  type CompleteAiTaskInput,
} from "./ai-tasks";

/** A person closing their own receipt in the web app or the mobile app: they saw it happen. */
const BY_HAND: readonly AiTaskClosedVia[] = ["session", "mobile"];

interface Message {
  titleKey: NotificationTitleKey;
  params: Record<string, string | number>;
  url: string;
}

const QUEUE_URL = "/costs/receipts";

/** What a done task was booked as: its cost entries, then its free fills, which have none. */
function bookedAs(
  ctx: Pick<ServiceContext, "db">,
  task: AiTaskRecord,
): { title: string; costId: string | null }[] {
  const fills = task.resultJson?.createdFuelLogIds ?? [];
  const free =
    fills.length === 0
      ? []
      : ctx.db
          .select({ unit: fuelLogs.unit, station: fuelLogs.station })
          .from(fuelLogs)
          .where(and(inArray(fuelLogs.id, fills), isNull(fuelLogs.costEntryId)))
          .all();
  return [
    ...task.resultCosts.map((cost) => ({ title: cost.title, costId: cost.id })),
    ...free.map((fill) => ({
      title: costTitle(fill.unit, fill.station),
      costId: null,
    })),
  ];
}

function messageOf(
  ctx: Pick<ServiceContext, "db">,
  task: AiTaskRecord,
): Message {
  if (task.status === "dismissed") {
    const date = dateInZone(task.createdAt.getTime(), householdTimeZone());
    return task.dismissReason
      ? {
          titleKey: "notification_receipt_dismissed_reason",
          params: { date, reason: task.dismissReason },
          url: QUEUE_URL,
        }
      : {
          titleKey: "notification_receipt_dismissed",
          params: { date },
          url: QUEUE_URL,
        };
  }
  const booked = bookedAs(ctx, task);
  const title = booked[0]?.title ?? "";
  if (booked.length > 1) {
    return {
      titleKey: "notification_receipt_booked_more",
      params: { title, more: booked.length - 1 },
      url: QUEUE_URL,
    };
  }
  const only = booked[0]?.costId;
  return {
    titleKey: "notification_receipt_booked",
    params: { title },
    url: only ? `/costs/${only}` : QUEUE_URL,
  };
}

/**
 * Tells the uploader, and only them, that their receipt left the queue, unless they closed it by hand. Once per task and
 * outcome. The task is closed by now, so a failure here is logged and nothing else.
 */
async function notifyUploader(
  ctx: ServiceContext,
  task: AiTaskRecord,
): Promise<void> {
  try {
    const uploader = task.createdByUserId;
    if (!uploader) return;
    const byHand =
      task.completedByUserId === uploader &&
      task.completedVia !== null &&
      BY_HAND.includes(task.completedVia);
    if (byHand) return;
    const recipient = ctx.db
      .select({ id: users.id, locale: users.locale })
      .from(users)
      .where(eq(users.id, uploader))
      .get();
    if (!recipient) return;
    await notifyPerson(
      ctx,
      {
        kind: "receipt",
        taskId: null,
        dedupeKey: `receipt:${task.id}:${task.status}:${recipient.id}`,
        ...messageOf(ctx, task),
      },
      recipient,
    );
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "ai_tasks.notification_failed",
        name: err instanceof Error ? err.name : "NonError",
      }),
    );
  }
}

/** `completeAiTask`, then the uploader's notification if this call is the one that closed the task. */
export async function completeAiTaskAndNotify(
  ctx: ServiceContext,
  id: string,
  input: CompleteAiTaskInput,
  via: AiTaskClosedVia,
  userId: string | null,
): Promise<AiTaskRecord> {
  // Nothing runs between the look and the close (both are synchronous), so only one call sees it pending.
  const wasPending = getAiTask(ctx, id).status === "pending";
  const task = completeAiTask(ctx, id, input, via, userId);
  if (wasPending) await notifyUploader(ctx, task);
  return task;
}

/** `dismissAiTask`, then the uploader's notification if this call is the one that closed the task. */
export async function dismissAiTaskAndNotify(
  ctx: ServiceContext,
  id: string,
  input: { reason?: string | null },
  via: AiTaskClosedVia,
  userId: string | null,
): Promise<AiTaskRecord> {
  const wasPending = getAiTask(ctx, id).status === "pending";
  const task = dismissAiTask(ctx, id, input, via, userId);
  if (wasPending) await notifyUploader(ctx, task);
  return task;
}
