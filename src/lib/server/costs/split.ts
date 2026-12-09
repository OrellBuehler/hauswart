import { asc } from "drizzle-orm";
import type { CostCustomSplitBy, CostSplitMode } from "#lib/api/enums.ts";
import { SHARE_BPS_TOTAL } from "#lib/api/schemas/costs.ts";
import { allocate, compareIds, minor } from "#lib/money.ts";
import { costEntryShares, users } from "#lib/server/db.ts";
import { invalidField, type ServiceContext } from "#lib/server/service.ts";
import {
  activePeople,
  loadRoster,
  refOf,
  requirePerson,
  type NamedPerson,
  type Roster,
} from "./people";

/** The order of people wherever money is divided (defined in `money.ts` so client code can use it too). */
export { compareIds };

/**
 * A frozen share as it is stored and read. `shareMinor` is required, null included, so a reader cannot leave it out by
 * accident: rows selected without it (`shareColumns`) do not fit, and every split by basis points says null outright.
 */
export interface Share {
  /**
   * The person's id: a household member's user id or, for an outside person of a group book (`outside`), the id of their
   * row in the book. Money is ordered and keyed by it (`compareIds`).
   */
  userId: string;
  /** True for an outside person; left out (not `false`) for a member, so shares of ordinary books look as they always did. */
  outside?: boolean;
  shareBps: number;
  /**
   * The person's exact part of a custom split entered as amounts: a positive magnitude in minor units of the entry's
   * currency. Null for every other split, and once the amount of the entry changed.
   */
  shareMinor: number | null;
}

/** A share in basis points as a request names it (`shares`): a member by `userId`, an outside person by `participantId`. */
export type BpsShare = NamedPerson & { shareBps: number };

/** A person's part of an entry: the share and what of the amount it comes to, signed like the entry. */
export interface SharePart {
  userId: string;
  outside?: boolean;
  shareBps: number;
  amountMinor: number;
}

/** Exact parts as a request names them: positive magnitudes in minor units. */
export type ShareAmount = NamedPerson & { amountMinor: number };

export interface Person {
  id: string;
  ownershipBps: number;
  /** An outside person of a group book (their `id` is the id of their row in the book). */
  outside?: boolean;
}

/** `{outside: true}` for an outside person, nothing for a member: the property is left out so ordinary books are unchanged. */
const outsideMark = (outside: boolean | undefined) =>
  outside ? { outside: true as const } : {};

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
      ...outsideMark(p.outside),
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
      ...outsideMark(s.outside),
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
    ...outsideMark(s.outside),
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
  participantId: costEntryShares.participantId,
  shareBps: costEntryShares.shareBps,
  shareMinor: costEntryShares.shareMinor,
};

/** A row of `cost_entry_shares` as `shareColumns` selects it: the person is `userId` or, for an outside person, `participantId`. */
export interface ShareRow {
  entryId: string;
  userId: string | null;
  participantId?: string | null;
  shareBps: number;
  shareMinor: number | null;
}

/** Share rows (selected with `shareColumns`) grouped by their entry. */
export function sharesByEntry(rows: readonly ShareRow[]): Map<string, Share[]> {
  const out = new Map<string, Share[]>();
  for (const { entryId, userId, participantId, shareBps, shareMinor } of rows) {
    const list = out.get(entryId);
    const outside = participantId !== undefined && participantId !== null;
    const share: Share = {
      userId: (outside ? participantId : userId) as string,
      ...outsideMark(outside),
      shareBps,
      shareMinor,
    };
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

/**
 * Checks explicit shares: people of the book (the roster; an ordinary book's are the household members), each once,
 * adding up to 100%. `keep` are the people an entry has already, who may be named even if archived.
 */
export function validateCustomShares(
  ctx: Pick<ServiceContext, "db">,
  shares: readonly BpsShare[],
  roster: Roster = loadRoster(ctx, null),
  keep?: ReadonlySet<string>,
): Share[] {
  const seen = new Set<string>();
  const out: Share[] = [];
  for (const s of shares) {
    const person = requirePerson(
      roster,
      refOf(s),
      "shares",
      { notAMember: "A person in the shares does not exist" },
      keep,
    );
    if (seen.has(person.id)) {
      throw invalidField("shares", "A person appears twice in the shares");
    }
    seen.add(person.id);
    out.push({
      userId: person.id,
      ...outsideMark(person.outside),
      shareBps: s.shareBps,
      shareMinor: null,
    });
  }
  const sum = shares.reduce((acc, s) => acc + s.shareBps, 0);
  if (sum !== SHARE_BPS_TOTAL) {
    throw invalidField(
      "shares",
      `The shares must add up to ${SHARE_BPS_TOTAL} basis points (100%), got ${sum}`,
    );
  }
  return out.sort((a, b) => compareIds(a.userId, b.userId));
}

/** A person's exact part keyed by person id: what `sharesFromAmounts` takes. */
export interface PartAmount {
  userId: string;
  outside?: boolean;
  amountMinor: number;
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
export function sharesFromAmounts(amounts: readonly PartAmount[]): Share[] {
  if (amounts.length === 0) return [];
  const sorted = [...amounts].sort((a, b) => compareIds(a.userId, b.userId));
  const reserved = sorted.map(() => false);
  for (;;) {
    const open = sorted.flatMap((_, i) => (reserved[i] ? [] : [i]));
    const points = allocate(
      minor(SHARE_BPS_TOTAL - (sorted.length - open.length)),
      open.map((i) => (sorted[i] as PartAmount).amountMinor),
    );
    const empty = open.filter((_, j) => points[j] === 0);
    if (empty.length === 0) {
      const bps = new Map(open.map((i, j) => [i, points[j] as number]));
      return sorted.map((a, i) => ({
        userId: a.userId,
        ...outsideMark(a.outside),
        shareBps: bps.get(i) ?? 1,
        shareMinor: a.amountMinor,
      }));
    }
    for (const i of empty) reserved[i] = true;
  }
}

/**
 * Checks exact parts of a custom split: people of the book, each once, positive whole amounts in minor units that add up
 * to the absolute value of `amountMinor` (a refund takes the same positive amounts). Answers the shares to freeze: the
 * amounts with the basis points `sharesFromAmounts` derives from them. Every refusal is a 400 on `shareAmounts`.
 */
export function validateShareAmounts(
  ctx: Pick<ServiceContext, "db">,
  amounts: readonly ShareAmount[],
  amountMinor: number,
  roster: Roster = loadRoster(ctx, null),
  keep?: ReadonlySet<string>,
): Share[] {
  const seen = new Set<string>();
  const parts: PartAmount[] = [];
  for (const a of amounts) {
    const person = requirePerson(
      roster,
      refOf(a),
      "shareAmounts",
      {
        notAMember:
          "A person in the share amounts is not a member of the household",
      },
      keep,
    );
    if (seen.has(person.id)) {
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
    seen.add(person.id);
    parts.push({
      userId: person.id,
      ...outsideMark(person.outside),
      amountMinor: a.amountMinor,
    });
  }
  const total = Math.abs(amountMinor);
  const sum = amounts.reduce((acc, a) => acc + a.amountMinor, 0);
  if (sum !== total) {
    throw invalidField(
      "shareAmounts",
      `The share amounts must add up to the amount of the entry (${total} minor units), got ${sum}`,
    );
  }
  return sharesFromAmounts(parts);
}

/**
 * The people an equal split is narrowed to: members by `participantIds`, outside people of a group book by
 * `outsideParticipantIds`, each once, all of them people of the book (an ordinary book has no outside people). Answers
 * them in person id order, which `sharesFor` takes anyway. Every refusal is a 400 on the field that named the person.
 */
export function validateParticipants(
  ctx: Pick<ServiceContext, "db">,
  participantIds: readonly string[],
  outsideParticipantIds: readonly string[] = [],
  roster: Roster = loadRoster(ctx, null),
  keep?: ReadonlySet<string>,
): Person[] {
  const seen = new Set<string>();
  const out: Person[] = [];
  const named: [string, string, boolean][] = [
    ...participantIds.map((id): [string, string, boolean] => [
      "participantIds",
      id,
      false,
    ]),
    ...outsideParticipantIds.map((id): [string, string, boolean] => [
      "outsideParticipantIds",
      id,
      true,
    ]),
  ];
  for (const [field, id, outside] of named) {
    const person = requirePerson(
      roster,
      { id, outside },
      field,
      {
        notAMember: "A participant is not a member of the household",
        unknownOutside: "A participant is not a person of this cost book",
      },
      keep,
    );
    if (seen.has(person.id)) {
      throw invalidField(field, "A participant appears twice in the list");
    }
    seen.add(person.id);
    out.push({
      id: person.id,
      ownershipBps: person.ownershipBps,
      ...outsideMark(person.outside),
    });
  }
  return out;
}

/** The people of a book an `equal` split without a list is among: everybody who is not archived. */
export function everybodyOf(roster: Roster): Person[] {
  return activePeople(roster).map((p) => ({
    id: p.id,
    ownershipBps: p.ownershipBps,
    ...outsideMark(p.outside),
  }));
}
