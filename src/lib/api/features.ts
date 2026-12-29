/**
 * What this server can do beyond the first API, so an app can tell an older server from a newer one without guessing from
 * errors. Sent as `features` by `GET /household`; names are only ever added.
 */
export const API_FEATURES = [
  "idempotency",
  "sync",
  "fuelReceipts",
  "assetBarcode",
  "defectNotifications",
  "floorPlans",
  "appPush",
  "activity",
  "costForecast",
] as const;
export type ApiFeature = (typeof API_FEATURES)[number];
