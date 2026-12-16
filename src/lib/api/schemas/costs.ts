import { z } from "zod";
import {
  COST_CATEGORIES,
  COST_CONFLICT_CODES,
  COST_CUSTOM_SPLIT_BY,
  COST_DEDUCTIBLE,
  COST_SOURCES,
  COST_SPLIT_MODES,
} from "../enums";
import {
  atLeastOne,
  dateSchema,
  idSchema,
  inputDateSchema,
  isoTimestampSchema,
  nullableText,
  paginated,
  paginationQuerySchema,
  queryBooleanSchema,
  markdownHtmlSchema,
} from "./common";
import { isExchangeRate } from "../../costs/exchange";
import { costTagIdsInputSchema, costTagRefSchema } from "./cost-tags";
import { currencySchema } from "./household";

export const costCategorySchema = z.enum(COST_CATEGORIES);
export const costSplitModeSchema = z.enum(COST_SPLIT_MODES);
export const costDeductibleSchema = z.enum(COST_DEDUCTIBLE);
export const costSourceSchema = z.enum(COST_SOURCES);

/**
 * What the `details` of a 409 on the cost endpoints carry (see `COST_CONFLICT_CODES`): `code` says which conflict it is,
 * so a client does not have to guess from the status. `receipt_task_closed` adds the task's `status`.
 */
export const costConflictDetailsSchema = z.looseObject({
  code: z.enum(COST_CONFLICT_CODES),
});
export type CostConflictDetails = z.infer<typeof costConflictDetailsSchema>;

export const COST_TITLE_MAX = 200;
export const COST_PAYEE_MAX = 200;
export const COST_NOTES_MAX = 4000;
export const MAX_COST_MINOR = 1_000_000_000_00;
export const SHARE_BPS_TOTAL = 10_000;

/** An expense is positive, a refund negative; zero is not a booking. */
export const costAmountSchema = z
  .number()
  .int()
  .min(-MAX_COST_MINOR)
  .max(MAX_COST_MINOR)
  .refine((v) => v !== 0, { error: "The amount must not be zero." });

/**
 * A person a request names: a household member by `userId` or, in a group book, a person outside the household by
 * `participantId` (the id of their row in the book, `GET /cost-books/{id}`), exactly one of the two.
 */
const namesOnePerson = (v: { userId?: string; participantId?: string }) =>
  (v.userId === undefined) !== (v.participantId === undefined);
const onePersonError = {
  error:
    "Name the person by userId (a household member) or by participantId (a person outside the household), exactly one.",
};

/** A share of a household member (what the templates of recurring costs, the fuel log and the finance inbox take). */
export const costShareInputSchema = z.strictObject({
  userId: idSchema,
  shareBps: z.number().int().min(1).max(SHARE_BPS_TOTAL),
});
export const costSharesInputSchema = z
  .array(costShareInputSchema)
  .min(1)
  .max(20);
/** A share of a person of the book: a member (`userId`) or, in a group book, a person outside the household (`participantId`). */
export const costPersonShareInputSchema = z
  .strictObject({
    userId: idSchema.optional(),
    shareBps: z.number().int().min(1).max(SHARE_BPS_TOTAL),
    participantId: idSchema.optional(),
  })
  .refine(namesOnePerson, onePersonError);
export const costPersonSharesInputSchema = z
  .array(costPersonShareInputSchema)
  .min(1)
  .max(20);
/**
 * A person's exact part of a `custom` split: a positive magnitude in minor units of the entry's currency, also for a
 * refund (the entry's sign is put back when the part is read). A person who bears nothing is left out.
 */
export const costShareAmountInputSchema = z
  .strictObject({
    userId: idSchema.optional(),
    amountMinor: z.number().int().min(1).max(MAX_COST_MINOR),
    participantId: idSchema.optional(),
  })
  .refine(namesOnePerson, onePersonError);
export const costShareAmountsInputSchema = z
  .array(costShareAmountInputSchema)
  .min(1)
  .max(20);
/** The people an equal split is narrowed to; each is a household member and listed once. */
export const costParticipantsInputSchema = z.array(idSchema).min(1).max(20);
/** The people outside the household an equal split is narrowed to (group books only); each is listed once. */
export const costOutsideParticipantsInputSchema = z
  .array(idSchema)
  .min(1)
  .max(20);
export const costCustomSplitBySchema = z.enum(COST_CUSTOM_SPLIT_BY);

/** What one payer paid: a positive magnitude in minor units of the entry's currency, also for a refund. */
export const COST_PAYERS_MAX = 20;
export const costPayerInputSchema = z
  .strictObject({
    userId: idSchema.optional(),
    amountMinor: z.number().int().min(1).max(MAX_COST_MINOR),
    participantId: idSchema.optional(),
  })
  .refine(namesOnePerson, onePersonError);
export const costPayersInputSchema = z
  .array(costPayerInputSchema)
  .min(1)
  .max(COST_PAYERS_MAX);

/**
 * The rate an amount in another currency is converted into the household currency with: a plain decimal string with a
 * point, more than zero, at most six digits before it and twelve after ("0.9432": 1 EUR is 0.9432 CHF).
 */
export const exchangeRateSchema = z.string().refine(isExchangeRate, {
  error:
    "Expected a rate such as 0.9432: digits with a point, more than zero, at most 6 digits before and 12 after it.",
});

/** The converted amount in household minor units a person was charged: a positive magnitude, also for a refund. */
export const convertedAmountSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_COST_MINOR);

/**
 * A person of an entry as the API answers it. A household member has `userId` (and no `participantId`); a person outside
 * the household (a group book) has `participantId`, the id of their row in the book, and no `userId`. `outside` says
 * which, so a client reads one shape for both.
 */
const personShape = {
  userId: z.string().nullable(),
  participantId: z.string().nullable(),
  name: z.string().nullable(),
  outside: z.boolean(),
};

export const costShareSchema = z
  .object({
    userId: z.string(),
    userName: z.string().nullable(),
    /**
     * The share in basis points; the shares of an entry add up to 10000. For a split entered as amounts it is derived
     * from them (largest remainder, at least 1 for everybody who bears something, a larger amount never fewer points),
     * so it is a rounded view of the part. Sending these back as `shares` is accepted, but it is a split in percent like
     * any other: it replaces the exact amounts.
     */
    shareBps: z.number().int(),
    /**
     * The person's part of the amount in minor units, signed like the entry; the parts add up to the amount exactly.
     * For a split entered as amounts (`customSplitBy` `amount`) it is the amount entered, else the largest-remainder
     * split of the amount by `shareBps`.
     */
    amountMinor: z.number().int(),
  })
  .meta({ id: "CostShare" });

/** Somebody who bears part of an entry, a member of the household or a person outside it (`shares` lists the members only). */
export const costBearerSchema = z
  .object({
    ...personShape,
    shareBps: z.number().int(),
    /** As `CostShare.amountMinor`. */
    amountMinor: z.number().int(),
    /**
     * The part in the household currency when the entry has a frozen conversion (`convertedAmountMinor` of the entry): the
     * largest-remainder split of the converted amount in proportion to the parts, so the parts add up to it exactly. Null
     * without a conversion. (`shares` carries no converted amounts: it keeps exactly the fields it always had.)
     */
    convertedAmountMinor: z.number().int().nullable(),
  })
  .meta({ id: "CostBearer" });

/** Somebody who paid part of an entry, a member of the household or a person outside it. */
export const costPayerSchema = z
  .object({
    ...personShape,
    /**
     * What the person paid, in minor units of the entry's currency, signed like the entry (a refund is paid back, so
     * negative); the payers add up to `amountMinor` exactly.
     */
    amountMinor: z.number().int(),
    /** What they paid in the household currency, from the entry's frozen conversion; null without one. */
    convertedAmountMinor: z.number().int().nullable(),
  })
  .meta({ id: "CostPayer" });

export const costEntrySchema = z
  .object({
    id: z.string(),
    /** The book (ledger) the entry belongs to; `GET /cost-books`. */
    bookId: z.string(),
    bookName: z.string(),
    /** Whether the book is tax relevant, i.e. whether `deductible` means anything for this entry. */
    bookTaxRelevant: z.boolean(),
    date: dateSchema,
    title: z.string(),
    /** Positive = expense, negative = refund. Minor units of `currency`. */
    amountMinor: z.number().int(),
    currency: z.string(),
    category: costCategorySchema,
    assetId: z.string().nullable(),
    assetName: z.string().nullable(),
    roomId: z.string().nullable(),
    roomName: z.string().nullable(),
    defectId: z.string().nullable(),
    defectNumber: z.number().int().nullable(),
    defectTitle: z.string().nullable(),
    serviceLogId: z.string().nullable(),
    serviceLogTitle: z.string().nullable(),
    payee: z.string().nullable(),
    notes: z.string().nullable(),
    notesHtml: markdownHtmlSchema,
    /**
     * The household member who paid all of the entry; with several payers the member who paid most (the earlier id on a
     * tie); null when nobody paid, or when only people outside the household did. Older clients read the payer from
     * here: `payers` says who paid what.
     */
    paidByUserId: z.string().nullable(),
    paidByName: z.string().nullable(),
    /**
     * The person outside the household (a group book) who paid all of it, else null. With several payers it is null:
     * read `payers`. Servers from before group books leave it out.
     */
    paidByParticipantId: z.string().nullable().optional(),
    /**
     * Who paid what, everybody, members and people outside the household: one row for a single payer, several for an entry
     * paid by more than one, none without a payer. The amounts are signed like the entry and add up to `amountMinor`.
     * Always present; servers from before several payers leave it out.
     */
    payers: z.array(costPayerSchema).optional(),
    splitMode: costSplitModeSchema,
    /**
     * How the shares of a `custom` split were entered: `percent` (`shares`) or `amount` (`shareAmounts`, each person's
     * exact part); null for every other split. A split entered as amounts reads `percent` once its amounts were dropped
     * because the amount of the entry changed without new `shareAmounts`: it is then split by the frozen `shareBps`.
     * Servers from before this field leave it out; for a `custom` split read that as `percent`.
     */
    customSplitBy: costCustomSplitBySchema.nullable().optional(),
    /**
     * Who bears which part; empty for `none`. Frozen when the split was set. For an `equal` split these are exactly
     * the participants.
     */
    shares: z.array(costShareSchema),
    /**
     * Who bears which part: everybody `shares` lists plus the people outside the household of a group book, each as
     * `{userId | participantId, name, outside, shareBps, amountMinor, convertedAmountMinor}`. In an ordinary book it
     * holds the same people as `shares`. A client that knows group books reads this array and ignores `shares`. Always
     * present; servers from before group books leave it out.
     */
    bearers: z.array(costBearerSchema).optional(),
    /**
     * The rate the entry was converted into the household currency with, as it was entered (household units per 1 unit
     * of `currency`, "0.9432") or, when the converted amount was entered, as it implies; null without a conversion. Frozen
     * with the entry: a later rate never rewrites it. Servers from before conversions leave it out.
     */
    exchangeRate: z.string().nullable().optional(),
    /**
     * What the entry came to in `convertedCurrency` when it was booked, signed like `amountMinor`; null without a
     * conversion. Balances, totals and budgets count a converted entry by this amount.
     */
    convertedAmountMinor: z.number().int().nullable().optional(),
    /** The currency of `convertedAmountMinor`: the household currency at the time; null without a conversion. */
    convertedCurrency: z.string().nullable().optional(),
    /** The tags of the entry (`GET /cost-tags`), by name. */
    tags: z.array(costTagRefSchema),
    /** False for what builds equity (mortgage repayment); such entries stay out of the expense totals. */
    countsAsExpense: z.boolean(),
    /** The tax class; `unknown` and without meaning unless the book is tax relevant. */
    deductible: costDeductibleSchema,
    source: costSourceSchema,
    /** The entry in the person's finance app; shown only to the person who booked it from there. */
    providerUrl: z.string().nullable(),
    /**
     * The fuel log entry (`GET /fuel-logs/{id}`) that booked this entry, else null. That entry owns the amount, currency,
     * date and device and the entry's deletion: asking for other values, or to delete it, is a 409 `conflict` with
     * `details.fuelLogId`. Everything else stays editable here.
     */
    fuelLogId: z.string().nullable(),
    /**
     * True while a person still has to look at the entry: the receipt queue sets it on what an assistant booked from a
     * receipt, `POST /costs/{id}/review` clears it. Nothing else depends on it (the entry counts in every total).
     */
    reviewNeeded: z.boolean(),
    /** When and by whom the entry was last reviewed; null if it never was (or was flagged again since). */
    reviewedAt: isoTimestampSchema.nullable(),
    reviewedByUserId: z.string().nullable(),
    /**
     * The receipt task (`GET /ai-tasks/{id}`) the entry was booked for, when the booking named it (`receiptTaskId`);
     * null for every other entry and once the task is deleted.
     */
    receiptTaskId: z.string().nullable(),
    /**
     * Whether the entry is tied to an item of a finance app (booked from it, or linked to it with `financeSuggestionId`);
     * the address of that item is shown only to the person it belongs to (`providerUrl`).
     */
    financeLinked: z.boolean(),
    /**
     * The recurring cost (`GET /cost-recurrences/{id}`) that booked the entry (`source` is then `recurring`); null for
     * every other entry and once the recurring cost is deleted.
     */
    recurrenceId: z.string().nullable(),
    commentCount: z.number().int(),
    createdBy: z.string().nullable(),
    createdAt: isoTimestampSchema,
    updatedAt: isoTimestampSchema,
  })
  .meta({ id: "CostEntry" });
export type CostEntry = z.infer<typeof costEntrySchema>;

const year = z.coerce.number().int().min(1990).max(2200);

export const listCostsQuerySchema = paginationQuerySchema.extend({
  /** Only the entries of this book. */
  bookId: idSchema.optional(),
  year: year.optional(),
  from: inputDateSchema.optional(),
  to: inputDateSchema.optional(),
  category: costCategorySchema.optional(),
  assetId: idSchema.optional(),
  roomId: idSchema.optional(),
  defectId: idSchema.optional(),
  /** A user id, or `me`. */
  paidBy: idSchema.optional(),
  /** Only the entries that carry this tag (`GET /cost-tags`); a tag that does not exist is a 404. */
  tagId: idSchema.optional(),
  /** `true`: only the entries a person still has to review; `false`: only the others. */
  reviewNeeded: queryBooleanSchema.optional(),
  q: z.string().trim().min(1).max(100).optional(),
});
export type ListCostsQuery = z.output<typeof listCostsQuerySchema>;
export const listCostsResponseSchema = paginated(costEntrySchema);

export const costFields = {
  bookId: idSchema,
  date: inputDateSchema,
  title: z.string().trim().min(1).max(COST_TITLE_MAX),
  amountMinor: costAmountSchema,
  currency: currencySchema,
  category: costCategorySchema,
  assetId: idSchema.nullable(),
  roomId: idSchema.nullable(),
  defectId: idSchema.nullable(),
  serviceLogId: idSchema.nullable(),
  payee: nullableText(COST_PAYEE_MAX),
  notes: nullableText(COST_NOTES_MAX),
  paidByUserId: idSchema.nullable(),
  paidByParticipantId: idSchema,
  payers: costPayersInputSchema,
  splitMode: costSplitModeSchema,
  /** Household members only: a template, the fuel log and the finance inbox take these. The entry itself names people by `costPersonSharesInputSchema`. */
  shares: costSharesInputSchema,
  shareAmounts: costShareAmountsInputSchema,
  participantIds: costParticipantsInputSchema,
  outsideParticipantIds: costOutsideParticipantsInputSchema,
  countsAsExpense: z.boolean(),
  deductible: costDeductibleSchema,
  tagIds: costTagIdsInputSchema,
};

/**
 * `bookId` defaults to the default book (`isDefault` of `GET /cost-books`), `date` to today, `currency` to the
 * household's, `splitMode` to the book's default split, `countsAsExpense` to true (false for a mortgage repayment).
 * A `custom` split needs exactly one of `shares` (percent as basis points, adding up to 10000) or `shareAmounts` (each
 * person's exact part as a positive amount in minor units, adding up to the absolute amount of the entry, also for a
 * refund); both are refused for any other split (400 on the field), and sending both is a 400 on `shareAmounts`. Each
 * names household members, each once. `participantIds` narrow an `equal` split to those people
 * (everybody without it) and are refused for any other split. `deductible` other than `unknown` needs a tax relevant book.
 * `receiptTaskId` names the receipt task (`/ai-tasks`) the entry is booked for: the entry is flagged `reviewNeeded` at
 * once and recorded on the task (`bookedSoFar`) in the same transaction; an unknown task is a 400 on the field, a task that
 * is not waiting any more a 409.
 * `tagIds` are the tags (`GET /cost-tags`) the entry carries, each once (400 on `tagIds` for one that does not exist).
 * `financeSuggestionId` ties the new entry to one of the caller's own pending cost suggestions from the finance app
 * (`GET /finance/matches` finds them): in the same transaction the suggestion is accepted and the entry remembers the
 * transaction, so it is never booked a second time and its back-link is written. 404 for a suggestion that is not the
 * caller's, 400 on the field when it is not a cost or its amount or currency differs from the entry's, 409 when it is
 * decided already.
 * `idempotencyKey` (8 to 128 characters, chosen by the caller, unique per person who books) makes a retried request return
 * the first entry with status 200 instead of booking a second one; the same key for a different entry (amount, currency,
 * category, title, and book, date or payer when the retry names them) is a 409. So is a retry whose split differs as
 * far as it names one: `splitMode` the entry's mode, `shares` a custom split entered in percent with the same basis points
 * per person, `shareAmounts` one entered as amounts with the same amount per person, `participantIds` the same people
 * bearing the entry. A retry that names no split answers with the entry as the first request booked it.
 */
export const createCostRequestSchema = z.strictObject({
  bookId: costFields.bookId.optional(),
  date: costFields.date.optional(),
  title: costFields.title,
  amountMinor: costFields.amountMinor,
  currency: costFields.currency.optional(),
  category: costFields.category,
  assetId: costFields.assetId.optional(),
  roomId: costFields.roomId.optional(),
  defectId: costFields.defectId.optional(),
  serviceLogId: costFields.serviceLogId.optional(),
  payee: costFields.payee.optional(),
  notes: costFields.notes.optional(),
  paidByUserId: costFields.paidByUserId.optional(),
  paidByParticipantId: costFields.paidByParticipantId.optional(),
  splitMode: costFields.splitMode.optional(),
  shares: costPersonSharesInputSchema.optional(),
  shareAmounts: costShareAmountsInputSchema.optional(),
  participantIds: costFields.participantIds.optional(),
  outsideParticipantIds: costFields.outsideParticipantIds.optional(),
  payers: costFields.payers.optional(),
  exchangeRate: exchangeRateSchema.optional(),
  convertedAmountMinor: convertedAmountSchema.optional(),
  countsAsExpense: costFields.countsAsExpense.optional(),
  deductible: costFields.deductible.default("unknown"),
  tagIds: costFields.tagIds.optional(),
  financeSuggestionId: idSchema.optional(),
  receiptTaskId: idSchema.optional(),
  idempotencyKey: z.string().min(8).max(128).optional(),
});
export type CreateCostRequest = z.output<typeof createCostRequestSchema>;

/**
 * Setting `splitMode` to `ownership` or `equal` splits again by the people's
 * current shares; sending `shares` or `shareAmounts` needs `custom`, `participantIds` an `equal` split (the entry's, or
 * the one set in the same request) and split again among those people. `custom` set on an entry with another split
 * needs `shares` or `shareAmounts`; never both (400 on `shareAmounts`). `shareAmounts` replace the split and must add up
 * to the absolute amount the entry has after the change; `shares`, or a change to another split, replace a split that
 * was entered as amounts. Changing only the amount keeps the frozen shares: a split entered as amounts no longer adds
 * up then, so its amounts are dropped and the entry is split by the frozen `shareBps` (`customSplitBy` reads `percent`)
 * unless the same request sends new `shareAmounts`; sending the same amount again, or the same amount with the other
 * sign, keeps them. So does a change of `currency` alone: the amounts are minor units like `amountMinor` and still add
 * up; a currency change with another `amountMinor` drops them like any change of the amount.
 * `bookId` moves the entry to another book that is not archived. `tagIds` replaces the entry's tags (an empty list removes them all).
 * `financeSuggestionId` ties the entry to one of the caller's own pending cost suggestions from the finance app, as when
 * booking (checked against the amount and currency the entry has after the change); 409 for an entry that is tied to a
 * finance item already, unless it is that very suggestion (a repeated request changes nothing).
 */
export const updateCostRequestSchema = atLeastOne(
  z.strictObject({
    bookId: costFields.bookId.optional(),
    date: costFields.date.optional(),
    title: costFields.title.optional(),
    amountMinor: costFields.amountMinor.optional(),
    currency: costFields.currency.optional(),
    category: costFields.category.optional(),
    assetId: costFields.assetId.optional(),
    roomId: costFields.roomId.optional(),
    defectId: costFields.defectId.optional(),
    serviceLogId: costFields.serviceLogId.optional(),
    payee: costFields.payee.optional(),
    notes: costFields.notes.optional(),
    paidByUserId: costFields.paidByUserId.optional(),
    paidByParticipantId: costFields.paidByParticipantId.optional(),
    splitMode: costFields.splitMode.optional(),
    shares: costPersonSharesInputSchema.optional(),
    shareAmounts: costShareAmountsInputSchema.optional(),
    participantIds: costFields.participantIds.optional(),
    outsideParticipantIds: costFields.outsideParticipantIds.optional(),
    payers: costFields.payers.optional(),
    exchangeRate: exchangeRateSchema.nullable().optional(),
    convertedAmountMinor: convertedAmountSchema.nullable().optional(),
    countsAsExpense: costFields.countsAsExpense.optional(),
    deductible: costFields.deductible.optional(),
    tagIds: costFields.tagIds.optional(),
    financeSuggestionId: idSchema.optional(),
  }),
);
export type UpdateCostRequest = z.output<typeof updateCostRequestSchema>;

/** The most entries one request moves. */
export const MOVE_COSTS_MAX_IDS = 500;

/**
 * Moves cost entries into the book `bookId`: either the entries in `ids` (1 to 500, each once) or every entry of the
 * device `assetId`; exactly one of the two.
 */
export const moveCostsToBookRequestSchema = z
  .strictObject({
    bookId: idSchema,
    ids: z.array(idSchema).min(1).max(MOVE_COSTS_MAX_IDS).optional(),
    assetId: idSchema.optional(),
    /** Only work out what the move would do (the same checks, the same numbers) and write nothing. */
    dryRun: z.boolean().optional(),
  })
  .refine((v) => (v.ids === undefined) !== (v.assetId === undefined), {
    error: "Give either ids or assetId.",
    path: ["ids"],
  });
export type MoveCostsToBookRequest = z.output<
  typeof moveCostsToBookRequestSchema
>;

export const moveCostsToBookResultSchema = z
  .object({
    bookId: z.string(),
    /** Entries that were in another book and are in `bookId` now. */
    moved: z.number().int(),
    /** Entries that were in `bookId` already. */
    unchanged: z.number().int(),
    /** Moved entries whose tax class was reset to `unknown` because the book is not tax relevant. */
    deductibleReset: z.number().int(),
    /** True for a preview (`dryRun`): nothing was written, and `moved` and `deductibleReset` are what a move would do. */
    dryRun: z.boolean(),
    /** The first and the last year of the dates of the entries that move (or would); null when none does. */
    years: z
      .object({ from: z.number().int(), to: z.number().int() })
      .nullable(),
  })
  .meta({ id: "MoveCostsToBookResult" });
export type MoveCostsToBookResult = z.infer<typeof moveCostsToBookResultSchema>;

export const costsSummaryQuerySchema = z.object({
  year: year.optional(),
  /** Only the cost entries of this asset: totals, months, categories and settlement are then those of the asset. */
  assetId: idSchema.optional(),
  /** Only the cost entries of this book: everything in the summary, the settlement included, is then that book's alone. */
  bookId: idSchema.optional(),
  /** Only the cost entries that carry this tag: everything in the summary is then theirs alone; a tag that does not exist is a 404. */
  tagId: idSchema.optional(),
});
export type CostsSummaryQuery = z.output<typeof costsSummaryQuerySchema>;

const totalByCategory = z.object({
  category: costCategorySchema,
  totalMinor: z.number().int(),
  count: z.number().int(),
});

/**
 * One person's place in the books of a view: a household member (`userId`) or a person outside the household of a group
 * book (`participantId`). `balanceMinor` = `paidMinor` - `shareMinor` + `sentMinor` - `receivedMinor`: positive means the
 * others owe this person. A year of entries knows no payments: `sentMinor` and `receivedMinor` are 0 in the summary.
 */
export const partyBalanceSchema = z
  .object({
    userId: z.string().nullable(),
    participantId: z.string().nullable(),
    name: z.string().nullable(),
    outside: z.boolean(),
    paidMinor: z.number().int(),
    shareMinor: z.number().int(),
    sentMinor: z.number().int(),
    receivedMinor: z.number().int(),
    balanceMinor: z.number().int(),
  })
  .meta({ id: "PartyBalance" });

/** A payment that would square the balances between two people, members of the household or people outside it. */
export const suggestedTransferSchema = z
  .object({
    fromUserId: z.string().nullable(),
    fromParticipantId: z.string().nullable(),
    fromName: z.string().nullable(),
    fromOutside: z.boolean(),
    toUserId: z.string().nullable(),
    toParticipantId: z.string().nullable(),
    toName: z.string().nullable(),
    toOutside: z.boolean(),
    amountMinor: z.number().int(),
    /**
     * Whether the caller may record this payment (`POST /settlements`): only the person who receives it, any member when
     * the receiver is outside the household (`toOutside`), an administrator always. A client offers "record as paid"
     * only when this is not false and otherwise says that the receiver confirms it. Left out by servers from before the
     * rule, by the year summary (it records nothing) and by anything that has no caller.
     */
    canRecord: z.boolean().optional(),
  })
  .meta({ id: "SuggestedTransfer" });

export const costsSummarySchema = z
  .object({
    year: z.number().int(),
    /** The household currency: every total counts entries in this currency only. */
    currency: z.string(),
    /**
     * Entries in another currency that carry no conversion into the household currency, left out of every total (they are
     * in the CSV). One with a conversion (`exchangeRate`) counts by its converted amount. In a group book (people outside the
     * household) the totals count what the household's members bear of an entry.
     */
    otherCurrencyCount: z.number().int(),
    /** What the year cost: entries that count as an expense, refunds netted off. */
    expenseTotalMinor: z.number().int(),
    /** Entries that build equity (mortgage repayment) and are not an expense. */
    equityTotalMinor: z.number().int(),
    /** Expenses per category, largest first; categories without entries are left out. */
    byCategory: z.array(totalByCategory),
    /** Expenses per month, always twelve entries (`YYYY-MM`). */
    byMonth: z.array(
      z.object({
        month: z.string(),
        totalMinor: z.number().int(),
        count: z.number().int(),
      }),
    ),
    /** The assets with the highest expenses, at most ten. */
    byAsset: z.array(
      z.object({
        assetId: z.string(),
        assetName: z.string(),
        totalMinor: z.number().int(),
        count: z.number().int(),
      }),
    ),
    /** Expenses per tax class (`unknown` until someone decides); entries of books that are not tax relevant are left out. */
    byDeductible: z.array(
      z.object({
        deductible: costDeductibleSchema,
        totalMinor: z.number().int(),
        count: z.number().int(),
      }),
    ),
    /**
     * Who paid what and who bears what, over every split entry with a payer
     * (equity entries included: it is about cash, not about expenses).
     * `balanceMinor` = paid - share: positive means the others owe this person.
     */
    people: z.array(
      z.object({
        userId: z.string(),
        userName: z.string().nullable(),
        paidMinor: z.number().int(),
        shareMinor: z.number().int(),
        balanceMinor: z.number().int(),
      }),
    ),
    /** The payments that settle the balances, fewest first ("A owes B CHF x"). */
    settlement: z.array(
      z.object({
        fromUserId: z.string(),
        fromName: z.string().nullable(),
        toUserId: z.string(),
        toName: z.string().nullable(),
        amountMinor: z.number().int(),
      }),
    ),
    /**
     * True when the summary is for a group book (`bookId` names one): `people` then lists the household's members only
     * and `settlement` is empty, because who owes whom is between everybody of the group: `parties` and
     * `suggestedTransfers`. In every other view `parties` are the household's members, `suggestedTransfers` the
     * same payments as `settlement`, and the books of a group are left out of both (their balances are the group's own).
     * Servers from before group books leave the three out.
     */
    group: z.boolean().optional(),
    parties: z.array(partyBalanceSchema).optional(),
    suggestedTransfers: z.array(suggestedTransferSchema).optional(),
    /** Split entries without a payer: they cannot be settled until someone is named. */
    unassignedPayerCount: z.number().int(),
    /**
     * Entries of the summary's scope (the year, and the asset or book if one was asked for) a person still has to review,
     * in any currency and whether or not they count as an expense.
     */
    reviewNeededCount: z.number().int(),
  })
  .meta({ id: "CostsSummary" });
export type CostsSummary = z.infer<typeof costsSummarySchema>;

/**
 * What the year has cost so far, across all books together (the dashboard's slice). Household currency, entries that
 * count as an expense, refunds netted off: the same numbers `GET /costs/summary` adds up. Who owes whom is not part of
 * it (a year of entries knows nothing of recorded payments): that is `Dashboard.balances`.
 */
export const dashboardCostsSchema = z
  .object({
    year: z.number().int(),
    currency: z.string(),
    /** All books together; the sum of `byBook`. */
    totalMinor: z.number().int(),
    /** The three largest expense categories, all books together. */
    byCategory: z.array(totalByCategory),
    /**
     * The same expenses per book, largest first: only books with an expense this year, archived ones included.
     * `taxRelevant` tells the apartment's books from the everyday ones, whose sum a person may not want to read as
     * "the cost of the apartment".
     */
    byBook: z.array(
      z.object({
        bookId: z.string(),
        bookName: z.string(),
        taxRelevant: z.boolean(),
        archived: z.boolean(),
        totalMinor: z.number().int(),
        count: z.number().int(),
      }),
    ),
  })
  .meta({ id: "DashboardCosts" });

/** How many of the newest entries of each book `GET /costs/recent-categories` looks at. */
export const RECENT_CATEGORY_ENTRIES = 100;

export const recentCategoriesQuerySchema = z.object({
  /** Only this book; without it every book is answered, each on its own. */
  bookId: idSchema.optional(),
});
export type RecentCategoriesQuery = z.output<
  typeof recentCategoriesQuerySchema
>;

export const recentCategoriesSchema = z
  .object({
    /** How many of the newest entries of each book were counted (`RECENT_CATEGORY_ENTRIES`). */
    entriesPerBook: z.number().int(),
    /**
     * How often each category was used by those entries: per book in the order of the books, most used first (then by
     * name). A category a book did not use lately is not listed; a book without entries has no rows.
     */
    items: z.array(
      z.object({
        bookId: z.string(),
        category: costCategorySchema,
        count: z.number().int(),
      }),
    ),
  })
  .meta({ id: "RecentCategories" });

export const exportCostsQuerySchema = z.object({
  year: year.optional(),
  /** Only the entries of this book. */
  bookId: idSchema.optional(),
  /** Only the entries that carry this tag. */
  tagId: idSchema.optional(),
});
export type ExportCostsQuery = z.output<typeof exportCostsQuerySchema>;

/**
 * One book (`bookId`) or all of them together (`all=true`, also what no parameter at all means). Naming a book and
 * `all=true` together, or `all=false` without a book, contradict each other and are a 400.
 */
export const costBalancesQuerySchema = z.object({
  bookId: idSchema.optional(),
  all: queryBooleanSchema.optional(),
});
export type CostBalancesQuery = z.output<typeof costBalancesQuerySchema>;

/** A payment between two members that would square the balances ("A owes B CHF x"), see `SuggestedTransfer` for `canRecord`. */
const suggestedPaymentSchema = z.object({
  fromUserId: z.string(),
  fromName: z.string().nullable(),
  toUserId: z.string(),
  toName: z.string().nullable(),
  amountMinor: z.number().int(),
  /** Whether the caller may record it: its receiver or an administrator may. Left out by servers from before the rule. */
  canRecord: z.boolean().optional(),
});

export const costBalancesSchema = z
  .object({
    /** The book the numbers are for; null = all books together. */
    book: z.object({ id: z.string(), name: z.string() }).nullable(),
    /** The household currency: only entries and payments in this currency are counted. */
    currency: z.string(),
    /**
     * Entries and payments in another currency that carry no conversion into the household currency, left out of every
     * number; one with a conversion counts by its converted amount.
     */
    otherCurrencyCount: z.number().int(),
    /** Split entries without a payer: they cannot be settled until someone is named. */
    unassignedPayerCount: z.number().int(),
    /**
     * Everybody, all time: `balanceMinor` = `paidMinor` - `shareMinor` + `sentMinor` - `receivedMinor`; positive means
     * the others owe this person. `sentMinor` and `receivedMinor` are recorded payments (settlements).
     */
    people: z.array(
      z.object({
        userId: z.string(),
        userName: z.string().nullable(),
        paidMinor: z.number().int(),
        shareMinor: z.number().int(),
        sentMinor: z.number().int(),
        receivedMinor: z.number().int(),
        balanceMinor: z.number().int(),
      }),
    ),
    /**
     * Only in the view of a single book: the recorded payments across all books, which that view leaves out because
     * they cannot be attributed to one book (household currency; `count` of them, `totalMinor` their amounts added up,
     * not their effect on anybody's balance). The view of all books includes them: null there.
     */
    crossBookSettlements: z
      .object({ count: z.number().int(), totalMinor: z.number().int() })
      .nullable(),
    /**
     * True for the view of a group book (people outside the household, see `GET /cost-books/{id}`): `people` then lists
     * the household's members only (their balances include what they owe outsiders and are owed by them, so they do not
     * add up to zero) and `suggestedPayments` is empty; `parties` and `suggestedTransfers` say who pays whom. The view of
     * all books leaves group books out: their balances are the group's, separate from the household's. Servers from before
     * group books leave `group`, `parties` and `suggestedTransfers` out.
     */
    group: z.boolean().optional(),
    /** Everybody of the view, members and people outside the household, with the same numbers as `people`. */
    parties: z.array(partyBalanceSchema).optional(),
    /** The fewest payments between any two people that would square `parties`; same as `suggestedPayments` in every view but a group book's. */
    suggestedTransfers: z.array(suggestedTransferSchema).optional(),
    /** The fewest payments that would square the balances ("A owes B CHF x"); empty when everybody is square. */
    suggestedPayments: z.array(suggestedPaymentSchema),
  })
  .meta({ id: "CostBalances" });
export type CostBalances = z.infer<typeof costBalancesSchema>;

/** Where the caller stands across all books, for the dashboard: one pass over the same ledger as `GET /costs/balances`. */
export const dashboardBalancesSchema = z
  .object({
    /** The household currency: only entries and payments in it are counted. */
    currency: z.string(),
    /** The caller's balance, recorded payments included: positive means the others owe the caller. */
    myBalanceMinor: z.number().int(),
    /** Whether anything was ever paid, shared or settled: false reads "nothing to square yet", not "all square". */
    hasActivity: z.boolean(),
    /** The first (largest) three of the fewest payments that would square everybody, between any two people. */
    suggestedPayments: costBalancesSchema.shape.suggestedPayments,
    /** How many payments there are in all, so the card can say "and 2 more". */
    suggestedPaymentCount: z.number().int(),
  })
  .meta({ id: "DashboardBalances" });
export type DashboardBalances = z.infer<typeof dashboardBalancesSchema>;
export type DashboardCosts = z.infer<typeof dashboardCostsSchema>;

/** Cost entries booked against a defect or service log entry. */
export const costsOfSchema = z
  .object({
    /** Sum of the entries in the household currency; refunds net off. */
    totalMinor: z.number().int(),
    count: z.number().int(),
  })
  .meta({ id: "CostsOf" });

/**
 * The rates the household converted foreign amounts with, to prefill a form: for each currency other than the household's
 * that an entry or a payment was converted from, the most recent rate used (by the date of the entry or payment, then by
 * when it was entered). Only what was entered: there is no external source of rates.
 */
export const exchangeRatesSchema = z
  .object({
    /** The household currency every rate converts into. */
    baseCurrency: z.string(),
    /** One row per currency, by currency code; empty while nothing was converted. */
    items: z.array(
      z.object({
        currency: z.string(),
        /** Household units per 1 unit of `currency` ("0.9432"). */
        rate: z.string(),
        /** The date of the entry or payment that used it. */
        date: dateSchema,
      }),
    ),
  })
  .meta({ id: "ExchangeRates" });
export type ExchangeRates = z.infer<typeof exchangeRatesSchema>;
