import type { UserRole } from "#lib/api/enums.ts";

/** Who is asking: a household member and the role they hold now. */
export type PaymentCaller = { id: string; role: UserRole };

/** Who receives a payment: a member's user id, or the id of a person outside the household (no account). */
export type PaymentReceiver = { id: string; outside: boolean };

/**
 * Who may record, change or delete a payment between two people: the person who receives it (they confirm the money
 * arrived), any member when the receiver has no account (a person outside the household in a group book, nobody
 * else could confirm it) and an administrator, to correct mistakes. The one rule: the server enforces it and says
 * it as `canRecord` and `canEdit`, the web forms read it to name the problem before sending.
 */
export function mayRecordPayment(
  caller: PaymentCaller,
  receiver: PaymentReceiver,
): boolean {
  return (
    caller.role === "admin" || receiver.outside || receiver.id === caller.id
  );
}
