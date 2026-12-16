import { z } from "zod";
import { SETTLEMENT_FORBIDDEN_CODES } from "../enums";
import {
  atLeastOne,
  queryBooleanSchema,
  dateSchema,
  idSchema,
  inputDateSchema,
  isoTimestampSchema,
  nullableText,
  paginated,
  paginationQuerySchema,
} from "./common";
import {
  convertedAmountSchema,
  exchangeRateSchema,
  MAX_COST_MINOR,
} from "./costs";
import { currencySchema } from "./household";

export const SETTLEMENT_NOTE_MAX = 500;

/** `error.details` of the 403 of the settlement endpoints: `code` says that the caller does not receive the payment. */
export const settlementForbiddenDetailsSchema = z.looseObject({
  code: z.enum(SETTLEMENT_FORBIDDEN_CODES),
});

/** A payment between two people is always positive: who paid whom says the direction. */
export const settlementAmountSchema = z
  .number()
  .int()
  .min(1)
  .max(MAX_COST_MINOR);

export const settlementSchema = z
  .object({
    id: z.string(),
    /** The book the payment settles; null = across all books. */
    bookId: z.string().nullable(),
    bookName: z.string().nullable(),
    /**
     * Who handed the money over: the person's id. For a person outside the household (a group book) it is the id of
     * their row in the book, which `fromParticipantId` repeats and `fromOutside` marks.
     */
    fromUserId: z.string(),
    fromName: z.string().nullable(),
    /** The person outside the household who handed the money over, else null. Servers from before group books leave it out. */
    fromParticipantId: z.string().nullable().optional(),
    fromOutside: z.boolean().optional(),
    /** Who received it, like `fromUserId`. */
    toUserId: z.string(),
    toName: z.string().nullable(),
    toParticipantId: z.string().nullable().optional(),
    toOutside: z.boolean().optional(),
    /** Minor units of `currency`, always positive. */
    amountMinor: z.number().int(),
    currency: z.string(),
    /**
     * The conversion into the household currency frozen with the payment, as for a cost entry (`exchangeRate` as entered
     * or implied by `convertedAmountMinor`, which is what it came to in `convertedCurrency`); null without one. A
     * payment in another currency moves the balances by this amount. Servers from before conversions leave them out.
     */
    exchangeRate: z.string().nullable().optional(),
    convertedAmountMinor: z.number().int().nullable().optional(),
    convertedCurrency: z.string().nullable().optional(),
    date: dateSchema,
    note: z.string().nullable(),
    createdBy: z.string().nullable(),
    createdAt: isoTimestampSchema,
    updatedAt: isoTimestampSchema,
    /**
     * Whether the caller may change or delete this payment: the person who received it, any member when the receiver is
     * outside the household (`toOutside`), an administrator always (`PATCH` also asks about the payment as it would be
     * after the change). Servers from before the rule leave it out: a client then offers the buttons as before.
     */
    canEdit: z.boolean().optional(),
  })
  .meta({ id: "Settlement" });
export type Settlement = z.infer<typeof settlementSchema>;

const year = z.coerce.number().int().min(1990).max(2200);

export const listSettlementsQuerySchema = paginationQuerySchema.extend({
  /** Only the payments of this book (payments across all books are not listed then). */
  bookId: idSchema.optional(),
  year: year.optional(),
  from: inputDateSchema.optional(),
  to: inputDateSchema.optional(),
  /** Payments this person made or received: a user id, `me`, or the id of a person outside the household (which asks for the payments with outside people, see `includeOutside`). */
  userId: idSchema.optional(),
  /**
   * Payments from or to a person outside the household (group books) are left out unless this is true: an app from before
   * group books does not know them. A client that shows group books sends `true`. A `userId` that is the id of a person
   * outside the household asks for them too, unless this is `false`. Without `bookId`, `true` also lists the payments
   * between household members that were recorded in a group book, which the list otherwise leaves out because the
   * household's balance does too.
   */
  includeOutside: queryBooleanSchema.optional(),
});
export type ListSettlementsQuery = z.output<typeof listSettlementsQuerySchema>;
export const listSettlementsResponseSchema = paginated(settlementSchema);

const fields = {
  bookId: idSchema.nullable(),
  fromUserId: idSchema,
  fromParticipantId: idSchema,
  toUserId: idSchema,
  toParticipantId: idSchema,
  amountMinor: settlementAmountSchema,
  currency: currencySchema,
  date: inputDateSchema,
  note: nullableText(SETTLEMENT_NOTE_MAX),
};

const exactlyOne = (a?: string, b?: string) =>
  (a === undefined) !== (b === undefined);

/**
 * `bookId` omitted or null settles across all books, `currency` defaults to the household's and `date` to today.
 * Each side is a household member (`fromUserId`, `toUserId`) or, in a group book, a person outside the household
 * (`fromParticipantId`, `toParticipantId`: the id of their row in the book, `GET /cost-books/{id}`), exactly one of the two
 * per side; the two people must differ. A person outside the household needs the group book in `bookId` (400 on it),
 * and in a group book both people must belong to it (400 on the field that names them; archived people may still be
 * paid). `exchangeRate` (household units per 1 unit of `currency`, "0.9432") or `convertedAmountMinor` (what it came to
 * in the household currency) freezes the conversion of a payment in another currency, so it moves the balances; at most one of
 * them, only for a currency other than the household's (400 on the field). `idempotencyKey` (8 to 128 characters, chosen
 * by the caller, unique per person who records) makes a retried request return the first payment with status 200
 * instead of recording a second one; the same key for a different payment (other people, amount, currency, book or
 * conversion as far as the retry names it) is a 409.
 */
export const createSettlementRequestSchema = z
  .strictObject({
    bookId: fields.bookId.optional(),
    fromUserId: fields.fromUserId.optional(),
    fromParticipantId: fields.fromParticipantId.optional(),
    toUserId: fields.toUserId.optional(),
    toParticipantId: fields.toParticipantId.optional(),
    amountMinor: fields.amountMinor,
    currency: fields.currency.optional(),
    exchangeRate: exchangeRateSchema.optional(),
    convertedAmountMinor: convertedAmountSchema.optional(),
    date: fields.date.optional(),
    note: fields.note.optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .refine((v) => exactlyOne(v.fromUserId, v.fromParticipantId), {
    error: "Name who paid by fromUserId or by fromParticipantId, exactly one.",
    path: ["fromUserId"],
  })
  .refine((v) => exactlyOne(v.toUserId, v.toParticipantId), {
    error:
      "Name who received it by toUserId or by toParticipantId, exactly one.",
    path: ["toUserId"],
  });
export type CreateSettlementRequest = z.output<
  typeof createSettlementRequestSchema
>;

/**
 * Changes a payment. Naming a person on a side (`fromUserId` or `fromParticipantId`, never both) replaces that side. The
 * people are checked against the book the payment has after the change. `exchangeRate` and `convertedAmountMinor`
 * (at most one) set the frozen conversion, `null` removes it; without either it stays while the amount and the currency
 * stay, converts a changed amount again at its own rate and goes with a change of currency.
 */
export const updateSettlementRequestSchema = atLeastOne(
  z
    .strictObject({
      bookId: fields.bookId.optional(),
      fromUserId: fields.fromUserId.optional(),
      fromParticipantId: fields.fromParticipantId.optional(),
      toUserId: fields.toUserId.optional(),
      toParticipantId: fields.toParticipantId.optional(),
      amountMinor: fields.amountMinor.optional(),
      currency: fields.currency.optional(),
      exchangeRate: exchangeRateSchema.nullable().optional(),
      convertedAmountMinor: convertedAmountSchema.nullable().optional(),
      date: fields.date.optional(),
      note: fields.note.optional(),
    })
    .refine(
      (v) => v.fromUserId === undefined || v.fromParticipantId === undefined,
      {
        error: "Name who paid by fromUserId or by fromParticipantId, not both.",
        path: ["fromUserId"],
      },
    )
    .refine(
      (v) => v.toUserId === undefined || v.toParticipantId === undefined,
      {
        error:
          "Name who received it by toUserId or by toParticipantId, not both.",
        path: ["toUserId"],
      },
    ),
);
export type UpdateSettlementRequest = z.output<
  typeof updateSettlementRequestSchema
>;
