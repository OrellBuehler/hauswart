export type PartMoreInput = {
  partNumber: string;
  supplier: string;
  shopUrl: string;
  price: string;
  reorderQty: number | undefined;
  leadTimeDays: number | undefined;
  notes: string;
};

/** What a new part starts with: one piece per order, two weeks until it arrives. */
export const DEFAULT_REORDER_QTY = 1;
export const DEFAULT_LEAD_TIME_DAYS = 14;

/** The fields of the part form that sit in the closed section; the name, the stock and the minimum stock stay outside. */
export const PART_MORE_FIELDS: ReadonlySet<string> = new Set([
  "partNumber",
  "supplier",
  "shopUrl",
  "unitPriceMinor",
  "currency",
  "reorderQty",
  "leadTimeDays",
  "notes",
]);

/** A field inside the section has an error (also one the server reports): the section opens. */
export function partMoreInvalid(
  errors: Record<string, string | undefined>,
): boolean {
  return Object.entries(errors).some(
    ([field, message]) => Boolean(message) && PART_MORE_FIELDS.has(field),
  );
}

/** How many fields of the closed section hold something other than their default. */
export function partMoreFilled(input: PartMoreInput): number {
  return [
    input.partNumber.trim() !== "",
    input.supplier.trim() !== "",
    input.shopUrl.trim() !== "",
    input.price.trim() !== "",
    input.reorderQty !== DEFAULT_REORDER_QTY,
    input.leadTimeDays !== DEFAULT_LEAD_TIME_DAYS,
    input.notes.trim() !== "",
  ].filter(Boolean).length;
}
