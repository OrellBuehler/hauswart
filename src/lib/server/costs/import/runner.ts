import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  COST_IMPORT_ERROR_CODES,
  type CostImportErrorCode,
} from "#lib/api/enums.ts";
import { CostImportError } from "./errors";
import type { ParsedFile, ParseJob, ParseJobResult } from "./grid";
import { IMPORT_LIMITS } from "./limits";

/**
 * One worker: a parse may hold up to the size caps in memory, two at once would double that. Others wait their turn, and
 * beyond `MAX_QUEUED_JOBS` callers get `busy` (503).
 */
export const IMPORT_WORKER_POOL_SIZE = 1;
export const MAX_QUEUED_JOBS = 4;

interface Pending {
  job: ParseJob;
  timeoutMs: number;
  resolve: (result: ParsedFile) => void;
  reject: (error: Error) => void;
}

interface Slot {
  worker: Worker | null;
  busy: boolean;
}

const slots: Slot[] = Array.from({ length: IMPORT_WORKER_POOL_SIZE }, () => ({
  worker: null,
  busy: false,
}));
const queue: Pending[] = [];

/**
 * Source checkout and tests run the TypeScript worker next to this file; the production build ships a bundled copy
 * (`bun run build` writes build/server/cost-import.worker.js).
 */
const WORKER_CANDIDATES = [
  "./import.worker.ts",
  "../cost-import.worker.js",
  "./cost-import.worker.js",
];

let workerUrl: URL | null | undefined;

function locateWorker(): URL | null {
  if (workerUrl !== undefined) return workerUrl;
  workerUrl =
    WORKER_CANDIDATES.map((path) => new URL(path, import.meta.url)).find(
      (url) => existsSync(fileURLToPath(url)),
    ) ?? null;
  if (!workerUrl) {
    console.error(
      JSON.stringify({
        event: "costs.import_worker_missing",
        candidates: WORKER_CANDIDATES,
      }),
    );
  }
  return workerUrl;
}

function spawn(): Worker | null {
  const url = locateWorker();
  if (!url) return null;
  const worker = new Worker(url);
  // Bun extension: an idle worker must not keep the process alive.
  (worker as unknown as { unref(): void }).unref();
  return worker;
}

function discard(slot: Slot): void {
  slot.worker?.terminate();
  slot.worker = null;
}

const knownCode = (code: string): CostImportErrorCode =>
  (COST_IMPORT_ERROR_CODES as readonly string[]).includes(code)
    ? (code as CostImportErrorCode)
    : "unreadable";

function dispatch(slot: Slot, pending: Pending): void {
  slot.busy = true;
  const worker = (slot.worker ??= spawn());
  if (!worker) {
    slot.busy = false;
    pending.reject(new CostImportError("busy"));
    return;
  }
  let settled = false;
  const finish = (action: () => void, broken: boolean) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (broken) discard(slot);
    else {
      worker.onmessage = null;
      worker.onerror = null;
    }
    slot.busy = false;
    action();
    pump();
  };
  // A parse that runs too long is abandoned and its worker terminated, which also frees whatever it allocated.
  const timer = setTimeout(
    () => finish(() => pending.reject(new CostImportError("timeout")), true),
    pending.timeoutMs,
  );
  worker.onmessage = (event: MessageEvent<ParseJobResult>) => {
    const message = event.data;
    if (message.ok) finish(() => pending.resolve(message.result), false);
    else {
      finish(
        () =>
          pending.reject(
            new CostImportError(knownCode(message.code), message.details),
          ),
        false,
      );
    }
  };
  worker.onerror = (event: ErrorEvent) => {
    event.preventDefault?.();
    finish(() => pending.reject(new CostImportError("unreadable")), true);
  };
  worker.postMessage(pending.job);
}

function pump(): void {
  for (const slot of slots) {
    if (queue.length === 0) return;
    if (!slot.busy) dispatch(slot, queue.shift()!);
  }
}

/**
 * Reads an uploaded spreadsheet in the worker. Rejects with `CostImportError`: the worker's refusal, `timeout` when it
 * took longer than `timeoutMs` (the worker is terminated, a fresh one serves the next job) or `busy` when too many files
 * are waiting.
 */
export function parseInWorker(
  job: ParseJob,
  timeoutMs: number = IMPORT_LIMITS.timeoutMs,
): Promise<ParsedFile> {
  return new Promise<ParsedFile>((resolve, reject) => {
    if (queue.length >= MAX_QUEUED_JOBS) {
      reject(new CostImportError("busy"));
      return;
    }
    queue.push({ job, timeoutMs, resolve, reject });
    pump();
  });
}

/** Test hook: stop the workers. */
export function shutdownImportWorkers(): void {
  for (const slot of slots) discard(slot);
}
