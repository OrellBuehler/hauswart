import type { ApiClient } from "#lib/api/client.ts";
import { isApiError } from "#lib/api/errors.ts";
import { fetchAll } from "#lib/api/fetch-all.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { FloorPlan } from "#lib/api/schemas/floor-plans.ts";

/** Every plan of the home (there are one to three). */
export function fetchFloorPlans(api: ApiClient): Promise<FloorPlan[]> {
  return fetchAll((cursor) =>
    api.call(endpoints.floorPlansList, { query: { cursor, limit: 200 } }),
  );
}

/**
 * The plans for a page that only shows them on the side. A failed read does not fail that page: `failed`
 * is true, so it can say so and offer to try again. A lost session still fails.
 */
export async function loadFloorPlans(
  api: ApiClient,
): Promise<{ plans: FloorPlan[]; failed: boolean }> {
  try {
    return { plans: await fetchFloorPlans(api), failed: false };
  } catch (err) {
    if (isApiError(err) && err.code === "unauthenticated") throw err;
    console.error("floor plans: the read failed", err);
    return { plans: [], failed: true };
  }
}
