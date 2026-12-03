import { describe, expect, it } from "vitest";
import { LatestOnly, type QueueOutcome } from "./import-queue";

type Deferred = {
  input: string;
  resolve: (value: string) => void;
  reject: (error: unknown) => void;
};

function setup() {
  const calls: Deferred[] = [];
  const outcomes: QueueOutcome<string, string>[] = [];
  const pending: boolean[] = [];
  const queue = new LatestOnly<string, string>(
    (input) =>
      new Promise<string>((resolve, reject) => {
        calls.push({ input, resolve, reject });
      }),
    {
      onOutcome: (outcome) => outcomes.push(outcome),
      onPending: (value) => pending.push(value),
    },
  );
  return { queue, calls, outcomes, pending };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("LatestOnly", () => {
  it("sends a request and applies its answer", async () => {
    const { queue, calls, outcomes, pending } = setup();
    queue.request("a");
    expect(queue.pending).toBe(true);
    expect(calls.map((c) => c.input)).toEqual(["a"]);
    calls[0]?.resolve("answer a");
    await settle();
    expect(outcomes).toEqual([{ input: "a", ok: true, value: "answer a" }]);
    expect(pending).toEqual([true, false]);
    expect(queue.pending).toBe(false);
  });

  it("runs one request at a time and only the latest of those that waited", async () => {
    const { queue, calls, outcomes } = setup();
    queue.request("a");
    queue.request("b");
    queue.request("c");
    expect(calls.map((c) => c.input)).toEqual(["a"]);
    calls[0]?.resolve("answer a");
    await settle();
    // The answer to "a" was overtaken by a change: it is dropped, and "c" goes out instead of "b".
    expect(outcomes).toEqual([]);
    expect(calls.map((c) => c.input)).toEqual(["a", "c"]);
    calls[1]?.resolve("answer c");
    await settle();
    expect(outcomes).toEqual([{ input: "c", ok: true, value: "answer c" }]);
  });

  it("hands on a failure of the latest request", async () => {
    const { queue, calls, outcomes } = setup();
    queue.request("a");
    const error = new Error("refused");
    calls[0]?.reject(error);
    await settle();
    expect(outcomes).toEqual([{ input: "a", ok: false, error }]);
  });

  it("drops the failure of a request that was overtaken", async () => {
    const { queue, calls, outcomes } = setup();
    queue.request("a");
    queue.request("b");
    calls[0]?.reject(new Error("busy"));
    await settle();
    calls[1]?.resolve("answer b");
    await settle();
    expect(outcomes).toEqual([{ input: "b", ok: true, value: "answer b" }]);
  });

  it("forgets what waits and drops what runs after a reset", async () => {
    const { queue, calls, outcomes, pending } = setup();
    queue.request("old file");
    queue.request("old file, changed");
    queue.reset();
    calls[0]?.resolve("answer for the old file");
    await settle();
    expect(outcomes).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(pending).toEqual([true, false]);
    queue.request("new file");
    calls[1]?.resolve("answer for the new file");
    await settle();
    expect(outcomes).toEqual([
      { input: "new file", ok: true, value: "answer for the new file" },
    ]);
  });

  it("starts again after it went idle", async () => {
    const { queue, calls, outcomes } = setup();
    queue.request("a");
    calls[0]?.resolve("1");
    await settle();
    queue.request("b");
    calls[1]?.resolve("2");
    await settle();
    expect(outcomes.map((o) => o.input)).toEqual(["a", "b"]);
  });
});

describe("LatestOnly with a quiet period and a budget", () => {
  function timed(options: { quietMs?: number; max?: number }) {
    let clock = 0;
    const sentAt: [string, number][] = [];
    const outcomes: string[] = [];
    const waits: (number | null)[] = [];
    const queue = new LatestOnly<string, string>(
      async (input) => {
        sentAt.push([input, clock]);
        return `answer ${input}`;
      },
      {
        onOutcome: (o) => outcomes.push(o.input),
        onWait: (until) => waits.push(until),
      },
      {
        quietMs: options.quietMs,
        budget:
          options.max === undefined
            ? undefined
            : { max: options.max, windowMs: 60_000 },
        now: () => clock,
        // Like a timer: what the caller does right away happens before the time has passed.
        sleep: async (ms) => {
          await Promise.resolve();
          clock += ms;
        },
      },
    );
    return {
      queue,
      sentAt,
      outcomes,
      waits,
      tick: (ms: number) => (clock += ms),
    };
  }

  it("sends a burst of changes as one request once they are quiet", async () => {
    const { queue, sentAt, outcomes } = timed({ quietMs: 400 });
    queue.request("a");
    queue.request("b");
    queue.request("c");
    await settle();
    expect(sentAt).toEqual([["c", 400]]);
    expect(outcomes).toEqual(["c"]);
  });

  it("never sends more than the budget within its window", async () => {
    const { queue, sentAt, tick } = timed({ max: 2 });
    queue.request("a");
    await settle();
    tick(1_000);
    queue.request("b");
    await settle();
    tick(1_000);
    queue.request("c");
    await settle();
    expect(sentAt).toEqual([
      ["a", 0],
      ["b", 1_000],
      // "c" waits until "a" has left the minute.
      ["c", 60_000],
    ]);
  });

  it("says until when a request waits for the budget", async () => {
    const { queue, waits, tick } = timed({ max: 1 });
    queue.request("a");
    await settle();
    tick(10_000);
    queue.request("b");
    await settle();
    expect(waits).toEqual([60_000, null]);
  });

  it("sends nothing that was reset during the quiet period", async () => {
    const { queue, sentAt, outcomes } = timed({ quietMs: 400 });
    queue.request("a");
    queue.reset();
    await settle();
    expect(sentAt).toEqual([]);
    expect(outcomes).toEqual([]);
    expect(queue.pending).toBe(false);
  });

  it("sends nothing that was reset while it waited for the budget", async () => {
    const { queue, sentAt, tick, waits } = timed({ max: 1 });
    queue.request("a");
    await settle();
    tick(1_000);
    queue.request("b");
    queue.reset();
    await settle();
    expect(sentAt).toEqual([["a", 0]]);
    expect(waits.at(-1)).toBeNull();
  });
});
