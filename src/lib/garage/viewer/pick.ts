/*
 * What a click or tap on the model means, as plain data: whether the pointer stayed a tap, and which node of the
 * model the hit belongs to. No three.js.
 */

/** A pointer that moved less than this many pixels between press and release was a tap, not a drag. */
export const TAP_SLOP_PX = { mouse: 5, touch: 10, pen: 8 } as const;
/** And one that took longer than this was a press, not a tap. */
export const TAP_MAX_MS = 600;

export interface PointerSample {
  x: number;
  y: number;
  /** `performance.now()` of the event. */
  time: number;
  pointerType: string;
}

/** Whether press and release together are a tap. */
export function isTap(down: PointerSample, up: PointerSample): boolean {
  const slop =
    TAP_SLOP_PX[down.pointerType as keyof typeof TAP_SLOP_PX] ??
    TAP_SLOP_PX.touch;
  return (
    Math.hypot(up.x - down.x, up.y - down.y) <= slop &&
    up.time - down.time <= TAP_MAX_MS
  );
}

/**
 * The node a hit belongs to. `chain` holds the file name of the hit mesh and of each of its ancestors, nearest first
 * (null for a node without a name). The nearest one that has a part wins, so the group "Wheel_FL" is picked
 * rather than the unnamed pieces inside it; when none has a part, the nearest named one is returned (the dialog that
 * assigns parts needs to know a node that has none yet); null when there is no name at all.
 */
export function resolvePick(
  chain: readonly (string | null)[],
  assigned: ReadonlySet<string>,
): string | null {
  let named: string | null = null;
  for (const name of chain) {
    if (name === null) continue;
    if (assigned.has(name)) return name;
    named ??= name;
  }
  return named;
}
