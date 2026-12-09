import { createApiClient } from "#lib/api/client.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import { loadHouseholdToday } from "#lib/costs/load.ts";
import { loadDirectory } from "#lib/tasks/load.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, params, url }) => {
  const client = createApiClient(fetch);
  const cost = await orFail(
    client.call(endpoints.costsGet, { params: { id: params.id } }),
    url.pathname,
  );
  const [{ household }, people] = await Promise.all([
    loadHouseholdToday(client, url.pathname),
    loadDirectory(client, url.pathname),
  ]);
  return {
    cost,
    timeZone: household.timezone,
    /** The household currency: an entry in another one is shown with what it came to in this. */
    currency: household.currency,
    people: new Map(people.map((p) => [p.id, p.displayName])),
  };
};
