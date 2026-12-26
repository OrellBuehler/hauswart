import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { assets, floorPlanAssets, floorPlanRooms } from "#lib/server/db.ts";
import type { ServiceContext } from "#lib/server/service.ts";

/**
 * Forgets the places in the shape of a room of assets that have left the room. They wait there for the asset to come back;
 * when the shape stops standing for the room they would show up again and follow it into the next one.
 */
export function forgetPlacesOfOthers(
  ctx: Pick<ServiceContext, "db">,
  roomId: string,
): void {
  const shapes = ctx.db
    .select({ id: floorPlanRooms.id })
    .from(floorPlanRooms)
    .where(eq(floorPlanRooms.roomId, roomId));
  const elsewhere = ctx.db
    .select({ id: assets.id })
    .from(assets)
    .where(or(isNull(assets.roomId), ne(assets.roomId, roomId)));
  ctx.db
    .delete(floorPlanAssets)
    .where(
      and(
        inArray(floorPlanAssets.planRoomId, shapes),
        inArray(floorPlanAssets.assetId, elsewhere),
      ),
    )
    .run();
}
