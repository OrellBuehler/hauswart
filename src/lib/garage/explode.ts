/*
 * Where the nodes of a part go when the 3D view pulls the car apart. Plain numbers in, plain numbers out: no three.js,
 * no framework, so the viewer core (`viewer/`) can use it and a table can test it. Everything is deterministic.
 */

export type Vec3 = readonly [x: number, y: number, z: number];

/** The parts of a model, as in `VEHICLE_MODEL_PARTS`; spelled out so this file imports nothing. */
export type ExplodePart =
  "wheels" | "engine" | "energy" | "body" | "accessories";

/** The box around the whole model (at rest) and, when known, the roofline: the top of everything but the accessories. */
export interface ExplodeModel {
  centre: Vec3;
  size: Vec3;
  /** Height of the roofline. Without it a quarter of the height above the centre counts as the roofline. */
  roofY?: number;
}

export interface ExplodeNode {
  part: ExplodePart;
  /** Centre of the node's own bounding box, at rest, in the model's space. */
  centre: Vec3;
}

/** How far a node moves, as a fraction of the model's largest extent. */
export const EXPLODE_FRACTION = 0.22;

/**
 * A node nearer to the centre than this fraction of the model's largest extent has no clear "away": its direction
 * turns from the radial one to straight up the closer it gets, and a node at the centre goes straight up.
 */
export const NEAR_CENTRE_FRACTION = 0.08;

const UP: Vec3 = [0, 1, 0];
const ROOFLINE_FRACTION = 0.25;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);

function unit(v: Vec3): Vec3 {
  const len = length(v);
  return len === 0 ? UP : [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * The horizontal axis a car's sides face: the narrower one of x (0) and z (2); equal widths take x. A car is longer
 * than it is wide, whichever way the model was exported.
 */
export function lateralAxis(size: Vec3): 0 | 2 {
  return size[0] <= size[2] ? 0 : 2;
}

/** The largest extent of a box. */
export function largestExtent(size: Vec3): number {
  return Math.max(size[0], size[1], size[2]);
}

/**
 * The direction (a unit vector) a node moves in: away from the model's centre along the line through its own centre.
 * Wheels go sideways instead, along the lateral axis, to the side they are on. Accessories above the roofline go
 * straight up. A node at the centre goes up, and one close to it leans up (`NEAR_CENTRE_FRACTION`), so a body that
 * is centred does not jump to a random side.
 */
export function explodeDirection(model: ExplodeModel, node: ExplodeNode): Vec3 {
  const extent = largestExtent(model.size);
  const away = sub(node.centre, model.centre);

  if (node.part === "wheels") {
    const axis = lateralAxis(model.size);
    const side = away[axis];
    if (Math.abs(side) > extent * 1e-4) {
      return axis === 0 ? [Math.sign(side), 0, 0] : [0, 0, Math.sign(side)];
    }
  }

  if (node.part === "accessories") {
    const roofY =
      model.roofY ?? model.centre[1] + model.size[1] * ROOFLINE_FRACTION;
    if (node.centre[1] > roofY) return UP;
  }

  const distance = length(away);
  const radial = unit(away);
  const near = extent * NEAR_CENTRE_FRACTION;
  if (distance >= near) return radial;
  const along = distance / near;
  return unit([
    radial[0] * along,
    radial[1] * along + (1 - along),
    radial[2] * along,
  ]);
}

/** How far a node moves from where it is at rest, in the model's space. */
export function explodeOffset(model: ExplodeModel, node: ExplodeNode): Vec3 {
  const reach = largestExtent(model.size) * EXPLODE_FRACTION;
  const direction = explodeDirection(model, node);
  return [direction[0] * reach, direction[1] * reach, direction[2] * reach];
}
