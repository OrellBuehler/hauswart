import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { security } from "#lib/server/api/handlers/security.ts";

export const GET = bind(endpoints.meSecurity, security);
