import { asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { costBookParticipants, users } from "#lib/server/db.ts";
import { invalidField, type ServiceContext } from "#lib/server/service.ts";

type Db = Pick<ServiceContext, "db">;

/**
 * A person money is booked for: a household member, or an outside person of a group book (a name and no account). Both are
 * identified by one string, the person id: a member's user id, an outside person's participant id. The two come from
 * different tables and are random UUIDs, so one id never names both; it is what money is ordered by (`compareIds`) and
 * keyed by everywhere (the ledger, the shares, the payers).
 */
export interface PersonRef {
  id: string;
  outside: boolean;
}

/** A person as a request names one: `userId` for a member, `participantId` for an outside person (exactly one is set). */
export interface NamedPerson {
  userId?: string | undefined;
  participantId?: string | undefined;
}

export function refOf(named: NamedPerson): PersonRef {
  return named.participantId === undefined
    ? { id: named.userId as string, outside: false }
    : { id: named.participantId, outside: true };
}

/** The two columns a person is stored in: `user_id` for a member, `participant_id` for an outside person. */
export function columnsOf(person: PersonRef): {
  userId: string | null;
  participantId: string | null;
} {
  return person.outside
    ? { userId: null, participantId: person.id }
    : { userId: person.id, participantId: null };
}

/** The person a stored row says (exactly one of its two columns is set). */
export function personOfRow(row: {
  userId: string | null;
  participantId: string | null;
}): PersonRef {
  return row.participantId === null
    ? { id: row.userId as string, outside: false }
    : { id: row.participantId, outside: true };
}

export interface RosterPerson extends PersonRef {
  /** A member's display name (else user name), an outside person's name. */
  name: string | null;
  /** Share of the shared costs a member bears under the `ownership` split; 0 for an outside person. */
  ownershipBps: number;
  /** Takes no new entries (a group book's person who was archived). Always false in an ordinary book. */
  archived: boolean;
  sortOrder: number;
  /** The stored row of a group book's person; null in an ordinary book, which has no rows. */
  rowId: string | null;
}

/**
 * Who a cost book has. An ordinary book (no rows in `cost_book_participants`) has every household member; a group book
 * has the people of its rows, members who take part and outside people. Everything that names people for an entry or a
 * payment is checked against it.
 */
export interface Roster {
  bookId: string | null;
  group: boolean;
  /** Every person of the book, archived ones included. */
  all: Map<string, RosterPerson>;
}

const userName = sql<
  string | null
>`coalesce(${users.displayName}, ${users.username})`;

/** The household's members as the roster of an ordinary book. */
export function everybody(ctx: Db): RosterPerson[] {
  return ctx.db
    .select({
      id: users.id,
      name: userName,
      ownershipBps: users.ownershipBps,
    })
    .from(users)
    .orderBy(asc(users.id))
    .all()
    .map((u, i) => ({
      id: u.id,
      outside: false,
      name: u.name,
      ownershipBps: u.ownershipBps,
      archived: false,
      sortOrder: i,
      rowId: null,
    }));
}

/** The rows of `cost_book_participants` (the books' people) matching `where`, as roster people with the book they are in. */
function participantRows(
  ctx: Db,
  where: SQL | undefined,
): { bookId: string; person: RosterPerson }[] {
  return ctx.db
    .select({
      row: costBookParticipants,
      name: userName,
      ownershipBps: users.ownershipBps,
    })
    .from(costBookParticipants)
    .leftJoin(users, eq(users.id, costBookParticipants.userId))
    .where(where)
    .orderBy(
      asc(costBookParticipants.bookId),
      asc(costBookParticipants.sortOrder),
      asc(costBookParticipants.createdAt),
      asc(costBookParticipants.id),
    )
    .all()
    .map(({ row, name, ownershipBps }) => {
      const outside = row.userId === null;
      return {
        bookId: row.bookId,
        person: {
          id: (outside ? row.id : row.userId) as string,
          outside,
          name: outside ? row.name : name,
          ownershipBps: outside ? 0 : (ownershipBps ?? 0),
          archived: row.archivedAt !== null,
          sortOrder: row.sortOrder,
          rowId: row.id,
        },
      };
    });
}

/** The people of a group book in the order they were given, or nobody for an ordinary book. */
export function bookParticipantRows(ctx: Db, bookId: string): RosterPerson[] {
  return participantRows(ctx, eq(costBookParticipants.bookId, bookId)).map(
    (r) => r.person,
  );
}

/** The people of every group book (or of the given ones), by book, in the order they were given. */
export function participantsByBook(
  ctx: Db,
  bookIds?: readonly string[],
): Map<string, RosterPerson[]> {
  const out = new Map<string, RosterPerson[]>();
  if (bookIds?.length === 0) return out;
  const rows = participantRows(
    ctx,
    bookIds ? inArray(costBookParticipants.bookId, [...bookIds]) : undefined,
  );
  for (const { bookId, person } of rows) {
    const list = out.get(bookId);
    if (list) list.push(person);
    else out.set(bookId, [person]);
  }
  return out;
}

/** Who a book has. `bookId` null (nothing named yet) is an ordinary book. */
export function loadRoster(ctx: Db, bookId: string | null): Roster {
  const rows = bookId === null ? [] : bookParticipantRows(ctx, bookId);
  const people = rows.length > 0 ? rows : everybody(ctx);
  return {
    bookId,
    group: rows.length > 0,
    all: new Map(people.map((p) => [p.id, p])),
  };
}

/** The people who may be named on a new entry: not archived, by person id. */
export function activePeople(roster: Roster): RosterPerson[] {
  return [...roster.all.values()]
    .filter((p) => !p.archived)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The books that are group books (they have people of their own), by id. */
export function groupBookIds(ctx: Db): Set<string> {
  return new Set(
    ctx.db
      .selectDistinct({ bookId: costBookParticipants.bookId })
      .from(costBookParticipants)
      .all()
      .map((r) => r.bookId),
  );
}

/** Whether the book named by the column is a group book, for a `where` over a query on `cost_entries` or `settlements`. */
export const inGroupBook = (bookIdColumn: string): SQL =>
  sql`exists (select 1 from cost_book_participants where cost_book_participants.book_id = ${sql.raw(bookIdColumn)})`;

/** The opposite: the book is an ordinary one, or there is none (a payment across all books). */
export const notInGroupBook = (bookIdColumn: string): SQL =>
  sql`not exists (select 1 from cost_book_participants where cost_book_participants.book_id = ${sql.raw(bookIdColumn)})`;

/** What `requirePerson` says is wrong with a named person. */
export interface PersonWording {
  /** For a household member who is not one (an ordinary book, or no such user). */
  notAMember: string;
  /** For a group book's member who is not among its people. */
  notInBook?: string;
  /** For an outside person who is not among the people of the book. */
  unknownOutside?: string;
  /** For an outside person named in an ordinary book. */
  noOutsideInBook?: string;
  /** For a person who is archived in the group book. */
  archived?: string;
}

const DEFAULT_WORDING: Required<PersonWording> = {
  notAMember: "A person is not a member of the household",
  notInBook: "A household member who does not take part in this cost book",
  unknownOutside: "A person outside the household is not in this cost book",
  noOutsideInBook: "This cost book has no people outside the household",
  archived: "A person is archived in this cost book and takes no new entries",
};

/**
 * The person a request names, checked against the book's roster: a member must exist (and take part, in a group book), an
 * outside person must belong to this group book, and nobody archived is named on a new entry unless `keep` holds them
 * (the people an entry has already: sending them back is no change). Every refusal is a 400 on `field`.
 */
export function requirePerson(
  roster: Roster,
  named: PersonRef,
  field: string,
  wording: PersonWording,
  keep?: ReadonlySet<string>,
): RosterPerson {
  const words = { ...DEFAULT_WORDING, ...wording };
  const person = roster.all.get(named.id);
  if (named.outside) {
    if (!roster.group) throw invalidField(field, words.noOutsideInBook);
    if (!person?.outside) throw invalidField(field, words.unknownOutside);
  } else if (!person || person.outside) {
    throw invalidField(
      field,
      roster.group && roster.all.size > 0 && !person
        ? words.notInBook
        : words.notAMember,
    );
  }
  if (person.archived && !keep?.has(person.id)) {
    throw invalidField(field, words.archived);
  }
  return person;
}
