import { describe, expect, it } from "vitest";
import { easeOutCubic, eased, transitionProgress } from "./motion";

describe("easeOutCubic", () => {
  it.each([
    [0, 0],
    [1, 1],
    [0.5, 0.875],
    [-1, 0],
    [2, 1],
  ])("%d -> %d", (t, expected) => {
    expect(easeOutCubic(t)).toBeCloseTo(expected, 9);
  });

  it("rises steadily and is faster at the start", () => {
    let last = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      expect(easeOutCubic(t)).toBeGreaterThan(last);
      last = easeOutCubic(t);
    }
    expect(easeOutCubic(0.25) - easeOutCubic(0)).toBeGreaterThan(
      easeOutCubic(1) - easeOutCubic(0.75),
    );
  });
});

describe("transitionProgress", () => {
  it.each([
    [0, 350, 0],
    [175, 350, 0.5],
    [350, 350, 1],
    [1000, 350, 1],
    [-5, 350, 0],
    [0, 0, 1],
    [100, 0, 1],
  ])("%d ms of %d ms is %d", (elapsed, duration, expected) => {
    expect(transitionProgress(elapsed, duration)).toBeCloseTo(expected, 9);
  });
});

describe("eased", () => {
  it("runs from the start to the goal, in both directions", () => {
    expect(eased(0, 1, 0)).toBe(0);
    expect(eased(0, 1, 1)).toBe(1);
    expect(eased(1, 0, 1)).toBe(0);
    expect(eased(0.2, 0.8, 0.5)).toBeCloseTo(0.2 + 0.6 * 0.875, 9);
  });
});
