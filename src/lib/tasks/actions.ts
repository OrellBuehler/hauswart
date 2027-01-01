import { refreshAll } from "$app/navigation";
import { toast } from "svelte-sonner";
import { api } from "#lib/api/browser.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { CompletionServiceLogRequest } from "#lib/api/schemas/service-log.ts";
import { formatDate } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import { apiErrorMessage } from "#lib/error-message.ts";
import { newIdempotencyKey } from "#lib/idempotency.ts";
import { tireOffers } from "#lib/vehicles/tire-offer.svelte.ts";

const TOAST_MS = 8000;

export async function undoCompletion(completionId: string): Promise<void> {
  try {
    await api.call(endpoints.completionsUndo, { params: { id: completionId } });
    toast.success(m.toast_undone());
  } catch (err) {
    toast.error(apiErrorMessage(err));
  }
  await refreshAll();
}

export type CompleteOptions = {
  note?: string | null;
  /** Also log the work in the asset's service log. */
  serviceLog?: CompletionServiceLogRequest;
  /** ISO instant for a backdated completion; omit for "now". */
  completedAt?: string;
  /** The counter's reading at completion; a task that counts a vehicle's odometer records it as a reading. */
  counterValue?: number;
};

export async function completeTask(
  task: { id: string; title: string; assetId?: string | null | undefined },
  options: CompleteOptions = {},
): Promise<void> {
  const {
    completion,
    task: done,
    alreadySettled,
  } = await api.call(endpoints.tasksComplete, {
    params: { id: task.id },
    body: {
      idempotencyKey: newIdempotencyKey(),
      ...(options.note ? { note: options.note } : {}),
      ...(options.completedAt ? { completedAt: options.completedAt } : {}),
      ...(options.counterValue === undefined
        ? {}
        : { counterValue: options.counterValue }),
      ...(options.serviceLog ? { serviceLog: options.serviceLog } : {}),
    },
  });
  // Somebody else was faster, or the page was old: without "undo", which would take back their completion.
  if (alreadySettled) {
    toast.info(m.toast_already_settled({ title: task.title }));
    await refreshAll();
    return;
  }
  toast.success(
    options.serviceLog
      ? m.toast_completed_logged({ title: task.title })
      : m.toast_completed({ title: task.title }),
    {
      duration: TOAST_MS,
      action: {
        label: m.toast_undo(),
        onClick: () => void undoCompletion(completion.id),
      },
    },
  );
  await refreshAll();
  // The answer carries the whole task, so its mark is known even when the caller's row has none (the dashboard).
  tireOffers.offer(done);
}

export async function skipTask(
  task: { id: string; title: string },
  note?: string | null,
): Promise<void> {
  const { completion, alreadySettled } = await api.call(endpoints.tasksSkip, {
    params: { id: task.id },
    body: {
      idempotencyKey: newIdempotencyKey(),
      ...(note ? { note } : {}),
    },
  });
  if (alreadySettled) {
    toast.info(m.toast_already_settled({ title: task.title }));
    await refreshAll();
    return;
  }
  toast.success(m.toast_skipped({ title: task.title }), {
    duration: TOAST_MS,
    action: {
      label: m.toast_undo(),
      onClick: () => void undoCompletion(completion.id),
    },
  });
  await refreshAll();
}

/** Hides a task until `until`; `null` ends a snooze. `previous` is restored by "Undo". */
export async function snoozeTask(
  task: { id: string; title: string },
  until: string | null,
  previous: string | null = null,
): Promise<void> {
  await api.call(endpoints.tasksSnooze, {
    params: { id: task.id },
    body: { until },
  });
  const restore = async () => {
    try {
      await api.call(endpoints.tasksSnooze, {
        params: { id: task.id },
        body: { until: previous },
      });
      toast.success(m.toast_undone());
    } catch (err) {
      toast.error(apiErrorMessage(err));
    }
    await refreshAll();
  };
  toast.success(
    until
      ? m.toast_snoozed({ title: task.title, date: formatDate(until) })
      : m.toast_unsnoozed({ title: task.title }),
    {
      duration: TOAST_MS,
      action: { label: m.toast_undo(), onClick: () => void restore() },
    },
  );
  await refreshAll();
}
