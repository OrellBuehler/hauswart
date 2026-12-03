import { error } from "@sveltejs/kit";
import { createApiClient } from "#lib/api/client.ts";
import { fetchAll } from "#lib/api/fetch-all.ts";
import { loadHousehold } from "#lib/api/household.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import { sortTasks } from "#lib/assets/tasks.ts";
import {
  loadAccessories,
  loadAssetExtras,
  loadLatestBills,
  loadVehicleExtras,
} from "#lib/garage/load.ts";
import { m } from "#lib/paraglide/messages.js";
import type { PageLoad } from "./$types";

/**
 * Reads the whole car at once: every part is a panel of the same page, and which one shows is the `part` of the
 * address, which this load does not read. The pathname is read inside `untrack` (it only names where a sign-in returns
 * to): read plainly it would mark the whole address as used and every change of part would fetch the car again.
 */
export const load: PageLoad = async ({ fetch, params, url, untrack }) => {
  const returnTo = untrack(() => url.pathname);
  const api = createApiClient(fetch);
  const householdRead = loadHousehold(api);
  const [
    asset,
    tasks,
    { today, household },
    extras,
    pages,
    bills,
    accessories,
    vehicle,
  ] = await orFail(
    Promise.all([
      api.call(endpoints.assetsGet, { params: { id: params.id } }),
      fetchAll((cursor) =>
        api.call(endpoints.tasksList, {
          query: { cursor, limit: 200, assetId: params.id },
        }),
      ),
      householdRead,
      loadAssetExtras(api, params.id),
      fetchAll((cursor) =>
        api.call(endpoints.pagesList, {
          query: { cursor, limit: 200, assetId: params.id },
        }),
      ),
      loadLatestBills(api, params.id),
      loadAccessories(api, params.id),
      householdRead.then(({ today }) =>
        loadVehicleExtras(api, params.id, today, returnTo),
      ),
    ]),
    returnTo,
  );
  // Only a vehicle has a page here (the reads of what only a vehicle has are a 404 for any other asset too).
  if (asset.kind !== "vehicle") error(404, m.error_not_found());
  return {
    asset,
    vehicle,
    tasks: sortTasks(tasks),
    today,
    timeZone: household.timezone,
    currency: household.currency,
    pages,
    bills,
    accessories,
    ...extras,
  };
};
