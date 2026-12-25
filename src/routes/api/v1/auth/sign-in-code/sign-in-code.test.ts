import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "#lib/api/constants.ts";
import { MOBILE_TOKEN_SCOPES } from "#lib/api/scopes.ts";
import { apiTokens, authEvents } from "#lib/server/db.ts";
import { verifyToken } from "#lib/server/auth/tokens.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { callRoute } from "#lib/testing/route.ts";
import { POST as changePassword } from "../../me/password/+server";
import { POST as exchangeCode } from "../token/code/+server";
import { POST as createCode } from "./+server";

const code = (r: { body: unknown }) =>
  (r.body as { error: { code: string } }).error.code;

const create = (session?: string, extra = {}) =>
  callRoute(createCode, {
    url: "http://localhost/api/v1/auth/sign-in-code",
    method: "POST",
    session,
    ...extra,
  });
const exchange = (json: unknown, extra = {}) =>
  callRoute(exchangeCode, {
    url: "http://localhost/api/v1/auth/token/code",
    json,
    origin: null,
    ...extra,
  });

describe("sign-in by code", () => {
  const ctx = useTestDB();

  async function show(session: string) {
    const r = await create(session);
    expect(r.res.status).toBe(201);
    return r.body as { code: string; expiresAt: string };
  }

  it("gives the phone a mobile token of the user who showed the code", async () => {
    const user = await createTestUser({ username: "alice", locale: "en" });
    const shown = await show(loginTestUser(user).token);
    expect(Date.parse(shown.expiresAt)).toBeGreaterThan(Date.now());

    const r = await exchange({
      code: shown.code,
      deviceName: "iPhone",
      platform: "ios",
    });
    expect(r.res.status).toBe(201);
    expect(r.cookies.get(SESSION_COOKIE)).toBeUndefined();
    const body = r.body as { token: string; user: unknown };
    expect(body.user).toEqual({
      id: user.id,
      username: "alice",
      displayName: null,
      role: "member",
      locale: "en",
    });
    const verified = verifyToken(body.token);
    expect(verified?.user.id).toBe(user.id);
    expect(verified?.token.kind).toBe("mobile");
    expect(verified?.token.scopes).toEqual([...MOBILE_TOKEN_SCOPES]);
    expect(ctx.db.select().from(apiTokens).get()?.name).toBe("iPhone (ios)");
    expect(
      ctx.db
        .select()
        .from(authEvents)
        .all()
        .map((e) => [e.type, e.userId]),
    ).toEqual([["token_created", user.id]]);
  });

  it("refuses a used and an unknown code alike and issues nothing", async () => {
    const user = await createTestUser();
    const shown = await show(loginTestUser(user).token);
    await exchange({ code: shown.code, deviceName: "iPhone" });
    const used = await exchange({ code: shown.code, deviceName: "iPhone" });
    const unknown = await exchange({ code: "nope", deviceName: "iPhone" });
    expect([used.res.status, code(used)]).toEqual([401, "invalid_credentials"]);
    expect(unknown.body).toEqual(used.body);
    expect(ctx.db.select().from(apiTokens).all()).toHaveLength(1);
  });

  it("ends a code shown in another browser when the password changes", async () => {
    const user = await createTestUser();
    const elsewhere = await show(loginTestUser(user).token);
    const changed = await callRoute(changePassword, {
      url: "http://localhost/api/v1/me/password",
      session: loginTestUser(user).token,
      json: {
        currentPassword: user.password,
        newPassword: "another-long-password",
      },
    });
    expect(changed.res.status).toBe(204);
    const r = await exchange({ code: elsewhere.code, deviceName: "iPhone" });
    expect(r.res.status).toBe(401);
  });

  it("shows a code to a browser session only", async () => {
    const user = await createTestUser();
    const { token } = createTestToken(user);
    expect((await create()).res.status).toBe(401);
    expect((await create(undefined, { bearer: token })).res.status).toBe(403);
    const cross = await create(loginTestUser(user).token, {
      origin: "https://evil.example",
    });
    expect([cross.res.status, code(cross)]).toEqual([403, "csrf_failed"]);
  });

  it("needs a device name and rejects unknown fields", async () => {
    const user = await createTestUser();
    const shown = await show(loginTestUser(user).token);
    for (const json of [
      { code: shown.code },
      { deviceName: "iPhone" },
      { code: shown.code, deviceName: "iPhone", scopes: ["admin"] },
    ]) {
      expect((await exchange(json)).res.status).toBe(400);
    }
  });
});
