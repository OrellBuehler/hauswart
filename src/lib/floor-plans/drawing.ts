import {
  boxOf,
  contains,
  onFloor,
  toPlan,
  toShape,
  type Placement,
  type Point,
} from "./geometry.ts";

export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** A gap to cut out of the walls; `near` is how far off a wall it may lie. */
export interface Cut extends Segment {
  near?: number;
}

export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** An opening of the room's own scan lies on its wall. */
export const OWN_CUT_MM = 100;
/** A door of the room next door lies on the other face of the wall. */
export const NEIGHBOUR_CUT_MM = 300;

const COORDINATE_LIMIT_MM = 200_000;

function lengthOf(s: Segment): number {
  return Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
}

/**
 * The walls with the openings cut out. A cut reaches `pad` further into the wall on each side, which the
 * round caps of the stroke fill again, so the gap keeps the width of the opening.
 */
export function wallPieces(
  walls: readonly Segment[],
  cuts: readonly Cut[],
  pad = 0,
): Segment[] {
  return walls.flatMap((wall) => {
    const length = lengthOf(wall);
    if (length === 0) return [];
    const ux = (wall.x2 - wall.x1) / length;
    const uy = (wall.y2 - wall.y1) / length;
    const along = (x: number, y: number) =>
      (x - wall.x1) * ux + (y - wall.y1) * uy;
    const off = (x: number, y: number) =>
      Math.abs((x - wall.x1) * uy - (y - wall.y1) * ux);

    const gaps: [number, number][] = [];
    for (const cut of cuts) {
      const near = cut.near ?? OWN_CUT_MM;
      if (off(cut.x1, cut.y1) > near || off(cut.x2, cut.y2) > near) continue;
      const a = along(cut.x1, cut.y1);
      const b = along(cut.x2, cut.y2);
      // an opening across the wall is not in it
      if (Math.abs(a - b) < lengthOf(cut) * 0.9) continue;
      const from = Math.min(a, b);
      const to = Math.max(a, b);
      if (to <= 0 || from >= length) continue;
      gaps.push([from - pad, to + pad]);
    }
    gaps.sort((a, b) => a[0] - b[0]);

    const pieces: Segment[] = [];
    const keep = (from: number, to: number) => {
      if (to - from < 1) return;
      pieces.push({
        x1: Math.round(wall.x1 + ux * from),
        y1: Math.round(wall.y1 + uy * from),
        x2: Math.round(wall.x1 + ux * to),
        y2: Math.round(wall.y1 + uy * to),
      });
    };
    let at = 0;
    for (const [from, to] of gaps) {
      keep(at, Math.min(from, length));
      at = Math.max(at, to);
    }
    keep(at, length);
    return pieces;
  });
}

/** The unit vector at right angles to a segment. */
function normalOf(s: Segment, length: number): Point {
  return { x: -(s.y2 - s.y1) / length, y: (s.x2 - s.x1) / length };
}

export interface DoorSwing {
  /** The leaf of the open door, from its hinge to its free end. */
  leaf: Segment;
  /** SVG path of the quarter circle the free end travels. */
  arc: string;
}

/** A door hinged at its first point that opens into the room. */
export function doorSwing(
  door: Segment,
  floor: readonly Point[],
): DoorSwing | null {
  const width = lengthOf(door);
  if (width < 1) return null;
  const normal = normalOf(door, width);
  const middle = { x: (door.x1 + door.x2) / 2, y: (door.y1 + door.y2) / 2 };
  const into = contains(floor, {
    x: middle.x + normal.x * 150,
    y: middle.y + normal.y * 150,
  })
    ? 1
    : -1;
  const end = {
    x: Math.round(door.x1 + normal.x * width * into),
    y: Math.round(door.y1 + normal.y * width * into),
  };
  const clockwise =
    (door.x2 - door.x1) * (end.y - door.y1) -
      (door.y2 - door.y1) * (end.x - door.x1) >
    0;
  const radius = Math.round(width);
  return {
    leaf: { x1: door.x1, y1: door.y1, x2: end.x, y2: end.y },
    arc: `M ${door.x2} ${door.y2} A ${radius} ${radius} 0 0 ${clockwise ? 1 : 0} ${end.x} ${end.y}`,
  };
}

/** The two thin lines of a window, `offset` to either side of the wall's middle. */
export function windowLines(window: Segment, offset: number): Segment[] {
  const length = lengthOf(window);
  if (length < 1) return [];
  const normal = normalOf(window, length);
  return [-offset, offset].map((by) => ({
    x1: window.x1 + normal.x * by,
    y1: window.y1 + normal.y * by,
    x2: window.x2 + normal.x * by,
    y2: window.y2 + normal.y * by,
  }));
}

/** True for two openings that are one door, seen from the rooms on either side of it. */
export function sameOpening(a: Segment, b: Segment): boolean {
  return (
    Math.hypot(
      (a.x1 + a.x2 - b.x1 - b.x2) / 2,
      (a.y1 + a.y2 - b.y1 - b.y2) / 2,
    ) <= NEIGHBOUR_CUT_MM
  );
}

/** A segment of a shape's system on the plan. */
export function segmentToPlan(shape: Placement, s: Segment): Segment {
  const a = toPlan(shape, { x: s.x1, y: s.y1 });
  const b = toPlan(shape, { x: s.x2, y: s.y2 });
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

export function segmentToShape(shape: Placement, s: Segment): Segment {
  const a = toShape(shape, { x: s.x1, y: s.y1 });
  const b = toShape(shape, { x: s.x2, y: s.y2 });
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

/** The part of the plan to draw: the box of `points` with `margin` around it. */
export function frameOf(points: readonly Point[], margin: number): Frame {
  if (points.length === 0) return { x: 0, y: 0, width: 1, height: 1 };
  const box = boxOf(points);
  return {
    x: box.minX - margin,
    y: box.minY - margin,
    width: box.maxX - box.minX + 2 * margin,
    height: box.maxY - box.minY + 2 * margin,
  };
}

/** The frame of whole shapes, with a margin of at least `share` of their longer side for walls and markers. */
export function frameAround(
  shapes: readonly (Placement & { geometry: { floor: readonly Point[] } })[],
  share = 0.04,
): Frame {
  const points = shapes.flatMap((shape) =>
    shape.geometry.floor.map((p) => toPlan(shape, p)),
  );
  if (points.length === 0) return frameOf(points, 0);
  const box = boxOf(points);
  return frameOf(
    points,
    Math.max(250, share * Math.max(box.maxX - box.minX, box.maxY - box.minY)),
  );
}

export function unionFrames(a: Frame, b: Frame): Frame {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** A position the API accepts, in whole `step` millimetres. */
export function snapped(value: number, step = 10): number {
  const rounded = Math.round(value / step) * step;
  return Math.min(COORDINATE_LIMIT_MM, Math.max(-COORDINATE_LIMIT_MM, rounded));
}

/** The placement turned by `degrees` about the middle of the floor as it is seen on the plan. */
export function turnedAbout(
  shape: Placement,
  floor: readonly Point[],
  degrees: number,
): Placement {
  const box = boxOf(floor.map((p) => toPlan(shape, p)));
  const centre = {
    x: (box.minX + box.maxX) / 2,
    y: (box.minY + box.maxY) / 2,
  };
  const rotation = (((shape.rotation + degrees) % 360) + 360) % 360;
  const offset = toPlan({ x: 0, y: 0, rotation }, toShape(shape, centre));
  return {
    x: snapped(centre.x - offset.x, 1),
    y: snapped(centre.y - offset.y, 1),
    rotation,
  };
}

/** Width and depth of the floor as they lie on the plan (the scan's own axes, swapped by a quarter turn). */
export function sizeAsSeen(
  floor: readonly Point[],
  rotation: number,
): { width: number; depth: number } {
  const box = boxOf(floor);
  const width = box.maxX - box.minX;
  const depth = box.maxY - box.minY;
  return Math.abs((rotation % 180) - 90) < 45
    ? { width: depth, depth: width }
    : { width, depth };
}

/** How wide and high a box centred on `at` can be before a wall is in the way. */
export function clearAround(
  floor: readonly Point[],
  at: Point,
): { width: number; height: number } {
  let left = Infinity;
  let right = Infinity;
  let up = Infinity;
  let down = Infinity;
  for (let i = 0; i < floor.length; i += 1) {
    const a = floor[i];
    const b = floor[(i + 1) % floor.length];
    if (a.y > at.y !== b.y > at.y) {
      const x = a.x + ((b.x - a.x) * (at.y - a.y)) / (b.y - a.y);
      if (x >= at.x) right = Math.min(right, x - at.x);
      else left = Math.min(left, at.x - x);
    }
    if (a.x > at.x !== b.x > at.x) {
      const y = a.y + ((b.y - a.y) * (at.x - a.x)) / (b.x - a.x);
      if (y >= at.y) down = Math.min(down, y - at.y);
      else up = Math.min(up, at.y - y);
    }
  }
  const twice = (a: number, b: number) =>
    Number.isFinite(Math.min(a, b)) ? 2 * Math.min(a, b) : 0;
  return { width: twice(left, right), height: twice(up, down) };
}

const LABEL_SIZES = [13, 12, 11, 10];
/** The average width of a letter and the height of a line, in font sizes. */
const LETTER = 0.58;
const LINE = 1.25;

export interface Label {
  /** Font size of the name in pixels; the area is two smaller. */
  size: number;
  name: string;
  area: string | null;
}

/** What of a room's name and area fits into a box of `room` pixels, and how large. */
export function fitLabel(
  name: string,
  area: string,
  room: { width: number; height: number },
): Label | null {
  const wide = (text: string, size: number) => text.length * size * LETTER;
  for (const size of LABEL_SIZES) {
    if (
      wide(name, size) <= room.width &&
      wide(area, size - 2) <= room.width &&
      2 * size * LINE <= room.height
    ) {
      return { size, name, area };
    }
  }
  for (const size of LABEL_SIZES) {
    if (wide(name, size) <= room.width && size * LINE <= room.height) {
      return { size, name, area: null };
    }
  }
  const size = LABEL_SIZES[LABEL_SIZES.length - 1];
  const letters = Math.floor(room.width / (size * LETTER));
  if (letters < 4 || size * LINE > room.height) return null;
  return {
    size,
    name: `${name.slice(0, letters - 1).trimEnd()}…`,
    area: null,
  };
}

/** Moves a point away from the walls until it is `inset` inside, where the floor is wide enough for that. */
function inside(floor: readonly Point[], point: Point, inset: number): Point {
  let at = onFloor(floor, point);
  for (let i = 0; i < floor.length; i += 1) {
    const a = floor[i];
    const b = floor[(i + 1) % floor.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length === 0) continue;
    const t = Math.min(
      1,
      Math.max(
        0,
        ((at.x - a.x) * (b.x - a.x) + (at.y - a.y) * (b.y - a.y)) /
          (length * length),
      ),
    );
    const near = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
    const distance = Math.hypot(at.x - near.x, at.y - near.y);
    if (distance >= inset) continue;
    const normal = normalOf({ x1: a.x, y1: a.y, x2: b.x, y2: b.y }, length);
    for (const sign of [1, -1]) {
      const moved = {
        x: near.x + normal.x * inset * sign,
        y: near.y + normal.y * inset * sign,
      };
      if (contains(floor, moved)) {
        at = moved;
        break;
      }
    }
  }
  return { x: Math.round(at.x), y: Math.round(at.y) };
}

/** Markers `gap` apart where the floor has the space, each at least half a gap away from the walls. */
export function spreadPoints(
  points: readonly Point[],
  gap: number,
  floor: readonly Point[],
): Point[] {
  const out = points.map((p) => inside(floor, p, gap / 2));
  for (let round = 0; round < 50; round += 1) {
    let moved = false;
    for (let i = 0; i < out.length; i += 1) {
      for (let j = i + 1; j < out.length; j += 1) {
        const dx = out[j].x - out[i].x;
        const dy = out[j].y - out[i].y;
        const distance = Math.hypot(dx, dy);
        if (distance >= gap - 2) continue;
        // points on the same spot have no direction: each pair gets one of its own
        const angle = distance === 0 ? j * 2.4 : Math.atan2(dy, dx);
        const push = (gap - distance) / 2;
        const x = Math.cos(angle) * push;
        const y = Math.sin(angle) * push;
        out[i] = inside(floor, { x: out[i].x - x, y: out[i].y - y }, gap / 2);
        out[j] = inside(floor, { x: out[j].x + x, y: out[j].y + y }, gap / 2);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return out;
}
