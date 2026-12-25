import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { remove, renew } from "#lib/server/api/handlers/push.ts";

export const PUT = bind(endpoints.pushDevicesRenew, renew);
export const DELETE = bind(endpoints.pushDevicesDelete, remove);
