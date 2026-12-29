import { createApiClient } from "#lib/api/client.ts";
import { ASSET_KINDS } from "#lib/api/enums.ts";
import { fetchAll } from "#lib/api/fetch-all.ts";
import { loadHousehold } from "#lib/api/household.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import { loadCostBooks } from "#lib/costs/load.ts";
import { loadVehicles } from "#lib/garage/load.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, url }) => {
  const api = createApiClient(fetch);
  const [rooms, { household, today }, books, cars] = await orFail(
    Promise.all([
      fetchAll((cursor) =>
        api.call(endpoints.roomsList, { query: { cursor, limit: 200 } }),
      ),
      loadHousehold(api),
      loadCostBooks(api, url.pathname + url.search),
      loadVehicles(api),
    ]),
    url.pathname + url.search,
  );
  const kind = ASSET_KINDS.find((k) => k === url.searchParams.get("kind"));
  const roomId = url.searchParams.get("roomId");
  // `?vehicle=` makes the new asset an accessory of that car; a vehicle has no parent, so it is ignored for one
  const vehicleId = url.searchParams.get("vehicle");
  const parent =
    kind === "vehicle" ? undefined : cars.find((car) => car.id === vehicleId);
  return {
    books,
    cars,
    parent: parent ? { id: parent.id, name: parent.name } : null,
    rooms: rooms.sort(
      (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
    ),
    today,
    currency: household.currency,
    kind: kind ?? "device",
    roomId: rooms.some((room) => room.id === roomId) ? roomId : null,
  };
};
