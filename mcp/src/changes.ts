import { ToolError } from "./errors";

/** The body of a change; one that names no field is refused instead of sent. */
export function changes<T extends Record<string, unknown>>(body: T): T {
  if (Object.values(body).every((value) => value === undefined)) {
    throw new ToolError(
      "invalid_request",
      "Nothing to change: pass at least one field.",
    );
  }
  return body;
}

/** A field a new record cannot do without. */
export function need<T>(value: T | undefined, field: string, what: string): T {
  if (value === undefined) {
    throw new ToolError(
      "invalid_request",
      `${field} is required to create ${what}.`,
    );
  }
  return value;
}

/** The id behind a reference: `null` (clear) and `undefined` (leave) pass through. */
export async function idOf(
  ref: string | null | undefined,
  resolve: (ref: string) => Promise<{ id: string }>,
): Promise<string | null | undefined> {
  return ref == null ? ref : (await resolve(ref)).id;
}
