import { createApiClient } from "#lib/api/client.ts";
import { fetchAll } from "#lib/api/fetch-all.ts";
import { loadHousehold } from "#lib/api/household.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import { taskRoomId } from "#lib/assets/tasks.ts";
import { loadFloorPlans } from "#lib/floor-plans/load.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, params, url }) => {
  const api = createApiClient(fetch);
  const [room, assets, allAssets, tasks, { today, household }, pages, plans] =
    await orFail(
      Promise.all([
        api.call(endpoints.roomsGet, { params: { id: params.id } }),
        fetchAll((cursor) =>
          api.call(endpoints.assetsList, {
            query: { cursor, limit: 200, roomId: params.id },
          }),
        ),
        fetchAll((cursor) =>
          api.call(endpoints.assetsList, { query: { cursor, limit: 200 } }),
        ),
        fetchAll((cursor) =>
          api.call(endpoints.tasksList, { query: { cursor, limit: 200 } }),
        ),
        loadHousehold(api),
        fetchAll((cursor) =>
          api.call(endpoints.pagesList, {
            query: { cursor, limit: 200, roomId: params.id },
          }),
        ),
        loadFloorPlans(api),
      ]),
      url.pathname,
    );
  const assetRooms = new Map(allAssets.map((a) => [a.id, a.roomId]));
  return {
    room,
    assets,
    today,
    timeZone: household.timezone,
    pages,
    floorPlans: plans,
    tasks: tasks.filter((task) => taskRoomId(task, assetRooms) === room.id),
  };
};
