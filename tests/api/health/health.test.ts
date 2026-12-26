import { describe, expect, it } from "vitest";
import { useTestDB } from "#lib/testing/db.ts";
import { callRoute } from "#lib/testing/route.ts";

describe("GET /api/health", () => {
  useTestDB();

  it("reports ok", async () => {
    const r = await callRoute(null, { url: "http://localhost/api/health" });
    expect(r.res.status).toBe(200);
    expect(r.body).toEqual({ status: "ok" });
  });
});
