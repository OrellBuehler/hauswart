import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "#lib/api/constants.ts";
import {
  apiTokens,
  authEvents,
  recoveryCodes,
  sessions,
  twoFactor,
} from "#lib/server/db.ts";
import {
  MAX_FAILURES_PER_USER_IP,
  MAX_SECOND_FACTOR_FAILURES,
  SECOND_FACTOR_WINDOW_MS,
} from "#lib/server/auth/rate-limit.ts";
import { totpCode, totpStep } from "#lib/server/auth/totp.ts";
import { resetTwoFactorOf } from "#lib/server/auth/two-factor.ts";
import { createCaller, errorCode, errorDetailCode } from "#lib/testing/api.ts";
import {
  createTestUser,
  loginTestUser,
  type TestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { callRoute, type RouteResult } from "#lib/testing/route.ts";
import { POST as login } from "../../auth/login/+server";
import { POST as issueToken } from "../../auth/token/+server";

const NOW = Date.UTC(2026, 5, 1, 10, 0, 0);
const STEP = 30_000;

type Security = {
  twoFactor: {
    enabled: boolean;
    enabledAt: string | null;
    recoveryCodesLeft: number;
  };
};
const fieldErrors = (r: { body: unknown }) =>
  Object.keys(
    (
      r.body as {
        error: { details?: { body?: { fieldErrors?: object } } };
      }
    ).error.details?.body?.fieldErrors ?? {},
  );
const formError = (r: { body: unknown }) =>
  (r.body as { error: { details: { body: { formErrors: string[] } } } }).error
    .details.body.formErrors[0];

describe("two-step sign-in", () => {
  const ctx = useTestDB();
  let alice: TestUser;
  let session: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    alice = await createTestUser({ username: "alice", locale: "en" });
    session = loginTestUser(alice).token;
  });
  afterEach(() => vi.useRealTimers());

  const api = (
    path: string,
    json: unknown,
    as = session,
  ): Promise<RouteResult> =>
    createCaller({ session: as })("POST", `/api/v1/me/${path}`, { json });
  const security = async () =>
    (await createCaller({ session })("GET", "/api/v1/me/security"))
      .body as Security;
  const withPassword = { currentPassword: "" };
  beforeEach(() => {
    withPassword.currentPassword = alice.password;
  });

  const codeNow = (secret: string, offset = 0) =>
    totpCode(secret, totpStep(Date.now()) + offset);
  const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);

  async function turnOn() {
    const { secret } = (await api("two-factor/setup", withPassword)).body as {
      secret: string;
    };
    const r = await api("two-factor/enable", { code: codeNow(secret) });
    expect(r.res.status).toBe(200);
    wait(STEP);
    const { recoveryCodes: codes } = r.body as { recoveryCodes: string[] };
    return { secret, codes };
  }

  const signIn = (json: Record<string, unknown>, extra = {}) =>
    callRoute(login, {
      url: "http://localhost/api/v1/auth/login",
      json: { username: "alice", ...json },
      ...extra,
    });
  const phoneSignIn = (json: Record<string, unknown>) =>
    callRoute(issueToken, {
      url: "http://localhost/api/v1/auth/token",
      json: { username: "alice", deviceName: "phone", ...json },
      origin: null,
    });

  it("is off until a code of the new secret is confirmed", async () => {
    const { password } = alice;
    const setup = await api("two-factor/setup", withPassword);
    expect(setup.res.status).toBe(200);
    const { secret, uri } = setup.body as { secret: string; uri: string };
    expect(uri).toContain(secret);
    expect((await signIn({ password })).res.status).toBe(200);
    const wrong = await api("two-factor/enable", { code: "000000" });
    expect([wrong.res.status, fieldErrors(wrong)]).toEqual([400, ["code"]]);
    expect((await security()).twoFactor.enabled).toBe(false);

    const code = codeNow(secret);
    const on = await api("two-factor/enable", {
      code: `${code.slice(0, 3)} ${code.slice(3)}`,
    });
    const codes = (on.body as { recoveryCodes: string[] }).recoveryCodes;
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^([a-z2-7]{4}-){3}[a-z2-7]{4}$/);
    expect((await security()).twoFactor).toEqual({
      enabled: true,
      enabledAt: new Date(NOW).toISOString(),
      recoveryCodesLeft: 10,
    });
  });

  it("stores neither the secret nor the recovery codes in the clear", async () => {
    const { secret, codes } = await turnOn();
    const stored = JSON.stringify([
      ctx.db.select().from(twoFactor).all(),
      ctx.db.select().from(recoveryCodes).all(),
    ]);
    expect(stored).not.toContain(secret);
    for (const c of codes) {
      expect(stored).not.toContain(c);
      expect(stored).not.toContain(c.replaceAll("-", ""));
    }
  });

  it("replaces the secret when set up again, but not once it is on", async () => {
    const first = (await api("two-factor/setup", withPassword)).body as {
      secret: string;
    };
    const second = (await api("two-factor/setup", withPassword)).body as {
      secret: string;
    };
    const old = await api("two-factor/enable", { code: codeNow(first.secret) });
    expect(old.res.status).toBe(400);
    const now = await api("two-factor/enable", {
      code: codeNow(second.secret),
    });
    expect(now.res.status).toBe(200);
    for (const r of [
      await api("two-factor/setup", withPassword),
      await api("two-factor/enable", { code: codeNow(second.secret) }),
    ]) {
      expect([r.res.status, errorCode(r)]).toEqual([409, "conflict"]);
    }
  });

  it("asks for the code after the right password only, and starts no session before", async () => {
    const { secret } = await turnOn();
    const before = ctx.db.select().from(sessions).all().length;
    const asked = await signIn({ password: alice.password });
    expect([
      asked.res.status,
      errorCode(asked),
      errorDetailCode(asked),
    ]).toEqual([400, "invalid_request", "second_factor_required"]);
    expect(asked.cookies.get(SESSION_COOKIE)).toBeUndefined();
    const guess = await signIn({ password: "wrong", code: codeNow(secret) });
    expect([guess.res.status, errorCode(guess)]).toEqual([
      401,
      "invalid_credentials",
    ]);
    const wrong = await signIn({ password: alice.password, code: "000000" });
    expect([wrong.res.status, errorDetailCode(wrong)]).toEqual([
      400,
      "second_factor_invalid",
    ]);
    expect(ctx.db.select().from(sessions).all()).toHaveLength(before);

    const r = await signIn({ password: alice.password, code: codeNow(secret) });
    expect(r.res.status).toBe(200);
    expect(r.cookies.get(SESSION_COOKIE)).toBeTruthy();
  });

  it("takes a code once", async () => {
    const { secret } = await turnOn();
    const code = codeNow(secret);
    const { password } = alice;
    expect((await signIn({ password, code })).res.status).toBe(200);
    expect(errorDetailCode(await signIn({ password, code }))).toBe(
      "second_factor_invalid",
    );
    // An older code that was never used is gone too.
    expect(
      errorDetailCode(await signIn({ password, code: codeNow(secret, -1) })),
    ).toBe("second_factor_invalid");
    wait(STEP);
    expect((await signIn({ password, code: codeNow(secret) })).res.status).toBe(
      200,
    );
  });

  it("takes each recovery code once, however it is typed", async () => {
    const { codes } = await turnOn();
    const { password } = alice;
    const typed = ` ${codes[3].toUpperCase().replaceAll("-", " ")} `;
    expect((await signIn({ password, code: typed })).res.status).toBe(200);
    expect(errorDetailCode(await signIn({ password, code: codes[3] }))).toBe(
      "second_factor_invalid",
    );
    expect((await security()).twoFactor.recoveryCodesLeft).toBe(9);
    expect(
      ctx.db
        .select()
        .from(authEvents)
        .all()
        .map((e) => e.type),
    ).toContain("recovery_code_used");
  });

  it("does not take another person's codes", async () => {
    const { codes } = await turnOn();
    const bob = await createTestUser({ username: "bob" });
    const bobs = loginTestUser(bob).token;
    const setup = await api("two-factor/setup", withPassword, bobs);
    const { secret } = setup.body as { secret: string };
    await api("two-factor/enable", { code: codeNow(secret) }, bobs);
    wait(STEP);
    for (const code of [codes[0], codeNow(secret, 0)]) {
      const r = await callRoute(login, {
        url: "http://localhost/api/v1/auth/login",
        json: {
          username: code === codes[0] ? "bob" : "alice",
          password: bob.password,
          code,
        },
      });
      expect(errorDetailCode(r)).toBe("second_factor_invalid");
    }
  });

  describe("in the apps", () => {
    it("asks a new app for the code, in the same way", async () => {
      const { secret } = await turnOn();
      const { password } = alice;
      const asked = await phoneSignIn({ password });
      expect(errorDetailCode(asked)).toBe("second_factor_required");
      expect(ctx.db.select().from(apiTokens).all()).toHaveLength(0);
      const r = await phoneSignIn({ password, code: codeNow(secret) });
      expect(r.res.status).toBe(201);
    });

    it("tells a released app, in the person's language, to type the code behind the password", async () => {
      const { secret } = await turnOn();
      const { password } = alice;
      // Released apps show the first form error of a 400 as it is.
      expect(formError(await phoneSignIn({ password }))).toMatch(
        /6 digits .* behind your password/,
      );
      const wrong = await phoneSignIn({ password: `${password}000000` });
      expect(errorDetailCode(wrong)).toBe("second_factor_invalid");
      const r = await phoneSignIn({ password: password + codeNow(secret) });
      expect(r.res.status).toBe(201);
    });

    it("takes no digits behind the password of an account without it", async () => {
      const r = await phoneSignIn({ password: `${alice.password}123456` });
      expect([r.res.status, errorCode(r)]).toEqual([
        401,
        "invalid_credentials",
      ]);
    });

    it("checks a password that ends in six digits as often for an unknown user as for a known one", async () => {
      const verify = vi.spyOn(Bun.password, "verify");
      try {
        await signIn({ password: "wrong123456" });
        const known = verify.mock.calls.length;
        await signIn({ username: "nobody", password: "wrong123456" });
        expect(verify.mock.calls.length - known).toBe(known);
      } finally {
        verify.mockRestore();
      }
    });

    it("keeps devices and browsers signed in when it is turned on", async () => {
      const r = await phoneSignIn({ password: alice.password });
      const { token } = r.body as { token: string };
      await turnOn();
      const me = await createCaller({ bearer: token })(
        "GET",
        "/api/v1/auth/me",
      );
      expect(me.res.status).toBe(200);
      expect((await security()).twoFactor.enabled).toBe(true);
    });
  });

  it("allows ten wrong codes an hour, from all addresses together, and is not reset by the password", async () => {
    const { secret } = await turnOn();
    const { password } = alice;
    for (let i = 0; i < MAX_SECOND_FACTOR_FAILURES; i++) {
      const ip = `198.51.100.${i % 3}`;
      const r = await signIn({ password, code: "000000" }, { ip });
      expect(errorDetailCode(r)).toBe("second_factor_invalid");
      await signIn({ password }, { ip });
    }
    const blocked = await signIn(
      { password, code: codeNow(secret) },
      { ip: "198.51.100.77" },
    );
    expect([blocked.res.status, errorCode(blocked)]).toEqual([
      429,
      "rate_limited",
    ]);
    wait(SECOND_FACTOR_WINDOW_MS);
    expect((await signIn({ password, code: codeNow(secret) })).res.status).toBe(
      200,
    );
  });

  it("needs the password for every change, within the failure budget of sign-in", async () => {
    await turnOn();
    const paths = ["disable", "recovery-codes", "setup"];
    for (let i = 0; i < MAX_FAILURES_PER_USER_IP; i++) {
      const r = await api(`two-factor/${paths[i % 3]}`, {
        currentPassword: "nope",
      });
      expect([r.res.status, fieldErrors(r)]).toEqual([
        400,
        ["currentPassword"],
      ]);
    }
    const r = await api("two-factor/disable", withPassword);
    expect(r.res.status).toBe(429);
    expect((await security()).twoFactor.enabled).toBe(true);
  });

  it("replaces the recovery codes", async () => {
    const off = await api("two-factor/recovery-codes", withPassword);
    expect(off.res.status).toBe(409);
    const { codes } = await turnOn();
    const r = await api("two-factor/recovery-codes", withPassword);
    const fresh = (r.body as { recoveryCodes: string[] }).recoveryCodes;
    expect(fresh).toHaveLength(10);
    const { password } = alice;
    expect(errorDetailCode(await signIn({ password, code: codes[0] }))).toBe(
      "second_factor_invalid",
    );
    expect((await signIn({ password, code: fresh[0] })).res.status).toBe(200);
  });

  it("can be turned off, which deletes the secret and the codes", async () => {
    await turnOn();
    const r = await api("two-factor/disable", withPassword);
    expect(r.res.status).toBe(204);
    expect(ctx.db.select().from(twoFactor).all()).toHaveLength(0);
    expect(ctx.db.select().from(recoveryCodes).all()).toHaveLength(0);
    expect((await signIn({ password: alice.password })).res.status).toBe(200);
    expect(
      ctx.db
        .select()
        .from(authEvents)
        .all()
        .map((e) => [e.type, e.userId]),
    ).toEqual([
      ["two_factor_enabled", alice.id],
      ["two_factor_disabled", alice.id],
    ]);
  });

  describe("when the app and the codes are lost", () => {
    const NEW_PASSWORD = "a-brand-new-password";
    const reset = async (as: TestUser, target: TestUser, own?: string) =>
      createCaller({ session: own ?? loginTestUser(as).token })(
        "PATCH",
        `/api/v1/users/${target.id}`,
        { json: { password: NEW_PASSWORD } },
      );

    it("an administrator's password reset turns it off", async () => {
      await turnOn();
      const admin = await createTestUser({ role: "admin" });
      expect((await reset(admin, alice)).res.status).toBe(200);
      expect((await signIn({ password: NEW_PASSWORD })).res.status).toBe(200);
    });

    it("but not when administrators reset their own password", async () => {
      alice = await createTestUser({ username: "root", role: "admin" });
      withPassword.currentPassword = alice.password;
      session = loginTestUser(alice).token;
      await turnOn();
      expect((await reset(alice, alice, session)).res.status).toBe(200);
      const r = await signIn({ username: "root", password: NEW_PASSWORD });
      expect(errorDetailCode(r)).toBe("second_factor_required");
    });

    it("the server's setting turns it off for one user", async () => {
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      await turnOn();
      resetTwoFactorOf(ctx.db, "nobody");
      expect(warn).toHaveBeenCalledOnce();
      warn.mockRestore();
      expect((await security()).twoFactor.enabled).toBe(true);
      resetTwoFactorOf(ctx.db, "Alice");
      expect((await security()).twoFactor.enabled).toBe(false);
      resetTwoFactorOf(ctx.db, "alice");
      expect((await signIn({ password: alice.password })).res.status).toBe(200);
    });
  });
});
