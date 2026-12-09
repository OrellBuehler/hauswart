import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import { m } from "#lib/paraglide/messages.js";
import {
  addOutside,
  archiveConflicting,
  bookPeopleDraft,
  checkBookPeople,
  createParticipants,
  hasPeopleErrors,
  householdPeople,
  isMemberTicked,
  nameProblem,
  ownPeople,
  participantsChange,
  participantsRequest,
  peopleConflict,
  defaultBookConflict,
  removePerson,
  renameOutside,
  setArchived,
  toggleMember,
} from "./book-people";

const DIRECTORY = [
  { id: "u1", displayName: "Anna" },
  { id: "u2", displayName: "Ben" },
];

const groupBook = (): Pick<CostBook, "group" | "participants"> => ({
  group: true,
  participants: [
    {
      id: "u1",
      userId: "u1",
      participantId: null,
      name: "Anna",
      outside: false,
      archived: false,
    },
    {
      id: "u2",
      userId: "u2",
      participantId: null,
      name: "Ben",
      outside: false,
      archived: false,
    },
    {
      id: "x1",
      userId: null,
      participantId: "x1",
      name: "Carla",
      outside: true,
      archived: false,
    },
    {
      id: "x2",
      userId: null,
      participantId: "x2",
      name: "Dario",
      outside: true,
      archived: true,
    },
  ],
});

const ordinaryBook = (): Pick<CostBook, "group" | "participants"> => ({
  group: false,
  participants: DIRECTORY.map((u) => ({
    id: u.id,
    userId: u.id,
    participantId: null,
    name: u.displayName,
    outside: false,
    archived: false,
  })),
});

describe("the draft of a book", () => {
  it("is for the household for a new book and an ordinary one, whatever it lists", () => {
    expect(bookPeopleDraft(undefined)).toEqual({
      mode: "household",
      people: [],
    });
    expect(bookPeopleDraft(ordinaryBook())).toEqual({
      mode: "household",
      people: [],
    });
  });

  it("has the people of a group book as they are, with their ids", () => {
    const draft = bookPeopleDraft(groupBook());
    expect(draft.mode).toBe("own");
    expect(
      draft.people.map((p) => [p.userId, p.participantId, p.name, p.archived]),
    ).toEqual([
      ["u1", "", "", false],
      ["u2", "", "", false],
      ["", "x1", "Carla", false],
      ["", "x2", "Dario", true],
    ]);
  });

  it("starts with every member ticked when it becomes a book with its own people", () => {
    const own = ownPeople(bookPeopleDraft(undefined), DIRECTORY);
    expect(own.mode).toBe("own");
    expect(own.people.map((p) => p.userId)).toEqual(["u1", "u2"]);
  });

  it("keeps what was there when going back and forth", () => {
    let draft = ownPeople(bookPeopleDraft(undefined), DIRECTORY);
    draft = addOutside(draft, "Carla");
    draft = householdPeople(draft);
    expect(draft.mode).toBe("household");
    draft = ownPeople(draft, DIRECTORY);
    expect(draft.people).toHaveLength(3);
  });
});

describe("editing the people", () => {
  const base = () => ownPeople(bookPeopleDraft(undefined), DIRECTORY);

  it("ticks and unticks a member", () => {
    const without = toggleMember(base(), "u2");
    expect(isMemberTicked(without, "u2")).toBe(false);
    expect(isMemberTicked(toggleMember(without, "u2"), "u2")).toBe(true);
  });

  it("adds a person from outside by name, trimmed", () => {
    const draft = addOutside(base(), "  Carla ");
    expect(draft.people.at(-1)).toMatchObject({
      userId: "",
      participantId: "",
      name: "Carla",
      archived: false,
    });
  });

  it("does not add a name that is empty, taken without regard to case, or too long", () => {
    const draft = addOutside(base(), "Carla");
    expect(addOutside(draft, "   ")).toBe(draft);
    expect(addOutside(draft, "carla")).toBe(draft);
    expect(addOutside(draft, "x".repeat(61))).toBe(draft);
    expect(nameProblem(draft, "")).toBe("empty");
    expect(nameProblem(draft, "CARLA")).toBe("duplicate");
    expect(nameProblem(draft, "x".repeat(61))).toBe("too_long");
    expect(nameProblem(draft, "Dario")).toBeUndefined();
  });

  it("takes a name typed with a combining accent for the composed one, as the server does", () => {
    const composed = "\u00dcnal";
    const decomposed = "U\u0308nal";
    expect(composed).not.toBe(decomposed);
    const draft = addOutside(base(), composed);
    expect(nameProblem(draft, decomposed)).toBe("duplicate");
    expect(nameProblem(draft, "\u00fcnal")).toBe("duplicate");
    expect(addOutside(draft, decomposed)).toBe(draft);
  });

  it("lets a person keep their own name when renamed", () => {
    const draft = addOutside(base(), "Carla");
    const key = draft.people.at(-1)!.key;
    expect(nameProblem(draft, "Carla", key)).toBeUndefined();
    expect(renameOutside(draft, key, "Clara").people.at(-1)?.name).toBe(
      "Clara",
    );
  });

  it("archives, restores and removes", () => {
    const draft = addOutside(base(), "Carla");
    const key = draft.people.at(-1)!.key;
    expect(setArchived(draft, key, true).people.at(-1)?.archived).toBe(true);
    expect(removePerson(draft, key).people).toHaveLength(2);
  });
});

describe("checking", () => {
  it("has nothing to say about a book for the household", () => {
    expect(hasPeopleErrors(checkBookPeople(bookPeopleDraft(undefined)))).toBe(
      false,
    );
  });

  it("wants at least two people, archived ones counting (as the server does)", () => {
    const one = toggleMember(
      ownPeople(bookPeopleDraft(undefined), DIRECTORY),
      "u2",
    );
    expect(checkBookPeople(one).people).toBe(m.costbook_people_min());
    const two = addOutside(one, "Carla");
    expect(checkBookPeople(two).people).toBeUndefined();
    const archived = setArchived(two, two.people.at(-1)!.key, true);
    expect(checkBookPeople(archived).people).toBeUndefined();
  });

  it("allows twenty at most", () => {
    let draft = ownPeople(bookPeopleDraft(undefined), DIRECTORY);
    for (let i = 0; i < 19; i++) draft = addOutside(draft, `Person ${i}`);
    expect(draft.people).toHaveLength(21);
    expect(checkBookPeople(draft).people).toBe(
      m.costbook_people_max({ max: 20 }),
    );
  });

  it("names a row whose name is empty or taken", () => {
    let draft = addOutside(
      ownPeople(bookPeopleDraft(undefined), DIRECTORY),
      "Carla",
    );
    draft = addOutside(draft, "Dario");
    const dario = draft.people.at(-1)!;
    draft = renameOutside(draft, dario.key, "carla");
    expect(checkBookPeople(draft).names[dario.key]).toBe(
      m.costbook_people_name_duplicate(),
    );
    draft = renameOutside(draft, dario.key, " ");
    expect(checkBookPeople(draft).names[dario.key]).toBe(m.field_required());
    expect(hasPeopleErrors(checkBookPeople(draft))).toBe(true);
  });

  it("refuses to save a name that was typed and not added, so it is not lost", () => {
    const draft = addOutside(
      ownPeople(bookPeopleDraft(undefined), DIRECTORY),
      "Carla",
    );
    expect(checkBookPeople(draft).pending).toBeUndefined();
    expect(checkBookPeople(draft, "  ").pending).toBeUndefined();
    const errors = checkBookPeople(draft, " Dario ");
    expect(errors.pending).toBe(m.costbook_people_pending({ name: "Dario" }));
    expect(hasPeopleErrors(errors)).toBe(true);
    expect(
      hasPeopleErrors(checkBookPeople(bookPeopleDraft(undefined), "Dario")),
    ).toBe(false);
  });
});

describe("the requests", () => {
  it("creates no participants for a book for the household", () => {
    expect(createParticipants(bookPeopleDraft(undefined))).toBeUndefined();
  });

  it("names members by userId and new people by name", () => {
    const draft = addOutside(
      ownPeople(bookPeopleDraft(undefined), DIRECTORY),
      "Carla",
    );
    expect(createParticipants(draft)).toEqual([
      { userId: "u1" },
      { userId: "u2" },
      { name: "Carla" },
    ]);
  });

  it("names a person who is in the book by participantId, with the name, and archived ones as archived", () => {
    expect(participantsRequest(bookPeopleDraft(groupBook()))).toEqual([
      { userId: "u1" },
      { userId: "u2" },
      { participantId: "x1", name: "Carla" },
      { participantId: "x2", name: "Dario", archived: true },
    ]);
  });

  it("sends nothing when the people are as they are", () => {
    expect(
      participantsChange(bookPeopleDraft(groupBook()), groupBook()),
    ).toBeUndefined();
    expect(
      participantsChange(bookPeopleDraft(ordinaryBook()), ordinaryBook()),
    ).toBeUndefined();
  });

  it("sends the list when a person was added, renamed, archived or taken away, or the order changed", () => {
    const book = groupBook();
    const base = bookPeopleDraft(book);
    const renamed = renameOutside(base, "o:x1", "Clara");
    expect(participantsChange(renamed, book)).toContainEqual({
      participantId: "x1",
      name: "Clara",
    });
    expect(participantsChange(removePerson(base, "o:x1"), book)).toHaveLength(
      3,
    );
    expect(
      participantsChange(setArchived(base, "o:x1", true), book),
    ).toContainEqual({
      participantId: "x1",
      name: "Carla",
      archived: true,
    });
    expect(participantsChange(addOutside(base, "Eva"), book)).toHaveLength(5);
    expect(
      participantsChange({ ...base, people: [...base.people].reverse() }, book),
    ).toBeDefined();
  });

  it("sends the list when an ordinary book gets its own people", () => {
    const draft = addOutside(
      ownPeople(bookPeopleDraft(undefined), DIRECTORY),
      "Carla",
    );
    expect(participantsChange(draft, ordinaryBook())).toHaveLength(3);
  });

  it("sends an empty list to make a group book an ordinary one again", () => {
    expect(
      participantsChange(
        householdPeople(bookPeopleDraft(groupBook())),
        groupBook(),
      ),
    ).toEqual([]);
  });
});

describe("a 409 about people who cannot be left out", () => {
  const conflict = (people: unknown) =>
    new ApiError("conflict", "Conflict", { status: 409, details: { people } });

  it("lists them", () => {
    expect(
      peopleConflict(
        conflict([
          {
            userId: null,
            participantId: "x1",
            name: "Carla",
            entryCount: 3,
            settlementCount: 1,
          },
          {
            userId: "u2",
            participantId: null,
            name: "Ben",
            entryCount: 1,
            settlementCount: 0,
          },
        ]),
      ),
    ).toEqual([
      {
        userId: "",
        participantId: "x1",
        name: "Carla",
        entryCount: 3,
        settlementCount: 1,
      },
      {
        userId: "u2",
        participantId: "",
        name: "Ben",
        entryCount: 1,
        settlementCount: 0,
      },
    ]);
  });

  it("is nothing for any other error", () => {
    expect(peopleConflict(new Error("x"))).toEqual([]);
    expect(
      peopleConflict(
        new ApiError("conflict", "x", {
          status: 409,
          details: { entryCount: 1 },
        }),
      ),
    ).toEqual([]);
    expect(
      peopleConflict(
        new ApiError("invalid_request", "x", {
          status: 400,
          details: { people: [] },
        }),
      ),
    ).toEqual([]);
    expect(peopleConflict(conflict([{ name: "x" }, null, 3]))).toEqual([]);
  });

  it("tells the default book from the people who cannot be left out", () => {
    const isDefault = new ApiError("conflict", "x", {
      status: 409,
      details: { isDefault: true },
    });
    expect(defaultBookConflict(isDefault)).toBe(true);
    expect(peopleConflict(isDefault)).toEqual([]);
    expect(
      defaultBookConflict(
        new ApiError("conflict", "x", { status: 409, details: { people: [] } }),
      ),
    ).toBe(false);
    expect(defaultBookConflict(new Error("x"))).toBe(false);
  });

  it("is answered by keeping them, archived", () => {
    const draft = removePerson(bookPeopleDraft(groupBook()), "o:x1");
    const archived = archiveConflicting(
      draft,
      [
        {
          userId: "",
          participantId: "x1",
          name: "Carla",
          entryCount: 3,
          settlementCount: 0,
        },
      ],
      DIRECTORY,
    );
    expect(archived.people.find((p) => p.participantId === "x1")).toMatchObject(
      {
        name: "Carla",
        archived: true,
      },
    );
    expect(participantsRequest(archived)).toContainEqual({
      participantId: "x1",
      name: "Carla",
      archived: true,
    });
  });

  it("archives somebody the draft still has, in place", () => {
    const archived = archiveConflicting(
      bookPeopleDraft(groupBook()),
      [
        {
          userId: "u2",
          participantId: "",
          name: "Ben",
          entryCount: 1,
          settlementCount: 0,
        },
      ],
      DIRECTORY,
    );
    expect(archived.people.map((p) => p.archived)).toEqual([
      false,
      true,
      false,
      true,
    ]);
  });

  it("turns a book for the household into one with its own people when the people cannot go", () => {
    const draft = householdPeople(bookPeopleDraft(groupBook()));
    const archived = archiveConflicting(
      draft,
      [
        {
          userId: "",
          participantId: "x1",
          name: "Carla",
          entryCount: 1,
          settlementCount: 0,
        },
      ],
      DIRECTORY,
    );
    expect(archived.mode).toBe("own");
  });

  it("brings a member who bears entries back for an ordinary book that becomes a group book", () => {
    const base = toggleMember(
      ownPeople(bookPeopleDraft(undefined), DIRECTORY),
      "u2",
    );
    const archived = archiveConflicting(
      base,
      [
        {
          userId: "u2",
          participantId: "",
          name: "Ben",
          entryCount: 4,
          settlementCount: 0,
        },
      ],
      DIRECTORY,
    );
    expect(archived.people.find((p) => p.userId === "u2")?.archived).toBe(true);
  });
});
