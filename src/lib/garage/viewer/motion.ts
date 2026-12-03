/*
 * Timing of the viewer's transitions, as plain numbers: how long a change takes and how it eases. No three.js, so a
 * table can test it.
 */

/** How long the parts take to move out and back, and the rest of the car to dim. */
export const TRANSITION_MS = 350;

/** Fast at the start, slow at the end: `t` and the result are in 0..1. */
export function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - (1 - clamped) ** 3;
}

/** How far a transition that started `elapsedMs` ago is, in 0..1 (a transition without duration is done). */
export function transitionProgress(
  elapsedMs: number,
  durationMs: number,
): number {
  if (durationMs <= 0) return 1;
  return Math.min(1, Math.max(0, elapsedMs / durationMs));
}

/** The value `progress` of the way from `from` to `to`, eased out. */
export function eased(from: number, to: number, progress: number): number {
  return from + (to - from) * easeOutCubic(progress);
}
