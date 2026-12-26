import { appendFileSync } from "node:fs";
import { join } from "node:path";

const out = join(process.env.GOLDEN_OUT ?? "/tmp", `${process.pid}.jsonl`);

/** Writes down the file (and the sheet asked for) of a call; the other arguments do not matter to the parser. */
export function record<T extends (...args: never[]) => unknown>(fn: T): T {
  return ((...args: never[]) => {
    const first = args[0] as
      string | Uint8Array | { bytes: Uint8Array; sheet?: string };
    const job =
      typeof first === "string" || first instanceof Uint8Array
        ? { bytes: first, sheet: undefined }
        : first;
    appendFileSync(
      out,
      JSON.stringify({
        bytes: Buffer.from(job.bytes).toString("base64"),
        sheet: job.sheet ?? null,
      }) + "\n",
    );
    return fn(...args);
  }) as T;
}
