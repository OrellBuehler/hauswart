import { SHARE_BPS_TOTAL } from "#lib/api/schemas/costs.ts";
import {
  allocate,
  compareIds,
  minor,
  parseSharePercent,
  shareToInput,
} from "#lib/money.ts";
import { m } from "#lib/paraglide/messages.js";

export type CostShareItem = { userId: string; shareBps: number };

/** Percent texts that split 100% over the people as evenly as possible (the remainder goes to the first ones). */
export function equalShares(
  userIds: readonly string[],
): Record<string, string> {
  if (userIds.length === 0) return {};
  const parts = allocate(
    minor(SHARE_BPS_TOTAL),
    userIds.map(() => 1),
  );
  return Object.fromEntries(
    userIds.map((id, i) => [id, shareToInput(parts[i] as number)]),
  );
}

/** The shares the server freezes for an equal split: the people in id order (`compareIds`), the first ones take the remainder. */
export function equalShareItems(userIds: readonly string[]): CostShareItem[] {
  return weighedShares(userIds.map((userId) => ({ userId, weight: 1 })));
}

/**
 * The shares the server freezes for a split by ownership booked today: everybody by their ownership share, nobody with 0%
 * bears anything, and everybody the same when nobody has one.
 */
export function ownershipShareItems(
  people: readonly { id: string; ownershipBps?: number | undefined }[],
): CostShareItem[] {
  const weights = people.map((person) => ({
    userId: person.id,
    weight: Math.max(0, person.ownershipBps ?? 0),
  }));
  return weights.some((w) => w.weight > 0)
    ? weighedShares(weights)
    : equalShareItems(people.map((person) => person.id));
}

function weighedShares(
  weights: readonly { userId: string; weight: number }[],
): CostShareItem[] {
  if (weights.length === 0) return [];
  const sorted = [...weights].sort((a, b) => compareIds(a.userId, b.userId));
  const bps = allocate(
    minor(SHARE_BPS_TOTAL),
    sorted.map((w) => w.weight),
  );
  return sorted
    .map((w, i) => ({ userId: w.userId, shareBps: bps[i] as number }))
    .filter((share) => share.shareBps > 0);
}

export function sharesToInputs(
  shares: readonly CostShareItem[],
  userIds: readonly string[],
): Record<string, string> {
  const byUser = new Map(shares.map((s) => [s.userId, s.shareBps]));
  return Object.fromEntries(
    userIds.map((id) => {
      const bps = byUser.get(id);
      return [id, bps === undefined ? "" : shareToInput(bps)];
    }),
  );
}

const ZERO = /^(?:0+(?:[.,]0*)?|[.,]0+)\s*%?$/;

export type ParsedShares = {
  items: CostShareItem[];
  totalBps: number;
  /** People whose text is not a percentage. */
  invalid: string[];
};

/** Reads the percent texts of the given people, in that order. Blank and 0 mean "bears nothing". */
export function parseShares(
  inputs: Record<string, string>,
  userIds: readonly string[],
): ParsedShares {
  const items: CostShareItem[] = [];
  const invalid: string[] = [];
  for (const userId of userIds) {
    const text = (inputs[userId] ?? "").trim();
    if (text === "" || ZERO.test(text)) continue;
    try {
      items.push({ userId, shareBps: parseSharePercent(text) });
    } catch (err) {
      if (!(err instanceof SyntaxError || err instanceof RangeError)) throw err;
      invalid.push(userId);
    }
  }
  return {
    items,
    totalBps: items.reduce((sum, s) => sum + s.shareBps, 0),
    invalid,
  };
}

export type CheckedShares = { items: CostShareItem[]; error?: string };

/** Custom shares must be percentages that add up to exactly 100%. */
export function validateShares(
  inputs: Record<string, string>,
  userIds: readonly string[],
): CheckedShares {
  const parsed = parseShares(inputs, userIds);
  if (parsed.invalid.length > 0) {
    return { items: parsed.items, error: m.cost_shares_invalid() };
  }
  if (parsed.items.length === 0) {
    return { items: parsed.items, error: m.cost_shares_empty() };
  }
  if (parsed.totalBps !== SHARE_BPS_TOTAL) {
    return {
      items: parsed.items,
      error: m.cost_shares_sum({ total: shareToInput(parsed.totalBps) }),
    };
  }
  return { items: parsed.items };
}

/** Each person's part of an amount, the way the server divides it (by user id, `compareIds`, largest remainder). */
export function sharePreview(
  amountMinor: number,
  items: readonly CostShareItem[],
): Map<string, number> {
  const sorted = [...items].sort((a, b) => compareIds(a.userId, b.userId));
  if (sorted.length === 0) return new Map();
  const parts = allocate(
    minor(amountMinor),
    sorted.map((s) => s.shareBps),
  );
  return new Map(sorted.map((s, i) => [s.userId, parts[i] as number]));
}
