import { createApiClient } from "#lib/api/client.ts";
import { fetchAll } from "#lib/api/fetch-all.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { PageLoad } from "./$types";

/** A household has one to three cars: the statistics (mounted tires, next tasks) are read for this many at most. */
const MAX_STATS = 8;

export const load: PageLoad = async ({ fetch, url }) => {
  const api = createApiClient(fetch);
  const vehicles = await orFail(
    fetchAll((cursor) =>
      api.call(endpoints.assetsList, {
        query: {
          cursor,
          limit: 200,
          kind: "vehicle",
          includeArchived: "true",
        },
      }),
    ),
    url.pathname,
  );
  vehicles.sort((a, b) => a.name.localeCompare(b.name));
  const withStats = vehicles.filter((v) => !v.archivedAt).slice(0, MAX_STATS);
  const stats = await orFail(
    Promise.all(
      withStats.map((vehicle) =>
        api.call(endpoints.vehicleStats, {
          params: { id: vehicle.id },
          query: {},
        }),
      ),
    ),
    url.pathname,
  );
  const statsById = new Map(withStats.map((v, i) => [v.id, stats[i]!]));
  return {
    cars: vehicles.map((asset) => ({
      asset,
      stats: statsById.get(asset.id) ?? null,
    })),
  };
};
