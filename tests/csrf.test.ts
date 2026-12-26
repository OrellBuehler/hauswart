import { describe, expect, it } from "vitest";
import { endpoints } from "#lib/api/registry.ts";
import { plainPng } from "#lib/testing/images.ts";
import { createCaller } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { useTestFilesDir } from "#lib/testing/files.ts";
import { callRoute } from "#lib/testing/route.ts";

const upload = endpoints.attachmentsUpload;
const createToken = endpoints.tokensCreate;

const GUEST_COOKIE = "hauswart_guest";
const DAY = 86_400_000;
const PIN = "4821";
const EVIL = "https://evil.example";

describe("cross-site writes", () => {
  useTestDB();
  useTestFilesDir();

  async function setup() {
    const user = await createTestUser();
    const call = createCaller({ session: loginTestUser(user).token });
    const { body } = await call("POST", "/api/v1/guest-links", {
      json: {
        label: "Gäste",
        expiresAt: new Date(Date.now() + 7 * DAY).toISOString(),
        pin: PIN,
      },
    });
    return { user, token: (body as { url: string }).url.split("/g/")[1]! };
  }

  const urlEncoded = { "content-type": "application/x-www-form-urlencoded" };

  describe("to a form action outside the API (the guest PIN form)", () => {
    it.each([
      ["another origin", EVIL],
      ["no Origin header", null],
      ["a null origin", "null"],
      ["another port", "http://localhost:3000"],
      ["another scheme", "https://localhost"],
      ["a look-alike host", "http://localhost.evil.example"],
    ])("refuses a post with the right PIN from %s", async (_name, origin) => {
      const { token } = await setup();
      const r = await callRoute(null, {
        url: `http://localhost/g/${token}`,
        headers: urlEncoded,
        rawBody: `pin=${PIN}`,
        origin,
      });
      expect(r.res.status).toBe(403);
      expect(r.cookies.get(GUEST_COOKIE)).toBeUndefined();
    });

    it.each([
      ["urlencoded", urlEncoded],
      ["plain text", { "content-type": "text/plain" }],
      ["json", { "content-type": "application/json" }],
      ["no content type", {}],
    ])("refuses a %s post from another origin", async (_name, headers) => {
      const { token } = await setup();
      const r = await callRoute(null, {
        url: `http://localhost/g/${token}`,
        headers,
        rawBody: `pin=${PIN}`,
        origin: EVIL,
      });
      expect(r.res.status).toBe(403);
    });

    it("refuses a multipart post from another origin", async () => {
      const { token } = await setup();
      const r = await callRoute(null, {
        url: `http://localhost/g/${token}`,
        form: { pin: PIN },
        origin: EVIL,
      });
      expect(r.res.status).toBe(403);
    });

    it.each(["PUT", "PATCH", "DELETE"])(
      "refuses %s from another origin",
      async (method) => {
        const { token } = await setup();
        const r = await callRoute(null, {
          url: `http://localhost/g/${token}`,
          method,
          headers: urlEncoded,
          rawBody: `pin=${PIN}`,
          origin: EVIL,
        });
        expect(r.res.status).toBe(403);
      },
    );

    it("keeps the usual response headers on the refusal", async () => {
      const { token } = await setup();
      const r = await callRoute(null, {
        url: `http://localhost/g/${token}`,
        form: { pin: PIN },
        origin: EVIL,
      });
      expect(r.res.status).toBe(403);
      expect(r.res.headers.get("x-frame-options")).toBe("DENY");
      expect(r.res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.res.headers.get("cache-control")).toBe("no-store");
      expect(r.res.headers.get("x-robots-tag")).toContain("noindex");
      expect(r.res.headers.get("set-cookie")).toBeNull();
    });

    it("takes the form from the guest page itself even though that page sends Origin: null", async () => {
      // The guest pages are served with Referrer-Policy: no-referrer, so browsers post their own
      // form with `Origin: null`; the browser's Sec-Fetch-Site says it was same-origin.
      const { token } = await setup();
      const unlocked = await callRoute(null, {
        url: `http://localhost/g/${token}`,
        headers: { ...urlEncoded, "sec-fetch-site": "same-origin" },
        rawBody: `pin=${PIN}`,
        origin: "null",
      });
      expect(unlocked.res.status).toBe(303);
      expect(unlocked.cookies.get(GUEST_COOKIE)).toBeTruthy();

      for (const site of ["cross-site", "same-site", "none"]) {
        const r = await callRoute(null, {
          url: `http://localhost/g/${token}`,
          headers: { ...urlEncoded, "sec-fetch-site": site },
          rawBody: `pin=${PIN}`,
          origin: "null",
        });
        expect([site, r.res.status, r.cookies.get(GUEST_COOKIE)]).toEqual([
          site,
          403,
          undefined,
        ]);
      }
    });

    it("still takes the form from the page itself: same origin, right PIN unlocks, wrong PIN fails", async () => {
      const { token } = await setup();
      const unlocked = await callRoute(null, {
        url: `http://localhost/g/${token}`,
        headers: urlEncoded,
        rawBody: `pin=${PIN}`,
      });
      expect(unlocked.res.status).toBe(303);
      expect(unlocked.cookies.get(GUEST_COOKIE)).toBeTruthy();

      const refused = await callRoute(null, {
        url: `http://localhost/g/${token}`,
        form: { pin: "0000" },
      });
      expect(refused.res.status).toBe(400);
      expect(refused.cookies.get(GUEST_COOKIE)).toBeUndefined();
    });
  });

  describe("to other pages and routes outside /api/v1", () => {
    it.each([
      "/login",
      "/setup",
      "/settings/account",
      "/g/whatever/docs/page",
      "/api/health",
      "/api/public/cal/whatever.ics",
      "/api/v10/tokens",
      "/anything/else",
    ])(
      "refuses a cookie-authenticated post to %s from another origin",
      async (path) => {
        const user = await createTestUser();
        const r = await callRoute(null, {
          url: `http://localhost${path}`,
          method: "POST",
          session: loginTestUser(user).token,
          form: { a: "b" },
          origin: EVIL,
        });
        expect(r.res.status).toBe(403);
      },
    );

    it("answers with the error envelope under /api and plain text elsewhere", async () => {
      const page = await callRoute(null, {
        url: "http://localhost/login",
        method: "POST",
        form: { a: "b" },
        origin: EVIL,
      });
      expect(page.res.headers.get("content-type")).toContain("text/plain");
      const api = await callRoute(null, {
        url: "http://localhost/api/health",
        method: "POST",
        form: { a: "b" },
        origin: EVIL,
      });
      expect(api.body).toEqual({
        error: {
          code: "csrf_failed",
          message: "Cross-origin request rejected",
        },
      });
    });

    it("lets reads from any origin through", async () => {
      for (const method of ["GET", "HEAD"]) {
        const r = await callRoute(null, {
          url: "http://localhost/api/health",
          method,
          origin: EVIL,
        });
        expect([method, r.res.status]).toEqual([method, 200]);
      }
    });
  });

  describe("to /api/v1, where bind decides", () => {
    async function withAsset() {
      const user = await createTestUser();
      const call = createCaller({ session: loginTestUser(user).token });
      const asset = (
        await call("POST", "/api/v1/assets", { json: { name: "Kessel" } })
      ).body as { id: string };
      return { user, asset };
    }

    const png = () =>
      new File([plainPng() as BlobPart], "a.png", { type: "image/png" });

    it("accepts a bearer upload without an Origin header", async () => {
      const { user, asset } = await withAsset();
      const { token } = createTestToken(user, { scopes: ["read", "write"] });
      const r = await callRoute(upload, {
        url: "http://localhost/api/v1/attachments",
        bearer: token,
        origin: null,
        form: { file: png(), ownerType: "asset", ownerId: asset.id },
      });
      expect(r.res.status).toBe(201);
    });

    it("accepts a bearer upload from any origin: a token is not a cookie", async () => {
      const { user, asset } = await withAsset();
      const { token } = createTestToken(user, { scopes: ["read", "write"] });
      const r = await callRoute(upload, {
        url: "http://localhost/api/v1/attachments",
        bearer: token,
        origin: EVIL,
        form: { file: png(), ownerType: "asset", ownerId: asset.id },
      });
      expect(r.res.status).toBe(201);
    });

    it.each([
      ["another origin", EVIL],
      ["no Origin header", null],
    ])("still refuses a cookie upload from %s", async (_name, origin) => {
      const { user, asset } = await withAsset();
      const r = await callRoute(upload, {
        url: "http://localhost/api/v1/attachments",
        session: loginTestUser(user).token,
        origin,
        form: { file: png(), ownerType: "asset", ownerId: asset.id },
      });
      expect([
        r.res.status,
        (r.body as { error: { code: string } }).error.code,
      ]).toEqual([403, "csrf_failed"]);
    });

    it("still refuses a cookie form post to a JSON endpoint from another origin", async () => {
      const user = await createTestUser();
      const r = await callRoute(createToken, {
        url: "http://localhost/api/v1/tokens",
        session: loginTestUser(user).token,
        origin: EVIL,
        headers: urlEncoded,
        rawBody: "name=forged&kind=integration&scopes=read",
      });
      expect([
        r.res.status,
        (r.body as { error: { code: string } }).error.code,
      ]).toEqual([403, "csrf_failed"]);
    });
  });
});
