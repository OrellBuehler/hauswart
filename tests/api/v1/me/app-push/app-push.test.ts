import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCaller, errorCode } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
  type TestUser,
} from "#lib/testing/auth.ts";
import { pushAppDevices, useTestDB } from "#lib/testing/db.ts";

const URL = "/api/v1/me/app-push";
const DEVICES = "/api/v1/me/push-devices";
const phone = (digit = "a", over = {}) => ({
  deviceToken: digit.repeat(64),
  environment: "production",
  remindsItself: false,
  ...over,
});

// The test server sends to a push service of its own (cmd/testserver), which takes everything.
const key = generateKeyPairSync("ec", { namedCurve: "P-256" })
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString();

describe("app push API", () => {
  const test = useTestDB();
  beforeEach(() => {
    vi.stubEnv("HAUSWART_APNS_KEY", key);
    vi.stubEnv("HAUSWART_APNS_KEY_ID", "ABC1234567");
    vi.stubEnv("HAUSWART_APNS_TEAM_ID", "TEAM123456");
  });
  afterEach(() => void vi.unstubAllEnvs());
  const app = (user: TestUser, name = "Annas iPhone") =>
    createCaller({ bearer: createTestToken(user, { name }).token });
  const web = (user: TestUser) =>
    createCaller({ session: loginTestUser(user).token });
  const rows = () => test.db.select().from(pushAppDevices).all();
  const devices = async (user: TestUser) =>
    ((await web(user)("GET", DEVICES)).body as { items: { id: string }[] })
      .items;

  it("is switched on, read, renewed and switched off by the app itself", async () => {
    const anna = await createTestUser();
    const call = app(anna);
    const off = {
      available: true,
      enabled: false,
      remindsItself: false,
      lastSentAt: null,
    };
    expect((await call("GET", URL)).body).toEqual(off);
    const on = await call("POST", URL, { json: phone("A") });
    expect(on.res.status).toBe(201);
    expect(on.body).toEqual({ ...off, enabled: true });
    expect(rows()[0]?.deviceToken).toBe("a".repeat(64));
    const renewed = await call("PUT", URL, {
      json: phone("b", { remindsItself: true }),
    });
    expect(renewed.body).toEqual({
      ...off,
      enabled: true,
      remindsItself: true,
    });
    expect(rows()).toHaveLength(1);
    expect((await call("DELETE", URL)).res.status).toBe(204);
    expect((await call("DELETE", URL)).res.status).toBe(204);
    expect((await call("GET", URL)).body).toEqual(off);
  });

  it("says when the server has no key", async () => {
    for (const name of ["KEY", "KEY_ID", "TEAM_ID"]) {
      vi.stubEnv(`HAUSWART_APNS_${name}`, "");
    }
    const call = app(await createTestUser());
    const on = await call("POST", URL, { json: phone() });
    expect(on.body).toMatchObject({ available: false, enabled: true });
  });

  it("belongs to one app: a phone that changes hands is replaced", async () => {
    const anna = await createTestUser();
    const ben = await createTestUser();
    const first = app(anna);
    await first("POST", URL, { json: phone() });
    const other = app(ben);
    expect((await other("GET", URL)).body).toMatchObject({ enabled: false });
    await other("POST", URL, { json: phone() });
    expect(rows()).toHaveLength(1);
    expect((await first("GET", URL)).body).toMatchObject({ enabled: false });
    expect(errorCode(await first("PUT", URL, { json: phone() }))).toBe(
      "not_found",
    );
  });

  it("is forgotten when the app signs out or the password is reset", async () => {
    const anna = await createTestUser();
    const admin = await createTestUser({ role: "admin" });
    const call = app(anna);
    await call("POST", URL, { json: phone() });
    await app(anna, "Second phone")("POST", URL, { json: phone("b") });
    expect((await call("DELETE", "/api/v1/auth/token")).res.status).toBe(204);
    expect(rows().map((row) => row.deviceToken)).toEqual(["b".repeat(64)]);
    const reset = await web(admin)("PATCH", `/api/v1/users/${anna.id}`, {
      json: { password: "another long password" },
    });
    expect(reset.res.status).toBe(200);
    expect(rows()).toEqual([]);
  });

  it("shows up in the person's devices, where it can be tested and removed", async () => {
    const anna = await createTestUser();
    const ben = await createTestUser();
    const call = app(anna);
    await call("POST", URL, { json: phone() });
    const [device] = await devices(anna);
    expect(device).toMatchObject({ kind: "app", label: "Annas iPhone" });
    expect(await devices(ben)).toEqual([]);
    const at = `${DEVICES}/${device!.id}`;
    expect(errorCode(await web(ben)("DELETE", at, { json: {} }))).toBe(
      "not_found",
    );
    expect((await web(anna)("POST", `${at}/test`, { json: {} })).body).toEqual({
      status: "sent",
      error: null,
    });
    expect((await call("POST", `${URL}/test`)).body).toEqual({
      status: "sent",
      error: null,
    });
    expect(rows()[0]?.lastSentAt).not.toBeNull();
    expect((await web(anna)("DELETE", at, { json: {} })).res.status).toBe(204);
    // not switched on again behind the person's back
    expect(errorCode(await call("PUT", URL, { json: phone() }))).toBe(
      "not_found",
    );
    expect(errorCode(await call("POST", `${URL}/test`))).toBe("not_found");
  });

  it("takes only an address of Apple's push service", async () => {
    const anna = await createTestUser();
    const call = app(anna);
    for (const wrong of [
      phone("z"),
      { ...phone(), deviceToken: "ab" },
      phone("a", { environment: "test" }),
    ]) {
      expect(errorCode(await call("POST", URL, { json: wrong }))).toBe(
        "invalid_request",
      );
    }
    expect(rows()).toEqual([]);
  });
});
