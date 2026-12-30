/**
 * The newest version of each app that people can install. Sent as `latestApps` by `GET /health`, so an app can say that it is
 * outdated. The two apps are not always released together, so each has its own.
 */
export const LATEST_APPS = {
  ios: "1.5.1",
  android: "0.1.0",
} as const;
