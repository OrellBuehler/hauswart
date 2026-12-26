import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE } from "#lib/api/constants.ts";
import { CHALLENGE_LIFETIME_MS } from "#lib/server/auth/passkey-challenges.ts";
import { MAX_PASSKEYS } from "#lib/server/auth/passkeys.ts";
import { validateSessionToken } from "#lib/server/auth/sessions.ts";
import { totpCode, totpStep } from "#lib/server/auth/totp.ts";
import { authEvents, passkeys } from "#lib/server/db.ts";
import { createCaller, errorCode } from "#lib/testing/api.ts";
import {
  createTestUser,
  loginTestUser,
  type TestUser,
} from "#lib/testing/auth.ts";
import { TestAuthenticator } from "#lib/testing/authenticator.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { callRoute } from "#lib/testing/route.ts";
import { POST as passkeyLogin } from "../../auth/passkey/+server";
import { POST as loginOptions } from "../../auth/passkey/options/+server";

const NOW = Date.UTC(2026, 5, 1, 10, 0, 0);

type Options = { options: Record<string, unknown> };
type Passkey = { id: string; name: string; lastUsedAt: string | null };

describe("passkeys", () => {
  const ctx = useTestDB();
  let alice: TestUser;
  let session: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    alice = await createTestUser({ username: "alice", displayName: "Alice" });
    session = loginTestUser(alice).token;
  });
  afterEach(() => vi.useRealTimers());

  const as = (token = session) => createCaller({ session: token });
  const startAdding = async (token = session) =>
    (
      (
        await as(token)("POST", "/api/v1/me/passkeys/options", {
          json: { currentPassword: alice.password },
        })
      ).body as Options
    ).options;
  const save = (credential: unknown, name = "Phone", token = session) =>
    as(token)("POST", "/api/v1/me/passkeys", { json: { name, credential } });
  async function add(device = new TestAuthenticator(), name = "Phone") {
    const r = await save(device.create(await startAdding()), name);
    expect(r.res.status).toBe(201);
    return { device, passkey: r.body as Passkey };
  }
  const list = async (token = session) =>
    (
      (await as(token)("GET", "/api/v1/me/security")).body as {
        passkeys: Passkey[];
      }
    ).passkeys;

  const startSignIn = async () =>
    (
      (
        await callRoute(loginOptions, {
          url: "http://localhost/api/v1/auth/passkey/options",
          method: "POST",
        })
      ).body as Options
    ).options;
  const signIn = (credential: unknown, extra = {}) =>
    callRoute(passkeyLogin, {
      url: "http://localhost/api/v1/auth/passkey",
      json: { credential },
      ...extra,
    });

  it("asks the browser for a passkey that needs no name and that its owner unlocks", async () => {
    const options = await startAdding();
    expect(options).toMatchObject({
      rp: { id: "localhost", name: "hauswart" },
      user: { name: "alice", displayName: "Alice" },
      authenticatorSelection: {
        residentKey: "required",
        userVerification: "required",
      },
      attestation: "none",
      excludeCredentials: [],
    });
    const { device } = await add();
    expect((await startAdding()).excludeCredentials).toMatchObject([
      { id: device.id, type: "public-key" },
    ]);
  });

  it("adds, lists and removes them", async () => {
    const { passkey } = await add(new TestAuthenticator(true), " Phone ");
    expect(passkey).toEqual({
      id: expect.any(String),
      name: "Phone",
      backedUp: true,
      lastUsedAt: null,
      createdAt: expect.any(String),
    });
    expect(await list()).toEqual([passkey]);
    const path = `/api/v1/me/passkeys/${passkey.id}`;
    expect((await as()("DELETE", path)).res.status).toBe(204);
    expect((await as()("DELETE", path)).res.status).toBe(404);
    expect(await list()).toEqual([]);
    expect(
      ctx.db
        .select()
        .from(authEvents)
        .all()
        .map((e) => e.type),
    ).toEqual(["passkey_added", "passkey_removed"]);
  });

  it("needs the password before one is added", async () => {
    const r = await as()("POST", "/api/v1/me/passkeys/options", {
      json: { currentPassword: "nope" },
    });
    expect([r.res.status, errorCode(r)]).toEqual([400, "invalid_request"]);
  });

  it("signs in with nothing but the passkey, also with two-step sign-in", async () => {
    const { device } = await add();
    const json = { currentPassword: alice.password };
    const setup = await as()("POST", "/api/v1/me/two-factor/setup", { json });
    const { secret } = setup.body as { secret: string };
    await as()("POST", "/api/v1/me/two-factor/enable", {
      json: { code: totpCode(secret, totpStep(NOW)) },
    });

    const options = await startSignIn();
    expect(options).toMatchObject({
      rpId: "localhost",
      userVerification: "required",
    });
    expect(options.allowCredentials ?? []).toEqual([]);
    const r = await signIn(device.get(options), { session });
    expect(r.res.status).toBe(200);
    expect(r.body).toMatchObject({ user: { username: "alice" } });
    const token = r.cookies.get(SESSION_COOKIE)!;
    expect(validateSessionToken(token)?.user.id).toBe(alice.id);
    expect(validateSessionToken(session), "replaced").toBeNull();
    expect((await list(token))[0].lastUsedAt).toBe(new Date(NOW).toISOString());
  });

  it("refuses a sign-in that is replayed, late, for another site, not unlocked or not signed by the key", async () => {
    const { device } = await add();
    const used = device.get(await startSignIn());
    expect((await signIn(used)).res.status).toBe(200);

    const late = device.get(await startSignIn());
    vi.setSystemTime(Date.now() + CHALLENGE_LIFETIME_MS);
    const forged = Object.assign(new TestAuthenticator(), { id: device.id });
    const cases = {
      replayed: used,
      late,
      "made up challenge": device.get({ challenge: "bWFkZS11cA" }),
      "another origin": device.get(await startSignIn(), {
        origin: "https://evil.example",
      }),
      "another site": device.get(await startSignIn(), { rpId: "evil.example" }),
      "not unlocked": device.get(await startSignIn(), { userVerified: false }),
      "another key": forged.get(await startSignIn()),
      "unknown passkey": new TestAuthenticator().get(await startSignIn()),
      "a challenge for adding one": device.get(await startAdding()),
    };
    for (const [name, credential] of Object.entries(cases)) {
      const r = await signIn(credential);
      expect([name, r.res.status, errorCode(r)]).toEqual([
        name,
        401,
        "invalid_credentials",
      ]);
      expect(r.cookies.get(SESSION_COOKIE)).toBeUndefined();
    }
  });

  it("refuses a copy of a key whose counter went back", async () => {
    const { device } = await add();
    device.counter = 5;
    expect((await signIn(device.get(await startSignIn()))).res.status).toBe(
      200,
    );
    device.counter = 4;
    expect((await signIn(device.get(await startSignIn()))).res.status).toBe(
      401,
    );
  });

  it("refuses a sign-in posted by another site", async () => {
    const { device } = await add();
    const r = await signIn(device.get(await startSignIn()), {
      origin: "https://evil.example",
    });
    expect([r.res.status, errorCode(r)]).toEqual([403, "csrf_failed"]);
  });

  it("refuses to add one that is replayed, not unlocked, or was started by somebody else", async () => {
    const options = await startAdding();
    expect(
      (await save(new TestAuthenticator().create(options))).res.status,
    ).toBe(201);
    const bob = loginTestUser(await createTestUser({ username: "bob" })).token;
    const results = [
      await save(new TestAuthenticator().create(options)),
      await save(
        new TestAuthenticator().create(await startAdding(), {
          userVerified: false,
        }),
      ),
      await save(
        new TestAuthenticator().create(await startAdding()),
        "Phone",
        bob,
      ),
      await save(new TestAuthenticator().create(await startSignIn())),
      await save({ id: "x" }),
    ];
    for (const r of results) {
      expect([r.res.status, errorCode(r)]).toEqual([400, "invalid_request"]);
    }
    expect(ctx.db.select().from(passkeys).all()).toHaveLength(1);
  });

  it("keeps each passkey with one person, and other people's invisible", async () => {
    const { device, passkey } = await add();
    const again = await save(device.create(await startAdding()));
    expect([again.res.status, errorCode(again)]).toEqual([409, "conflict"]);
    const bob = loginTestUser(await createTestUser({ username: "bob" })).token;
    expect(await list(bob)).toEqual([]);
    const r = await as(bob)("DELETE", `/api/v1/me/passkeys/${passkey.id}`);
    expect(r.res.status).toBe(404);
    expect(await list()).toHaveLength(1);
  });

  it("has a limit per person", async () => {
    for (let i = 0; i < MAX_PASSKEYS; i++) await add();
    const r = await save(new TestAuthenticator().create(await startAdding()));
    expect(r.res.status).toBe(409);
  });

  it("go with an administrator's password reset", async () => {
    const { device } = await add();
    const admin = await createTestUser({ role: "admin" });
    await as(loginTestUser(admin).token)("PATCH", `/api/v1/users/${alice.id}`, {
      json: { password: "a-brand-new-password" },
    });
    expect((await signIn(device.get(await startSignIn()))).res.status).toBe(
      401,
    );
  });
});
