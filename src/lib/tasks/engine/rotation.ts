import type { Completion } from "./types";

export type RotationConfig = {
  mode: "none" | "fixed" | "rotate";
  /** Who is responsible in `fixed` mode, jointly. `assigneeUserId` is read only when this is absent or empty. */
  assigneeUserIds?: readonly string[];
  assigneeUserId?: string | null;
  rotationOrder: string[];
  strategy: "alternate" | "fair";
};

type RotationCompletion = Pick<Completion, "userId" | "kind" | "completedAt">;

function lastCompleterIndex(
  order: string[],
  completions: RotationCompletion[],
): number {
  let best: RotationCompletion | undefined;
  for (const c of completions) {
    if (c.kind !== "done" || !c.userId || !order.includes(c.userId)) continue;
    if (!best || c.completedAt > best.completedAt) best = c;
  }
  return best ? order.indexOf(best.userId as string) : -1;
}

/**
 * Everyone who is responsible for the task right now: the fixed assignees together (in the order given, each
 * once), or the one person whose turn it is in a rotation, or nobody.
 */
export function currentAssignees(
  config: RotationConfig,
  completions: RotationCompletion[],
  effortByUser90d: Record<string, number> = {},
): string[] {
  if (config.mode === "none") return [];
  if (config.mode === "fixed") {
    const listed = config.assigneeUserIds ?? [];
    const ids =
      listed.length > 0
        ? listed
        : config.assigneeUserId
          ? [config.assigneeUserId]
          : [];
    return [...new Set(ids)];
  }
  const next = nextRotationAssignee(config, completions, effortByUser90d);
  return next === null ? [] : [next];
}

/** The first of `currentAssignees`: the person a single-assignee reader (an older client) sees. */
export function nextAssignee(
  config: RotationConfig,
  completions: RotationCompletion[],
  effortByUser90d: Record<string, number> = {},
): string | null {
  return currentAssignees(config, completions, effortByUser90d)[0] ?? null;
}

function nextRotationAssignee(
  config: RotationConfig,
  completions: RotationCompletion[],
  effortByUser90d: Record<string, number>,
): string | null {
  const order = [...new Set(config.rotationOrder)];
  if (order.length === 0) return null;

  let candidates = order;
  if (config.strategy === "fair") {
    const effort = (id: string) => effortByUser90d[id] ?? 0;
    const lowest = Math.min(...order.map(effort));
    candidates = order.filter((id) => effort(id) === lowest);
  }

  const last = lastCompleterIndex(order, completions);
  for (let step = 1; step <= order.length; step += 1) {
    const candidate = order[(last + step + order.length) % order.length];
    if (candidates.includes(candidate)) return candidate;
  }
  return order[0];
}
