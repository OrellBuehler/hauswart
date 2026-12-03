import { describe, expect, it } from "vitest";
import type { Vec3 } from "../explode";
import {
  assertUsableSize,
  fitDistance,
  MIN_FIT_DISTANCE,
  threeQuarterDirection,
  zoomLimits,
} from "./camera";
import { isViewerError } from "./types";

const rad = (deg: number) => (deg * Math.PI) / 180;

/** How close the farthest corner of the box is to the edge of the frame: 1 is exactly on it, over 1 is outside. */
function worstRatio(
  size: Vec3,
  direction: Vec3,
  distance: number,
  fovDeg: number,
  aspect: number,
): number {
  const [dx, dy, dz] = direction;
  const rightLength = Math.hypot(dz, dx);
  const right: Vec3 = [dz / rightLength, 0, -dx / rightLength];
  const up: Vec3 = [
    dy * right[2],
    dz * right[0] - dx * right[2],
    -dy * right[0],
  ];
  const tanV = Math.tan(rad(fovDeg) / 2);
  const tanH = tanV * aspect;
  let worst = 0;
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1]) {
        const c: Vec3 = [
          (sx * size[0]) / 2,
          (sy * size[1]) / 2,
          (sz * size[2]) / 2,
        ];
        const dot = (a: Vec3) => c[0] * a[0] + c[1] * a[1] + c[2] * a[2];
        const depth = distance - dot(direction);
        worst = Math.max(
          worst,
          Math.abs(dot(right)) / depth / tanH,
          Math.abs(dot(up)) / depth / tanV,
        );
      }
  return worst;
}

describe("threeQuarterDirection", () => {
  it("is a unit vector above the ground", () => {
    for (const size of [
      [1.8, 1.4, 4.4],
      [4.4, 1.4, 1.8],
      [2, 2, 2],
    ] as Vec3[]) {
      const d = threeQuarterDirection(size);
      expect(Math.hypot(...d)).toBeCloseTo(1, 9);
      expect(d[1]).toBeGreaterThan(0);
      expect(d[0]).toBeGreaterThan(0);
      expect(d[2]).toBeGreaterThan(0);
    }
  });

  it("looks mostly at the front of a car that lies along z", () => {
    const d = threeQuarterDirection([1.8, 1.4, 4.4]);
    expect(d[2]).toBeGreaterThan(d[0]);
  });

  it("looks mostly along x for a car that lies along x", () => {
    const d = threeQuarterDirection([4.4, 1.4, 1.8]);
    expect(d[0]).toBeGreaterThan(d[2]);
  });
});

describe("fitDistance", () => {
  it("fits a cube seen head on at the distance where its front face touches the frame", () => {
    expect(
      fitDistance({
        size: [2, 2, 2],
        direction: [0, 0, 1],
        fovDeg: 90,
        aspect: 1,
      }),
    ).toBeCloseTo(2, 9);
  });

  it("puts every corner of the box inside the frame and the farthest one on its edge", () => {
    const direction = threeQuarterDirection([1.8, 1.4, 4.4]);
    for (const aspect of [0.6, 1, 16 / 9]) {
      const size: Vec3 = [1.8, 1.4, 4.4];
      const distance = fitDistance({ size, direction, fovDeg: 35, aspect });
      expect(worstRatio(size, direction, distance, 35, aspect)).toBeCloseTo(
        1,
        6,
      );
    }
  });

  it("stands farther for a narrower frame, a wider field of view or more room", () => {
    const direction = threeQuarterDirection([1.8, 1.4, 4.4]);
    const base = {
      size: [1.8, 1.4, 4.4] as Vec3,
      direction,
      fovDeg: 35,
      aspect: 1.5,
    };
    const normal = fitDistance(base);
    expect(fitDistance({ ...base, aspect: 0.7 })).toBeGreaterThan(normal);
    expect(fitDistance({ ...base, fovDeg: 20 })).toBeGreaterThan(normal);
    expect(fitDistance({ ...base, grow: 1 })).toBeGreaterThan(normal);
  });

  it("is a distance outside the box for a camera straight above", () => {
    expect(
      fitDistance({
        size: [2, 2, 2],
        direction: [0, 1, 0],
        fovDeg: 60,
        aspect: 1,
      }),
    ).toBeGreaterThan(1);
  });
});

describe("zoomLimits", () => {
  it("lets the person come nearer and go farther than the fit", () => {
    const { min, max } = zoomLimits(10);
    expect(min).toBeLessThan(10);
    expect(max).toBeGreaterThan(10);
    expect(min).toBeGreaterThan(0);
  });
});

describe("a size that is no usable box", () => {
  const view = {
    direction: threeQuarterDirection([2, 1, 4]),
    fovDeg: 35,
    aspect: 1.5,
  };
  const thrown = (run: () => unknown) => {
    try {
      run();
    } catch (err) {
      return isViewerError(err) ? err.code : "other";
    }
    return null;
  };

  it.each<[string, Vec3]>([
    ["NaN", [NaN, 1, 1]],
    ["NaN in the middle", [1, NaN, 1]],
    ["Infinity", [1, 1, Infinity]],
    ["-Infinity (the box of nothing)", [-Infinity, -Infinity, -Infinity]],
    ["a box turned inside out", [-1, 1, 1]],
    ["a box turned inside out by a hair", [1, 1, -1e-9]],
  ])("is a degenerate model for %s", (_name, size) => {
    expect(thrown(() => fitDistance({ ...view, size }))).toBe("degenerate");
    expect(thrown(() => assertUsableSize(size))).toBe("degenerate");
  });

  it("is a degenerate model for a view that is not a number", () => {
    const size: Vec3 = [2, 1, 4];
    for (const bad of [
      { direction: [NaN, 0, 1] as Vec3 },
      { fovDeg: NaN },
      { fovDeg: 0 },
      { fovDeg: 180 },
      { aspect: Infinity },
      { grow: NaN },
    ]) {
      expect(thrown(() => fitDistance({ ...view, size, ...bad }))).toBe(
        "degenerate",
      );
    }
  });

  it("is a degenerate model for a size so large that the distance overflows", () => {
    expect(
      thrown(() => fitDistance({ ...view, size: [1e308, 1e308, 1e308] })),
    ).toBe("degenerate");
  });

  it("gives a model of no size a finite, positive distance, and a tiny one its own", () => {
    for (const size of [
      [0, 0, 0],
      [0, 0, 0],
    ] as Vec3[]) {
      const distance = fitDistance({ ...view, size });
      expect(distance).toBe(MIN_FIT_DISTANCE);
    }
    const flat = fitDistance({ ...view, size: [2, 0, 4] });
    expect(flat).toBeGreaterThan(0);
    expect(Number.isFinite(flat)).toBe(true);
    const tiny = fitDistance({ ...view, size: [0.001, 0.001, 0.001] });
    expect(tiny).toBeGreaterThan(0);
    expect(tiny).toBeLessThan(MIN_FIT_DISTANCE);
  });

  it("keeps the zoom limits finite for the distance of nothing", () => {
    const { min, max } = zoomLimits(MIN_FIT_DISTANCE);
    expect(Number.isFinite(min) && Number.isFinite(max) && min > 0).toBe(true);
  });
});
