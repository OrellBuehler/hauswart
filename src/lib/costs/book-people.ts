import { isApiError } from "#lib/api/errors.ts";
import {
  COST_BOOK_PARTICIPANT_NAME_MAX,
  COST_BOOK_PARTICIPANTS_MAX,
  type CostBook,
  type CostBookParticipantInput,
} from "#lib/api/schemas/cost-books.ts";
import type { DirectoryUser } from "#lib/api/schemas/users.ts";
import { m } from "#lib/paraglide/messages.js";

/*
 * The people section of the book form: a book is either for everybody in the household (the default) or a group book with
 * people of its own: some of the household's members and people from outside it. What the person edits here becomes the
 * `participants` of `POST /cost-books` or `PUT /cost-books/{id}/participants`.
 */

export type BookPeopleMode = "household" | "own";

export type BookPersonDraft = {
  /** Keys the row in the list; never sent. */
  key: string;
  /** The member's user id, "" for a person from outside. */
  userId: string;
  /** The id of the row of a person from outside who is in the book already, "" for a new one or a member. */
  participantId: string;
  /** The name of a person from outside as typed; members have the name of the directory. */
  name: string;
  archived: boolean;
};

export type BookPeopleDraft = {
  mode: BookPeopleMode;
  people: BookPersonDraft[];
};

export type PeopleDirectory = Pick<DirectoryUser, "id" | "displayName">;

let counter = 0;
const newKey = () => `p${++counter}`;

/** A member row. */
export function memberRow(userId: string, archived = false): BookPersonDraft {
  return { key: `m:${userId}`, userId, participantId: "", name: "", archived };
}

/** The draft of a book's people: a group book's own, or for an ordinary book (or none yet) every member, in "household" mode. */
export function bookPeopleDraft(
  book: Pick<CostBook, "group" | "participants"> | undefined,
): BookPeopleDraft {
  if (!book?.group || !book.participants)
    return { mode: "household", people: [] };
  return {
    mode: "own",
    people: book.participants.map((p) =>
      p.outside
        ? {
            key: `o:${p.id}`,
            userId: "",
            participantId: p.participantId ?? p.id,
            name: p.name ?? "",
            archived: p.archived,
          }
        : memberRow(p.userId ?? p.id, p.archived),
    ),
  };
}

/** "Own people" for the first time: every member of the household is part of it until the person unticks them. */
export function ownPeople(
  draft: BookPeopleDraft,
  directory: readonly PeopleDirectory[],
): BookPeopleDraft {
  if (draft.people.length > 0) return { ...draft, mode: "own" };
  return {
    mode: "own",
    people: directory.map((user) => memberRow(user.id)),
  };
}

export function householdPeople(draft: BookPeopleDraft): BookPeopleDraft {
  return { ...draft, mode: "household" };
}

export function isMemberTicked(
  draft: BookPeopleDraft,
  userId: string,
): boolean {
  return draft.people.some((p) => p.userId === userId);
}

/** Ticks or unticks a member. */
export function toggleMember(
  draft: BookPeopleDraft,
  userId: string,
): BookPeopleDraft {
  return isMemberTicked(draft, userId)
    ? { ...draft, people: draft.people.filter((p) => p.userId !== userId) }
    : { ...draft, people: [...draft.people, memberRow(userId)] };
}

const nameKey = (name: string) => name.trim().toLocaleLowerCase();

/** The people from outside, in the order given. */
export function outsideRows(draft: BookPeopleDraft): BookPersonDraft[] {
  return draft.people.filter((p) => p.userId === "");
}

export type NameProblem = "empty" | "duplicate" | "too_long";

/** What is wrong with a name for a person from outside; `except` is the row being renamed. */
export function nameProblem(
  draft: BookPeopleDraft,
  name: string,
  except?: string,
): NameProblem | undefined {
  const trimmed = name.trim();
  if (trimmed === "") return "empty";
  if (trimmed.length > COST_BOOK_PARTICIPANT_NAME_MAX) return "too_long";
  const taken = outsideRows(draft).some(
    (p) => p.key !== except && nameKey(p.name) === nameKey(trimmed),
  );
  return taken ? "duplicate" : undefined;
}

export function nameProblemText(problem: NameProblem): string {
  switch (problem) {
    case "empty":
      return m.field_required();
    case "duplicate":
      return m.costbook_people_name_duplicate();
    case "too_long":
      return m.costbook_people_name_too_long({
        max: COST_BOOK_PARTICIPANT_NAME_MAX,
      });
  }
}

/** Adds a person from outside; the draft is unchanged when the name does not do (`nameProblem` says why). */
export function addOutside(
  draft: BookPeopleDraft,
  name: string,
): BookPeopleDraft {
  if (nameProblem(draft, name)) return draft;
  return {
    ...draft,
    people: [
      ...draft.people,
      {
        key: newKey(),
        userId: "",
        participantId: "",
        name: name.trim(),
        archived: false,
      },
    ],
  };
}

export function renameOutside(
  draft: BookPeopleDraft,
  key: string,
  name: string,
): BookPeopleDraft {
  return {
    ...draft,
    people: draft.people.map((p) => (p.key === key ? { ...p, name } : p)),
  };
}

export function setArchived(
  draft: BookPeopleDraft,
  key: string,
  archived: boolean,
): BookPeopleDraft {
  return {
    ...draft,
    people: draft.people.map((p) => (p.key === key ? { ...p, archived } : p)),
  };
}

export function removePerson(
  draft: BookPeopleDraft,
  key: string,
): BookPeopleDraft {
  return { ...draft, people: draft.people.filter((p) => p.key !== key) };
}

export type BookPeopleErrors = {
  /** At least two people, at most twenty. */
  people?: string;
  /** A name that is empty, taken or too long, by the row's key. */
  names: Record<string, string>;
  /** A name typed into the field for a new person and not added: saving would lose it. */
  pending?: string;
};

/** What stops the people from being saved; empty for a book for the household. `pending` is the text in the field for a new person. */
export function checkBookPeople(
  draft: BookPeopleDraft,
  pending = "",
): BookPeopleErrors {
  const errors: BookPeopleErrors = { names: {} };
  if (draft.mode !== "own") return errors;
  if (pending.trim() !== "") {
    errors.pending = m.costbook_people_pending({ name: pending.trim() });
  }
  if (draft.people.length < 2) errors.people = m.costbook_people_min();
  else if (draft.people.length > COST_BOOK_PARTICIPANTS_MAX) {
    errors.people = m.costbook_people_max({ max: COST_BOOK_PARTICIPANTS_MAX });
  }
  for (const row of outsideRows(draft)) {
    const problem = nameProblem(draft, row.name, row.key);
    if (problem) errors.names[row.key] = nameProblemText(problem);
  }
  return errors;
}

export function hasPeopleErrors(errors: BookPeopleErrors): boolean {
  return (
    errors.people !== undefined ||
    errors.pending !== undefined ||
    Object.keys(errors.names).length > 0
  );
}

/** The people as `participants` of a request: a member by `userId`, a person from outside who is in the book by `participantId`, a new one by `name`. */
export function participantsRequest(
  draft: BookPeopleDraft,
): CostBookParticipantInput[] {
  return draft.people.map((p) => {
    if (p.userId !== "") {
      return { userId: p.userId, ...(p.archived ? { archived: true } : {}) };
    }
    const name = p.name.trim();
    if (p.participantId !== "") {
      return {
        participantId: p.participantId,
        name,
        ...(p.archived ? { archived: true } : {}),
      };
    }
    return { name };
  });
}

/** The `participants` of `POST /cost-books`: only for a group book. New people have no archived state. */
export function createParticipants(
  draft: BookPeopleDraft,
): CostBookParticipantInput[] | undefined {
  return draft.mode === "own" ? participantsRequest(draft) : undefined;
}

/**
 * The `participants` of `PUT /cost-books/{id}/participants` when the people differ from the book's: the list for a group
 * book, an empty one to make a group book an ordinary one again; undefined when nothing changed.
 */
export function participantsChange(
  draft: BookPeopleDraft,
  book: Pick<CostBook, "group" | "participants">,
): CostBookParticipantInput[] | undefined {
  const wasGroup = book.group === true;
  if (draft.mode === "household") return wasGroup ? [] : undefined;
  const next = participantsRequest(draft);
  if (!wasGroup) return next;
  const before = participantsRequest(bookPeopleDraft(book));
  return JSON.stringify(before) === JSON.stringify(next) ? undefined : next;
}

export type PeopleConflict = {
  userId: string;
  participantId: string;
  name: string;
  entryCount: number;
  settlementCount: number;
};

function asConflict(value: unknown): PeopleConflict | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const row = value as Record<string, unknown>;
  const userId = typeof row.userId === "string" ? row.userId : "";
  const participantId =
    typeof row.participantId === "string" ? row.participantId : "";
  if (userId === "" && participantId === "") return undefined;
  return {
    userId,
    participantId,
    name: typeof row.name === "string" ? row.name : "",
    entryCount: typeof row.entryCount === "number" ? row.entryCount : 0,
    settlementCount:
      typeof row.settlementCount === "number" ? row.settlementCount : 0,
  };
}

/** The people a 409 on the participants says cannot be left out; `[]` for any other error. */
export function peopleConflict(err: unknown): PeopleConflict[] {
  if (!isApiError(err) || err.code !== "conflict") return [];
  const people = (err.details as { people?: unknown } | null | undefined)
    ?.people;
  return Array.isArray(people)
    ? people.flatMap((row) => asConflict(row) ?? [])
    : [];
}

/** A 409 on the participants because the book is the default, which cannot have people of its own. */
export function defaultBookConflict(err: unknown): boolean {
  return (
    isApiError(err) &&
    err.code === "conflict" &&
    (err.details as { isDefault?: unknown } | null | undefined)?.isDefault ===
      true
  );
}

/** "Carla (3 Einträge, 1 Zahlung)" */
export function conflictLine(
  person: PeopleConflict,
  nameOf: (person: PeopleConflict) => string,
): string {
  return m.costbook_people_conflict_person({
    name: nameOf(person),
    entries: m.costbook_entry_count({ count: person.entryCount }),
    payments: m.costbook_payment_count({ count: person.settlementCount }),
  });
}

/**
 * The draft with the people of a 409 kept, closed to new entries: left out they would have to be removed, which entries
 * and payments forbid. Somebody the draft still has is archived in place; somebody it dropped comes back archived. A book
 * for the household cannot hold them, so the draft turns into a group book.
 */
export function archiveConflicting(
  draft: BookPeopleDraft,
  conflicts: readonly PeopleConflict[],
  directory: readonly PeopleDirectory[],
): BookPeopleDraft {
  let next: BookPeopleDraft = { ...draft, mode: "own" };
  if (next.people.length === 0 && draft.mode === "household") {
    next = ownPeople(next, directory);
  }
  for (const person of conflicts) {
    const row = next.people.find((p) =>
      person.userId !== ""
        ? p.userId === person.userId
        : p.participantId === person.participantId,
    );
    if (row) {
      next = setArchived(next, row.key, true);
    } else if (person.userId !== "") {
      next = {
        ...next,
        people: [...next.people, memberRow(person.userId, true)],
      };
    } else {
      next = {
        ...next,
        people: [
          ...next.people,
          {
            key: `o:${person.participantId}`,
            userId: "",
            participantId: person.participantId,
            name: person.name,
            archived: true,
          },
        ],
      };
    }
  }
  return next;
}
