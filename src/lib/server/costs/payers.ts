import { allocate, compareIds, minor } from "#lib/money.ts";
import { costEntryPayers } from "#lib/server/db.ts";
import { invalidField } from "#lib/server/service.ts";
import {
  refOf,
  requirePerson,
  type NamedPerson,
  type PersonRef,
  type Roster,
} from "./people";

/**
 * Who paid an entry and how much. An entry paid by one household member stores only `cost_entries.paid_by_user_id`; an
 * entry with several payers, or one paid by an outside person of a group book, has a row per payer in `cost_entry_payers`
 * (and `paid_by_user_id` then names the member who paid most, so a reader that knows only one payer still sees one).
 * Every reader goes through `payersOf`, which answers the same list whichever way it is stored.
 */
export interface Payer {
  /** The person's id (a member's user id, an outside person's participant id: see `Share.userId`). */
  userId: string;
  /** True for an outside person; left out for a member. */
  outside?: boolean;
  /** What the person paid: a positive magnitude in minor units of the entry's currency. */
  amountMinor: number;
}

/** What every reader of `cost_entry_payers` selects. */
export const payerColumns = {
  entryId: costEntryPayers.entryId,
  userId: costEntryPayers.userId,
  participantId: costEntryPayers.participantId,
  amountMinor: costEntryPayers.amountMinor,
};

export interface PayerRow {
  entryId: string;
  userId: string | null;
  participantId: string | null;
  amountMinor: number;
}

/** Payer rows (selected with `payerColumns`) grouped by their entry. */
export function payersByEntry(rows: readonly PayerRow[]): Map<string, Payer[]> {
  const out = new Map<string, Payer[]>();
  for (const { entryId, userId, participantId, amountMinor } of rows) {
    const outside = participantId !== null;
    const payer: Payer = {
      userId: (outside ? participantId : userId) as string,
      ...(outside ? { outside: true as const } : {}),
      amountMinor,
    };
    const list = out.get(entryId);
    if (list) list.push(payer);
    else out.set(entryId, [payer]);
  }
  return out;
}

/**
 * The payers of an entry: its rows when it has them, else the member of `paid_by_user_id` who paid all of it, else nobody.
 * Ordered by person id.
 */
export function payersOf(
  entry: { amountMinor: number; paidByUserId: string | null },
  rows: readonly Payer[] | undefined,
): Payer[] {
  if (rows && rows.length > 0) {
    return [...rows].sort((a, b) => compareIds(a.userId, b.userId));
  }
  return entry.paidByUserId === null
    ? []
    : [
        {
          userId: entry.paidByUserId,
          amountMinor: Math.abs(entry.amountMinor),
        },
      ];
}

/**
 * The member who paid most, the earlier id on a tie; null when no member paid (only outside people did). It is what
 * `paid_by_user_id` holds next to payer rows, and what `paidByUserId` of the entry answers.
 */
export function mainMember(payers: readonly Payer[]): string | null {
  let best: Payer | undefined;
  for (const p of payers) {
    if (p.outside) continue;
    if (
      !best ||
      p.amountMinor > best.amountMinor ||
      (p.amountMinor === best.amountMinor &&
        compareIds(p.userId, best.userId) < 0)
    ) {
      best = p;
    }
  }
  return best?.userId ?? null;
}

/**
 * How payers are stored: nobody, or one member, is the column `paid_by_user_id` alone; anything else (several people, or
 * an outside person) is rows, with the column naming the member who paid most.
 */
export function storedPayers(payers: readonly Payer[]): {
  paidByUserId: string | null;
  rows: Payer[];
} {
  if (payers.length === 0) return { paidByUserId: null, rows: [] };
  const only = payers[0] as Payer;
  if (payers.length === 1 && !only.outside) {
    return { paidByUserId: only.userId, rows: [] };
  }
  return {
    paidByUserId: mainMember(payers),
    rows: [...payers].sort((a, b) => compareIds(a.userId, b.userId)),
  };
}

/** Whether the payers are stored as rows rather than in the column. */
export const hasPayerRows = (payers: readonly Payer[]): boolean =>
  storedPayers(payers).rows.length > 0;

/**
 * The payers of an entry whose amount changes in size: each pays in proportion to what they paid, divided by largest
 * remainder (ties to the earlier id) so they add up to the new amount exactly. A payer who would pay nothing is left out.
 */
export function scalePayers(
  payers: readonly Payer[],
  newMagnitude: number,
): Payer[] {
  const sorted = [...payers].sort((a, b) => compareIds(a.userId, b.userId));
  const parts = allocate(
    minor(newMagnitude),
    sorted.map((p) => p.amountMinor),
  );
  return sorted.flatMap((p, i) =>
    (parts[i] as number) > 0 ? [{ ...p, amountMinor: parts[i] as number }] : [],
  );
}

/** A payer as a request names them: a member by `userId`, an outside person by `participantId`, and what they paid. */
export type RequestedPayer = NamedPerson & { amountMinor: number };

/** What a request says about who paid. */
export interface PayerRequest {
  paidByUserId?: string | null | undefined;
  paidByParticipantId?: string | undefined;
  payers?: readonly RequestedPayer[] | undefined;
}

/**
 * Who paid, as the request says it, or undefined when it says nothing. `paidByUserId` (a member, or null for nobody) and
 * `paidByParticipantId` (an outside person) name one payer who paid all of `amountMinor`; `payers` names each payer and
 * what they paid: positive whole amounts that add up to exactly the absolute amount of the entry. Only one of the three may
 * be given. People are checked against the roster of the book (400 on the field that named them); `keep` are the people
 * the entry has already, who may stay named although archived.
 */
export function resolvePayers(
  roster: Roster,
  request: PayerRequest,
  amountMinor: number,
  keep?: ReadonlySet<string>,
): Payer[] | undefined {
  const { paidByUserId, paidByParticipantId, payers } = request;
  if (payers !== undefined) {
    if (paidByUserId !== undefined || paidByParticipantId !== undefined) {
      throw invalidField(
        "payers",
        "Give either payers or paidByUserId / paidByParticipantId, not both",
      );
    }
    return validatePayers(roster, payers, amountMinor, keep);
  }
  if (paidByUserId !== undefined && paidByParticipantId !== undefined) {
    throw invalidField(
      "paidByParticipantId",
      "Give either paidByUserId or paidByParticipantId, not both",
    );
  }
  const whole = Math.abs(amountMinor);
  if (paidByUserId === null) return [];
  const one = (person: PersonRef, field: string): Payer[] => {
    const found = requirePerson(
      roster,
      person,
      field,
      { notAMember: "User does not exist" },
      keep,
    );
    return [
      {
        userId: found.id,
        ...(found.outside ? { outside: true as const } : {}),
        amountMinor: whole,
      },
    ];
  };
  if (paidByUserId !== undefined) {
    return one({ id: paidByUserId, outside: false }, "paidByUserId");
  }
  if (paidByParticipantId !== undefined) {
    return one(
      { id: paidByParticipantId, outside: true },
      "paidByParticipantId",
    );
  }
  return undefined;
}

/** Checks `payers`: people of the book, each once, positive whole amounts adding up to the absolute amount of the entry. */
export function validatePayers(
  roster: Roster,
  requested: readonly RequestedPayer[],
  amountMinor: number,
  keep?: ReadonlySet<string>,
): Payer[] {
  const seen = new Set<string>();
  const out: Payer[] = [];
  for (const p of requested) {
    const person = requirePerson(
      roster,
      refOf(p),
      "payers",
      { notAMember: "A payer is not a member of the household" },
      keep,
    );
    if (seen.has(person.id)) {
      throw invalidField("payers", "A person appears twice in the payers");
    }
    if (!Number.isSafeInteger(p.amountMinor) || p.amountMinor <= 0) {
      throw invalidField(
        "payers",
        "A payer's amount must be a positive whole number of minor units",
      );
    }
    seen.add(person.id);
    out.push({
      userId: person.id,
      ...(person.outside ? { outside: true as const } : {}),
      amountMinor: p.amountMinor,
    });
  }
  const total = Math.abs(amountMinor);
  const sum = requested.reduce((acc, p) => acc + p.amountMinor, 0);
  if (sum !== total) {
    throw invalidField(
      "payers",
      `The payers must add up to the amount of the entry (${total} minor units), got ${sum}`,
    );
  }
  return out.sort((a, b) => compareIds(a.userId, b.userId));
}
