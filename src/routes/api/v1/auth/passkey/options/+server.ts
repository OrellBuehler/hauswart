import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { passkeyOptions } from "#lib/server/api/handlers/auth.ts";

export const POST = bind(endpoints.authPasskeyOptions, passkeyOptions);
