import type { CostSplitMode } from "#lib/api/enums.ts";
import { allocate, compareIds, minor } from "#lib/money.ts";
import { payersOf, type Payer } from "./payers";
import { amountsFor, type Share } from "./split";

/**
 * Who paid what and who bears what, over any set of cost entries and settlements. The year summary and the
 * running balances both count this way, so the numbers cannot drift apart. People are keyed by person id: a member's user
 * id or, in a group book, an outside person's participant id.
 */
export interface Ledger {
  paid: Map<string, number>;
  share: Map<string, number>;
  /** Payments the person handed over (settlements). */
  sent: Map<string, number>;
  /** Payments the person received (settlements). */
  received: Map<string, number>;
  /** Split entries without a payer: they cannot be settled until somebody is named. */
  unassigned: number;
}

export const newLedger = (): Ledger => ({
  paid: new Map(),
  share: new Map(),
  sent: new Map(),
  received: new Map(),
  unassigned: 0,
});

const add = (map: Map<string, number>, key: string, amount: number) =>
  map.set(key, (map.get(key) ?? 0) + amount);

/** What the ledger needs to know of an entry. */
export interface LedgerEntry {
  /** In the entry's own currency, signed. */
  amountMinor: number;
  splitMode: CostSplitMode;
  /** The one member who paid all of it, when the entry has no payer rows. */
  paidByUserId: string | null;
  /**
   * What the entry comes to in the household currency when it is in another one (its frozen conversion), signed like the
   * amount. Absent (or null) when `amountMinor` already is in the household currency.
   */
  householdMinor?: number | null | undefined;
}

/**
 * Divides `target` among people in proportion to `weights` by largest remainder: the parts add up to `target` exactly and
 * carry its sign. This is how an amount in the entry's own currency (each person's part of it) becomes one in the
 * household currency: the conversion is of the whole entry, and each person's part follows it, so nobody's cent is lost.
 */
export function convertParts(
  weights: readonly number[],
  target: number,
): number[] {
  if (weights.length === 0) return [];
  return allocate(minor(target), weights.map(Math.abs));
}

/** Each person's part of an entry in the household currency, in person id order (`amountsFor`), outside people marked. */
function householdShares(entry: LedgerEntry, shares: readonly Share[]) {
  const own = amountsFor(entry.amountMinor, shares);
  if (entry.householdMinor === undefined || entry.householdMinor === null) {
    return own;
  }
  const parts = convertParts(
    own.map((p) => p.amountMinor),
    entry.householdMinor,
  );
  return own.map((p, i) => ({ ...p, amountMinor: parts[i] as number }));
}

/**
 * Books one entry in the household currency: each payer paid what they paid (several payers, or the one named by the
 * column) and each person in the frozen shares bears their part as `amountsFor` decides it (the exact amount of a split
 * entered as amounts, else the split by basis points; the parts add up to the amount exactly), so the shares must carry
 * `shareMinor` as stored (`shareColumns`). An entry in another currency is booked by its frozen conversion
 * (`householdMinor`): the whole entry converted, and every payer's and bearer's part is the largest-remainder split of the
 * converted amount in proportion to their part in the entry's own currency, so the parts add up in the household currency
 * exactly. An entry that is not split is nobody's business; a split one without a payer is only counted.
 */
export function bookEntry(
  ledger: Ledger,
  entry: LedgerEntry,
  shares: readonly Share[],
  payers: readonly Payer[] = [],
): void {
  if (entry.splitMode === "none" || shares.length === 0) return;
  const paying = payersOf(entry, payers);
  if (paying.length === 0) {
    ledger.unassigned++;
    return;
  }
  const total = entry.householdMinor ?? entry.amountMinor;
  if (paying.length === 1) {
    add(ledger.paid, (paying[0] as Payer).userId, total);
  } else {
    const paidParts = allocate(
      minor(total),
      paying.map((p) => p.amountMinor),
    );
    paying.forEach((p, i) =>
      add(ledger.paid, p.userId, paidParts[i] as number),
    );
  }
  for (const part of householdShares(entry, shares)) {
    add(ledger.share, part.userId, part.amountMinor);
  }
}

/**
 * What the entry costs the household in the household currency: all of it, except in a group book, where the people
 * outside the household bear their parts themselves, so it is the parts the household's members bear. An entry that is not
 * split in a group book is the household's alone.
 */
export function householdSpend(
  entry: LedgerEntry,
  shares: readonly Share[],
  group: boolean,
): number {
  const total = entry.householdMinor ?? entry.amountMinor;
  if (!group || entry.splitMode === "none" || shares.length === 0) return total;
  return householdShares(entry, shares).reduce(
    (sum, p) => sum + (p.outside ? 0 : p.amountMinor),
    0,
  );
}

/** Books a payment between two people: it moves the balances, it is not a cost. The amount is in the household currency. */
export function bookSettlement(
  ledger: Ledger,
  payment: { fromUserId: string; toUserId: string; amountMinor: number },
): void {
  add(ledger.sent, payment.fromUserId, payment.amountMinor);
  add(ledger.received, payment.toUserId, payment.amountMinor);
}

export interface PersonBalance {
  userId: string;
  userName: string | null;
  /** True for an outside person of a group book (`userId` is then the id of their row in the book). */
  outside?: boolean;
  paidMinor: number;
  shareMinor: number;
  sentMinor: number;
  receivedMinor: number;
  /** paid - share + sent - received: positive means the others owe this person. */
  balanceMinor: number;
}

/** One row per person, by name. The balances of one currency add up to zero. */
export function personBalances(
  ledger: Ledger,
  people: readonly { id: string; name: string | null; outside?: boolean }[],
): PersonBalance[] {
  return people
    .map((p) => {
      const paidMinor = ledger.paid.get(p.id) ?? 0;
      const shareMinor = ledger.share.get(p.id) ?? 0;
      const sentMinor = ledger.sent.get(p.id) ?? 0;
      const receivedMinor = ledger.received.get(p.id) ?? 0;
      return {
        userId: p.id,
        userName: p.name,
        ...(p.outside ? { outside: true as const } : {}),
        paidMinor,
        shareMinor,
        sentMinor,
        receivedMinor,
        balanceMinor: paidMinor - shareMinor + sentMinor - receivedMinor,
      };
    })
    .sort(
      (a, b) =>
        (a.userName ?? "").localeCompare(b.userName ?? "", "de") ||
        compareIds(a.userId, b.userId),
    );
}
