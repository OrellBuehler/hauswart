import { allocate, compareIds, minor } from "#lib/money.ts";
import { amountsFor, sharesFor, type Person } from "../split";
import { FINE } from "./cells";

/** A person's value in a row, as a magnitude in fine units (1/10000 of a minor unit). */
export interface PersonValue {
  userId: string;
  fine: number;
}

export type PartsResult =
  | {
      ok: true;
      /** Each person's part in minor units (magnitudes, adding up to the amount); people who bear nothing left out. */
      parts: Map<string, number>;
      /** The values did not add up to the cent or had more decimals: they were divided by largest remainder. */
      weighted: boolean;
    }
  | { ok: false; code: "no_share" | "shares_do_not_add_up"; sum: number };

const byUser = (a: PersonValue, b: PersonValue) =>
  compareIds(a.userId, b.userId);

/** Largest-remainder division of `absMinor` by the values, people in user id order (ties to the earlier id). */
function divide(
  absMinor: number,
  values: readonly PersonValue[],
): Map<string, number> {
  const sorted = [...values].sort(byUser);
  const parts = allocate(
    minor(absMinor),
    sorted.map((v) => v.fine),
  );
  const out = new Map<string, number>();
  sorted.forEach((v, i) => {
    const part = parts[i] as number;
    if (part > 0) out.set(v.userId, part);
  });
  return out;
}

/**
 * Parts of `absMinor` from per-person amounts. Whole minor units that add up to the amount exactly are taken as they
 * are. Values that are off by at most one minor unit per person who has one (rounding in the source) or that carry more
 * decimals than the currency are weights: the amount is divided by largest remainder, so the parts add up exactly.
 * Anything further off is refused.
 */
export function partsFromAmounts(
  absMinor: number,
  values: readonly PersonValue[],
): PartsResult {
  const nonzero = values.filter((v) => v.fine > 0);
  const sum = nonzero.reduce((acc, v) => acc + v.fine, 0);
  if (nonzero.length === 0) return { ok: false, code: "no_share", sum };
  const target = absMinor * FINE;
  if (sum === target && nonzero.every((v) => v.fine % FINE === 0)) {
    return {
      ok: true,
      parts: new Map(nonzero.map((v) => [v.userId, v.fine / FINE])),
      weighted: false,
    };
  }
  if (Math.abs(sum - target) <= nonzero.length * FINE) {
    return { ok: true, parts: divide(absMinor, nonzero), weighted: true };
  }
  return { ok: false, code: "shares_do_not_add_up", sum };
}

/**
 * Percentages (fine units of a hundredth of a percent) must add up to 100 within 0.1 points per person; a set that does
 * not add up to exactly 100 is divided in proportion and says so (`weighted`).
 */
export function partsFromPercents(
  absMinor: number,
  values: readonly PersonValue[],
): PartsResult {
  const nonzero = values.filter((v) => v.fine > 0);
  const sum = nonzero.reduce((acc, v) => acc + v.fine, 0);
  if (nonzero.length === 0) return { ok: false, code: "no_share", sum };
  const hundred = 100 * 100 * FINE;
  if (Math.abs(sum - hundred) > nonzero.length * 10 * FINE) {
    return { ok: false, code: "shares_do_not_add_up", sum };
  }
  return {
    ok: true,
    parts: divide(absMinor, nonzero),
    weighted: sum !== hundred,
  };
}

/** Weights in any unit: 2 bears twice what 1 bears. */
export function partsFromWeights(
  absMinor: number,
  values: readonly PersonValue[],
): PartsResult {
  const nonzero = values.filter((v) => v.fine > 0);
  if (nonzero.length === 0) return { ok: false, code: "no_share", sum: 0 };
  return { ok: true, parts: divide(absMinor, nonzero), weighted: false };
}

export type EntrySplit =
  | { splitMode: "equal"; participantIds: string[] | null }
  | {
      splitMode: "custom";
      shareAmounts: { userId: string; amountMinor: number }[];
    };

/**
 * How an entry with these parts is booked: `equal` when the equal split of the amount among the people who bear
 * something gives exactly these parts (with `participantIds` unless that is everybody), so the entry stays easy to edit;
 * else `custom` with the exact amounts.
 */
export function splitForParts(
  absMinor: number,
  parts: ReadonlyMap<string, number>,
  people: readonly Person[],
): EntrySplit {
  const ids = [...parts.keys()].sort(compareIds);
  const participants = people.filter((p) => parts.has(p.id));
  if (participants.length === ids.length) {
    const equal = amountsFor(absMinor, sharesFor("equal", participants));
    if (
      equal.length === ids.length &&
      equal.every((e) => parts.get(e.userId) === e.amountMinor)
    ) {
      return {
        splitMode: "equal",
        participantIds: ids.length === people.length ? null : ids,
      };
    }
  }
  return {
    splitMode: "custom",
    shareAmounts: ids.map((userId) => ({
      userId,
      amountMinor: parts.get(userId) as number,
    })),
  };
}

/**
 * One entry per payer when several people paid: entry `j` is what payer `j` paid, and the shares are split across the
 * entries in proportion to the payments (each payer but the last takes, by largest remainder, its share of what every
 * person still has to bear; the last takes the rest). So each entry's parts add up to its amount and each person's parts
 * across the entries add up to their share, both to the minor unit.
 */
export function splitAmongPayers(
  payers: readonly { userId: string; amountMinor: number }[],
  parts: ReadonlyMap<string, number>,
): { userId: string; amountMinor: number; parts: Map<string, number> }[] {
  const people = [...parts.keys()].sort(compareIds);
  const left = new Map(parts);
  return payers.map((payer, index) => {
    const out = new Map<string, number>();
    if (index === payers.length - 1) {
      for (const id of people) {
        const part = left.get(id) ?? 0;
        if (part > 0) out.set(id, part);
      }
    } else {
      const weights = people.map((id) => left.get(id) ?? 0);
      const split = weights.some((w) => w > 0)
        ? allocate(minor(payer.amountMinor), weights)
        : weights.map(() => 0);
      people.forEach((id, i) => {
        const part = split[i] as number;
        if (part > 0) {
          out.set(id, part);
          left.set(id, (left.get(id) ?? 0) - part);
        }
      });
    }
    return { userId: payer.userId, amountMinor: payer.amountMinor, parts: out };
  });
}
