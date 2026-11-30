import { CostImportError } from "./errors";
import type { ParseJob, ParseJobResult } from "./grid";
import { parseFile } from "./parse";

/**
 * Worker entry: reads one uploaded spreadsheet at a time. The main thread terminates it when it takes too long. Imports
 * stay relative: the worker is bundled on its own for the production build (scripts/build-import-worker.ts).
 */
const scope = globalThis as unknown as {
  onmessage: ((event: { data: ParseJob }) => void) | null;
  postMessage(message: ParseJobResult): void;
};

scope.onmessage = (event) => {
  try {
    scope.postMessage({ ok: true, result: parseFile(event.data) });
  } catch (error) {
    if (error instanceof CostImportError) {
      scope.postMessage({
        ok: false,
        code: error.code,
        details: error.details,
      });
      return;
    }
    // Name only: a message could quote the file.
    console.error(
      JSON.stringify({
        event: "costs.import_parse_failed",
        name: error instanceof Error ? error.name : "NonError",
      }),
    );
    scope.postMessage({ ok: false, code: "unreadable" });
  }
};
