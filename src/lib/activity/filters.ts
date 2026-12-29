import {
  ACTIVITY_ACTIONS,
  ACTIVITY_AREAS,
  ACTIVITY_ENTITY_TYPES,
  ACTIVITY_SOURCES,
  type ActivityAction,
  type ActivityArea,
  type ActivityEntityType,
  type ActivitySource,
} from "#lib/api/enums.ts";
import { isSupportedDate } from "#lib/dates.ts";

export type ActivityFilters = {
  q: string;
  /** With `entityType`: the history of one record. */
  entityId: string;
  entityType: ActivityEntityType | "";
  actorId: string;
  area: ActivityArea | "";
  action: ActivityAction | "";
  source: ActivitySource | "";
  from: string;
  to: string;
};

function pick<T extends string>(
  value: string | null,
  allowed: readonly T[],
): T | "" {
  return allowed.find((candidate) => candidate === value) ?? "";
}

export function parseActivityFilters(params: URLSearchParams): ActivityFilters {
  const date = (name: string) => {
    const value = params.get(name) ?? "";
    return isSupportedDate(value) ? value : "";
  };
  return {
    q: (params.get("q") ?? "").trim().slice(0, 100),
    entityId: (params.get("entityId") ?? "").slice(0, 64),
    entityType: pick(params.get("entityType"), ACTIVITY_ENTITY_TYPES),
    actorId: (params.get("actorId") ?? "").slice(0, 64),
    area: pick(params.get("area"), ACTIVITY_AREAS),
    action: pick(params.get("action"), ACTIVITY_ACTIONS),
    source: pick(params.get("source"), ACTIVITY_SOURCES),
    from: date("from"),
    to: date("to"),
  };
}

/** The filters that are set, named as the API and the address of the page name them. */
export function activityQuery(
  filters: ActivityFilters,
): Partial<Record<keyof ActivityFilters, string>> {
  return Object.fromEntries(
    Object.entries(filters).filter(([, value]) => value !== ""),
  );
}

export function activityPath(filters: Partial<ActivityFilters>): string {
  const params = new URLSearchParams(
    Object.entries(filters).filter(([, value]) => value !== ""),
  ).toString();
  return params ? `activity?${params}` : "activity";
}

/** How many filters of the panel are set; the search text and the record have their own place on the page. */
export function activeFilterCount(filters: ActivityFilters): number {
  const { actorId, area, action, source, from, to } = filters;
  return [actorId, area, action, source, from, to].filter(Boolean).length;
}
