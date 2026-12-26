import type { CostBookSplitMode, CostSplitMode } from "#lib/api/enums.ts";
import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import { formatList } from "#lib/format.ts";
import { m } from "#lib/paraglide/messages.js";
import { countsByDefault, type CostDraft } from "./form";
import type { QuickDraft, QuickSplit, ReceiptDraft } from "./quick";
import type { RecurrenceDraft } from "./recurrences";
import type { SettlementDraft } from "./settlements";

/*
 * "Weitere Angaben" of the costs forms: what is in the section, how many of its fields hold something other than their
 * default, the one line that names a default which changes the meaning of the entry (who paid, how it is split), and which
 * errors open it. The apps do the same in `feature/costs/FormMore.kt`; both are tested with the same cases.
 */

/** Somebody who can pay or bear a part. */
export type MorePerson = {
  id: string;
  displayName: string;
  archived?: boolean | undefined;
};

/** The phrases joined by commas, the first one starting with a capital: "Bezahlt von dir, nach Eigentum geteilt". */
export function moreLine(
  parts: readonly (string | false | undefined)[],
): string {
  const text = parts.filter((part): part is string => Boolean(part)).join(", ");
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

/** Whether one of the fields of a section has an error: the section has to be open then. */
export function hasMoreError(
  errors: Readonly<Record<string, string | undefined>>,
  fields: readonly string[],
): boolean {
  return fields.some((field) => Boolean(errors[field]));
}

/** Who paid, as the line says it. */
export function payerPhrase(input: {
  several: boolean;
  paidBy: string;
  me: string;
  people: readonly MorePerson[];
}): string {
  if (input.several) return m.cost_more_paid_several();
  if (input.paidBy === "") return m.cost_more_paid_nobody();
  if (input.paidBy === input.me) return m.cost_more_paid_you();
  const person = input.people.find((p) => p.id === input.paidBy);
  return m.cost_more_paid_by({
    name: person?.displayName ?? m.cost_person_unknown(),
  });
}

/** Whether everybody who is not archived is ticked. */
function everybodyTicked(
  participants: readonly string[],
  people: readonly MorePerson[],
): boolean {
  return people
    .filter((p) => !p.archived)
    .every((p) => participants.includes(p.id));
}

/** How the entry is divided, as the line says it. */
export function splitPhrase(input: {
  mode: CostSplitMode;
  participants: readonly string[];
  people: readonly MorePerson[];
}): string {
  switch (input.mode) {
    case "ownership":
      return m.cost_more_split_ownership();
    case "none":
      return m.cost_more_split_none();
    case "custom":
      return m.cost_more_split_custom();
    case "equal": {
      if (everybodyTicked(input.participants, input.people)) {
        return m.cost_more_split_equal_all();
      }
      const names = input.people
        .filter((p) => input.participants.includes(p.id))
        .map((p) => p.displayName);
      return names.length === 0
        ? m.cost_more_split_none()
        : m.cost_more_split_equal_some({ names: formatList(names) });
    }
  }
}

/** Whether the split is another one than a new entry in the book starts with. */
function splitChanged(input: {
  mode: CostSplitMode;
  participants: readonly string[];
  people: readonly MorePerson[];
  bookMode: CostSplitMode;
}): boolean {
  return (
    input.mode !== input.bookMode ||
    (input.mode === "equal" &&
      !everybodyTicked(input.participants, input.people))
  );
}

/** What the payment block (payer, split) of a new entry starts with, and who the people are. */
export type PaymentMoreContext = {
  /** The household's currency. */
  household: string;
  /** Who a new entry says paid: the person writing it, "" when that person is not among the people. */
  defaultPayer: string;
  people: readonly MorePerson[];
  /** The split a new entry in the chosen book starts with. */
  bookMode: CostSplitMode;
  /** The tax class means something in the chosen book. */
  taxApplies: boolean;
};

type PaymentFields = Pick<
  CostDraft,
  | "refund"
  | "currency"
  | "paidByUserId"
  | "splitMode"
  | "participants"
  | "countsAsExpense"
  | "category"
  | "deductible"
  | "payee"
  | "assetId"
  | "roomId"
  | "tagIds"
  | "notes"
> & { several: boolean };

function paymentFilled(
  draft: PaymentFields,
  ctx: PaymentMoreContext,
  extra: number,
): number {
  const changed = [
    draft.refund,
    draft.currency !== ctx.household,
    draft.several || draft.paidByUserId !== ctx.defaultPayer,
    draft.payee.trim() !== "",
    splitChanged({
      mode: draft.splitMode,
      participants: draft.participants,
      people: ctx.people,
      bookMode: ctx.bookMode,
    }),
    draft.countsAsExpense !== countsByDefault(draft.category),
    ctx.taxApplies && draft.deductible !== "unknown",
    draft.assetId !== "",
    draft.roomId !== "",
    draft.tagIds.length > 0,
    draft.notes.trim() !== "",
  ];
  return changed.filter(Boolean).length + extra;
}

function paymentSummary(draft: PaymentFields, ctx: PaymentMoreContext): string {
  return moreLine([
    draft.refund && m.cost_more_refund(),
    payerPhrase({
      several: draft.several,
      paidBy: draft.paidByUserId,
      me: ctx.defaultPayer,
      people: ctx.people,
    }),
    splitPhrase({
      mode: draft.splitMode,
      participants: draft.participants,
      people: ctx.people,
    }),
    draft.currency !== ctx.household &&
      m.cost_more_currency({ currency: draft.currency }),
  ]);
}

/** The request fields behind "Weitere Angaben" of the cost form. */
export const COST_MORE_FIELDS = [
  "currency",
  "exchangeRate",
  "convertedAmountMinor",
  "paidByUserId",
  "paidByParticipantId",
  "payers",
  "payee",
  "splitMode",
  "shares",
  "shareAmounts",
  "participantIds",
  "outsideParticipantIds",
  "countsAsExpense",
  "deductible",
  "assetId",
  "roomId",
  "defectId",
  "serviceLogId",
  "tagIds",
  "notes",
] as const;

/** How many fields of the cost form's section hold something other than a new entry's start; `receipt`: one is picked. */
export function costMoreFilled(
  draft: CostDraft,
  ctx: PaymentMoreContext & { receipt?: boolean },
): number {
  return paymentFilled(
    { ...draft, several: draft.payerMode === "several" },
    ctx,
    (draft.defectId !== "" ? 1 : 0) +
      (draft.serviceLogId !== "" ? 1 : 0) +
      (ctx.receipt ? 1 : 0),
  );
}

/** "Bezahlt von dir, nach Eigentum geteilt": the defaults of the cost form that change what the entry means. */
export function costMoreSummary(
  draft: CostDraft,
  ctx: PaymentMoreContext,
): string {
  return paymentSummary(
    { ...draft, several: draft.payerMode === "several" },
    ctx,
  );
}

/** The request fields behind "Weitere Angaben" of the recurring cost form. */
export const RECURRENCE_MORE_FIELDS = [
  "currency",
  "interval",
  "dayOfMonth",
  "endDate",
  "paidByUserId",
  "payee",
  "splitMode",
  "shares",
  "participantIds",
  "countsAsExpense",
  "deductible",
  "assetId",
  "roomId",
  "tagIds",
  "notes",
] as const;

/** The day of the month a new rule starts with: the day of its start date. */
function startDay(draft: Pick<RecurrenceDraft, "startDate">): string {
  return String(Number(draft.startDate.slice(8, 10)));
}

/** How many fields of the recurring cost form's section hold something other than a new rule's start. */
export function recurrenceMoreFilled(
  draft: RecurrenceDraft,
  ctx: PaymentMoreContext,
): number {
  const rule = [
    draft.interval.trim() !== "1",
    draft.dayTouched && draft.dayOfMonth !== startDay(draft),
    draft.endDate !== "",
  ];
  return paymentFilled(
    { ...draft, several: false },
    ctx,
    rule.filter(Boolean).length,
  );
}

/** The defaults of the recurring cost that change what its entries mean. */
export function recurrenceMoreSummary(
  draft: RecurrenceDraft,
  ctx: PaymentMoreContext,
): string {
  return paymentSummary({ ...draft, several: false }, ctx);
}

/** The request fields behind "Weitere Angaben" of the finance suggestion that books a cost. */
export const ACCEPT_MORE_FIELDS = [
  "paidByUserId",
  "splitMode",
  "shares",
  "participantIds",
  "countsAsExpense",
  "deductible",
  "assetId",
  "roomId",
  "tagIds",
  "notes",
] as const;

/** What the dialog that books a suggestion as a cost holds, besides title, book and category. */
export type AcceptMoreInput = Pick<
  CostDraft,
  | "paidByUserId"
  | "splitMode"
  | "participants"
  | "countsAsExpense"
  | "category"
  | "deductible"
  | "assetId"
  | "roomId"
  | "tagIds"
  | "notes"
>;

/** How many of the dialog's optional fields hold something other than its start (the device the bank offered is no change). */
export function acceptMoreFilled(
  input: AcceptMoreInput,
  ctx: PaymentMoreContext & { offeredAssetId: string },
): number {
  return paymentFilled(
    {
      ...input,
      several: false,
      refund: false,
      currency: ctx.household,
      payee: "",
      assetId: input.assetId === ctx.offeredAssetId ? "" : input.assetId,
    },
    ctx,
    0,
  );
}

/** "Bezahlt von dir, nach Eigentum geteilt". */
export function acceptMoreSummary(
  input: AcceptMoreInput,
  ctx: PaymentMoreContext,
): string {
  return paymentSummary(
    {
      ...input,
      several: false,
      refund: false,
      currency: ctx.household,
      payee: "",
    },
    ctx,
  );
}

/** The request fields behind "Weitere Angaben" of the quick entry. */
export const QUICK_MORE_FIELDS = [
  "date",
  "title",
  "payee",
  "assetId",
  "paidByUserId",
  "participants",
  "tagIds",
] as const;

export type QuickMoreContext = {
  /** Who a new quick entry says paid: the person writing it. */
  defaultPayer: string;
  people: readonly MorePerson[];
  book: Pick<CostBook, "defaultSplitMode"> | undefined;
  /** What the "for whom" chips mean now (`quickSplit`). */
  split: QuickSplit;
  today: string;
  /** A receipt is picked. */
  receipt: boolean;
};

/** The split the chips mean, as the line says it. */
function quickSplitPhrase(ctx: QuickMoreContext, draft: QuickDraft): string {
  const mode: CostSplitMode = ctx.book?.defaultSplitMode ?? "ownership";
  switch (ctx.split.kind) {
    case "unchosen":
      return m.cost_more_split_unchosen();
    case "none":
      return m.cost_more_split_none();
    case "book_default":
      return splitPhrase({
        mode,
        participants: draft.participants,
        people: ctx.people,
      });
    case "equal":
      return splitPhrase({
        mode: "equal",
        participants: ctx.split.participantIds ?? draft.participants,
        people: ctx.people,
      });
  }
}

/** How many fields of the quick entry's section hold something other than a new entry's start. */
export function quickMoreFilled(
  draft: QuickDraft,
  ctx: QuickMoreContext,
): number {
  const changed = [
    ctx.receipt,
    draft.paidByUserId !== ctx.defaultPayer,
    ctx.split.kind !== "book_default",
    draft.tagIds.length > 0,
    draft.date !== ctx.today,
    draft.payee.trim() !== "",
    draft.title.trim() !== "",
    draft.assetId !== "",
  ];
  return changed.filter(Boolean).length;
}

/** "Bezahlt von dir, nach Eigentum geteilt": who paid and how the quick entry is divided. */
export function quickMoreSummary(
  draft: QuickDraft,
  ctx: QuickMoreContext,
): string {
  return moreLine([
    payerPhrase({
      several: false,
      paidBy: draft.paidByUserId,
      me: ctx.defaultPayer,
      people: ctx.people,
    }),
    quickSplitPhrase(ctx, draft),
  ]);
}

/** The request fields behind "Weitere Angaben" of a fuel receipt (a plain receipt has too few fields for the section). */
export const FUEL_RECEIPT_MORE_FIELDS = ["bookId", "note"] as const;

/** How many fields of the fuel receipt's section hold something. */
export function fuelReceiptMoreFilled(
  draft: Pick<ReceiptDraft, "bookId" | "note">,
): number {
  return [draft.bookId !== "", draft.note.trim() !== ""].filter(Boolean).length;
}

/** The request fields behind "Weitere Angaben" of the payment form. */
export const SETTLEMENT_MORE_FIELDS = [
  "bookId",
  "currency",
  "exchangeRate",
  "convertedAmountMinor",
  "date",
  "note",
] as const;

export type SettlementMoreContext = {
  household: string;
  today: string;
  /** The book on screen, "" for every book: what a new payment starts with. */
  bookId: string;
  books: readonly Pick<CostBook, "id" | "name">[];
};

/** How many fields of the payment form's section hold something other than a new payment's start. */
export function settlementMoreFilled(
  draft: SettlementDraft,
  ctx: SettlementMoreContext,
): number {
  return [
    draft.bookId !== ctx.bookId,
    draft.currency !== ctx.household,
    draft.date !== ctx.today,
    draft.note.trim() !== "",
  ].filter(Boolean).length;
}

/** "Gilt für alle Bücher" or "Gilt im Buch «Haushalt»": the book is what makes a payment count in one balance or in all. */
export function settlementMoreSummary(
  draft: Pick<SettlementDraft, "bookId">,
  ctx: Pick<SettlementMoreContext, "books">,
): string {
  const book = ctx.books.find((b) => b.id === draft.bookId);
  return moreLine([
    book
      ? m.cost_more_scope_book({ name: book.name })
      : m.cost_more_scope_all(),
  ]);
}

/** The request fields behind "Weitere Angaben" of the book form. */
export const BOOK_MORE_FIELDS = [
  "icon",
  "defaultSplitMode",
  "taxRelevant",
] as const;

export type BookMoreInput = {
  icon: string | null;
  defaultSplitMode: CostBookSplitMode;
  taxRelevant: boolean;
  /** The book has people of its own. */
  group: boolean;
};

/** How many fields of the book form's section hold something other than a new book's start. */
export function bookMoreFilled(input: BookMoreInput): number {
  const standard: CostBookSplitMode = input.group ? "equal" : "ownership";
  return [
    input.icon !== null,
    input.defaultSplitMode !== standard,
    input.taxRelevant,
  ].filter(Boolean).length;
}

/** "Nach Eigentum geteilt, steuerrelevant": how new entries in the book start. */
export function bookMoreSummary(input: BookMoreInput): string {
  const split =
    input.defaultSplitMode === "ownership"
      ? m.cost_more_split_ownership()
      : input.defaultSplitMode === "equal"
        ? m.cost_more_split_equal_all()
        : m.cost_more_split_none();
  return moreLine([split, input.taxRelevant && m.cost_more_tax_relevant()]);
}
