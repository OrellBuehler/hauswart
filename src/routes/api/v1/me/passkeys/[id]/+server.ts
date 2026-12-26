import { endpoints } from "#lib/api/registry.ts";
import { bind } from "#lib/server/api/bind.ts";
import { deletePasskey } from "#lib/server/api/handlers/security.ts";

export const DELETE = bind(endpoints.passkeysDelete, deletePasskey);
