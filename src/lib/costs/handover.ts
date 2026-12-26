import type { CostBook } from "#lib/api/schemas/cost-books.ts";
import { countsByDefault, type CostDraft } from "./form";
import { cleanAmount, quickSplit, type QuickDraft } from "./quick";

/** What the quick entry hands to the full form. */
export type QuickHandover = {
  draft: QuickDraft;
  /** The receipt picked in the quick entry; the full form uploads it after the entry is booked. */
  file: File | null;
  /** The key of the quick entry's save: a first attempt that did arrive is not booked again by the full form. */
  idempotencyKey: string;
  /** The quick entry was sent once and got no answer, so it may be booked already. */
  unanswered: boolean;
};

let waiting: QuickHandover | null = null;

/** Puts the quick entry aside for the full form, which takes it when it opens. */
export function handOver(handover: QuickHandover): void {
  waiting = handover;
}

/** The quick entry that was put aside, once. */
export function takeHandover(): QuickHandover | null {
  const taken = waiting;
  waiting = null;
  return taken;
}

/**
 * The full form's draft for a quick entry: `base` (a new entry in the same book) with everything typed so far. The chips
 * as the book has them stay the book's own split; nobody ticked stays an open question, which the full form refuses to
 * save. An empty title becomes the payee, as the quick entry would have named it; the category's name is not taken over.
 */
export function draftFromQuick(
  quick: QuickDraft,
  base: CostDraft,
  context: { books: readonly CostBook[]; userIds: readonly string[] },
): CostDraft {
  const split = quickSplit(
    context.books.find((book) => book.id === quick.bookId),
    quick.participants,
    context.userIds,
    quick.notShared,
  );
  return {
    ...base,
    amount: cleanAmount(quick.amount),
    category: quick.category,
    countsAsExpense: countsByDefault(quick.category),
    title: quick.title.trim() || quick.payee.trim(),
    payee: quick.payee,
    date: quick.date,
    paidByUserId: quick.paidByUserId,
    assetId: quick.assetId,
    tagIds: [...quick.tagIds],
    financeSuggestionId: quick.financeSuggestionId,
    ...(split.kind === "book_default"
      ? {}
      : {
          splitMode: split.kind === "none" ? "none" : "equal",
          splitTouched: true,
          participants:
            split.kind === "unchosen"
              ? []
              : split.kind === "equal"
                ? (split.participantIds ?? [...context.userIds])
                : base.participants,
        }),
  };
}
