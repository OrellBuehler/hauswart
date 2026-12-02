import type { ApiClient } from "#lib/api/client.ts";
import { fetchAll } from "#lib/api/fetch-all.ts";
import { endpoints } from "#lib/api/registry.ts";
import { loadCostBooks } from "#lib/costs/load.ts";
import { loadDirectory } from "#lib/tasks/load.ts";

/** How many of a vehicle's newest cost entries its page lists. */
export const LATEST_BILLS = 5;

/**
 * What only a vehicle has: its details, readings, tire sets, fuel log and statistics (all time and for the
 * year of `today`), the household's people and the cost books. A request for an asset of another kind is a
 * 404 on every one of them.
 */
export async function loadVehicleExtras(
  api: ApiClient,
  id: string,
  today: string,
  redirectTo: string,
) {
  const year = Number(today.slice(0, 4));
  const [
    details,
    readings,
    tireSets,
    fuelLogs,
    stats,
    yearStats,
    people,
    books,
  ] = await Promise.all([
    api.call(endpoints.vehiclesGet, { params: { id } }),
    api.call(endpoints.odometerList, {
      params: { id },
      query: { limit: 20 },
    }),
    fetchAll((cursor) =>
      api.call(endpoints.tireSetsList, {
        params: { id },
        query: { cursor, limit: 200, includeRetired: "true" },
      }),
    ),
    api.call(endpoints.fuelLogsList, {
      params: { id },
      query: { limit: 20 },
    }),
    api.call(endpoints.vehicleStats, { params: { id }, query: {} }),
    api.call(endpoints.vehicleStats, { params: { id }, query: { year } }),
    loadDirectory(api, redirectTo),
    loadCostBooks(api, redirectTo),
  ]);
  return {
    details,
    readings,
    tireSets,
    fuelLogs,
    stats,
    year,
    yearStats,
    people,
    books,
  };
}

/** Care hints, contacts, spare parts, the service log, the insurance policies, the open notes and the planned appointments of an asset. */
export async function loadAssetExtras(api: ApiClient, id: string) {
  const [hints, contacts, parts, serviceLog, insurance, notes, appointments] =
    await Promise.all([
      fetchAll((cursor) =>
        api.call(endpoints.assetHintsList, {
          params: { id },
          query: { cursor, limit: 200 },
        }),
      ),
      fetchAll((cursor) =>
        api.call(endpoints.assetContactsList, {
          params: { id },
          query: { cursor, limit: 200 },
        }),
      ),
      fetchAll((cursor) =>
        api.call(endpoints.assetPartsList, {
          params: { id },
          query: { cursor, limit: 200 },
        }),
      ),
      api.call(endpoints.assetServiceLogList, {
        params: { id },
        query: { limit: 20 },
      }),
      fetchAll((cursor) =>
        api.call(endpoints.assetInsurancePoliciesList, {
          params: { id },
          query: { cursor, limit: 200 },
        }),
      ),
      fetchAll((cursor) =>
        api.call(endpoints.assetNotesList, {
          params: { id },
          query: { status: "open", cursor, limit: 200 },
        }),
      ),
      fetchAll((cursor) =>
        api.call(endpoints.appointmentsList, {
          query: {
            assetId: id,
            status: "planned",
            limit: 200,
            ...(cursor ? { cursor } : {}),
          },
        }),
      ),
    ]);
  return { hints, contacts, parts, serviceLog, insurance, notes, appointments };
}

/** The newest cost entries of an asset, newest first (`GET /costs` sorts by date), without the rest of the page. */
export async function loadLatestBills(api: ApiClient, assetId: string) {
  const { items } = await api.call(endpoints.costsList, {
    query: { assetId, limit: LATEST_BILLS },
  });
  return items;
}

/**
 * The assets linked to a vehicle (its accessories), the archived ones too: an archived accessory keeps its link and the
 * panel can still unlink it.
 */
export async function loadAccessories(api: ApiClient, vehicleId: string) {
  return fetchAll((cursor) =>
    api.call(endpoints.assetsList, {
      query: {
        cursor,
        limit: 200,
        parentAssetId: vehicleId,
        includeArchived: "true",
      },
    }),
  );
}

/** Every vehicle of the household, archived ones included, for the asset form's "belongs to vehicle" picker. */
export async function loadVehicles(api: ApiClient) {
  return fetchAll((cursor) =>
    api.call(endpoints.assetsList, {
      query: { cursor, limit: 200, kind: "vehicle", includeArchived: "true" },
    }),
  );
}
