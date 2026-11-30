export type QueueOutcome<I, R> =
  { input: I; ok: true; value: R } | { input: I; ok: false; error: unknown };

export type QueueOptions = {
  /** Changes within this time of each other go out as one request (ms). */
  quietMs?: number;
  /** At most `max` requests within `windowMs`; the next one waits until the oldest has left the window. */
  budget?: { max: number; windowMs: number };
  /** The clock and the wait, replaceable in tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Sends one request at a time and applies only the latest answer. A request asked for while another runs waits; a newer
 * one replaces it, and the answer of a request that was overtaken meanwhile is dropped. Before a request goes out the
 * queue waits until the changes have been quiet for `quietMs`, and never sends more than the budget allows, so working
 * through a mapping stays well below the server's limit of imports a minute. `reset` forgets what waits and drops what
 * runs (another file, the page is left).
 */
export class LatestOnly<I, R> {
  #running = false;
  #next: { input: I } | undefined;
  #generation = 0;
  /** When the last request was asked for: the quiet period counts from there. */
  #askedAt = 0;
  #sent: number[] = [];
  readonly #run: (input: I) => Promise<R>;
  readonly #onOutcome: (outcome: QueueOutcome<I, R>) => void;
  readonly #onPending: ((pending: boolean) => void) | undefined;
  readonly #onWait: ((until: number | null) => void) | undefined;
  readonly #quietMs: number;
  readonly #budget: { max: number; windowMs: number } | undefined;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(
    run: (input: I) => Promise<R>,
    handlers: {
      onOutcome: (outcome: QueueOutcome<I, R>) => void;
      onPending?: (pending: boolean) => void;
      /** The next request waits for the budget until then (ms of the clock); null once it does not wait any more. */
      onWait?: (until: number | null) => void;
    },
    options: QueueOptions = {},
  ) {
    this.#run = run;
    this.#onOutcome = handlers.onOutcome;
    this.#onPending = handlers.onPending;
    this.#onWait = handlers.onWait;
    this.#quietMs = options.quietMs ?? 0;
    this.#budget = options.budget;
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? realSleep;
  }

  get pending(): boolean {
    return this.#running;
  }

  request(input: I): void {
    this.#next = { input };
    this.#askedAt = this.#now();
    if (!this.#running) void this.#pump();
  }

  reset(): void {
    this.#next = undefined;
    this.#generation += 1;
  }

  /** How long the budget makes the next request wait (ms); 0 when it may go now. */
  #budgetWait(): number {
    if (!this.#budget) return 0;
    const { max, windowMs } = this.#budget;
    const now = this.#now();
    this.#sent = this.#sent.filter((at) => at > now - windowMs);
    if (this.#sent.length < max) return 0;
    return (this.#sent[0] as number) + windowMs - now;
  }

  async #pump(): Promise<void> {
    this.#running = true;
    this.#onPending?.(true);
    while (this.#next) {
      const quiet = this.#askedAt + this.#quietMs - this.#now();
      if (quiet > 0) {
        await this.#sleep(quiet);
        continue;
      }
      const wait = this.#budgetWait();
      if (wait > 0) {
        this.#onWait?.(this.#now() + wait);
        await this.#sleep(wait);
        this.#onWait?.(null);
        continue;
      }
      if (!this.#next) break;
      const { input } = this.#next;
      this.#next = undefined;
      const generation = this.#generation;
      this.#sent.push(this.#now());
      let outcome: QueueOutcome<I, R>;
      try {
        outcome = { input, ok: true, value: await this.#run(input) };
      } catch (error) {
        outcome = { input, ok: false, error };
      }
      if (generation === this.#generation && this.#next === undefined) {
        this.#onOutcome(outcome);
      }
    }
    this.#running = false;
    this.#onPending?.(false);
  }
}
