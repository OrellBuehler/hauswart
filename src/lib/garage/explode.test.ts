import { describe, expect, it } from "vitest";
import {
  EXPLODE_FRACTION,
  explodeDirection,
  explodeOffset,
  lateralAxis,
  largestExtent,
  NEAR_CENTRE_FRACTION,
  type ExplodeModel,
  type ExplodeNode,
  type Vec3,
} from "./explode";

/** A car 4.4 long (z, the glTF front), 1.8 wide (x) and 1.4 high, standing on y = 0. */
const car: ExplodeModel = {
  centre: [0, 0.7, 0],
  size: [1.8, 1.4, 4.4],
  roofY: 1.4,
};

const close = (actual: Vec3, expected: Vec3) => {
  for (let axis = 0; axis < 3; axis += 1) {
    expect(actual[axis]).toBeCloseTo(expected[axis]!, 9);
  }
};

describe("lateralAxis", () => {
  it.each<[Vec3, 0 | 2]>([
    [[1.8, 1.4, 4.4], 0],
    [[4.4, 1.4, 1.8], 2],
    [[2, 1, 2], 0],
  ])("is the narrower horizontal axis of %j", (size, axis) => {
    expect(lateralAxis(size)).toBe(axis);
  });
});

describe("explodeDirection", () => {
  const cases: {
    name: string;
    node: ExplodeNode;
    model?: ExplodeModel;
    expected: Vec3;
  }[] = [
    {
      name: "a wheel on the left goes left",
      node: { part: "wheels", centre: [-0.8, 0.3, 1.3] },
      expected: [-1, 0, 0],
    },
    {
      name: "a wheel on the right goes right",
      node: { part: "wheels", centre: [0.8, 0.3, -1.3] },
      expected: [1, 0, 0],
    },
    {
      name: "wheels go along z when the car was exported lying along x",
      node: { part: "wheels", centre: [1.3, 0.3, -0.8] },
      model: { centre: [0, 0.7, 0], size: [4.4, 1.4, 1.8] },
      expected: [0, 0, -1],
    },
    {
      name: "a wheel on the centre line leaves along the line through its centre",
      node: { part: "wheels", centre: [0, 0.3, -2] },
      expected: (() => {
        const v: Vec3 = [0, -0.4, -2];
        const len = Math.hypot(...v);
        return [v[0] / len, v[1] / len, v[2] / len];
      })(),
    },
    {
      name: "an accessory above the roofline goes straight up",
      node: { part: "accessories", centre: [0.3, 1.6, 0.4] },
      expected: [0, 1, 0],
    },
    {
      name: "an accessory below the roofline leaves along its own line",
      node: { part: "accessories", centre: [0, 0.7, -2.2] },
      expected: [0, 0, -1],
    },
    {
      name: "the roofline is a quarter of the height above the centre without one",
      node: { part: "accessories", centre: [0.1, 1.2, 0] },
      model: { centre: [0, 0.7, 0], size: [1.8, 1.4, 4.4] },
      expected: [0, 1, 0],
    },
    {
      name: "an engine in front leaves towards the front",
      node: { part: "engine", centre: [0, 0.7, 2] },
      expected: [0, 0, 1],
    },
    {
      name: "a tank under the car leaves downwards",
      node: { part: "energy", centre: [0, 0.2, 0] },
      expected: [0, -1, 0],
    },
    {
      name: "a node exactly at the centre goes up",
      node: { part: "body", centre: [0, 0.7, 0] },
      expected: [0, 1, 0],
    },
  ];

  it.each(cases)("$name", ({ node, model, expected }) => {
    close(explodeDirection(model ?? car, node), expected);
  });

  it("leans up the closer a node is to the centre, without a jump", () => {
    const extent = largestExtent(car.size);
    const near = extent * NEAR_CENTRE_FRACTION;
    const at = (fraction: number) =>
      explodeDirection(car, {
        part: "body",
        centre: [near * fraction, 0.7, 0],
      });
    // at the border the direction is the radial one, inside it turns up
    close(at(1), [1, 0, 0]);
    expect(at(0.5)[1]).toBeGreaterThan(0.5);
    expect(at(0.5)[0]).toBeGreaterThan(0);
    expect(at(0.01)[1]).toBeGreaterThan(0.99);
    for (const fraction of [0.01, 0.25, 0.5, 0.75, 1]) {
      expect(Math.hypot(...at(fraction))).toBeCloseTo(1, 9);
    }
  });

  it("is a unit vector for every part and position", () => {
    for (const part of [
      "wheels",
      "engine",
      "energy",
      "body",
      "accessories",
    ] as const) {
      for (const centre of [
        [0, 0.7, 0],
        [0.9, 0.2, 2],
        [-0.9, 1.5, -2],
        [0.001, 0.7, 0],
      ] as Vec3[]) {
        expect(
          Math.hypot(...explodeDirection(car, { part, centre })),
        ).toBeCloseTo(1, 9);
      }
    }
  });

  it("goes up for a model without any extent", () => {
    const flat: ExplodeModel = { centre: [0, 0, 0], size: [0, 0, 0] };
    expect(explodeDirection(flat, { part: "body", centre: [0, 0, 0] })).toEqual(
      [0, 1, 0],
    );
    expect(
      explodeDirection(flat, { part: "wheels", centre: [0, 0, 0] }),
    ).toEqual([0, 1, 0]);
  });

  it("answers the same for the same input", () => {
    const node: ExplodeNode = { part: "engine", centre: [0.2, 0.9, 1.7] };
    expect(explodeDirection(car, node)).toEqual(explodeDirection(car, node));
  });
});

describe("explodeOffset", () => {
  it("is the direction times a fraction of the largest extent", () => {
    const offset = explodeOffset(car, {
      part: "wheels",
      centre: [-0.8, 0.3, 1.3],
    });
    close(offset, [-4.4 * EXPLODE_FRACTION, 0, 0]);
  });

  it("scales with the model", () => {
    const small = explodeOffset(car, {
      part: "accessories",
      centre: [0, 1.6, 0],
    });
    const big = explodeOffset(
      { centre: [0, 7, 0], size: [18, 14, 44], roofY: 14 },
      { part: "accessories", centre: [0, 16, 0] },
    );
    close(small, [0, 4.4 * EXPLODE_FRACTION, 0]);
    close(big, [0, 44 * EXPLODE_FRACTION, 0]);
  });

  it("is zero for a model without any extent", () => {
    expect(
      explodeOffset(
        { centre: [1, 1, 1], size: [0, 0, 0] },
        { part: "body", centre: [1, 1, 1] },
      ),
    ).toEqual([0, 0, 0]);
  });
});

describe("a box or a node that is no number", () => {
  const finite = (v: Vec3) => v.every((n) => Number.isFinite(n));
  const sizes: [string, Vec3][] = [
    ["NaN", [NaN, 1, 1]],
    ["Infinity", [Infinity, 1, 1]],
    ["-Infinity (the box of nothing)", [-Infinity, -Infinity, -Infinity]],
    ["no size", [0, 0, 0]],
    ["a box turned inside out", [-2, -1, -3]],
  ];

  it.each(sizes)(
    "moves nothing, and nothing to NaN, for a model of size %s",
    (_name, size) => {
      for (const part of [
        "wheels",
        "engine",
        "energy",
        "body",
        "accessories",
      ] as const) {
        const model: ExplodeModel = { centre: [0, 0, 0], size };
        const node: ExplodeNode = { part, centre: [0.5, 0.2, 1] };
        const offset = explodeOffset(model, node);
        expect(finite(offset), `${part} ${_name}`).toBe(true);
        expect(offset).toEqual([0, 0, 0]);
        expect(finite(explodeDirection(model, node))).toBe(true);
      }
    },
  );

  it.each<[string, Vec3, Vec3]>([
    ["a node centre that is NaN", [NaN, 0, 0], [0, 0, 0]],
    ["a node centre at Infinity", [0, Infinity, 0], [0, 0, 0]],
    ["a model centre that is NaN", [0, 0, 0], [NaN, 0, 0]],
  ])(
    "takes %s straight up, with finite offsets",
    (_name, nodeCentre, centre) => {
      const model: ExplodeModel = { centre, size: [1.8, 1.4, 4.4] };
      for (const part of ["wheels", "engine", "accessories", "body"] as const) {
        const node: ExplodeNode = { part, centre: nodeCentre };
        expect(explodeDirection(model, node)).toEqual([0, 1, 0]);
        expect(finite(explodeOffset(model, node))).toBe(true);
      }
    },
  );

  it("does not move a model whose roofline is NaN to NaN", () => {
    const offset = explodeOffset(
      { ...car, roofY: NaN },
      { part: "accessories", centre: [0, 2, 0] },
    );
    expect(offset.every((n) => Number.isFinite(n))).toBe(true);
  });
});
