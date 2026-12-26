import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { purgeStaleCredentials } from "#lib/server/auth/purge.ts";
import {
  purgeExpiredSessions,
  SESSION_MAX_LIFETIME_MS,
  validateSessionToken,
} from "#lib/server/auth/sessions.ts";
import { pushSubscriptions, sessions } from "#lib/server/db.ts";
import { vapidPublicKey } from "#lib/server/push/crypto.ts";
import { MAX_PUSH_DEVICES } from "#lib/server/push/subscriptions.ts";
import { createCaller, errorCode } from "#lib/testing/api.ts";
import {
  createTestUser,
  loginTestUser,
  TEST_PASSWORD,
  type TestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { fakePushBrowser } from "#lib/testing/push.ts";

const URL = "/api/v1/me/push-devices";
const { keys } = fakePushBrowser();

const subscription = (name = "phone", over = {}) => ({
  endpoint: `https://push.example.org/${name}`,
  keys,
  label: "Chrome, Android",
  ...over,
});

interface Device {
  id: string;
  label: string;
  lastSentAt: string | null;
}

describe("push devices API", () => {
  const test = useTestDB();
  const signIn = (user: TestUser) => {
    const { token } = loginTestUser(user);
    return { token, call: createCaller({ session: token }) };
  };
  const as = async () => {
    const user = await createTestUser();
    return { user, ...signIn(user) };
  };
  type Call = ReturnType<typeof createCaller>;
  const add = async (call: Call, name?: string) => {
    const r = await call("POST", URL, { json: subscription(name) });
    expect(r.res.status).toBe(201);
    return r.body as Device;
  };
  const ids = async (call: Call) =>
    ((await call("GET", URL)).body as { items: Device[] }).items
      .map((d) => d.id)
      .sort();
  const rows = () => test.db.select().from(pushSubscriptions).all();

  it("lists the key to subscribe with and the person's own devices", async () => {
    const anna = await as();
    const ben = await as();
    expect((await anna.call("GET", URL)).body).toEqual({
      publicKey: vapidPublicKey(),
      items: [],
    });
    const device = await add(anna.call);
    expect(device).toEqual({
      id: expect.any(String),
      label: "Chrome, Android",
      createdAt: expect.any(String),
      lastSentAt: null,
    });
    await add(ben.call, "ben");
    expect(await ids(anna.call)).toEqual([device.id]);
    expect(rows().find((r) => r.id === device.id)?.origin).toBe(
      "http://localhost",
    );
  });

  it("another person's device is not there: 404", async () => {
    const anna = await as();
    const ben = await as();
    const { id } = await add(anna.call);
    for (const [method, path, json] of [
      ["PUT", `${URL}/${id}`, subscription()],
      ["DELETE", `${URL}/${id}`, undefined],
      ["POST", `${URL}/${id}/test`, undefined],
    ] as const) {
      const r = await ben.call(method, path, json ? { json } : {});
      expect(r.res.status, method).toBe(404);
    }
    expect(await ids(anna.call)).toEqual([id]);
  });

  it("a browser has one row: the next person who switches it on takes it over", async () => {
    const anna = await as();
    const ben = await as();
    await add(anna.call);
    const again = await add(anna.call);
    expect(await ids(anna.call)).toEqual([again.id]);
    const bens = await add(ben.call);
    expect(await ids(anna.call)).toEqual([]);
    expect(await ids(ben.call)).toEqual([bens.id]);
  });

  it("renews the address and moves to the new session", async () => {
    const anna = await as();
    const { id } = await add(anna.call);
    const later = signIn(anna.user);
    const r = await later.call("PUT", `${URL}/${id}`, {
      json: subscription("moved"),
    });
    expect(r.res.status).toBe(200);
    expect(rows()).toMatchObject([
      { id, endpoint: "https://push.example.org/moved" },
    ]);
    await anna.call("POST", "/api/v1/auth/logout");
    expect(await ids(later.call)).toEqual([id]);
  });

  it("removes a device, which cannot renew itself afterwards", async () => {
    const { call } = await as();
    const { id } = await add(call);
    expect((await call("DELETE", `${URL}/${id}`)).res.status).toBe(204);
    const r = await call("PUT", `${URL}/${id}`, { json: subscription() });
    expect(r.res.status).toBe(404);
    expect(rows()).toEqual([]);
  });

  it("drops the device renewed longest ago when there are too many", async () => {
    const { call } = await as();
    const added: string[] = [];
    for (let i = 0; i < MAX_PUSH_DEVICES; i += 1) {
      added.push((await add(call, `d${i}`)).id);
    }
    const [stale, ...others] = [added[7]!, ...added.toSpliced(7, 1)];
    test.db
      .update(pushSubscriptions)
      .set({ updatedAt: new Date(1000) })
      .where(eq(pushSubscriptions.id, stale))
      .run();
    const last = await add(call, "last");
    expect(await ids(call)).toEqual([...others, last.id].sort());
  });

  it.each([
    ["an http address", { endpoint: "http://push.example.org/x" }],
    ["no address", { endpoint: "phone" }],
    ["keys that are none", { keys: { p256dh: "AAAA", auth: "AAAA" } }],
    ["an empty label", { label: " " }],
    ["an unknown field", { expirationTime: null }],
  ])("refuses %s", async (_, over) => {
    const { call } = await as();
    const r = await call("POST", URL, { json: subscription("phone", over) });
    expect(r.res.status).toBe(400);
    expect(errorCode(r)).toBe("invalid_request");
  });

  describe("and the session", () => {
    it("signing out switches push off for that browser alone", async () => {
      const anna = await as();
      const other = signIn(anna.user);
      await add(anna.call, "a");
      const kept = await add(other.call, "b");
      await anna.call("POST", "/api/v1/auth/logout");
      expect(await ids(other.call)).toEqual([kept.id]);
    });

    it("a password change switches it off everywhere else", async () => {
      const anna = await as();
      const other = signIn(anna.user);
      const kept = await add(anna.call, "a");
      await add(other.call, "b");
      const r = await anna.call("POST", "/api/v1/me/password", {
        json: {
          currentPassword: TEST_PASSWORD,
          newPassword: "another-horse-battery",
        },
      });
      expect(r.res.status).toBe(204);
      expect(await ids(anna.call)).toEqual([kept.id]);
    });

    it("a session that ran out signs nobody in, but the device keeps its reminders", async () => {
      const anna = await as();
      const { id } = await add(anna.call);
      await as();
      const later = Date.now() + 2 * SESSION_MAX_LIFETIME_MS;
      expect(validateSessionToken(anna.token, later)).toBeNull();
      purgeExpiredSessions(later);
      purgeStaleCredentials(later);
      expect(test.db.select().from(sessions).all()).toHaveLength(1);
      expect(rows().map((r) => r.id)).toEqual([id]);
      expect(validateSessionToken(anna.token, later)).toBeNull();
    });
  });
});
