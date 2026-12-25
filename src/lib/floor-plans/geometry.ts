/** Plan geometry in millimetres: x to the right, y down, angles in degrees clockwise as seen (as in SVG). */
export interface Point {
  x: number;
  y: number;
}

export interface Placement {
  x: number;
  y: number;
  rotation: number;
}

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function turn(p: Point, degrees: number): Point {
  const quarter = ((degrees % 360) + 360) % 360;
  if (quarter === 0) return { x: p.x, y: p.y };
  if (quarter === 90) return { x: 0 - p.y, y: p.x };
  if (quarter === 180) return { x: 0 - p.x, y: 0 - p.y };
  if (quarter === 270) return { x: p.y, y: 0 - p.x };
  const a = (quarter * Math.PI) / 180;
  return {
    x: p.x * Math.cos(a) - p.y * Math.sin(a),
    y: p.x * Math.sin(a) + p.y * Math.cos(a),
  };
}

/** From the system of a shape to the plan. */
export function toPlan(shape: Placement, p: Point): Point {
  const turned = turn(p, shape.rotation);
  return { x: turned.x + shape.x, y: turned.y + shape.y };
}

/** From the plan to the system of a shape. */
export function toShape(shape: Placement, p: Point): Point {
  return turn({ x: p.x - shape.x, y: p.y - shape.y }, -shape.rotation);
}

export function polygonArea(corners: readonly Point[]): number {
  let twice = 0;
  for (let i = 0; i < corners.length; i += 1) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    twice += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twice) / 2;
}

/** Square metres with one decimal. */
export function areaSqm(corners: readonly Point[]): number {
  return Math.round(polygonArea(corners) / 100_000) / 10;
}

export function boxOf(points: readonly Point[]): Box {
  const box = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
  };
  for (const p of points) {
    box.minX = Math.min(box.minX, p.x);
    box.minY = Math.min(box.minY, p.y);
    box.maxX = Math.max(box.maxX, p.x);
    box.maxY = Math.max(box.maxY, p.y);
  }
  return box;
}

export function contains(corners: readonly Point[], p: Point): boolean {
  let inside = false;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i, i += 1) {
    const a = corners[i];
    const b = corners[j];
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function nearestOnSegment(a: Point, b: Point, p: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  if (length === 0) return a;
  const t = Math.min(
    1,
    Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length),
  );
  return { x: a.x + t * dx, y: a.y + t * dy };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function edgeDistance(corners: readonly Point[], p: Point): number {
  let best = Infinity;
  for (let i = 0; i < corners.length; i += 1) {
    const q = nearestOnSegment(
      corners[i],
      corners[(i + 1) % corners.length],
      p,
    );
    best = Math.min(best, distance(p, q));
  }
  return best;
}

/** `p` when it lies on the floor, else the nearest point of its edge; whole millimetres. */
export function onFloor(corners: readonly Point[], p: Point): Point {
  if (contains(corners, p)) return { x: Math.round(p.x), y: Math.round(p.y) };
  let best = corners[0];
  for (let i = 0; i < corners.length; i += 1) {
    const q = nearestOnSegment(
      corners[i],
      corners[(i + 1) % corners.length],
      p,
    );
    if (distance(p, q) < distance(p, best)) best = q;
  }
  return { x: Math.round(best.x), y: Math.round(best.y) };
}

/** Where a name fits best: the middle, or in an L-shaped room the point farthest from every wall. */
export function labelPoint(corners: readonly Point[]): Point {
  const box = boxOf(corners);
  const middle = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  const reach = Math.min(box.maxX - box.minX, box.maxY - box.minY) / 2;
  if (
    contains(corners, middle) &&
    edgeDistance(corners, middle) > reach * 0.6
  ) {
    return middle;
  }
  let best = corners[0];
  let room = -1;
  const steps = 16;
  for (let i = 1; i < steps; i += 1) {
    for (let j = 1; j < steps; j += 1) {
      const p = {
        x: box.minX + ((box.maxX - box.minX) * i) / steps,
        y: box.minY + ((box.maxY - box.minY) * j) / steps,
      };
      if (!contains(corners, p)) continue;
      const d = edgeDistance(corners, p);
      if (d > room) {
        room = d;
        best = p;
      }
    }
  }
  return best;
}
