import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { setupTwoFactor } from "#lib/server/api/handlers/security.ts";

export const POST = bind(endpoints.twoFactorSetup, setupTwoFactor);
