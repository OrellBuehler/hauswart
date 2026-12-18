import type { FuelDraft } from "./fuel-form";
import { m } from "#lib/paraglide/messages.js";

/** The fields of the fill form that sit in the closed section; amount, quantity, odometer, full tank and date stay outside. */
export const FUEL_MORE_FIELDS: ReadonlySet<string> = new Set([
  "bookId",
  "unit",
  "station",
  "missedPrevious",
  "notes",
  "paidByUserId",
  "currency",
  "splitMode",
  "shares",
]);

/** A field inside the section has an error (also one the server reports): the section opens. */
export function fuelMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && FUEL_MORE_FIELDS.has(field),
  );
}

export type FuelMoreInput = {
  draft: FuelDraft;
  /** What a new fill starts with: the vehicle's usual unit, the household currency, the person as payer, the vehicle's book. */
  blank: FuelDraft;
  /** An existing fill keeps the split of its cost entry, which is not part of the form. */
  editing: boolean;
  /** The cost book is offered (the fill costs money and more than one book takes entries). */
  showBook: boolean;
  /** The fill costs nothing: no cost entry, so nobody pays and nothing is split. */
  free: boolean;
  currentUserId: string;
  /** The name of the payer; null for nobody. */
  payerName: string | null;
};

/** The header of the closed section: how many fields hold something other than their default, and who bears the cost. */
export function fuelMore(input: FuelMoreInput): {
  filled: number;
  summary: string;
} {
  const { draft, blank } = input;
  const filled = [
    input.showBook && draft.bookId !== blank.bookId,
    draft.unit !== blank.unit,
    draft.station.trim() !== "",
    draft.missedPrevious,
    draft.notes.trim() !== "",
    draft.paidByUserId !== blank.paidByUserId,
    draft.currency !== blank.currency,
    !input.editing && draft.splitMode !== blank.splitMode,
  ].filter(Boolean).length;
  if (input.free) return { filled, summary: m.fuel_more_free() };
  const paid =
    draft.paidByUserId === ""
      ? m.fuel_more_paid_nobody()
      : draft.paidByUserId === input.currentUserId
        ? m.fuel_more_paid_you()
        : m.fuel_more_paid_by({
            name: input.payerName ?? draft.paidByUserId,
          });
  if (input.editing) return { filled, summary: paid };
  const split = {
    ownership: m.fuel_more_split_ownership(),
    equal: m.fuel_more_split_equal(),
    custom: m.fuel_more_split_custom(),
    none: m.fuel_more_split_none(),
  }[draft.splitMode];
  return { filled, summary: `${paid}, ${split}` };
}
