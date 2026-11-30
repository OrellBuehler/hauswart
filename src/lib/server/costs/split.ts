import { asc } from "drizzle-orm";
import type { CostCustomSplitBy, CostSplitMode } from "#lib/api/enums.ts";
import { SHARE_BPS_TOTAL } from "#lib/api/schemas/costs.ts";
import { allocate, compareIds, minor } from "#lib/money.ts";
import { costEntryShares, users } from "#lib/server/db.ts";
import { invalidField, type ServiceContext } from "#lib/server/service.ts";

/** The order of people wherever money is divided (defined in `money.ts` so client code can use it too). */
export { compareIds };

/**
 * A frozen share as it is stored and read. `shareMinor` is required, null included, so a reader cannot leave it out by
 * accident: rows selected without it (`shareColumns`) do not fit, and every split by basis points says null outright.
 */
export interface Share {
  userId: string;
  shareBps: number;
  /**
   * The person's exact part of a custom split entered as amounts: a positive magnitude in minor units of the entry's
   * currency. Null for every other split, and once the amount of the entry changed.
   */
  shareMinor: number | null;
}

/** A share in basis points as a request names it (`shares`). */
export type BpsShare = Pick<Share, "userId" | "shareBps">;

/** A person's part of an entry: the share and what of the amount it comes to, signed like the entry. */
export interface SharePart {
  userId: string;
  shareBps: number;
  amountMinor: number;
}

/** Exact parts as a request names them: positive magnitudes in minor units. */
export interface ShareAmount {
  userId: string;
  amountMinor: number;
}

export interface Person {
  id: string;
  ownershipBps: number;
}

/**
 * The frozen shares of an entry in basis points, summing to exactly 10000.
 * `ownership` weighs the people by their ownership share (normalised, so
 * shares that do not add up to 100% still split fully; nobody with 0% pays;
 * all zero falls back to equal), `equal` weighs everybody the same, `none`
 * is not split. People are taken in id order, so the remainder always falls
 * the same way.
 */
export function sharesFor(
  mode: Exclude<CostSplitMode, "custom">,
  people: readonly Person[],
): Share[] {
  if (mode === "none" || people.length === 0) return [];
  const sorted = [...people].sort((a, b) => compareIds(a.id, b.id));
  const weights =
    mode === "equal"
      ? sorted.map(() => 1)
      : sorted.map((p) => Math.max(0, p.ownershipBps));
  const effective = weights.some((w) => w > 0) ? weights : sorted.map(() => 1);
  const bps = allocate(minor(SHARE_BPS_TOTAL), effective);
  return sorted
    .map((p, i) => ({
      userId: p.id,
      shareBps: bps[i] as number,
      shareMinor: null,
    }))
    .filter((s) => s.shareBps > 0);
}

/**
 * Whether the stored amounts of these shares are the parts of `amountMinor`: every share has a positive whole one and
 * together they make its absolute value. Anything else (amounts that do not add up, a zero or negative one; the writers
 * leave neither behind) is not taken for parts.
 */
function exactParts(amountMinor: number, shares: readonly Share[]): boolean {
  if (shares.length === 0) return false;
  let sum = 0;
  for (const s of shares) {
    if (
      s.shareMinor === null ||
      !Number.isSafeInteger(s.shareMinor) ||
      s.shareMinor <= 0
    ) {
      return false;
    }
    sum += s.shareMinor;
  }
  return sum === Math.abs(amountMinor);
}

/**
 * Each person's part of `amountMinor`, and the one place that decides it: the entry DTO and the ledger (so the summary,
 * the balances and the dashboard) all read the parts here. A split entered as amounts gives each person the amount stored
 * for them with the entry's sign; any other split divides the absolute amount by the basis points (largest remainder) and
 * puts the sign back, so a refund splits exactly like the expense it reverses. Either way the parts add up to the amount
 * exactly. Shares are taken in user id order.
 */
export function amountsFor(
  amountMinor: number,
  shares: readonly Share[],
): SharePart[] {
  if (shares.length === 0) return [];
  const sorted = [...shares].sort((a, b) => compareIds(a.userId, b.userId));
  if (exactParts(amountMinor, sorted)) {
    const sign = amountMinor < 0 ? -1 : 1;
    return sorted.map((s) => ({
      userId: s.userId,
      shareBps: s.shareBps,
      amountMinor: sign * (s.shareMinor as number),
    }));
  }
  const parts = allocate(
    minor(amountMinor),
    sorted.map((s) => s.shareBps),
  );
  return sorted.map((s, i) => ({
    userId: s.userId,
    shareBps: s.shareBps,
    amountMinor: parts[i] as number,
  }));
}

/**
 * How the shares of a custom split were entered, by the same rule `amountsFor` reads them: `amount` while the stored
 * amounts are the parts, else `percent`; null for any other split.
 */
export function customSplitBy(
  entry: { splitMode: CostSplitMode; amountMinor: number },
  shares: readonly Share[],
): CostCustomSplitBy | null {
  if (entry.splitMode !== "custom") return null;
  return exactParts(entry.amountMinor, shares) ? "amount" : "percent";
}

/** What every reader of `cost_entry_shares` selects, so none of them leaves the exact amounts behind. */
export const shareColumns = {
  entryId: costEntryShares.entryId,
  userId: costEntryShares.userId,
  shareBps: costEntryShares.shareBps,
  shareMinor: costEntryShares.shareMinor,
};

/** Share rows (selected with `shareColumns`) grouped by their entry. */
export function sharesByEntry(
  rows: readonly (Share & { entryId: string })[],
): Map<string, Share[]> {
  const out = new Map<string, Share[]>();
  for (const { entryId, userId, shareBps, shareMinor } of rows) {
    const list = out.get(entryId);
    const share = { userId, shareBps, shareMinor };
    if (list) list.push(share);
    else out.set(entryId, [share]);
  }
  return out;
}

export function listPeople(ctx: Pick<ServiceContext, "db">): Person[] {
  return ctx.db
    .select({ id: users.id, ownershipBps: users.ownershipBps })
    .from(users)
    .orderBy(asc(users.id))
    .all();
}

/** Checks explicit shares: known people, each once, adding up to 100%. */
export function validateCustomShares(
  ctx: Pick<ServiceContext, "db">,
  shares: readonly BpsShare[],
): Share[] {
  const known = new Set(listPeople(ctx).map((p) => p.id));
  const seen = new Set<string>();
  for (const s of shares) {
    if (!known.has(s.userId)) {
      throw invalidField("shares", "A person in the shares does not exist");
    }
    if (seen.has(s.userId)) {
      throw invalidField("shares", "A person appears twice in the shares");
    }
    seen.add(s.userId);
  }
  const sum = shares.reduce((acc, s) => acc + s.shareBps, 0);
  if (sum !== SHARE_BPS_TOTAL) {
    throw invalidField(
      "shares",
      `The shares must add up to ${SHARE_BPS_TOTAL} basis points (100%), got ${sum}`,
    );
  }
  return [...shares]
    .sort((a, b) => compareIds(a.userId, b.userId))
    .map((s) => ({ userId: s.userId, shareBps: s.shareBps, shareMinor: null }));
}

/**
 * The basis points that stand for exact parts, so everything that reads only basis points (older clients, an entry whose
 * amounts were dropped) keeps working. People are taken in user id order (`compareIds`). Nobody is reserved at first;
 * then, round by round: the 10000 basis points less one for every reserved person are split among the people who are
 * not reserved by their amounts (largest remainder: each gets the whole part of their quota, the points left over go one
 * each to the largest fractional remainders, the earlier id first on a tie). If nobody of them got 0 that is the result,
 * and every reserved person gets exactly 1; otherwise everybody who got 0 is reserved too and the round is done again.
 *
 * So the shares add up to 10000, **everybody who bears something gets at least 1** (one cent of a million still shows),
 * a larger amount never gets fewer basis points than a smaller one (equal amounts may differ by 1, the earlier id taking
 * it), and where nobody would get 0 it is exactly the plain largest-remainder split. A reserved point is not taken from
 * the largest share, which could put it below the next one ([500001, 499998, 1] gave [4999, 5000, 1]; now [5000, 4999,
 * 1]), and reserved people take no part in the next round, which could otherwise give them a second point. A round can
 * leave somebody at 0 who had a point before (a smaller total moves remainders: [23691, 1, 1] needs three rounds), so it
 * repeats; at most one round per person.
 */
export function sharesFromAmounts(amounts: readonly ShareAmount[]): Share[] {
  if (amounts.length === 0) return [];
  const sorted = [...amounts].sort((a, b) => compareIds(a.userId, b.userId));
  const reserved = sorted.map(() => false);
  for (;;) {
    const open = sorted.flatMap((_, i) => (reserved[i] ? [] : [i]));
    const points = allocate(
      minor(SHARE_BPS_TOTAL - (sorted.length - open.length)),
      open.map((i) => (sorted[i] as ShareAmount).amountMinor),
    );
    const empty = open.filter((_, j) => points[j] === 0);
    if (empty.length === 0) {
      const bps = new Map(open.map((i, j) => [i, points[j] as number]));
      return sorted.map((a, i) => ({
        userId: a.userId,
        shareBps: bps.get(i) ?? 1,
        shareMinor: a.amountMinor,
      }));
    }
    for (const i of empty) reserved[i] = true;
  }
}

/**
 * Checks exact parts of a custom split: household members, each once, positive whole amounts in minor units that add up
 * to the absolute value of `amountMinor` (a refund takes the same positive amounts). Answers the shares to freeze: the
 * amounts with the basis points `sharesFromAmounts` derives from them. Every refusal is a 400 on `shareAmounts`.
 */
export function validateShareAmounts(
  ctx: Pick<ServiceContext, "db">,
  amounts: readonly ShareAmount[],
  amountMinor: number,
): Share[] {
  const known = new Set(listPeople(ctx).map((p) => p.id));
  const seen = new Set<string>();
  for (const a of amounts) {
    if (!known.has(a.userId)) {
      throw invalidField(
        "shareAmounts",
        "A person in the share amounts is not a member of the household",
      );
    }
    if (seen.has(a.userId)) {
      throw invalidField(
        "shareAmounts",
        "A person appears twice in the share amounts",
      );
    }
    if (!Number.isSafeInteger(a.amountMinor) || a.amountMinor <= 0) {
      throw invalidField(
        "shareAmounts",
        "A share amount must be a positive whole number of minor units",
      );
    }
    seen.add(a.userId);
  }
  const total = Math.abs(amountMinor);
  const sum = amounts.reduce((acc, a) => acc + a.amountMinor, 0);
  if (sum !== total) {
    throw invalidField(
      "shareAmounts",
      `The share amounts must add up to the amount of the entry (${total} minor units), got ${sum}`,
    );
  }
  return sharesFromAmounts(amounts);
}

/**
 * The people an equal split is narrowed to: household members, each once. (Every user is a member; there is no way to
 * deactivate one, so "exists" is all there is to check.) The order is the user id order `sharesFor` takes anyway.
 */
export function validateParticipants(
  ctx: Pick<ServiceContext, "db">,
  participantIds: readonly string[],
): Person[] {
  const everybody = new Map(listPeople(ctx).map((p) => [p.id, p]));
  const seen = new Set<string>();
  const out: Person[] = [];
  for (const id of participantIds) {
    const person = everybody.get(id);
    if (!person) {
      throw invalidField(
        "participantIds",
        "A participant is not a member of the household",
      );
    }
    if (seen.has(id)) {
      throw invalidField(
        "participantIds",
        "A participant appears twice in the list",
      );
    }
    seen.add(id);
    out.push(person);
  }
  return out;
}
