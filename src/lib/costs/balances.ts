import type {
  CostBalances,
  DashboardBalances,
} from "#lib/api/schemas/costs.ts";
import { formatMoney } from "#lib/format-money.ts";
import { m } from "#lib/paraglide/messages.js";

/**
 * One person's place, members and (in a group book) people outside the household alike: `id` is the member's user id or the
 * participant id, so one code path serves every view.
 */
export type BalanceParty = {
  id: string;
  name: string | null;
  outside: boolean;
  paidMinor: number;
  shareMinor: number;
  sentMinor: number;
  receivedMinor: number;
  balanceMinor: number;
};

/** A payment that would square the balances: who hands money to whom, by person id. */
export type SuggestedPayment = {
  fromId: string;
  fromName: string | null;
  fromOutside: boolean;
  toId: string;
  toName: string | null;
  toOutside: boolean;
  amountMinor: number;
  /**
   * Whether the viewer may record it: its receiver, any member when the receiver is outside the household, an
   * administrator. True when the server does not say (one from before the rule enforces nothing).
   */
  canRecord: boolean;
};

type PartiesSource = Pick<CostBalances, "people"> &
  Partial<Pick<CostBalances, "parties">>;
type TransfersSource = Pick<CostBalances, "suggestedPayments"> &
  Partial<Pick<CostBalances, "suggestedTransfers">>;

/**
 * Everybody of the view. A server that has group books lists `parties` (members and people outside the household); an older
 * one only the members as `people`.
 */
export function partiesOf(balances: PartiesSource): BalanceParty[] {
  if (balances.parties) {
    return balances.parties.map((party) => ({
      id: party.participantId ?? party.userId ?? "",
      name: party.name,
      outside: party.outside,
      paidMinor: party.paidMinor,
      shareMinor: party.shareMinor,
      sentMinor: party.sentMinor,
      receivedMinor: party.receivedMinor,
      balanceMinor: party.balanceMinor,
    }));
  }
  return balances.people.map((person) => ({
    id: person.userId,
    name: person.userName,
    outside: false,
    paidMinor: person.paidMinor,
    shareMinor: person.shareMinor,
    sentMinor: person.sentMinor,
    receivedMinor: person.receivedMinor,
    balanceMinor: person.balanceMinor,
  }));
}

/**
 * The payments that would square the view. In a group book `suggestedPayments` is empty by design (a payment between two
 * members would not square what outsiders owe), so `suggestedTransfers` is the one to read wherever the server has it.
 */
export function transfersOf(balances: TransfersSource): SuggestedPayment[] {
  if (balances.suggestedTransfers) {
    return balances.suggestedTransfers.map((transfer) => ({
      fromId: transfer.fromParticipantId ?? transfer.fromUserId ?? "",
      fromName: transfer.fromName,
      fromOutside: transfer.fromOutside,
      toId: transfer.toParticipantId ?? transfer.toUserId ?? "",
      toName: transfer.toName,
      toOutside: transfer.toOutside,
      amountMinor: transfer.amountMinor,
      canRecord: transfer.canRecord !== false,
    }));
  }
  return balances.suggestedPayments.map((payment) => ({
    fromId: payment.fromUserId,
    fromName: payment.fromName,
    fromOutside: false,
    toId: payment.toUserId,
    toName: payment.toName,
    toOutside: false,
    amountMinor: payment.amountMinor,
    canRecord: payment.canRecord !== false,
  }));
}

/** Payments between household members as the API lists them (`suggestedPayments`), in the shape the screens share. */
export function memberPayments(
  payments: CostBalances["suggestedPayments"],
): SuggestedPayment[] {
  return transfersOf({ suggestedPayments: payments });
}

/** Where a person stands: the others owe them (`credit`), they owe the others (`debit`) or neither. */
export type BalanceTone = "credit" | "debit" | "even";

export function balanceTone(balanceMinor: number): BalanceTone {
  return balanceMinor > 0 ? "credit" : balanceMinor < 0 ? "debit" : "even";
}

/** The name of a person the API could not name (a user without a display name is rare, but possible). */
export function personName(name: string | null): string {
  return name ?? m.cost_person_unknown();
}

/** A person's balance in a few words: "bekommt CHF 25.00", "schuldet CHF 12.50" or "ausgeglichen". */
export function balanceWording(
  balanceMinor: number,
  currency: string,
): { tone: BalanceTone; text: string } {
  const tone = balanceTone(balanceMinor);
  const amount = formatMoney(Math.abs(balanceMinor), currency);
  return {
    tone,
    text:
      tone === "credit"
        ? m.balances_gets({ amount })
        : tone === "debit"
          ? m.balances_owes({ amount })
          : m.balances_even(),
  };
}

/** The same for the person looking: "Du bekommst CHF 25.00", "Du schuldest CHF 12.50" or "Du bist ausgeglichen". */
export function youWording(
  balanceMinor: number,
  currency: string,
): { tone: BalanceTone; text: string } {
  const tone = balanceTone(balanceMinor);
  const amount = formatMoney(Math.abs(balanceMinor), currency);
  return {
    tone,
    text:
      tone === "credit"
        ? m.balances_you_get({ amount })
        : tone === "debit"
          ? m.balances_you_owe({ amount })
          : m.balances_you_even(),
  };
}

/** A suggested payment as a sentence: "Anna schuldet Ben CHF 12.50". */
export function paymentSentence(
  payment: Pick<SuggestedPayment, "fromName" | "toName" | "amountMinor">,
  currency: string,
): string {
  return m.balances_owes_sentence({
    from: personName(payment.fromName),
    to: personName(payment.toName),
    amount: formatMoney(payment.amountMinor, currency),
  });
}

/** Whether anything was ever paid, shared or settled, so that "all square" means something. */
export function hasBalanceData(balances: PartiesSource): boolean {
  return partiesOf(balances).some(
    (p) =>
      p.paidMinor !== 0 ||
      p.shareMinor !== 0 ||
      p.sentMinor !== 0 ||
      p.receivedMinor !== 0,
  );
}

/** `empty`: nothing to settle yet, `square`: everything is even, `open`: somebody owes somebody. */
export function balanceState(
  balances: PartiesSource & TransfersSource,
): "empty" | "square" | "open" {
  if (transfersOf(balances).length > 0) return "open";
  return hasBalanceData(balances) ? "square" : "empty";
}

/** The viewer's own line, or `undefined` when they are not among the people (cannot happen for a member). */
export function personOf(
  balances: PartiesSource,
  userId: string,
): BalanceParty | undefined {
  return partiesOf(balances).find((p) => p.id === userId);
}

/**
 * The line for the person looking ("Du bekommst CHF 25.00"); `null` before anything happened or when they are not
 * among the people (cannot happen for a member).
 */
export function viewerLine(
  balances: PartiesSource & TransfersSource & Pick<CostBalances, "currency">,
  userId: string,
): { tone: BalanceTone; text: string } | null {
  const person = personOf(balances, userId);
  if (!person || balanceState(balances) === "empty") return null;
  return youWording(person.balanceMinor, balances.currency);
}

/**
 * The note of a single book's balances about the recorded payments across all books, which they cannot attribute and so
 * leave out: how many there are and what they add up to. `null` for the view of all books, which includes them, and
 * when there are none.
 */
export function crossBookNote(
  balances: Pick<CostBalances, "crossBookSettlements" | "currency">,
): string | null {
  const cross = balances.crossBookSettlements;
  if (!cross || cross.count <= 0) return null;
  return m.balances_cross_book({
    count: cross.count,
    amount: formatMoney(cross.totalMinor, balances.currency),
  });
}

/** The same verdict as `balanceState`, for the slice of the balances the dashboard carries. */
export function dashboardBalanceState(
  balances: Pick<DashboardBalances, "hasActivity" | "suggestedPaymentCount">,
): "empty" | "square" | "open" {
  if (balances.suggestedPaymentCount > 0) return "open";
  return balances.hasActivity ? "square" : "empty";
}

/** The caller's line on the dashboard ("Du bekommst CHF 25.00"); `null` before anything happened. */
export function dashboardYouLine(
  balances: Pick<
    DashboardBalances,
    "hasActivity" | "suggestedPaymentCount" | "myBalanceMinor" | "currency"
  >,
): { tone: BalanceTone; text: string } | null {
  return dashboardBalanceState(balances) === "empty"
    ? null
    : youWording(balances.myBalanceMinor, balances.currency);
}
