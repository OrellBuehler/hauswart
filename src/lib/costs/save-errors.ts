import { isApiError } from "#lib/api/errors.ts";
import { apiErrorMessage } from "#lib/error-message.ts";
import { m } from "#lib/paraglide/messages.js";
import { costConflictCode } from "./conflict";

/**
 * Whether the API refused because the draft's key already stands for another entry or receipt: a 409 whose
 * `details.code` is `idempotency_key_reused`. Any other 409 (a transaction that is decided, ...) did not use the key up.
 */
export function isKeyConflict(err: unknown): boolean {
  return costConflictCode(err) === "idempotency_key_reused";
}

/**
 * Why a save failed. A request that never got an answer (the browser's own `TypeError`) may or may not have arrived, but
 * the key it carried makes sending it again safe, and the words say so. A key that stands for something else by now
 * (the draft was changed after a first attempt that did arrive) says where to look. A receipt only queues a photo, so
 * nothing is booked and the words point to the receipt list instead of the cost list. Which 409 it is comes from the
 * API (`details.code`); a transaction that is decided is worded by the form that offered it (`tieFailure`).
 */
export function saveErrorMessage(
  err: unknown,
  what: "expense" | "receipt" = "expense",
): string {
  if (!isApiError(err) && err instanceof TypeError) {
    return what === "receipt"
      ? m.quick_error_network_receipt()
      : m.quick_error_network();
  }
  if (isKeyConflict(err)) {
    return what === "receipt"
      ? m.quick_error_key_used_receipt()
      : m.quick_error_key_used();
  }
  return apiErrorMessage(err);
}
