import { isApiError } from "#lib/api/errors.ts";
import {
  completionConflictDetailsSchema,
  type TaskState,
} from "#lib/api/schemas/tasks.ts";

type Reasons = Pick<TaskState, "reasons"> | null;

/**
 * Whether the occurrence a task shows is done: a one-off, warranty or bill task and a condition that holds on keep showing
 * it, every other task shows its next one. There is nothing to complete then, and the server takes no second completion.
 */
export function isDone(state: Reasons): boolean {
  return !!state?.reasons.some(
    (r) => r === "completed" || r === "acknowledged",
  );
}

/** Done or skipped: nothing is left to skip or put off. What was skipped can still be done. */
export function isSettled(state: Reasons): boolean {
  return isDone(state) || !!state?.reasons.includes("skipped");
}

/** A note or a service log entry for an occurrence somebody has settled meanwhile (409): nothing was saved. */
export function isSettledConflict(err: unknown): boolean {
  return (
    isApiError(err) &&
    err.code === "conflict" &&
    completionConflictDetailsSchema.safeParse(err.details).success
  );
}
