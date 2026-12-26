import { resolve } from "$app/paths";

/**
 * The floor plan page: a whole plan (`plan`), one shape of it (`room`) or the shape a device stands in
 * (`asset`, which also highlights it).
 */
export function floorPlanHref(
  query: { plan?: string; room?: string; asset?: string } = {},
) {
  const search = new URLSearchParams(query).toString();
  return resolve(`rooms/plan${search ? `?${search}` : ""}`);
}
