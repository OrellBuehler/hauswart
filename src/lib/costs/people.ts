import type {
  CostBook,
  CostBookParticipant,
} from "#lib/api/schemas/cost-books.ts";
import type { CostEntry } from "#lib/api/schemas/costs.ts";
import type { DirectoryUser } from "#lib/api/schemas/users.ts";
import { m } from "#lib/paraglide/messages.js";

/*
 * The people of a cost book. A person id is a household member's user id or, in a group book, the id of a person outside the
 * household (their row in the book): both are random UUIDs, so one id never names both, and the forms key everything by it.
 * What goes on the wire says which kind it is (`userId` or `participantId`).
 */

/**
 * Somebody who can pay, bear a part or be paid in a book. A household member from the directory is one as it stands
 * (`DirectoryUser` is assignable): `outside` and `archived` are only set where they are true.
 */
export type CostPerson = Pick<DirectoryUser, "id" | "displayName"> & {
  /** A person outside the household (a group book); everybody else is a member. */
  outside?: boolean;
  /** What a member owns of the home, for a split by ownership. */
  ownershipBps?: number;
  /** Closed to new entries; still on the entries and payments they are part of. */
  archived?: boolean;
};

/** A reference to a person in a request: a member by `userId`, a person outside the household by `participantId`. */
export type PersonRef = { userId: string } | { participantId: string };

/** Whether a book has people of its own (members and people outside the household). */
export function isGroupBook(
  book: Pick<CostBook, "group"> | null | undefined,
): boolean {
  return book?.group === true;
}

/** Whether any of the books is a group book. */
export function hasGroupBooks(
  books: readonly Pick<CostBook, "group">[],
): boolean {
  return books.some(isGroupBook);
}

function personOfParticipant(participant: CostBookParticipant): CostPerson {
  return {
    id: participant.id,
    displayName: participant.name ?? m.cost_person_unknown(),
    ...(participant.outside ? { outside: true } : {}),
    ...(participant.archived ? { archived: true } : {}),
  };
}

type Member = Pick<DirectoryUser, "id" | "displayName"> &
  Partial<Pick<DirectoryUser, "ownershipBps">>;

/** The household's members as people. */
export function membersAsPeople(directory: readonly Member[]): CostPerson[] {
  return directory.map((user) => ({
    id: user.id,
    displayName: user.displayName,
    ...(user.ownershipBps === undefined
      ? {}
      : { ownershipBps: user.ownershipBps }),
  }));
}

/**
 * Everybody of a book: a group book's own people in the order the book gives them, else the household's members in the
 * directory's order (an ordinary book lists every member as participants too, but in id order, which reads as random). A
 * server from before group books leaves `participants` out; a book that lists none has the members as well.
 */
export function peopleOf(
  book: Pick<CostBook, "group" | "participants"> | null | undefined,
  directory: readonly Member[],
): CostPerson[] {
  const participants = book?.participants;
  return book?.group === true && participants && participants.length > 0
    ? participants.map(personOfParticipant)
    : membersAsPeople(directory);
}

/** The people an entry names already (bearers and payers), whatever the book says about them now. */
export function entryPersonIds(
  entry: Pick<CostEntry, "bearers" | "payers" | "shares" | "paidByUserId">,
): Set<string> {
  const ids = new Set<string>();
  for (const bearer of entry.bearers ?? []) {
    const id = bearer.participantId ?? bearer.userId;
    if (id) ids.add(id);
  }
  for (const share of entry.shares) ids.add(share.userId);
  for (const payer of entry.payers ?? []) {
    const id = payer.participantId ?? payer.userId;
    if (id) ids.add(id);
  }
  if (entry.paidByUserId) ids.add(entry.paidByUserId);
  return ids;
}

/**
 * The people a new choice may fall on: everybody who is not archived, and the people `keep` names (an entry that has an
 * archived person already keeps them while it is edited).
 */
export function choosablePeople(
  people: readonly CostPerson[],
  keep: ReadonlySet<string> = new Set(),
): CostPerson[] {
  return people.filter((person) => !person.archived || keep.has(person.id));
}

/** The ids of the people outside the household among `people`. */
export function outsideIds(people: readonly CostPerson[]): Set<string> {
  return new Set(people.filter((p) => p.outside).map((p) => p.id));
}

/** How a request names the person: a member by `userId`, somebody outside the household by `participantId`. */
export function personRef(id: string, outside: ReadonlySet<string>): PersonRef {
  return outside.has(id) ? { participantId: id } : { userId: id };
}

/** The id of a person an entry or balance names: the member's user id, or the participant id of somebody outside. */
export function idOfParty(party: {
  userId?: string | null | undefined;
  participantId?: string | null | undefined;
}): string {
  return party.participantId ?? party.userId ?? "";
}

/** The name of a person, as the list gives it. */
export function nameOfPerson(
  people: readonly CostPerson[],
  id: string,
): string {
  return (
    people.find((p) => p.id === id)?.displayName ?? m.cost_person_unknown()
  );
}

/**
 * The people of `ids` that the new set does not have. A book change drops them from the form: the caller says so.
 */
export function missingPeople(
  ids: readonly string[],
  next: readonly CostPerson[],
): string[] {
  const known = new Set(next.map((p) => p.id));
  return ids.filter((id) => !known.has(id));
}

/** The entries' `bearers`: everybody who bears a part, members and people outside the household (older servers: `shares`). */
export function bearersOf(
  entry: Pick<CostEntry, "bearers" | "shares">,
): NonNullable<CostEntry["bearers"]> {
  return (
    entry.bearers ??
    entry.shares.map((share) => ({
      userId: share.userId,
      participantId: null,
      name: share.userName,
      outside: false,
      shareBps: share.shareBps,
      amountMinor: share.amountMinor,
      convertedAmountMinor: null,
    }))
  );
}

/** The entry's `payers`: who paid what (older servers: the one `paidByUserId`, who paid all of it). */
export function payersOf(
  entry: Pick<
    CostEntry,
    "payers" | "paidByUserId" | "paidByName" | "amountMinor"
  >,
): NonNullable<CostEntry["payers"]> {
  if (entry.payers) return entry.payers;
  return entry.paidByUserId
    ? [
        {
          userId: entry.paidByUserId,
          participantId: null,
          name: entry.paidByName,
          outside: false,
          amountMinor: entry.amountMinor,
          convertedAmountMinor: null,
        },
      ]
    : [];
}

/** A person's name with what sets them apart in a list: "Carla (extern)", "Dario (extern, archiviert)". */
export function personLabel(person: CostPerson): string {
  const marks: string[] = [];
  if (person.outside) marks.push(m.cost_person_outside());
  if (person.archived) marks.push(m.cost_person_archived());
  return marks.length > 0
    ? `${person.displayName} (${marks.join(", ")})`
    : person.displayName;
}
