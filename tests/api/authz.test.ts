import { beforeEach, describe, expect, it } from "vitest";
import { SCOPES, scopesForRole, type Scope } from "#lib/api/scopes.ts";
import { endpointList, type AnyEndpoint } from "#lib/api/registry.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
  type TestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { callRoute, type RouteResult } from "#lib/testing/route.ts";

/**
 * Authorization matrix: every endpoint of the registry against every kind of caller.
 *
 * There is one household with a few users: domain data is shared by all of
 * them, so the matrix tests the other axes: anonymous callers, credential
 * kind (browser session vs API token), token scopes, member vs administrator
 * and cross-origin cookie requests. Per-user resources (tokens, sessions) get
 * a user-A-cannot-see-user-B test next to their endpoints. Who gets to the
 * addresses outside the registry is in gate.test.ts and csrf.test.ts.
 */

const sampleUrl = (e: AnyEndpoint) =>
  `http://localhost${e.path.replace(/\{(\w+)\}/g, "sample-id")}`;

const isBlocked = (r: RouteResult) =>
  r.res.status === 401 || r.res.status === 403;
const errorOf = (r: RouteResult) =>
  (r.body as { error?: { code?: string; message?: string } } | null)?.error;
const codeOf = (r: RouteResult) => errorOf(r)?.code;
const messageOf = (r: RouteResult) => errorOf(r)?.message;

describe("versioned API authorization matrix", () => {
  useTestDB();

  let admin: TestUser;
  let member: TestUser;
  beforeEach(async () => {
    admin = await createTestUser({ role: "admin" });
    member = await createTestUser();
  });

  async function request(
    e: AnyEndpoint,
    who: {
      session?: string;
      bearer?: string;
      origin?: string | null;
      anonymous?: true;
    } = {},
  ) {
    const multipart = e.body && e.bodyType === "multipart";
    return callRoute(null, {
      url: sampleUrl(e),
      method: e.method,
      session: who.session,
      bearer: who.bearer,
      origin: who.origin,
      ...(multipart
        ? { form: { ownerType: "asset", ownerId: "sample-id" } }
        : e.body
          ? { json: {} }
          : {}),
    });
  }

  const sessionOf = (u: TestUser) => loginTestUser(u).token;
  const tokenOf = (u: TestUser, scopes: readonly Scope[]) =>
    createTestToken(u, { scopes, kind: "mcp" }).token;
  const acceptsSession = (e: AnyEndpoint) =>
    e.auth === "session" || e.auth === "both";
  const acceptsBearer = (e: AnyEndpoint) =>
    e.auth === "bearer" || e.auth === "both";
  const table = endpointList.map((e) => [`${e.method} ${e.path}`, e] as const);

  it("covers the registry", () => {
    expect(table.length).toBeGreaterThan(200);
  });

  it.each(table)("%s: the server has it", async (_name, e) => {
    const r = await request(
      e,
      acceptsSession(e)
        ? { session: sessionOf(admin) }
        : e.auth === "bearer"
          ? { bearer: tokenOf(admin, e.scopes) }
          : {},
    );
    expect(r.res.status, "no handler").not.toBe(405);
    expect(r.res.status, "failed").toBeLessThan(500);
    // What the server says to an address it does not know; an entity that is not there is named.
    expect(messageOf(r), "no such address").not.toBe("Not found");
  });

  it.each(table)(
    "%s: anonymous callers get 401 unless the endpoint is public",
    async (_name, e) => {
      const r = await request(e);
      if (e.auth === "public")
        expect(
          isBlocked(r),
          "public endpoint refused an anonymous caller",
        ).toBe(false);
      else expect([r.res.status, codeOf(r)]).toEqual([401, "unauthenticated"]);
    },
  );

  it.each(table.filter(([, e]) => e.auth !== "public"))(
    "%s: a stale or garbage credential is no better than none",
    async (_name, e) => {
      expect((await request(e, { session: "garbage" })).res.status).toBe(401);
      expect((await request(e, { bearer: "hw_garbage" })).res.status).toBe(401);
    },
  );

  it.each(table.filter(([, e]) => e.auth === "session"))(
    "%s: session-only endpoints refuse even a fully scoped API token with 403",
    async (_name, e) => {
      const r = await request(e, { bearer: tokenOf(admin, SCOPES) });
      expect([r.res.status, codeOf(r)]).toEqual([403, "forbidden"]);
    },
  );

  it.each(table.filter(([, e]) => e.auth === "bearer"))(
    "%s: token-only endpoints refuse a browser session with 403",
    async (_name, e) => {
      const r = await request(e, { session: sessionOf(admin) });
      expect([r.res.status, codeOf(r)]).toEqual([403, "forbidden"]);
    },
  );

  it.each(table.filter(([, e]) => e.auth !== "public"))(
    "%s: the right credential with the right role reaches the handler",
    async (_name, e) => {
      const who = acceptsSession(e)
        ? { session: sessionOf(admin) }
        : { bearer: tokenOf(admin, e.scopes) };
      expect(isBlocked(await request(e, who))).toBe(false);
    },
  );

  it.each(table.filter(([, e]) => e.scopes.length > 0 && acceptsSession(e)))(
    "%s: a member session is refused exactly when a scope is beyond the member role",
    async (_name, e) => {
      const needsAdmin = e.scopes.some(
        (s) => !scopesForRole("member").includes(s),
      );
      const r = await request(e, { session: sessionOf(member) });
      if (needsAdmin)
        expect([r.res.status, codeOf(r)]).toEqual([403, "forbidden"]);
      else expect(isBlocked(r)).toBe(false);
    },
  );

  it.each(table.filter(([, e]) => e.scopes.length > 0 && acceptsBearer(e)))(
    "%s: a token missing any required scope gets 403, one with them all gets through",
    async (_name, e) => {
      for (const missing of e.scopes) {
        const scopes = SCOPES.filter((s) => s !== missing);
        const r = await request(e, { bearer: tokenOf(admin, scopes) });
        expect([r.res.status, codeOf(r)], `without ${missing}`).toEqual([
          403,
          "forbidden",
        ]);
      }
      expect(
        isBlocked(await request(e, { bearer: tokenOf(admin, e.scopes) })),
      ).toBe(false);
    },
  );

  it.each(
    table.filter(([, e]) => e.scopes.includes("admin") && acceptsBearer(e)),
  )("%s: a member's token cannot carry the admin scope", async (_name, e) => {
    const r = await request(e, { bearer: tokenOf(member, SCOPES) });
    expect(r.res.status).toBe(403);
  });

  it.each(table.filter(([, e]) => e.scopes.length === 0 && acceptsBearer(e)))(
    "%s: needs no scope, so a token with none still works",
    async (_name, e) => {
      expect(isBlocked(await request(e, { bearer: tokenOf(member, []) }))).toBe(
        false,
      );
    },
  );

  it.each(table.filter(([, e]) => acceptsSession(e) && e.method !== "GET"))(
    "%s: cookie requests from another origin or without Origin get 403 csrf_failed",
    async (_name, e) => {
      const session = sessionOf(admin);
      const cross = await request(e, {
        session,
        origin: "https://evil.example",
      });
      expect([cross.res.status, codeOf(cross)]).toEqual([403, "csrf_failed"]);
      const none = await request(e, { session, origin: null });
      expect([none.res.status, codeOf(none)]).toEqual([403, "csrf_failed"]);
    },
  );

  it.each(table.filter(([, e]) => e.setsSession))(
    "%s: cookie-setting endpoints check the origin even for anonymous callers",
    async (_name, e) => {
      const cross = await request(e, { origin: "https://evil.example" });
      expect([cross.res.status, codeOf(cross)]).toEqual([403, "csrf_failed"]);
      expect(codeOf(await request(e, { origin: null }))).toBe("csrf_failed");
    },
  );

  it.each(table.filter(([, e]) => e.auth === "bearer" && e.method !== "GET"))(
    "%s: bearer requests need no Origin header",
    async (_name, e) => {
      const r = await request(e, {
        bearer: tokenOf(admin, e.scopes),
        origin: null,
      });
      expect(codeOf(r)).not.toBe("csrf_failed");
      expect(isBlocked(r)).toBe(false);
    },
  );
});
