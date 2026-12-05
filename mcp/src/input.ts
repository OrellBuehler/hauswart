import { z } from "zod";

const isoDate = z.iso.date();

/**
 * A calendar date. Checked like `z.iso.date()`, but written into the tool's schema as a plain
 * string with `format: date`: the pattern zod writes for a date is 290 characters, in every tool
 * for every date field, and a client hands all of it to the model.
 */
export const date = z
  .string()
  .refine((value) => isoDate.safeParse(value).success, "Use YYYY-MM-DD")
  .meta({ format: "date" });

/**
 * One of `values`, checked here but written into the schema as a plain string: a long list of
 * allowed values costs its length in every tool that takes it, and the tool that lists them
 * (`create_cost` for a category) says them once.
 */
export function oneOf<const T extends readonly string[]>(values: T) {
  return z
    .string()
    .refine(
      (value): value is T[number] => values.includes(value),
      `Must be one of: ${values.join(", ")}`,
    );
}

/** A page of a list, without the bounds the API checks itself. */
export const paging = {
  limit: z.number().int().optional(),
  cursor: z.string().optional(),
};

/** A text field of a change: left out = unchanged. */
export const text = z.string().optional();
/** A text field or reference of a change that `null` clears. */
export const clearable = z.string().nullable().optional();
