import { createApiClient } from "#lib/api/client.ts";
import { fetchAll } from "#lib/api/fetch-all.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import { fetchFloorPlans } from "#lib/floor-plans/load.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, url, untrack }) => {
  const api = createApiClient(fetch);
  const [plans, rooms, assets] = await orFail(
    Promise.all([
      fetchFloorPlans(api),
      fetchAll((cursor) =>
        api.call(endpoints.roomsList, { query: { cursor, limit: 200 } }),
      ),
      fetchAll((cursor) =>
        api.call(endpoints.assetsList, { query: { cursor, limit: 200 } }),
      ),
    ]),
    // Read inside `untrack`: the address only chooses what is shown, so a new query fetches nothing.
    untrack(() => `${url.pathname}${url.search}`),
  );
  return { plans, rooms, assets };
};
