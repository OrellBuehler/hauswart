import { and, eq, inArray } from "drizzle-orm";
import type { CostBookParticipantInput } from "#lib/api/schemas/cost-books.ts";
import { nameKey } from "#lib/costs/names.ts";
import {
  costBookParticipants,
  costBooks,
  costEntries,
  costEntryPayers,
  costEntryShares,
  settlements,
  users,
  type DB,
} from "#lib/server/db.ts";
import {
  conflict,
  invalidField,
  isUniqueViolation,
} from "#lib/server/service.ts";
import { bookParticipantRows } from "./people";
import { payerColumns } from "./payers";
import { shareColumns } from "./split";

/** How much of a book a person is part of: the entries they bear or paid, the payments they made or received. */
export interface Involvement {
  entryCount: number;
  settlementCount: number;
}

/**
 * Who is part of anything booked in the book, with how many entries and payments (person ids: a member's user id, an
 * outside person's participant id). Such a person cannot leave the book's list: entries and balances would lose them.
 */
export function involvementOf(
  db: DB,
  bookId: string,
): Map<string, Involvement> {
  const out = new Map<string, Involvement>();
  const of = (id: string) => {
    let hit = out.get(id);
    if (!hit) {
      hit = { entryCount: 0, settlementCount: 0 };
      out.set(id, hit);
    }
    return hit;
  };
  const inEntries = new Map<string, Set<string>>();
  const touch = (entryId: string, ...ids: (string | null)[]) => {
    let set = inEntries.get(entryId);
    if (!set) {
      set = new Set();
      inEntries.set(entryId, set);
    }
    for (const id of ids) if (id !== null) set.add(id);
  };
  for (const r of db
    .select(shareColumns)
    .from(costEntryShares)
    .innerJoin(costEntries, eq(costEntries.id, costEntryShares.entryId))
    .where(eq(costEntries.bookId, bookId))
    .all()) {
    touch(r.entryId, r.userId, r.participantId);
  }
  for (const r of db
    .select(payerColumns)
    .from(costEntryPayers)
    .innerJoin(costEntries, eq(costEntries.id, costEntryPayers.entryId))
    .where(eq(costEntries.bookId, bookId))
    .all()) {
    touch(r.entryId, r.userId, r.participantId);
  }
  for (const r of db
    .select({ id: costEntries.id, paidByUserId: costEntries.paidByUserId })
    .from(costEntries)
    .where(eq(costEntries.bookId, bookId))
    .all()) {
    touch(r.id, r.paidByUserId);
  }
  for (const ids of inEntries.values()) {
    for (const id of ids) of(id).entryCount++;
  }
  for (const r of db
    .select({
      fromUserId: settlements.fromUserId,
      fromParticipantId: settlements.fromParticipantId,
      toUserId: settlements.toUserId,
      toParticipantId: settlements.toParticipantId,
    })
    .from(settlements)
    .where(eq(settlements.bookId, bookId))
    .all()) {
    of((r.fromParticipantId ?? r.fromUserId) as string).settlementCount++;
    of((r.toParticipantId ?? r.toUserId) as string).settlementCount++;
  }
  return out;
}

const problem = (message: string) => invalidField("participants", message);

/** The people who are part of the book but not in `listed`: a 409 that says who and how much of the book they are. */
function refuseOrphans(
  db: DB,
  involvement: ReadonlyMap<string, Involvement>,
  listed: ReadonlySet<string>,
  names: ReadonlyMap<string, string | null>,
  outsideOnly: boolean,
  outsiders: ReadonlySet<string>,
): void {
  const orphans = [...involvement].filter(
    ([id]) => !listed.has(id) && (!outsideOnly || outsiders.has(id)),
  );
  if (orphans.length === 0) return;
  const unknown = orphans.map(([id]) => id).filter((id) => !names.has(id));
  const known = new Map(names);
  if (unknown.length > 0) {
    for (const u of db
      .select({
        id: users.id,
        name: users.displayName,
        username: users.username,
      })
      .from(users)
      .where(inArray(users.id, unknown))
      .all()) {
      known.set(u.id, u.name ?? u.username);
    }
  }
  throw conflict(
    outsideOnly
      ? "This cost book still has entries or payments with people outside the household; they cannot leave it"
      : "These people are part of entries or payments of this cost book: list them (archived, if they take no new entries) instead of leaving them out",
    {
      people: orphans.map(([id, count]) => ({
        userId: outsiders.has(id) ? null : id,
        participantId: outsiders.has(id) ? id : null,
        name: known.get(id) ?? null,
        entryCount: count.entryCount,
        settlementCount: count.settlementCount,
      })),
    },
  );
}

/**
 * Sets the people of a book (see `setCostBookParticipantsRequestSchema`): validates the list, then adds, renames,
 * archives, restores and removes rows so the book has exactly these people in this order. Runs inside the caller's
 * transaction. An empty list is an ordinary book (no rows); a list has at least two people. A person who is part of
 * entries or payments cannot be left out (409 with how much of the book they are); everybody else who is left out is
 * removed. A group book's default split cannot be `ownership`: it is switched to `equal`.
 */
export function applyParticipants(
  ctx: { db: DB; now: number },
  bookId: string,
  input: readonly CostBookParticipantInput[],
): void {
  const { db } = ctx;
  const existing = bookParticipantRows({ db }, bookId);
  const members = new Map(
    existing.filter((p) => !p.outside).map((p) => [p.id, p]),
  );
  const outsiders = new Map(
    existing.filter((p) => p.outside).map((p) => [p.id, p]),
  );
  const involvement = involvementOf(db, bookId);
  const names = new Map(existing.map((p) => [p.id, p.name]));
  const outsideIds = new Set(outsiders.keys());

  if (input.length === 0) {
    // Back to an ordinary book: every member, nobody outside. A person outside the household who is part of entries or
    // payments cannot go.
    refuseOrphans(db, involvement, new Set(), names, true, outsideIds);
    db.delete(costBookParticipants)
      .where(eq(costBookParticipants.bookId, bookId))
      .run();
    return;
  }
  if (input.length < 2) {
    throw problem("A cost book with its own people needs at least two");
  }

  const seen = new Set<string>();
  const listedMembers: { id: string; archived: boolean }[] = [];
  const listedOutsiders: { id: string; name: string; archived: boolean }[] = [];
  const newOutsiders: string[] = [];
  const order: { kind: "member" | "outsider" | "new"; at: number }[] = [];
  for (const item of input) {
    const archived = item.archived === true;
    if (item.userId !== undefined) {
      if (seen.has(item.userId)) throw problem("A member is listed twice");
      seen.add(item.userId);
      order.push({ kind: "member", at: listedMembers.length });
      listedMembers.push({ id: item.userId, archived });
    } else if (item.participantId !== undefined) {
      const current = outsiders.get(item.participantId);
      if (!current) {
        throw problem(
          "A person outside the household is not in this cost book",
        );
      }
      if (seen.has(item.participantId)) {
        throw problem("A person is listed twice");
      }
      seen.add(item.participantId);
      order.push({ kind: "outsider", at: listedOutsiders.length });
      listedOutsiders.push({
        id: item.participantId,
        name: item.name ?? (current.name as string),
        archived,
      });
    } else {
      order.push({ kind: "new", at: newOutsiders.length });
      newOutsiders.push(item.name as string);
    }
  }
  if (listedMembers.length > 0) {
    const known = new Set(
      db
        .select({ id: users.id })
        .from(users)
        .where(
          inArray(
            users.id,
            listedMembers.map((m) => m.id),
          ),
        )
        .all()
        .map((u) => u.id),
    );
    if (listedMembers.some((m) => !known.has(m.id))) {
      throw problem("A person is not a member of the household");
    }
  }
  refuseOrphans(db, involvement, seen, names, false, outsideIds);

  // A name is used once in a book, without regard to case.
  const claimed = new Set<string>();
  const claim = (name: string) => {
    const key = nameKey(name);
    if (claimed.has(key)) {
      throw problem(`The name "${name}" is used twice in this book`);
    }
    claimed.add(key);
  };
  for (const o of listedOutsiders) claim(o.name);
  for (const name of newOutsiders) claim(name);

  const now = new Date(ctx.now);
  const removed = existing.filter((p) => !seen.has(p.id));
  try {
    if (removed.length > 0) {
      db.delete(costBookParticipants)
        .where(
          inArray(
            costBookParticipants.id,
            removed.map((p) => p.rowId as string),
          ),
        )
        .run();
    }
    // Two passes keep a swap of names between two people from meeting the unique index half way.
    for (const o of listedOutsiders) {
      db.update(costBookParticipants)
        .set({ name: o.id })
        .where(eq(costBookParticipants.id, o.id))
        .run();
    }
    order.forEach((slot, sortOrder) => {
      if (slot.kind === "member") {
        const m = listedMembers[slot.at] as (typeof listedMembers)[number];
        const row = members.get(m.id);
        if (row) {
          db.update(costBookParticipants)
            .set({
              sortOrder,
              archivedAt: m.archived ? (row.archived ? undefined : now) : null,
            })
            .where(eq(costBookParticipants.id, row.rowId as string))
            .run();
        } else {
          db.insert(costBookParticipants)
            .values({
              bookId,
              userId: m.id,
              sortOrder,
              archivedAt: m.archived ? now : null,
            })
            .run();
        }
      } else if (slot.kind === "outsider") {
        const o = listedOutsiders[slot.at] as (typeof listedOutsiders)[number];
        const row = outsiders.get(o.id);
        db.update(costBookParticipants)
          .set({
            name: o.name,
            sortOrder,
            archivedAt: o.archived ? (row?.archived ? undefined : now) : null,
          })
          .where(eq(costBookParticipants.id, o.id))
          .run();
      } else {
        db.insert(costBookParticipants)
          .values({
            bookId,
            name: newOutsiders[slot.at] as string,
            sortOrder,
          })
          .run();
      }
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw problem("A name or a member is used twice in this book");
    }
    throw err;
  }
  db.update(costBooks)
    .set({ defaultSplitMode: "equal" })
    .where(
      and(
        eq(costBooks.id, bookId),
        eq(costBooks.defaultSplitMode, "ownership"),
      ),
    )
    .run();
}
