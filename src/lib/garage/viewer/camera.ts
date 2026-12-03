/*
 * Where the camera stands: the three-quarter view of a model and the distance at which it fits the frame. Plain
 * numbers, no three.js. A model's front faces +z (the glTF convention); a model that lies along x is looked at from
 * its +x side instead.
 */

import type { Vec3 } from "../explode";
import { ViewerError } from "./types";

/** The distance of a model with no size at all (a point): any distance shows it, this one is finite and positive. */
export const MIN_FIT_DISTANCE = 1;

/**
 * The size of a model's box as a usable number triple: finite and not negative. A box with a NaN or an infinity in
 * it (a position the file left out of range, a transform that overflows) or one turned inside out (min above max,
 * the box of nothing) has no distance to stand at, and would make every number after it NaN.
 */
export function assertUsableSize(size: Vec3): void {
  if (size.length !== 3 || size.some((v) => !Number.isFinite(v) || v < 0)) {
    throw new ViewerError(
      "degenerate",
      "The size of the model is not a usable box",
    );
  }
}

/** Degrees from the long axis of the car towards its side, and above the ground. */
export const VIEW_AZIMUTH_DEG = 38;
export const VIEW_ELEVATION_DEG = 18;

const rad = (deg: number) => (deg * Math.PI) / 180;

/** The unit vector from the model's centre to the camera for the three-quarter view. */
export function threeQuarterDirection(size: Vec3): Vec3 {
  const along =
    Math.cos(rad(VIEW_AZIMUTH_DEG)) * Math.cos(rad(VIEW_ELEVATION_DEG));
  const across =
    Math.sin(rad(VIEW_AZIMUTH_DEG)) * Math.cos(rad(VIEW_ELEVATION_DEG));
  const up = Math.sin(rad(VIEW_ELEVATION_DEG));
  // the longer horizontal axis is the car's length; ties take z
  return size[0] > size[2] ? [along, up, across] : [across, up, along];
}

/**
 * How far the camera has to stand from the centre of a box (`size`, grown by `grow` on every axis) so that all of it
 * is in view: the camera looks at the centre from `direction` (a unit vector from the centre to the camera) with
 * the y axis up. `fovDeg` is the vertical field of view, `aspect` width over height.
 */
export function fitDistance(options: {
  size: Vec3;
  direction: Vec3;
  fovDeg: number;
  aspect: number;
  grow?: number;
}): number {
  const { direction, fovDeg, aspect } = options;
  assertUsableSize(options.size);
  if (
    direction.some((v) => !Number.isFinite(v)) ||
    !Number.isFinite(fovDeg) ||
    fovDeg <= 0 ||
    fovDeg >= 180 ||
    !Number.isFinite(aspect) ||
    !Number.isFinite(options.grow ?? 0)
  ) {
    throw new ViewerError("degenerate", "The view is not usable");
  }
  const half = options.size.map((extent) => (extent + (options.grow ?? 0)) / 2);
  const tanV = Math.tan(rad(fovDeg) / 2);
  const tanH = tanV * Math.max(aspect, 0.01);

  // the camera's axes: z towards the camera, x to its right, y up
  const [dx, dy, dz] = direction;
  const rightLength = Math.hypot(dz, dx);
  const right: Vec3 =
    rightLength < 1e-9 ? [1, 0, 0] : [dz / rightLength, 0, -dx / rightLength];
  const up: Vec3 = [
    dy * right[2] - dz * right[1],
    dz * right[0] - dx * right[2],
    dx * right[1] - dy * right[0],
  ];

  let distance = 0;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const corner: Vec3 = [sx * half[0]!, sy * half[1]!, sz * half[2]!];
        const dot = (axis: Vec3) =>
          corner[0] * axis[0] + corner[1] * axis[1] + corner[2] * axis[2];
        const towards = dot(direction);
        distance = Math.max(
          distance,
          towards + Math.abs(dot(right)) / tanH,
          towards + Math.abs(dot(up)) / tanV,
        );
      }
    }
  }
  if (!Number.isFinite(distance)) {
    throw new ViewerError("degenerate", "The model is too large to fit");
  }
  // a model with no size at all still gets a distance
  return distance > 0 ? distance : MIN_FIT_DISTANCE;
}

/** How near and how far the person may zoom, from the distance that fits the model. */
export function zoomLimits(fit: number): { min: number; max: number } {
  return { min: fit * 0.3, max: fit * 1.8 };
}
