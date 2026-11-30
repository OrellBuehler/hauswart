import { CostImportError } from "./errors";
import { encodeParsed, type ParseJobResult } from "./grid";
import { parseFile } from "./parse";

/*
 * The parser process: reads one upload from stdin, writes what it holds to stdout as JSON, and exits. The server starts
 * a fresh one per file (`runner.ts`), watches its memory and kills it when it takes too much or too long, so nothing a
 * hostile file makes SheetJS allocate outlives the parse. Input: a 4-byte little-endian length, that many bytes of JSON
 * (`{sheet?}`), then the file. Imports stay relative: the script is bundled on its own for the production build
 * (scripts/build-import-parser.ts).
 */

async function main(): Promise<ParseJobResult> {
  const input = new Uint8Array(await Bun.stdin.arrayBuffer());
  if (input.length < 4) return { ok: false, code: "empty" };
  const headerLength =
    (input[0]! | (input[1]! << 8) | (input[2]! << 16) | (input[3]! << 24)) >>>
    0;
  if (headerLength > 4096 || 4 + headerLength > input.length) {
    return { ok: false, code: "unreadable" };
  }
  const header = JSON.parse(
    new TextDecoder().decode(input.subarray(4, 4 + headerLength)),
  ) as { sheet?: unknown };
  const sheet = typeof header.sheet === "string" ? header.sheet : undefined;
  try {
    const parsed = parseFile({
      bytes: input.subarray(4 + headerLength),
      sheet,
    });
    return { ok: true, result: encodeParsed(parsed) };
  } catch (error) {
    if (error instanceof CostImportError) {
      return { ok: false, code: error.code, details: error.details };
    }
    // Name only: a message could quote the file.
    console.error(
      JSON.stringify({
        event: "costs.import_parse_failed",
        name: error instanceof Error ? error.name : "NonError",
      }),
    );
    return { ok: false, code: "unreadable" };
  }
}

await Bun.write(Bun.stdout, JSON.stringify(await main()));
