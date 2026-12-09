import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import type { DirectoryUser } from "#lib/api/schemas/users.ts";
import {
  addOutside,
  bookPeopleDraft,
  ownPeople,
  type BookPeopleDraft,
  type BookPeopleErrors,
  type PeopleConflict,
} from "#lib/costs/book-people.ts";
import { m } from "#lib/paraglide/messages.js";
import BookPeopleEditor from "./book-people-editor.svelte";

const directory: DirectoryUser[] = [
  { id: "u1", displayName: "Anna", ownershipBps: 5000 },
  { id: "u2", displayName: "Ben", ownershipBps: 5000 },
];

const NO_ERRORS: BookPeopleErrors = { names: {} };

const html = (props: {
  draft: BookPeopleDraft;
  errors?: BookPeopleErrors;
  conflicts?: PeopleConflict[];
  entryNote?: boolean;
  canArchive?: boolean;
}) =>
  render(BookPeopleEditor as never, {
    props: {
      id: "bp",
      directory,
      errors: NO_ERRORS,
      ...props,
    } as never,
  }).body;

describe("BookPeopleEditor", () => {
  it("is for everybody in the household by default, with nothing to pick", () => {
    const body = html({ draft: bookPeopleDraft(undefined) });
    expect(body).toContain(m.costbook_people_household());
    expect(body).toContain(m.costbook_people_own());
    expect(body).toContain(m.costbook_people_household_hint());
    expect(body).not.toContain('role="checkbox"');
    expect(body).not.toContain(m.costbook_people_add_label());
  });

  it("lists the members to tick and the people from outside when the book has its own", () => {
    let draft = ownPeople(bookPeopleDraft(undefined), directory);
    draft = addOutside(draft, "Carla");
    draft = addOutside(draft, "Dario");
    const body = html({ draft });
    expect(body).toContain(m.costbook_people_own_hint());
    expect(body).toContain(m.costbook_people_members());
    expect(body).toContain("Anna");
    expect(body).toContain("Ben");
    expect(body).toContain('value="Carla"');
    expect(body).toContain('value="Dario"');
    expect(body).toContain(m.costbook_people_remove_person({ name: "Carla" }));
    expect(body).toContain(m.costbook_people_add());
    expect(body).not.toContain(m.costbook_people_outside_empty());
  });

  it("offers to archive a person who is in the book, not one that was just typed in", () => {
    let draft = ownPeople(bookPeopleDraft(undefined), directory);
    draft = addOutside(draft, "Carla");
    draft = {
      ...draft,
      people: [
        ...draft.people,
        {
          key: "o:p9",
          userId: "",
          participantId: "p9",
          name: "Dario",
          archived: false,
        },
      ],
    };
    const body = html({ draft });
    expect(body).toContain(m.costbook_people_archive_person({ name: "Dario" }));
    expect(body).toContain(m.costbook_people_archive_person({ name: "Anna" }));
    expect(body).not.toContain(
      m.costbook_people_archive_person({ name: "Carla" }),
    );
    expect(body).toContain(m.costbook_people_remove_person({ name: "Carla" }));
  });

  it("offers no archiving while the book is made (nothing has entries yet)", () => {
    const draft = ownPeople(bookPeopleDraft(undefined), directory);
    const body = html({ draft, canArchive: false });
    expect(body).not.toContain(
      m.costbook_people_archive_person({ name: "Anna" }),
    );
  });

  it("says a name typed into the field and not added is not in the book", () => {
    const draft = ownPeople(bookPeopleDraft(undefined), directory);
    const body = html({
      draft,
      errors: {
        names: {},
        pending: m.costbook_people_pending({ name: "Dario" }),
      },
    });
    expect(body).toContain(m.costbook_people_pending({ name: "Dario" }));
  });

  it("says nobody from outside is in yet", () => {
    const draft = ownPeople(bookPeopleDraft(undefined), directory);
    expect(html({ draft })).toContain(m.costbook_people_outside_empty());
  });

  it("marks an archived person and explains what that means", () => {
    const draft = ownPeople(bookPeopleDraft(undefined), directory);
    const archived: BookPeopleDraft = {
      ...draft,
      people: draft.people.map((p) =>
        p.userId === "u2" ? { ...p, archived: true } : p,
      ),
    };
    const body = html({ draft: archived });
    expect(body).toContain(m.cost_person_archived());
    expect(body).toContain(m.costbook_people_restore_person({ name: "Ben" }));
    expect(body).toContain(m.costbook_people_archived_hint());
  });

  it("shows the mistakes it is given", () => {
    const draft = ownPeople(bookPeopleDraft(undefined), directory);
    const body = html({
      draft,
      errors: { people: m.costbook_people_min(), names: {} },
    });
    expect(body).toContain(m.costbook_people_min());
  });

  it("says a book that has entries already leaves the household's balance when it gets its own people", () => {
    const draft = ownPeople(bookPeopleDraft(undefined), directory);
    expect(html({ draft, entryNote: true })).toContain(
      m.costbook_people_has_entries(),
    );
    expect(html({ draft })).not.toContain(m.costbook_people_has_entries());
  });

  it("names who cannot be left out and offers to archive them", () => {
    const draft = ownPeople(bookPeopleDraft(undefined), directory);
    const body = html({
      draft,
      conflicts: [
        {
          userId: "",
          participantId: "p1",
          name: "Carla",
          entryCount: 3,
          settlementCount: 1,
        },
        {
          userId: "u2",
          participantId: "",
          name: "",
          entryCount: 1,
          settlementCount: 0,
        },
      ],
    });
    expect(body).toContain(m.costbook_people_conflict());
    expect(body).toContain("Carla");
    expect(body).toContain("Ben");
  });
});
