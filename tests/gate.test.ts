import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "#lib/api/constants.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { errorCode } from "#lib/testing/api.ts";
import { getDB, sessions, useTestDB } from "#lib/testing/db.ts";
import { callRoute, type CallOptions } from "#lib/testing/route.ts";

const get = (path: string, opts: CallOptions = {}) =>
  callRoute(null, { url: `http://localhost${path}`, ...opts });

describe("authentication gate", () => {
  useTestDB();

  it("redirects anonymous page requests to the login with a return path", async () => {
    await createTestUser();
    const { res } = await get("/tasks?due=today");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(
      "/login?redirectTo=%2Ftasks%3Fdue%3Dtoday",
    );
  });

  it("sends everything to setup while there are no users", async () => {
    for (const path of ["/tasks", "/", "/login"]) {
      const { res } = await get(path);
      expect([path, res.headers.get("location")]).toEqual([path, "/setup"]);
    }
  });

  it("lets the public paths through without a user", async () => {
    await createTestUser();
    for (const path of [
      "/login",
      "/setup",
      "/api/health",
      "/api/v1/health",
      "/api/v1/openapi.json",
      "/api/v1/setup",
      "/api/v1/auth/login",
      "/api/v1/auth/token",
      "/api/v1/auth/token/code",
      "/api/public/anything",
      "/g/abc",
      "/manifest.webmanifest",
      "/sw.js",
      "/offline",
    ]) {
      const { res } = await get(path);
      expect([303, 401], path).not.toContain(res.status);
    }
  });

  it("answers anonymous API requests with a 401 envelope", async () => {
    await createTestUser();
    const { res, body } = await get("/api/v1/tokens");
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect(body).toEqual({
      error: { code: "unauthenticated", message: "Authentication required" },
    });
    const unversioned = await get("/api/other");
    expect(unversioned.res.status).toBe(401);
    expect(unversioned.res.headers.get("www-authenticate")).toBeNull();
  });

  it("tells API clients that setup is required while there are no users", async () => {
    const r = await get("/api/v1/tokens");
    expect([r.res.status, errorCode(r)]).toEqual([401, "setup_required"]);
  });

  it("lets a signed-in person through to the pages and the API", async () => {
    const user = await createTestUser();
    const session = loginTestUser(user).token;
    const page = await get("/tasks", { session });
    expect(page.res.headers.get("location")).toBeNull();
    const me = await get("/api/v1/auth/me", { session });
    expect(me.body).toMatchObject({ user: { id: user.id } });
  });

  it("clears a stale session cookie on the answer that refuses it", async () => {
    await createTestUser();
    const page = await get("/tasks", { session: "stale-token" });
    expect(page.res.status).toBe(303);
    expect(page.cookies.deleted).toEqual([SESSION_COOKIE]);
    const api = await get("/api/v1/tokens", { session: "stale-token" });
    expect(api.res.status).toBe(401);
    expect(api.cookies.deleted).toEqual([SESSION_COOKIE]);
  });

  it("honours a bearer token on versioned API paths only", async () => {
    const user = await createTestUser();
    const bearer = createTestToken(user, { kind: "mcp" }).token;
    const me = await get("/api/v1/auth/me", { bearer });
    expect(me.body).toMatchObject({ user: { id: user.id } });
    expect((await get("/api/other", { bearer })).res.status).toBe(401);
    expect((await get("/tasks", { bearer })).res.status).toBe(303);
  });

  it("does not fall back to the cookie when the bearer token is bad", async () => {
    const session = loginTestUser(await createTestUser()).token;
    const r = await get("/api/v1/auth/me", { session, bearer: "hw_wrong" });
    expect(r.res.status).toBe(401);
  });

  it("treats a bad bearer token on a public path as anonymous", async () => {
    await createTestUser();
    const r = await get("/api/v1/setup", { bearer: "hw_wrong" });
    expect(r.res.status).toBe(200);
  });

  it("ignores other Authorization schemes (a proxy's basic auth) and uses the cookie", async () => {
    const user = await createTestUser();
    const r = await get("/api/v1/auth/me", {
      session: loginTestUser(user).token,
      headers: { authorization: "Basic dXNlcjpwYXNz" },
    });
    expect(r.body).toMatchObject({ user: { id: user.id } });
  });

  it("refreshes a session that is close to expiry", async () => {
    const { token, session } = loginTestUser(await createTestUser());
    const soon = new Date(Date.now() + 24 * 60 * 60 * 1000);
    getDB()
      .update(sessions)
      .set({ expiresAt: soon })
      .where(eq(sessions.id, session.id))
      .run();
    const r = await get("/tasks", { session: token });
    expect(r.res.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE}=${token}`,
    );
    expect(
      getDB().select().from(sessions).get()!.expiresAt.getTime(),
    ).toBeGreaterThan(soon.getTime());
  });
});

describe("security headers", () => {
  useTestDB();

  it("are set on pages, redirects, API errors and JSON responses", async () => {
    const session = loginTestUser(await createTestUser()).token;
    for (const [path, opts] of [
      ["/tasks", { session }],
      ["/tasks", {}],
      ["/api/v1/tokens", {}],
      ["/api/health", {}],
    ] as const) {
      const { res } = await get(path, opts);
      for (const [name, value] of Object.entries({
        "x-frame-options": "DENY",
        "referrer-policy": "strict-origin-when-cross-origin",
        "x-content-type-options": "nosniff",
        "permissions-policy": "camera=(self), geolocation=()",
      }))
        expect(res.headers.get(name), `${path} ${name}`).toBe(value);
    }
  });
});

describe("unexpected failures", () => {
  useTestDB();
  afterEach(() => vi.restoreAllMocks());

  it("answer API paths with the JSON error envelope and leak nothing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const session = loginTestUser(await createTestUser()).token;
    getDB().$client.exec(
      "ALTER TABLE api_tokens RENAME TO sensitive_api_tokens",
    );
    const { res, body } = await get("/api/v1/tokens", { session });
    expect(res.status).toBe(500);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(body).toEqual({
      error: { code: "internal", message: "Internal server error" },
    });
    expect(error).toHaveBeenCalled();
  });

  it("answer an API request whose authentication lookup fails the same way", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const session = loginTestUser(await createTestUser()).token;
    getDB().$client.exec("ALTER TABLE sessions RENAME TO gone");
    const r = await get("/api/v1/tokens", { session });
    expect([r.res.status, errorCode(r)]).toEqual([500, "internal"]);
  });
});
