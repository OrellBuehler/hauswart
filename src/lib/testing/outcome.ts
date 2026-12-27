import { isHttpError, isRedirect } from "@sveltejs/kit";

export type Outcome =
  | { type: "return"; value: unknown }
  | { type: "redirect"; status: number; location: string }
  | { type: "error"; status: number };

/** Runs a `load` and classifies what it did, so tests can assert on it. */
export async function outcome(fn: () => unknown): Promise<Outcome> {
  try {
    const value = await fn();
    return { type: "return", value };
  } catch (err) {
    if (isRedirect(err)) {
      return { type: "redirect", status: err.status, location: err.location };
    }
    if (isHttpError(err)) return { type: "error", status: err.status };
    throw err;
  }
}
