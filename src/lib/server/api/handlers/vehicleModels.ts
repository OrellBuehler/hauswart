import type { endpoints } from "#lib/api/registry.ts";
import { MODEL_MIME, fileResponse } from "#lib/server/files/serve.ts";
import { notFound } from "#lib/server/service.ts";
import {
  deleteVehicleModel,
  getVehicleModel,
  openVehicleModelFile,
  putVehicleModel,
  setVehicleModelParts,
} from "#lib/server/vehicles/model.ts";
import type { Handler } from "../bind";
import { wireVehicleModel } from "../wire";

export const put: Handler<typeof endpoints.vehicleModelPut> = async ({
  ctx,
  params,
  body,
}) =>
  wireVehicleModel(
    await putVehicleModel(ctx, params.id, {
      bytes: new Uint8Array(await body.file.arrayBuffer()),
      filename: body.file.name,
    }),
  );

export const get: Handler<typeof endpoints.vehicleModelGet> = ({
  ctx,
  params,
}) => wireVehicleModel(getVehicleModel(ctx, params.id));

export const patch: Handler<typeof endpoints.vehicleModelPatch> = ({
  ctx,
  params,
  body,
}) => wireVehicleModel(setVehicleModelParts(ctx, params.id, body.parts));

export const remove: Handler<typeof endpoints.vehicleModelDelete> = async ({
  ctx,
  params,
}) => {
  await deleteVehicleModel(ctx, params.id);
  return null;
};

/**
 * Served like a stored file (see `files/serve.ts`), as an attachment: the viewer reads it with `fetch()`, which does not
 * care, and an address opened in a tab saves it instead of showing a file no browser can show. `no-cache` and not
 * `immutable`: the address stays the same when the vehicle gets another model, so the browser asks (the ETag, the sha256
 * of the file, turns that into a 304) instead of keeping the old one for a year.
 */
export const file: Handler<typeof endpoints.vehicleModelFile> = async ({
  ctx,
  params,
  event,
}) => {
  const row = getVehicleModel(ctx, params.id);
  const stored = await openVehicleModelFile(row);
  if (!stored) {
    // The row exists but the stored file is gone: say so in the log (id only), answer 404.
    console.error(
      JSON.stringify({ event: "vehicle_models.file_missing", id: row.assetId }),
    );
    throw notFound("File");
  }
  return fileResponse(stored, {
    mime: MODEL_MIME,
    filename: row.filename,
    disposition: "attachment",
    etag: `"${row.sha256}"`,
    request: event.request,
    cache: "no-cache",
  });
};
