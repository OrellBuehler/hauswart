import { redirect } from "@sveltejs/kit";
import { createApiClient } from "#lib/api/client.ts";
import { fetchAll } from "#lib/api/fetch-all.ts";
import { loadHousehold } from "#lib/api/household.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import { sortTasks } from "#lib/assets/tasks.ts";
import { loadFloorPlans } from "#lib/floor-plans/load.ts";
import { garageHref } from "#lib/garage/links.ts";
import { loadAssetExtras } from "#lib/garage/load.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, params, url, untrack }) => {
  // Read inside `untrack`: the kind of an asset does not change with the query, so a new query fetches nothing.
  const returnTo = untrack(() => url.pathname);
  const search = untrack(() => url.search);
  const api = createApiClient(fetch);
  const asset = await orFail(
    api.call(endpoints.assetsGet, { params: { id: params.id } }),
    returnTo,
  );
  // A vehicle lives in the Garage. Search hits, QR codes, notifications and the apps still carry this address:
  // the forward keeps the query (`?termine=1` of a new vehicle, `?part=`).
  if (asset.kind === "vehicle") {
    redirect(307, `${garageHref(asset.id)}${search}`);
  }
  const [tasks, { today, household }, extras, pages, floorPlans] = await orFail(
    Promise.all([
      fetchAll((cursor) =>
        api.call(endpoints.tasksList, {
          query: { cursor, limit: 200, assetId: params.id },
        }),
      ),
      loadHousehold(api),
      loadAssetExtras(api, params.id),
      fetchAll((cursor) =>
        api.call(endpoints.pagesList, {
          query: { cursor, limit: 200, assetId: params.id },
        }),
      ),
      loadFloorPlans(api),
    ]),
    returnTo,
  );
  return {
    asset,
    tasks: sortTasks(tasks),
    today,
    timeZone: household.timezone,
    currency: household.currency,
    pages,
    floorPlans,
    ...extras,
  };
};
