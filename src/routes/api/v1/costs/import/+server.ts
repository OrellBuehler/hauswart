import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { importSheet } from "#lib/server/api/handlers/costs.ts";

export const POST = bind(endpoints.costsImport, importSheet);
