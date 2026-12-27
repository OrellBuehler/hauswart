import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { guestLinks, useTestDB } from "#lib/testing/db.ts";
import { createCaller } from "#lib/testing/api.ts";
import { createTestUser, loginTestUser } from "#lib/testing/auth.ts";
import { useTestFilesDir } from "#lib/testing/files.ts";
import { m } from "#lib/paraglide/messages.js";
import { SECRET_TEXT, shareFixture } from "#lib/testing/share.ts";
import { callRoute, type RouteResult } from "#lib/testing/route.ts";

const GUEST_COOKIE = "hauswart_guest";
const MAX_PIN_FAILURES = 30;
const SHARE_REQUESTS_PER_MINUTE = 240;
const SHARE_MISSES_PER_WINDOW = 20;
const DAY = 86_400_000;

/** What the pages say, in German. */
const GONE = m.guest_gone_title({}, { locale: "de" });
const NO_PAGE = m.guest_page_missing_title({}, { locale: "de" });
const LOCKED = m.guest_pin_title({}, { locale: "de" });

describe("guest pages", () => {
  const test = useTestDB();
  useTestFilesDir();

  async function setup(over: Record<string, unknown> = {}) {
    const user = await createTestUser();
    const fx = await shareFixture(user.id);
    const call = createCaller({ session: loginTestUser(user).token });
    const linkOf = (r: RouteResult) => {
      const { id, url } = r.body as { id: string; url: string };
      return { id, token: url.split("/g/")[1]! };
    };
    const mk = async (extra: Record<string, unknown> = {}) =>
      linkOf(
        await call("POST", "/api/v1/guest-links", {
          json: {
            label: "Gäste",
            expiresAt: new Date(Date.now() + 7 * DAY).toISOString(),
            ...extra,
          },
        }),
      );
    const update = (id: string, json: Record<string, unknown>) =>
      call("PATCH", `/api/v1/guest-links/${id}`, { json });
    return { user, call, fx, mk, update, ...(await mk(over)) };
  }

  interface Extra {
    cookie?: string;
    ip?: string;
    form?: Record<string, string>;
  }
  const open = async (token: string, rest: string, extra: Extra = {}) => {
    const r = await callRoute(null, {
      url: `http://localhost/g/${token}${rest}`,
      headers: { accept: "text/html,*/*" },
      ...(extra.cookie ? { cookies: { [GUEST_COOKIE]: extra.cookie } } : {}),
      ...(extra.ip ? { ip: extra.ip } : {}),
      ...(extra.form ? { form: extra.form } : {}),
    });
    return { ...r, html: String(r.body) };
  };
  const home = (token: string, extra?: Extra) => open(token, "", extra);
  const unlock = (token: string, pin: string, ip?: string) =>
    open(token, "", { form: { pin }, ip });
  const doc = (token: string, slug: string, extra?: Extra) =>
    open(token, `/docs/${slug}`, extra);
  const file = (token: string, id: string, extra?: Extra) =>
    open(token, `/files/${encodeURIComponent(id)}`, extra);
  const cookieOf = (r: RouteResult) => r.cookies.get(GUEST_COOKIE);
  const bytesOf = (r: RouteResult) => r.body as Uint8Array;

  describe("headers", () => {
    it("never caches, never indexes and sends no referrer: on pages, files and errors", async () => {
      const { token, fx } = await setup();
      const responses = [
        await home(token),
        await doc(token, fx.pages.rules.slug),
        await file(token, fx.files.pageShared.id),
        await home("x".repeat(43)),
        await file(token, "nope"),
      ];
      for (const r of responses) {
        expect(r.res.headers.get("cache-control")).toBe("no-store");
        expect(r.res.headers.get("x-robots-tag")).toBe(
          "noindex, nofollow, noarchive",
        );
        expect(r.res.headers.get("referrer-policy")).toBe("same-origin");
        expect(r.res.headers.get("x-frame-options")).toBe("DENY");
        expect(r.res.headers.get("x-content-type-options")).toBe("nosniff");
      }
    });
  });

  describe("start page", () => {
    it("shows what the link covers, in the link's language, without a login", async () => {
      const { token } = await setup();
      const r = await home(token);
      expect(r.res.status).toBe(200);
      expect(r.res.headers.get("content-type")).toContain("text/html");
      expect(r.html).toContain('<html lang="de"');
      for (const text of ["Haus Muster", "Notfall Sanitär", "Boiler"])
        expect(r.html).toContain(text);
      for (const text of [SECRET_TEXT, "Privat Notfall", "HINT-INTERN"])
        expect(r.html).not.toContain(text);
      expect(r.html).not.toContain(m.guest_confidential({}, { locale: "de" }));
    });

    it("warns about secrets when the link includes them", async () => {
      const { token } = await setup({ includeSecrets: true });
      const { html } = await home(token);
      expect(html).toContain(m.guest_confidential({}, { locale: "de" }));
      expect(html).toContain(SECRET_TEXT);
    });

    it("counts a visit at most every ten minutes", async () => {
      const { token } = await setup();
      await home(token);
      await home(token);
      const row = () => test.db.select().from(guestLinks).get()!;
      expect(row().viewCount).toBe(1);
      expect(row().lastViewedAt).not.toBeNull();
    });
  });

  describe("a link that is not open", () => {
    it("answers every kind of dead link alike: unknown, malformed, revoked, expired, scheduled, replaced", async () => {
      const { call, mk, token, fx } = await setup();
      const revoked = await mk();
      await call("DELETE", `/api/v1/guest-links/${revoked.id}`);
      const expired = await mk();
      test.db
        .update(guestLinks)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(guestLinks.id, expired.id))
        .run();
      const scheduled = await mk({
        startsAt: new Date(Date.now() + DAY).toISOString(),
      });
      const replaced = await mk();
      await call("POST", `/api/v1/guest-links/${replaced.id}/rotate`);
      const closed = await mk({ pin: "4711" });
      test.db
        .update(guestLinks)
        .set({ pinFailures: MAX_PIN_FAILURES })
        .where(eq(guestLinks.id, closed.id))
        .run();
      const dead = [
        "x".repeat(43),
        "short",
        "..%2f..%2fetc",
        revoked.token,
        expired.token,
        scheduled.token,
        replaced.token,
        closed.token,
      ];
      const seen = new Set<string>();
      for (const t of dead) {
        for (const r of [
          await home(t),
          await doc(t, fx.pages.rules.slug),
          await file(t, fx.files.pageShared.id),
        ]) {
          expect([r.res.status, r.html.includes(GONE)], t).toEqual([404, true]);
          seen.add(`${r.res.status}|${r.res.headers.get("cache-control")}`);
        }
      }
      expect(seen.size).toBe(1);
      expect((await home(token)).res.status).toBe(200);
    });

    it("reopens when the expiry is extended", async () => {
      const { token, id, update } = await setup();
      test.db
        .update(guestLinks)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(guestLinks.id, id))
        .run();
      expect((await home(token)).res.status).toBe(404);
      await update(id, {
        expiresAt: new Date(Date.now() + DAY).toISOString(),
      });
      expect((await home(token)).res.status).toBe(200);
    });

    it("opens exactly at its start", async () => {
      const { mk } = await setup();
      const soon = await mk({
        startsAt: new Date(Date.now() + 60_000).toISOString(),
      });
      expect((await home(soon.token)).res.status).toBe(404);
      test.db
        .update(guestLinks)
        .set({ startsAt: new Date(Date.now() - 1) })
        .where(eq(guestLinks.id, soon.id))
        .run();
      expect((await home(soon.token)).res.status).toBe(200);
    });
  });

  describe("PIN gate", () => {
    it("shows nothing but the PIN form before the PIN is entered", async () => {
      const { token, fx } = await setup({ pin: "4711" });
      for (const r of [
        await home(token),
        await doc(token, fx.pages.rules.slug),
      ]) {
        expect(r.html).toContain(LOCKED);
        expect(r.html).not.toContain("Haus Muster");
        expect(r.html).not.toContain("Schuhe aus");
      }
      expect((await file(token, fx.files.pageShared.id)).res.status).toBe(404);
    });

    it("rejects a wrong PIN without a cookie and says nothing more", async () => {
      const { token } = await setup({ pin: "4711" });
      const r = await unlock(token, "0000");
      expect(r.res.status).toBe(400);
      expect(r.html).toContain(m.guest_pin_wrong({}, { locale: "de" }));
      expect(cookieOf(r)).toBeUndefined();
    });

    it("accepts the right PIN: a cookie scoped to this link, then the content", async () => {
      const { token, fx } = await setup({ pin: "4711" });
      const r = await unlock(token, "4711");
      expect(r.res.status).toBe(303);
      expect(r.res.headers.get("location")).toBe(`/g/${token}`);
      const cookie = cookieOf(r)!;
      expect(cookie).toBeTruthy();
      expect(r.cookies.options(GUEST_COOKIE)).toMatchObject({
        path: `/g/${token}`,
        httpOnly: true,
        sameSite: "lax",
      });
      expect((await home(token, { cookie })).html).toContain("Haus Muster");
      expect(
        (await doc(token, fx.pages.rules.slug, { cookie })).html,
      ).toContain("Schuhe aus");
      expect(
        (await file(token, fx.files.pageShared.id, { cookie })).res.status,
      ).toBe(200);
    });

    it("redirects back to the page it was posted from", async () => {
      const { token, fx } = await setup({ pin: "4711" });
      const r = await doc(token, fx.pages.rules.slug, {
        form: { pin: "4711" },
      });
      expect(r.res.headers.get("location")).toBe(
        `/g/${token}/docs/${fx.pages.rules.slug}`,
      );
    });

    it("does not carry over to another link, a changed PIN or a forged cookie", async () => {
      const { token, mk, id, update } = await setup({ pin: "4711" });
      const other = await mk({ pin: "4711" });
      const cookie = cookieOf(await unlock(token, "4711"))!;
      expect((await home(other.token, { cookie })).html).toContain(LOCKED);
      for (const forged of [`${cookie}0`, "9999999999999.abc"])
        expect((await home(token, { cookie: forged })).html).toContain(LOCKED);
      await update(id, { pin: "4711" });
      expect((await home(token, { cookie })).html).toContain(LOCKED);
    });

    it("ignores the PIN form on a link without PIN", async () => {
      const { token } = await setup();
      const r = await unlock(token, "4711");
      expect(r.res.status).toBe(303);
      expect(cookieOf(r)).toBeUndefined();
    });

    it("limits wrong guesses per link and address, and answers limited", async () => {
      const { token } = await setup({ pin: "4711" });
      for (let i = 0; i < 5; i += 1) {
        expect((await unlock(token, "0000")).res.status).toBe(400);
      }
      const limited = await unlock(token, "4711");
      expect(limited.res.status).toBe(429);
      expect(limited.html).toContain(m.guest_pin_limited({}, { locale: "de" }));
      expect(cookieOf(limited)).toBeUndefined();
      // Another address has its own budget and the right PIN gets in.
      const elsewhere = await unlock(token, "4711", "198.51.100.5");
      expect(elsewhere.res.status).toBe(303);
      expect(cookieOf(elsewhere)).toBeTruthy();
    });

    it("closes the link for good after too many wrong PINs, until a member sets a PIN", async () => {
      const { token, id, update } = await setup({ pin: "4711" });
      test.db
        .update(guestLinks)
        .set({ pinFailures: MAX_PIN_FAILURES - 1 })
        .run();
      await unlock(token, "0000");
      expect((await home(token)).res.status).toBe(404);
      expect((await unlock(token, "4711", "198.51.100.8")).res.status).toBe(
        404,
      );
      await update(id, { pin: "4711" });
      expect((await home(token)).html).toContain(LOCKED);
    });
  });

  describe("pages", () => {
    it("serves a shared page with links pointing back into the link", async () => {
      const { token, fx } = await setup();
      const r = await doc(token, fx.pages.howto.slug);
      expect(r.res.status).toBe(200);
      expect(r.html).toContain("Kaffeemaschine");
      expect(r.html).toContain(`/g/${token}/docs/hausregeln`);
      expect(r.html).toContain(`/g/${token}/files/${fx.files.pageShared.id}`);
      expect(r.html).not.toContain("{token}");
      expect(r.html).not.toContain(fx.files.pagePrivate.id);
    });

    it("answers 404 for pages the link does not share, and nothing more", async () => {
      const { token, fx } = await setup();
      for (const slug of [
        fx.pages.hiddenRules.slug,
        fx.pages.hiddenGeneral.slug,
        fx.pages.general.slug,
        "nope",
      ]) {
        const r = await doc(token, slug);
        expect([r.res.status, r.html.includes(NO_PAGE)], slug).toEqual([
          404,
          true,
        ]);
        expect(r.html).not.toContain("Nur für uns");
      }
    });

    it("keeps secret blocks out unless the link includes them", async () => {
      const { token, fx, mk } = await setup();
      const plain = await doc(token, fx.pages.emergency.slug);
      expect(plain.html).not.toContain(SECRET_TEXT);
      const full = await mk({ includeSecrets: true });
      const secret = await doc(full.token, fx.pages.emergency.slug);
      expect(secret.html).toContain(SECRET_TEXT);
    });
  });

  describe("files", () => {
    it("serves an image inline with the safe file headers", async () => {
      const { token, fx } = await setup();
      const r = await file(token, fx.files.pageShared.id);
      expect(r.res.status).toBe(200);
      expect(r.res.headers.get("content-type")).toBe("image/png");
      expect(r.res.headers.get("content-disposition")).toMatch(/^inline;/);
      expect(r.res.headers.get("content-security-policy")).toContain(
        "default-src 'none'",
      );
      expect(r.res.headers.get("cross-origin-resource-policy")).toBe(
        "same-origin",
      );
      expect(bytesOf(r)[0]).toBe(0x89);
    });

    it("serves a PDF of a visible hint", async () => {
      const { token, fx } = await setup();
      const r = await file(token, fx.hintFiles.shared.id);
      expect(r.res.status).toBe(200);
      expect(r.res.headers.get("content-type")).toBe("application/pdf");
    });

    it("answers 404 for everything the link does not share", async () => {
      const { token, fx, mk } = await setup();
      const denied = [
        fx.files.pagePrivate.id,
        fx.files.onHiddenPage.id,
        fx.files.onContact.id,
        fx.hintFiles.private.id,
        fx.hintFiles.onPrivateHint.id,
        "nope",
        "../../etc/passwd",
      ];
      for (const id of denied) {
        const r = await file(token, id);
        expect(r.res.status, id).toBe(404);
      }
      const noDevices = await mk({ sections: ["rules", "howto"] });
      expect(
        (await file(noDevices.token, fx.hintFiles.shared.id)).res.status,
      ).toBe(404);
    });

    it("does not serve what was shared when the page is hidden afterwards", async () => {
      const { token, fx } = await setup();
      test.db.$client.exec(
        `update doc_pages set guest_visible = 0 where id = '${fx.pages.howto.id}'`,
      );
      expect((await file(token, fx.files.pageShared.id)).res.status).toBe(404);
    });
  });

  describe("rate limits", () => {
    it("blocks an address that presents too many unknown tokens, but not other addresses", async () => {
      const { token } = await setup();
      for (let i = 0; i < SHARE_MISSES_PER_WINDOW; i += 1) {
        expect((await home("x".repeat(43))).res.status).toBe(404);
      }
      const blocked = await home(token);
      expect(blocked.res.status).toBe(429);
      expect((await home(token, { ip: "198.51.100.9" })).res.status).toBe(200);
    });

    it("expired links do not count as guesses", async () => {
      const { call, mk } = await setup();
      const old = await mk();
      await call("DELETE", `/api/v1/guest-links/${old.id}`);
      for (let i = 0; i < SHARE_MISSES_PER_WINDOW + 5; i += 1) {
        expect((await home(old.token)).res.status).toBe(404);
      }
    });

    it("limits the requests of one address", async () => {
      const { token } = await setup();
      let last = 200;
      for (let i = 0; i < SHARE_REQUESTS_PER_MINUTE + 1; i += 1) {
        last = (await file(token, "nope")).res.status;
      }
      expect(last).toBe(429);
    });
  });
});
