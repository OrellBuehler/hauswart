import { createApiClient } from "#lib/api/client.ts";
import { fetchAll } from "#lib/api/fetch-all.ts";
import { loadHousehold } from "#lib/api/household.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, url }) => {
  const api = createApiClient(fetch);
  const [assets, rooms, { today }, integrations] = await orFail(
    Promise.all([
      fetchAll((cursor) =>
        api.call(endpoints.assetsList, {
          query: { cursor, limit: 200, includeArchived: "true" },
        }),
      ),
      fetchAll((cursor) =>
        api.call(endpoints.roomsList, { query: { cursor, limit: 200 } }),
      ),
      loadHousehold(api),
      api.call(endpoints.integrationsList).catch((err: unknown) => {
        console.warn("integrations unavailable", err);
        return { items: [] };
      }),
    ]),
    url.pathname,
  );
  return {
    // plants have their own page, vehicles live in the Garage
    assets: assets.filter(
      (asset) => asset.kind !== "plant" && asset.kind !== "vehicle",
    ),
    rooms: rooms.sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    ),
    today,
    suggestionsAvailable: integrations.items.some(
      (i) =>
        i.kind === "homeassistant" && i.available && i.configured && i.enabled,
    ),
  };
};
