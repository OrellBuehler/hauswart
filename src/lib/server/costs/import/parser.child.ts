import "./quiet";
import { CostImportError } from "./errors";
import { encodeParsed, type ParseJobResult } from "./grid";
import { parseFile } from "./parse";

/*
 * The parser process: reads one upload from stdin, writes what it holds to stdout as JSON, and exits. The server starts
 * a fresh one per file (`runner.ts`) under resource limits of the kernel (data size, CPU time), the process watches its own
 * memory and time on a thread of its own (`startWatchdog`), and the server watches it besides, so nothing a hostile file
 * makes SheetJS allocate outlives the parse. Input: a 4-byte little-endian length, that many bytes
 * of JSON (`{sheet?, bytes}`), then the file. Input that ends early (the server is gone) ends the process without a word.
 * It prints nothing (`quiet.ts`). Imports stay relative: the script is bundled on its own for the production build
 * (scripts/build-import-parser.ts).
 */

/** The process exits with this when its input ended before the file did. */
const INPUT_CUT = 3;

function cut(): never {
  process.exit(INPUT_CUT);
}

/**
 * A thread of its own that ends this process when it holds more than its memory budget (`SIGKILL`) or runs past its time
 * (`SIGXCPU`, read as a timeout): it needs neither this process's main thread, busy inside SheetJS, nor the server's event
 * loop, which another request may hold for a second or two. Memory is `VmRSS + VmSwap` from `/proc/self/status` where that
 * exists, else `process.memoryUsage().rss` (macOS).
 */
function startWatchdog(): void {
  const rss = Number(process.env.PARSER_RSS_BYTES);
  const ms = Number(process.env.PARSER_TIMEOUT_MS);
  if (!(rss > 0) || !(ms > 0)) return;
  const code = `import { existsSync, readFileSync } from "node:fs";
const proc = existsSync("/proc/self/status");
const kb = (status, field) => {
  const at = status.indexOf(field + ":");
  return at < 0 ? 0 : Number.parseInt(status.slice(at + field.length + 1).trimStart(), 10) || 0;
};
const held = () => {
  if (!proc) return process.memoryUsage().rss;
  const status = readFileSync("/proc/self/status", "utf8");
  return (kb(status, "VmRSS") + kb(status, "VmSwap")) * 1024;
};
const deadline = Date.now() + ${ms};
setInterval(() => {
  if (held() > ${rss}) process.kill(process.pid, "SIGKILL");
  else if (Date.now() > deadline) process.kill(process.pid, "SIGXCPU");
}, 20);`;
  const worker = new Worker(
    URL.createObjectURL(new Blob([code], { type: "application/javascript" })),
  );
  // Bun's workers can be unreferenced: the watchdog never keeps the process alive once the parse is done.
  (worker as Worker & { unref(): void }).unref();
}

async function main(): Promise<ParseJobResult> {
  startWatchdog();
  const input = new Uint8Array(await Bun.stdin.arrayBuffer());
  if (input.length < 4) cut();
  const headerLength =
    (input[0]! | (input[1]! << 8) | (input[2]! << 16) | (input[3]! << 24)) >>>
    0;
  if (headerLength > 4096 || 4 + headerLength > input.length) cut();
  let header: { sheet?: unknown; bytes?: unknown };
  try {
    header = JSON.parse(
      new TextDecoder().decode(input.subarray(4, 4 + headerLength)),
    ) as { sheet?: unknown; bytes?: unknown };
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    cut();
  }
  const bytes = input.subarray(4 + headerLength);
  if (header.bytes !== bytes.length) cut();
  const sheet = typeof header.sheet === "string" ? header.sheet : undefined;
  try {
    return { ok: true, result: encodeParsed(parseFile({ bytes, sheet })) };
  } catch (error) {
    if (error instanceof CostImportError) {
      return { ok: false, code: error.code, details: error.details };
    }
    // JavaScriptCore answers an allocation the data limit refuses with this error.
    if (error instanceof RangeError && /out of memory/i.test(error.message)) {
      return { ok: false, code: "too_large", details: { limit: "memory" } };
    }
    return {
      ok: false,
      code: "unreadable",
      failure: error instanceof Error ? error.name : "NonError",
    };
  }
}

await Bun.write(Bun.stdout, JSON.stringify(await main()));
