import { describe, expect, it } from "vitest";
import {
  clearAround,
  doorSwing,
  fitLabel,
  frameAround,
  frameOf,
  NEIGHBOUR_CUT_MM,
  sameOpening,
  segmentToPlan,
  segmentToShape,
  sizeAsSeen,
  snapped,
  spreadPoints,
  turnedAbout,
  unionFrames,
  wallPieces,
  windowLines,
} from "./drawing";
import { boxOf, contains, toPlan } from "./geometry";

const square = [
  { x: 0, y: 0 },
  { x: 4000, y: 0 },
  { x: 4000, y: 3000 },
  { x: 0, y: 3000 },
];
const top = { x1: 0, y1: 0, x2: 4000, y2: 0 };

describe("wallPieces", () => {
  it("leaves a wall without openings whole", () => {
    expect(wallPieces([top], [])).toEqual([top]);
  });

  it("cuts a door out of the middle", () => {
    expect(wallPieces([top], [{ x1: 1000, y1: 0, x2: 1900, y2: 0 }])).toEqual([
      { x1: 0, y1: 0, x2: 1000, y2: 0 },
      { x1: 1900, y1: 0, x2: 4000, y2: 0 },
    ]);
  });

  it("widens the cut for round caps", () => {
    expect(
      wallPieces([top], [{ x1: 1000, y1: 0, x2: 1900, y2: 0 }], 60),
    ).toEqual([
      { x1: 0, y1: 0, x2: 940, y2: 0 },
      { x1: 1960, y1: 0, x2: 4000, y2: 0 },
    ]);
  });

  it("takes an opening given backwards and slightly off the wall", () => {
    expect(
      wallPieces([top], [{ x1: 1900, y1: 40, x2: 1000, y2: -40 }]),
    ).toEqual([
      { x1: 0, y1: 0, x2: 1000, y2: 0 },
      { x1: 1900, y1: 0, x2: 4000, y2: 0 },
    ]);
  });

  it("ignores an opening away from the wall or across it", () => {
    expect(
      wallPieces(
        [top],
        [
          { x1: 1000, y1: 200, x2: 1900, y2: 200 },
          { x1: 2000, y1: -50, x2: 2000, y2: 50 },
          { x1: 4200, y1: 0, x2: 4900, y2: 0 },
        ],
      ),
    ).toEqual([top]);
  });

  it("reaches further for the door of the room next door", () => {
    const door = { x1: 1000, y1: 150, x2: 1900, y2: 150 };
    expect(wallPieces([top], [{ ...door, near: NEIGHBOUR_CUT_MM }])).toEqual([
      { x1: 0, y1: 0, x2: 1000, y2: 0 },
      { x1: 1900, y1: 0, x2: 4000, y2: 0 },
    ]);
  });

  it("merges openings that overlap and drops what is left of nothing", () => {
    expect(
      wallPieces(
        [top],
        [
          { x1: 0, y1: 0, x2: 900, y2: 0 },
          { x1: 800, y1: 0, x2: 1500, y2: 0 },
          { x1: 3000, y1: 0, x2: 4000, y2: 0 },
        ],
      ),
    ).toEqual([{ x1: 1500, y1: 0, x2: 3000, y2: 0 }]);
  });

  it("cuts a wall on a slant", () => {
    const wall = { x1: 0, y1: 0, x2: 3000, y2: 4000 };
    expect(
      wallPieces([wall], [{ x1: 600, y1: 800, x2: 1200, y2: 1600 }]),
    ).toEqual([
      { x1: 0, y1: 0, x2: 600, y2: 800 },
      { x1: 1200, y1: 1600, x2: 3000, y2: 4000 },
    ]);
  });

  it("skips a wall without length", () => {
    expect(wallPieces([{ x1: 1, y1: 1, x2: 1, y2: 1 }], [])).toEqual([]);
  });
});

describe("doorSwing", () => {
  it("opens into the room from either direction of the opening", () => {
    const forwards = doorSwing({ x1: 1000, y1: 0, x2: 1900, y2: 0 }, square);
    expect(forwards?.leaf).toEqual({ x1: 1000, y1: 0, x2: 1000, y2: 900 });
    expect(forwards?.arc).toBe("M 1900 0 A 900 900 0 0 1 1000 900");

    const backwards = doorSwing({ x1: 1900, y1: 0, x2: 1000, y2: 0 }, square);
    expect(backwards?.leaf).toEqual({ x1: 1900, y1: 0, x2: 1900, y2: 900 });
    expect(backwards?.arc).toBe("M 1000 0 A 900 900 0 0 0 1900 900");
  });

  it("opens upwards from the lower wall", () => {
    const swing = doorSwing({ x1: 700, y1: 3000, x2: 1600, y2: 3000 }, square);
    expect(swing?.leaf).toEqual({ x1: 700, y1: 3000, x2: 700, y2: 2100 });
  });

  it("is nothing for an opening without width", () => {
    expect(doorSwing({ x1: 5, y1: 5, x2: 5, y2: 5 }, square)).toBeNull();
  });
});

describe("windows and doors seen from both sides", () => {
  it("draws two lines beside the middle of the wall", () => {
    expect(windowLines({ x1: 0, y1: 0, x2: 1000, y2: 0 }, 40)).toEqual([
      { x1: 0, y1: -40, x2: 1000, y2: -40 },
      { x1: 0, y1: 40, x2: 1000, y2: 40 },
    ]);
  });

  it("knows one door from two", () => {
    const door = { x1: 1000, y1: 0, x2: 1900, y2: 0 };
    expect(sameOpening(door, { x1: 1900, y1: 150, x2: 1000, y2: 150 })).toBe(
      true,
    );
    expect(sameOpening(door, { x1: 2500, y1: 0, x2: 3400, y2: 0 })).toBe(false);
  });

  it("moves a segment between the shape and the plan", () => {
    const placement = { x: 100, y: 200, rotation: 90 };
    const segment = { x1: 0, y1: 0, x2: 1000, y2: 0 };
    const onPlan = segmentToPlan(placement, segment);
    expect(onPlan).toEqual({ x1: 100, y1: 200, x2: 100, y2: 1200 });
    expect(segmentToShape(placement, onPlan)).toEqual(segment);
  });
});

describe("frames", () => {
  it("surrounds the points with the margin", () => {
    expect(frameOf(square, 250)).toEqual({
      x: -250,
      y: -250,
      width: 4500,
      height: 3500,
    });
    expect(frameOf([], 250).width).toBeGreaterThan(0);
  });

  it("surrounds shapes where they stand on the plan", () => {
    const shape = { x: 1000, y: 0, rotation: 90, geometry: { floor: square } };
    expect(frameAround([shape])).toEqual({
      x: -2250,
      y: -250,
      width: 3500,
      height: 4500,
    });
    expect(frameAround([shape], 0.25)).toEqual({
      x: -3000,
      y: -1000,
      width: 5000,
      height: 6000,
    });
  });

  it("grows to hold both", () => {
    expect(
      unionFrames(
        { x: 0, y: 0, width: 100, height: 100 },
        { x: -50, y: 20, width: 100, height: 200 },
      ),
    ).toEqual({ x: -50, y: 0, width: 150, height: 220 });
  });

  it("snaps a position and keeps it in the range of the API", () => {
    expect(snapped(1234)).toBe(1230);
    expect(snapped(-1236)).toBe(-1240);
    expect(snapped(999_999)).toBe(200_000);
    expect(snapped(-999_999)).toBe(-200_000);
  });
});

describe("turnedAbout", () => {
  const floor = [
    { x: 0, y: 0 },
    { x: 4000, y: 0 },
    { x: 4000, y: 2000 },
    { x: 0, y: 2000 },
  ];
  const centreOf = (placement: { x: number; y: number; rotation: number }) => {
    const box = boxOf(floor.map((p) => toPlan(placement, p)));
    return { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  };

  it("keeps the middle of the room where it is", () => {
    const start = { x: 1000, y: 500, rotation: 0 };
    const turned = turnedAbout(start, floor, 90);
    expect(turned.rotation).toBe(90);
    expect(centreOf(turned)).toEqual(centreOf(start));
  });

  it("is back after four quarters", () => {
    const start = { x: -370, y: 90, rotation: 270 };
    let placement = start;
    for (let i = 0; i < 4; i += 1) {
      placement = turnedAbout(placement, floor, 90);
    }
    expect(placement).toEqual(start);
  });
});

describe("sizeAsSeen", () => {
  it("swaps width and depth by a quarter turn", () => {
    expect(sizeAsSeen(square, 0)).toEqual({ width: 4000, depth: 3000 });
    expect(sizeAsSeen(square, 90)).toEqual({ width: 3000, depth: 4000 });
    expect(sizeAsSeen(square, 180)).toEqual({ width: 4000, depth: 3000 });
    expect(sizeAsSeen(square, 270)).toEqual({ width: 3000, depth: 4000 });
  });
});

describe("labels", () => {
  it("measures the space around a point", () => {
    expect(clearAround(square, { x: 1000, y: 1500 })).toEqual({
      width: 2000,
      height: 3000,
    });
  });

  it("measures an L-shaped room up to its inner corner", () => {
    const l = [
      { x: 0, y: 0 },
      { x: 4000, y: 0 },
      { x: 4000, y: 1000 },
      { x: 2000, y: 1000 },
      { x: 2000, y: 3000 },
      { x: 0, y: 3000 },
    ];
    expect(clearAround(l, { x: 1000, y: 2000 })).toEqual({
      width: 2000,
      height: 2000,
    });
  });

  it("shows name and area when there is room", () => {
    expect(fitLabel("Küche", "11.5 m²", { width: 100, height: 60 })).toEqual({
      size: 13,
      name: "Küche",
      area: "11.5 m²",
    });
  });

  it("shrinks, then drops the area, then shortens the name", () => {
    expect(
      fitLabel("Wohnzimmer", "43.2 m²", { width: 65, height: 40 }),
    ).toMatchObject({ size: 11, area: "43.2 m²" });
    expect(
      fitLabel("Wohnzimmer", "43.2 m²", { width: 80, height: 20 }),
    ).toEqual({ size: 13, name: "Wohnzimmer", area: null });
    expect(
      fitLabel("Arbeitszimmer", "9 m²", { width: 50, height: 20 }),
    ).toEqual({ size: 10, name: "Arbeits…", area: null });
  });

  it("is nothing in a room too small to hold text", () => {
    expect(fitLabel("Küche", "2 m²", { width: 18, height: 40 })).toBeNull();
    expect(fitLabel("Küche", "2 m²", { width: 90, height: 8 })).toBeNull();
  });
});

describe("spreadPoints", () => {
  const apart = (points: { x: number; y: number }[]) =>
    points.flatMap((a, i) =>
      points.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y)),
    );

  it("leaves markers that have space alone", () => {
    const points = [
      { x: 1000, y: 1000 },
      { x: 3000, y: 2000 },
    ];
    expect(spreadPoints(points, 400, square)).toEqual(points);
  });

  it("separates markers on the same spot and in a corner", () => {
    const spread = spreadPoints(
      [
        { x: 0, y: 0 },
        { x: 0, y: 0 },
        { x: 30, y: 10 },
      ],
      400,
      square,
    );
    expect(Math.min(...apart(spread))).toBeGreaterThan(390);
    for (const point of spread) {
      expect(contains(square, point)).toBe(true);
      expect(Math.min(point.x, point.y)).toBeGreaterThanOrEqual(199);
    }
  });

  it("moves a marker on a wall inside", () => {
    expect(spreadPoints([{ x: 2000, y: 0 }], 400, square)).toEqual([
      { x: 2000, y: 200 },
    ]);
  });
});
