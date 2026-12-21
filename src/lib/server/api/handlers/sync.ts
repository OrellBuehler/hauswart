import type { endpoints } from "#lib/api/registry.ts";
import { syncState } from "#lib/server/sync/state.ts";
import type { Handler } from "../bind";

export const state: Handler<typeof endpoints.syncState> = ({ ctx }) =>
  syncState(ctx, ctx.user.id, ctx.today);
