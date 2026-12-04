import "./quiet";
import { decodeFrame, frameParts, INPUT_CUT } from "./protocol";

/*
 * The child side of `isolated.ts`: what a script that the server starts for one job (a PDF, ...) uses to read its input,
 * watch its own budget and write its answer. Imports stay relative: such a script is bundled on its own for the production
 * build (scripts/build-pdf-child.ts).
 */

/** Ends the process without a word: the input stopped before the frame did, so there is nothing to answer. */
function cut(): never {
  process.exit(INPUT_CUT);
}

/**
 * A thread of its own that ends this process when it holds more than its memory budget (`SIGKILL`) or runs past its time
 * (`SIGXCPU`, read as a timeout): it needs neither this process's main thread, busy inside a library, nor the server's
 * event loop, which another request may hold for a second or two. Memory is `VmRSS + VmSwap` from `/proc/self/status`
 * where that exists, else `process.memoryUsage().rss` (macOS). The budget comes from the environment the server set
 * (`ISOLATED_RSS_BYTES`, `ISOLATED_TIMEOUT_MS`); without it nothing is watched.
 */
export function startWatchdog(): void {
  const rss = Number(process.env.ISOLATED_RSS_BYTES);
  const ms = Number(process.env.ISOLATED_TIMEOUT_MS);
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
  // Bun's workers can be unreferenced: the watchdog never keeps the process alive once the job is done.
  (worker as Worker & { unref(): void }).unref();
}

/** Reads the whole job from stdin. Input that ends early ends the process (`INPUT_CUT`). */
export async function readJob(): Promise<{
  header: unknown;
  body: Uint8Array;
}> {
  const input = new Uint8Array(await Bun.stdin.arrayBuffer());
  const frame = decodeFrame(input);
  if (!frame) cut();
  return frame;
}

/** Writes the answer, a frame, to stdout. */
export async function writeAnswer(
  header: unknown,
  body?: Uint8Array,
): Promise<void> {
  for (const part of frameParts(header, body)) {
    await Bun.write(Bun.stdout, part);
  }
}
