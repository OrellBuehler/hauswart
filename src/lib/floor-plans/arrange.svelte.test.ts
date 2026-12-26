import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Arrangement } from "./arrange.svelte";
import type { Placement } from "./geometry";

const shape = { id: "s1", x: 0, y: 0, rotation: 0 };
const at = (x: number): Placement => ({ x, y: 0, rotation: 0 });

describe("Arrangement", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a move until it is saved", async () => {
    const save = vi.fn(async () => {});
    const arrangement = new Arrangement(save, vi.fn());
    arrangement.move("s1", at(100));
    expect(arrangement.placement(shape)).toEqual(at(100));

    const done = arrangement.commit("s1");
    expect(arrangement.saving).toBe(true);
    await done;
    expect(save).toHaveBeenCalledWith("s1", at(100));
    expect(arrangement.saving).toBe(false);
    expect(arrangement.placement(shape)).toBe(shape);
  });

  it("returns to the saved place when saving fails", async () => {
    const problem = new Error("offline");
    const failed = vi.fn();
    const arrangement = new Arrangement(async () => {
      throw problem;
    }, failed);
    arrangement.move("s1", at(100));
    await arrangement.commit("s1");
    expect(failed).toHaveBeenCalledWith(problem);
    expect(arrangement.placement(shape)).toBe(shape);
  });

  it("keeps a later move on screen and saves in order", async () => {
    const saved: number[] = [];
    let release = () => {};
    const arrangement = new Arrangement(async (_, placement) => {
      if (saved.length === 0) {
        await new Promise<void>((resolve) => (release = resolve));
      }
      saved.push(placement.x);
    }, vi.fn());
    arrangement.move("s1", at(100));
    const first = arrangement.commit("s1");
    arrangement.move("s1", at(200));
    const second = arrangement.commit("s1");
    await vi.advanceTimersByTimeAsync(0);
    release();
    await first;
    await second;
    expect(saved).toEqual([100, 200]);
  });

  it("saves a run of small moves once, after a pause", async () => {
    const save = vi.fn(async () => {});
    const arrangement = new Arrangement(save, vi.fn());
    for (const x of [100, 200, 300]) {
      arrangement.move("s1", at(x));
      arrangement.commitSoon("s1");
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledExactlyOnceWith("s1", at(300));
  });

  it("saves what still waits when flushed, and forgets a reverted move", async () => {
    const save = vi.fn(async () => {});
    const arrangement = new Arrangement(save, vi.fn());
    arrangement.move("s1", at(100));
    arrangement.commitSoon("s1");
    arrangement.flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);

    arrangement.move("s1", at(500));
    arrangement.commitSoon("s1");
    arrangement.revert("s1");
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(arrangement.placement(shape)).toBe(shape);
  });
});
