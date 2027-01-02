import { createApiClient } from "#lib/api/client.ts";
import { loadCostBooks, loadHouseholdToday } from "#lib/costs/load.ts";
import { loadPlaces } from "#lib/tasks/load.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, url }) => {
  const client = createApiClient(fetch);
  const redirectTo = url.pathname + url.search;
  const [{ today }, books, places] = await Promise.all([
    loadHouseholdToday(client, redirectTo),
    loadCostBooks(client, redirectTo),
    loadPlaces(client, redirectTo),
  ]);
  return {
    books,
    assets: places.assets.filter((asset) => !asset.archivedAt),
    today,
  };
};
