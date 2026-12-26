import { describe, expect, it } from "vitest";
import {
  areaSqm,
  boxOf,
  contains,
  labelPoint,
  onFloor,
  polygonArea,
  toPlan,
  toShape,
} from "./geometry";

const square = [
  { x: 0, y: 0 },
  { x: 4000, y: 0 },
  { x: 4000, y: 3000 },
  { x: 0, y: 3000 },
];
/** 6 m x 6 m without its lower right 4 m x 4 m. */
const lShape = [
  { x: 0, y: 0 },
  { x: 6000, y: 0 },
  { x: 6000, y: 2000 },
  { x: 2000, y: 2000 },
  { x: 2000, y: 6000 },
  { x: 0, y: 6000 },
];

describe("floor plan geometry", () => {
  it("measures a floor whichever way round it is listed", () => {
    expect(polygonArea(square)).toBe(12_000_000);
    expect(polygonArea([...square].reverse())).toBe(12_000_000);
    expect(areaSqm(square)).toBe(12);
    expect(areaSqm(lShape)).toBe(20);
  });

  it("turns clockwise as seen and moves afterwards", () => {
    const shape = { x: 100, y: 200, rotation: 90 };
    expect(toPlan(shape, { x: 10, y: 0 })).toEqual({ x: 100, y: 210 });
    expect(toShape(shape, { x: 100, y: 210 })).toEqual({ x: 10, y: 0 });
  });

  it.each([0, 37, 90, 180, 270, 359])("comes back from %i degrees", (r) => {
    const shape = { x: -300, y: 1200, rotation: r };
    const back = toShape(shape, toPlan(shape, { x: 1234, y: -567 }));
    expect(back.x).toBeCloseTo(1234, 6);
    expect(back.y).toBeCloseTo(-567, 6);
  });

  it("knows what is on the floor", () => {
    expect(contains(lShape, { x: 1000, y: 5000 })).toBe(true);
    expect(contains(lShape, { x: 4000, y: 4000 })).toBe(false);
  });

  it("brings a point back onto the floor", () => {
    expect(onFloor(square, { x: 10.4, y: 20.6 })).toEqual({ x: 10, y: 21 });
    expect(onFloor(square, { x: 5000, y: 1500 })).toEqual({ x: 4000, y: 1500 });
    expect(onFloor(lShape, { x: 4000, y: 2500 })).toEqual({ x: 4000, y: 2000 });
  });

  it("puts a label in the middle, and into the room when the middle is outside", () => {
    expect(labelPoint(square)).toEqual({ x: 2000, y: 1500 });
    expect(contains(lShape, labelPoint(lShape))).toBe(true);
  });

  it("finds the box around points", () => {
    expect(boxOf(lShape)).toEqual({ minX: 0, minY: 0, maxX: 6000, maxY: 6000 });
  });
});
