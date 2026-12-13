import { z } from "zod";
import { MAX_DATE, MIN_DATE, isSupportedDate } from "../../src/lib/dates";

/**
 * A calendar date. Checked like the API's `inputDateSchema`, but written into the tool's schema as a
 * plain string with `format: date`: the pattern zod writes for a date is 290 characters, in every tool
 * for every date field, and a client hands all of it to the model.
 */
export const date = z
  .string()
  .refine(isSupportedDate, `Use YYYY-MM-DD, ${MIN_DATE} to ${MAX_DATE}`)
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

/**
 * A whole number. Checked like `z.number().int()`, but written as a plain `{type: integer}`: zod adds the bounds of a safe
 * integer (56 characters) to every one, and a client hands all of it to the model.
 */
export const int = z
  .number()
  .int()
  .meta({ minimum: undefined, maximum: undefined });

/** A page of a list, without the bounds the API checks itself. */
export const paging = {
  limit: int.optional(),
  cursor: z.string().optional(),
};

/** A text field of a change: left out = unchanged. */
export const text = z.string().optional();
/** A text field or reference of a change that `null` clears. */
export const clearable = z.string().nullable().optional();

/**
 * `{name: value}`, a value for each person or key: the keys are free text, so the schema is a bare object and the
 * tool checks the values (a record or an enum in the schema is repeated in every tool that takes one).
 */
export const byName = z.looseObject({});
