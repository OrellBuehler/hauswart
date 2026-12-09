import { z } from "zod";
import { COST_BOOK_SPLIT_MODES } from "../enums";
import {
  atLeastOne,
  idSchema,
  isoTimestampSchema,
  nullableText,
  paginated,
  paginationQuerySchema,
  queryBooleanSchema,
  slugSchema,
} from "./common";

export const COST_BOOK_NAME_MAX = 60;
export const COST_BOOK_PARTICIPANTS_MAX = 20;
export const COST_BOOK_PARTICIPANT_NAME_MAX = 60;

/** How a book splits an entry that does not say: by ownership, equally among everybody, or not at all. */
export const costBookSplitModeSchema = z.enum(COST_BOOK_SPLIT_MODES);

/**
 * One person of a book: a household member who takes part (`userId`) or a person outside the household
 * (`participantId`, the id of their row in the book, which cost entries, payers and payments name them by). `archived`
 * people stay in the entries and balances they are part of and take no new ones.
 */
export const costBookParticipantSchema = z
  .object({
    /** The person's id: the user id of a member, the participant id of a person outside the household. */
    id: z.string(),
    userId: z.string().nullable(),
    participantId: z.string().nullable(),
    name: z.string().nullable(),
    outside: z.boolean(),
    archived: z.boolean(),
  })
  .meta({ id: "CostBookParticipant" });
export type CostBookParticipant = z.infer<typeof costBookParticipantSchema>;

export const costBookSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    /** A key the client maps to an icon (a Lucide name such as `house`); null for none. */
    icon: z.string().nullable(),
    /** The split an entry gets when the request names none. */
    defaultSplitMode: costBookSplitModeSchema,
    /** Whether the tax class (`deductible`) of its entries means anything: the apartment's books, not the groceries. */
    taxRelevant: z.boolean(),
    /** Set while the book is archived: closed to new entries, still counted in the balances. */
    archivedAt: isoTimestampSchema.nullable(),
    sortOrder: z.number().int(),
    /**
     * Where an entry without `bookId` goes (a fuel fill of a vehicle that remembers no book, an accepted finance suggestion
     * that names none ...). Exactly one book has it, never an archived one; reordering the books does not move it.
     */
    isDefault: z.boolean(),
    /**
     * True for a group book: it has people of its own (`participants`), members of the household and people outside it.
     * Its balances are the group's and separate from the household's. Servers from before group books leave it out.
     */
    group: z.boolean().optional(),
    /**
     * Who takes part in the book, the same shape for every book so a client has one code path: a group book's own people in
     * the order they were given (archived ones last), an ordinary book's every household member (none archived, none
     * outside). Servers from before group books leave it out.
     */
    participants: z.array(costBookParticipantSchema).optional(),
    entryCount: z.number().int(),
    settlementCount: z.number().int(),
    createdAt: isoTimestampSchema,
    updatedAt: isoTimestampSchema,
  })
  .meta({ id: "CostBook" });
export type CostBook = z.infer<typeof costBookSchema>;

export const listCostBooksQuerySchema = paginationQuerySchema.extend({
  /** Archived books are left out unless this is true. */
  includeArchived: queryBooleanSchema.optional(),
});
export type ListCostBooksQuery = z.output<typeof listCostBooksQuerySchema>;
export const listCostBooksResponseSchema = paginated(costBookSchema);

const bookFields = {
  name: z.string().trim().min(1).max(COST_BOOK_NAME_MAX),
  slug: slugSchema,
  icon: nullableText(64),
  defaultSplitMode: costBookSplitModeSchema,
  taxRelevant: z.boolean(),
  sortOrder: z.number().int().min(0).max(100_000),
};

/**
 * A person of a group book as a request names one: a household member (`userId`), a person outside the household
 * already in the book (`participantId`, with a new `name` to rename them) or a new person outside it (`name`).
 * `archived: true` closes the person to new entries (a new person cannot start archived); `false` or nothing restores them.
 */
export const costBookParticipantInputSchema = z
  .strictObject({
    userId: idSchema.optional(),
    participantId: idSchema.optional(),
    name: z
      .string()
      .trim()
      .min(1)
      .max(COST_BOOK_PARTICIPANT_NAME_MAX)
      .optional(),
    archived: z.boolean().optional(),
  })
  .refine(
    (v) =>
      (v.userId !== undefined &&
        v.participantId === undefined &&
        v.name === undefined) ||
      (v.userId === undefined && v.participantId !== undefined) ||
      (v.userId === undefined &&
        v.participantId === undefined &&
        v.name !== undefined &&
        v.archived !== true),
    {
      error:
        "Name a household member by userId, a person already in the book by participantId (with a name to rename them), or a new person outside the household by name (not archived).",
    },
  );
export const costBookParticipantsInputSchema = z
  .array(costBookParticipantInputSchema)
  .max(COST_BOOK_PARTICIPANTS_MAX);
export type CostBookParticipantInput = z.output<
  typeof costBookParticipantInputSchema
>;

/**
 * `slug` is derived from the name when omitted, `defaultSplitMode` is `ownership` (`equal` for a group book) , `taxRelevant`
 * false and the book goes to the end of the list. `isDefault: true` makes it the default book (the previous one stops
 * being it; not together with `participants`: a group book is never the default, 400 on `isDefault`). `participants` makes it a group book from the start (see `PUT /cost-books/{id}/participants`; a person can
 * only be named by `userId` or `name` here, there is nobody to point at yet); a group book has no `ownership` split
 * (400 on `defaultSplitMode`).
 */
export const createCostBookRequestSchema = z.strictObject({
  name: bookFields.name,
  slug: bookFields.slug.optional(),
  icon: bookFields.icon.optional(),
  defaultSplitMode: bookFields.defaultSplitMode.optional(),
  taxRelevant: bookFields.taxRelevant.optional(),
  sortOrder: bookFields.sortOrder.optional(),
  isDefault: z.boolean().optional(),
  participants: costBookParticipantsInputSchema.optional(),
});
export type CreateCostBookRequest = z.output<
  typeof createCostBookRequestSchema
>;

/**
 * `archived` archives or restores. `isDefault: true` makes the book the default (the previous default stops being it
 * in the same step; 400 on `isDefault` for an archived book that stays archived and for a group book); `false` is a 409 for the default
 * book itself, since there is always exactly one: make another book the default instead.
 */
export const updateCostBookRequestSchema = atLeastOne(
  z.strictObject({
    name: bookFields.name.optional(),
    slug: bookFields.slug.optional(),
    icon: bookFields.icon.optional(),
    defaultSplitMode: bookFields.defaultSplitMode.optional(),
    taxRelevant: bookFields.taxRelevant.optional(),
    sortOrder: bookFields.sortOrder.optional(),
    archived: z.boolean().optional(),
    isDefault: z.boolean().optional(),
  }),
);
export type UpdateCostBookRequest = z.output<
  typeof updateCostBookRequestSchema
>;

/**
 * Sets the people of a group book: the list is the people of the book from now on, in this order, at least two (400 on
 * `participants` otherwise). A household member is named by `userId`, a person outside the household who is in the book
 * already by `participantId` (their id stays, so their entries stay theirs; a `name` renames them), a new one by `name`;
 * `archived: true` closes a person to new entries while they stay in the entries and balances they are part of. A person
 * left out who is part of entries or payments (as a bearer or payer, or in a payment) cannot be removed: a 409 whose
 * `details.people` says who and how much (`{userId, participantId, name, entryCount, settlementCount}`); list them, archived
 * if they take no new entries. Anybody else left out is removed. An empty list makes the book an ordinary one again (every
 * member, nobody outside), which is a 409 (the same details) while a person outside the household is part of entries or
 * payments. A book that has entries already leaves the household's balances for the group's when it becomes a group book
 * (every member who is part of its entries has to be listed). Names are compared without regard to case; a name twice, a
 * member twice, an unknown member or a `participantId` that is not in this book is a 400 on `participants`. The default
 * split of a group book cannot be `ownership`: it becomes `equal` when it was.
 */
export const setCostBookParticipantsRequestSchema = z.strictObject({
  participants: costBookParticipantsInputSchema,
});
export type SetCostBookParticipantsRequest = z.output<
  typeof setCostBookParticipantsRequestSchema
>;
