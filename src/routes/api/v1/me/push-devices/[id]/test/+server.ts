import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { test } from "#lib/server/api/handlers/push.ts";

export const POST = bind(endpoints.pushDevicesTest, test);
