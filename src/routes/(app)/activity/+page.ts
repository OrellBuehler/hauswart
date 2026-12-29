import { activityQuery, parseActivityFilters } from "#lib/activity/filters.ts";
import { createApiClient } from "#lib/api/client.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { ListActivityQuery } from "#lib/api/schemas/activity.ts";
import { loadDirectory, loadHousehold } from "#lib/tasks/load.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, url }) => {
  const client = createApiClient(fetch);
  const filters = parseActivityFilters(url.searchParams);
  const redirectTo = url.pathname + url.search;
  const query = { limit: 30, ...activityQuery(filters) } as ListActivityQuery;
  const [page, users, { timeZone, today }] = await Promise.all([
    orFail(client.call(endpoints.activityList, { query }), redirectTo),
    loadDirectory(client, redirectTo),
    loadHousehold(client, redirectTo),
  ]);
  return {
    filters,
    query,
    items: page.items,
    nextCursor: page.nextCursor,
    users,
    timeZone,
    today,
  };
};
