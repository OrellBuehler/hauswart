import { createApiClient } from "#lib/api/client.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, url }) => {
  const client = createApiClient(fetch);
  const [dashboard, household, cars] = await Promise.all([
    orFail(client.call(endpoints.dashboard), url.pathname),
    orFail(client.call(endpoints.householdGet), url.pathname),
    orFail(
      client.call(endpoints.assetsList, {
        query: { kind: "vehicle", limit: 200 },
      }),
      url.pathname,
    ),
  ]);
  return {
    dashboard,
    timeZone: household.timezone,
    cars: cars.items.map(({ id, name }) => ({ id, name })),
  };
};
