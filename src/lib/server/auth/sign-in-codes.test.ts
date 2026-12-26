import { describe, expect, it } from "vitest";
import { SIGN_IN_CODE_LIFETIME_MS } from "#lib/api/schemas/auth.ts";
import { createTestUser, loginTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { invalidateSession } from "./sessions";
import { createSignInCode, redeemSignInCode } from "./sign-in-codes";

describe("sign-in codes", () => {
  useTestDB();

  async function browser() {
    const user = await createTestUser();
    const { session } = loginTestUser(user);
    return { userId: user.id, sessionId: session.id };
  }

  it("work once", async () => {
    const { userId, sessionId } = await browser();
    const { code } = createSignInCode(userId, sessionId);
    expect(code).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(redeemSignInCode(code)).toBe(userId);
    expect(redeemSignInCode(code)).toBeNull();
  });

  it("end after five minutes", async () => {
    const { userId, sessionId } = await browser();
    const now = Date.now();
    const late = createSignInCode(userId, sessionId, now);
    expect(late.expiresAt.getTime()).toBe(now + SIGN_IN_CODE_LIFETIME_MS);
    expect(
      redeemSignInCode(late.code, now + SIGN_IN_CODE_LIFETIME_MS),
    ).toBeNull();
    const inTime = createSignInCode(userId, sessionId, now);
    expect(
      redeemSignInCode(inTime.code, now + SIGN_IN_CODE_LIFETIME_MS - 1),
    ).toBe(userId);
  });

  it("are replaced by a new one of the same browser only", async () => {
    const a = await browser();
    const b = await browser();
    const first = createSignInCode(a.userId, a.sessionId);
    const other = createSignInCode(b.userId, b.sessionId);
    const second = createSignInCode(a.userId, a.sessionId);
    expect(redeemSignInCode(first.code)).toBeNull();
    expect(redeemSignInCode(second.code)).toBe(a.userId);
    expect(redeemSignInCode(other.code)).toBe(b.userId);
  });

  it("end with the browser session that showed them", async () => {
    const { userId, sessionId } = await browser();
    const { code } = createSignInCode(userId, sessionId);
    invalidateSession(sessionId);
    expect(redeemSignInCode(code)).toBeNull();
  });

  it("are not guessed from garbage", () => {
    expect(redeemSignInCode("")).toBeNull();
    expect(redeemSignInCode("nope")).toBeNull();
  });
});
