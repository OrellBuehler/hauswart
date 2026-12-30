import { describe, expect, it } from "vitest";
import { LATEST_APPS } from "#lib/api/app-releases.ts";
import { buildOpenApiDocument } from "#lib/api/openapi.ts";
import { endpoints } from "#lib/api/registry.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { callRoute } from "#lib/testing/route.ts";

const health = endpoints.health;
const openapi = endpoints.openapi;

describe("GET /api/v1/health", () => {
  useTestDB();

  it("is public and reports status, version and the newest apps", async () => {
    const r = await callRoute(health, {
      url: "http://localhost/api/v1/health",
    });
    expect(r.res.status).toBe(200);
    expect(r.body).toEqual({
      status: "ok",
      version: expect.any(String),
      latestApps: LATEST_APPS,
    });
  });
});

describe("GET /api/v1/openapi.json", () => {
  useTestDB();

  it("is public and serves the document built from the registry", async () => {
    const r = await callRoute(openapi, {
      url: "http://localhost/api/v1/openapi.json",
    });
    expect(r.res.status).toBe(200);
    expect(r.body).toEqual(JSON.parse(JSON.stringify(buildOpenApiDocument())));
    expect(Object.keys((r.body as { paths: object }).paths)).toContain(
      endpoints.authMe.path,
    );
  });
});
