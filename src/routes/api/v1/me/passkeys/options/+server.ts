import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { passkeyOptions } from "#lib/server/api/handlers/security.ts";

export const POST = bind(endpoints.passkeysOptions, passkeyOptions);
