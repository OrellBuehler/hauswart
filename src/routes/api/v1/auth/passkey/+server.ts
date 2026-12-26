import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { passkeyLogin } from "#lib/server/api/handlers/auth.ts";

export const POST = bind(endpoints.authPasskey, passkeyLogin);
