import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { file } from "#lib/server/api/handlers/vehicleModels.ts";

export const GET = bind(endpoints.vehicleModelFile, file);
