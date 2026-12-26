import { describe, expect, it } from "vitest";
import {
  base32,
  generateTotpSecret,
  matchTotp,
  totpCode,
  totpStep,
  totpUri,
} from "./totp";

/** The SHA-1 key of RFC 6238, appendix B. */
const SECRET = base32(Buffer.from("12345678901234567890"));

describe("totp", () => {
  it("encodes base32 as in RFC 4648", () => {
    expect(base32(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32(Buffer.from("fooba"))).toBe("MZXW6YTB");
    expect(SECRET).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  });

  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ])("makes the code of RFC 6238 at %i s", (seconds, code) => {
    expect(totpCode(SECRET, totpStep(seconds * 1000))).toBe(code);
  });

  it("takes the code of the step before and after, and none further away", () => {
    const now = 1_800_000_000_000;
    const step = totpStep(now);
    const accepted = [-2, -1, 0, 1, 2].map((offset) =>
      matchTotp(SECRET, totpCode(SECRET, step + offset), now),
    );
    expect(accepted).toEqual([null, step - 1, step, step + 1, null]);
  });

  it("makes secrets of 160 bits and an address authenticator apps read", () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const uri = new URL(totpUri(secret, "alice.b"));
    expect(uri.protocol).toBe("otpauth:");
    expect(uri.searchParams.get("secret")).toBe(secret);
    expect(uri.searchParams.get("issuer")).toBe("hauswart");
  });
});
