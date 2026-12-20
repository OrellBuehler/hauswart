import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { state } from "#lib/server/api/handlers/sync.ts";

export const GET = bind(endpoints.syncState, state);
