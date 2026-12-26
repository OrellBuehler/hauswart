import { createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fakePushBrowser } from "#lib/testing/push.ts";
import {
  areUsableKeys,
  encryptPayload,
  MAX_PUSH_PAYLOAD_BYTES,
  vapidAuthorization,
  vapidPublicKey,
} from "./crypto";

const b64 = (value: string) => Buffer.from(value, "base64url");
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 5, 15);

describe("encryptPayload", () => {
  it("makes a message only the browser can read", () => {
    const browser = fakePushBrowser();
    const body = encryptPayload('{"text":"Grüezi"}', browser.keys);
    expect(browser.read(body)).toEqual({ text: "Grüezi" });
    expect(Buffer.from(body).includes("text")).toBe(false);
    expect(() => fakePushBrowser().read(body)).toThrow();
  });

  it("uses a new salt and key every time", () => {
    const { keys } = fakePushBrowser();
    const one = Buffer.from(encryptPayload("x", keys));
    const two = Buffer.from(encryptPayload("x", keys));
    expect(one.subarray(0, 16).equals(two.subarray(0, 16))).toBe(false);
    expect(one.subarray(21, 86).equals(two.subarray(21, 86))).toBe(false);
  });

  it("fills one record at most", () => {
    const { keys } = fakePushBrowser();
    const full = encryptPayload("x".repeat(MAX_PUSH_PAYLOAD_BYTES), keys);
    expect(full).toHaveLength(4096);
    expect(() =>
      encryptPayload("x".repeat(MAX_PUSH_PAYLOAD_BYTES + 1), keys),
    ).toThrow("too large");
  });
});

describe("areUsableKeys", () => {
  it("takes a browser's keys and refuses anything else", () => {
    const { keys } = fakePushBrowser();
    expect(areUsableKeys(keys)).toBe(true);
    expect(areUsableKeys({ ...keys, auth: "AAAA" })).toBe(false);
    expect(areUsableKeys({ ...keys, p256dh: "AAAA" })).toBe(false);
    const offCurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]);
    expect(
      areUsableKeys({ ...keys, p256dh: offCurve.toString("base64url") }),
    ).toBe(false);
  });
});

describe("vapidAuthorization", () => {
  const read = (header: string) => {
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)!;
    const [, head, claims, signature, key] = match as unknown as string[];
    return {
      unsigned: `${head}.${claims}`,
      claims: JSON.parse(b64(claims!).toString()) as Record<string, unknown>,
      signature: signature!,
      key: key!,
    };
  };

  it("is a token for the push service's origin, signed with the public key's partner", () => {
    const token = read(
      vapidAuthorization(
        "https://push.example.org/send/abc?x=1",
        "https://hauswart.example.org",
        NOW,
      ),
    );
    expect(token.claims).toEqual({
      aud: "https://push.example.org",
      exp: NOW / 1000 + 12 * 60 * 60,
      sub: "https://hauswart.example.org",
    });
    expect(token.key).toBe(vapidPublicKey());
    const point = b64(token.key);
    expect(point).toHaveLength(65);
    const publicKey = createPublicKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        x: point.subarray(1, 33).toString("base64url"),
        y: point.subarray(33).toString("base64url"),
      },
    });
    expect(
      verify(
        "sha256",
        Buffer.from(token.unsigned),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        b64(token.signature),
      ),
    ).toBe(true);
  });

  it("is used again for hours, then made anew before it ends", () => {
    const at = (ms: number, host = "a") =>
      vapidAuthorization(
        `https://${host}.example.org/1`,
        "https://h.example.org",
        NOW + ms,
      );
    const first = at(0);
    expect(at(5 * HOUR)).toBe(first);
    expect(at(0, "b")).not.toBe(first);
    expect(at(7 * HOUR)).not.toBe(first);
  });
});
