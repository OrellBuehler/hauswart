import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { create, list } from "#lib/server/api/handlers/push.ts";

export const GET = bind(endpoints.pushDevicesList, list);
export const POST = bind(endpoints.pushDevicesCreate, create);
