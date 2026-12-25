import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from "node:crypto";
import { signValue } from "#lib/server/crypto.ts";

const CURVE = "prime256v1";
/** The order of P-256: a private key is a number from 1 to this minus 1. */
const ORDER =
  0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const RECORD_SIZE = 4096;
/** What fits into the one record a push service accepts: the record less its header (86), tag (16) and end mark (1). */
export const MAX_PUSH_PAYLOAD_BYTES = RECORD_SIZE - 86 - 16 - 1;

const JWT_LIFETIME_S = 12 * 60 * 60;
/** Push services want a token used for at least an hour; it is made anew when this much of it is left. */
const JWT_RENEW_BEFORE_S = 6 * 60 * 60;

/**
 * The key pair this server identifies itself with to push services (VAPID, RFC 8292), derived from `HAUSWART_SECRET_KEY`: there
 * is nothing to configure or store, and another secret key makes another pair (browsers then subscribe again).
 */
function vapidKeys() {
  const seed = Buffer.from(signValue("web-push", "vapid"), "base64url");
  const scalar = (BigInt(`0x${seed.toString("hex")}`) % (ORDER - 1n)) + 1n;
  const ecdh = createECDH(CURVE);
  ecdh.setPrivateKey(Buffer.from(scalar.toString(16).padStart(64, "0"), "hex"));
  return { publicKey: ecdh.getPublicKey(), privateKey: ecdh.getPrivateKey() };
}

/** What a browser needs to subscribe (`applicationServerKey`), base64url. */
export function vapidPublicKey(): string {
  return vapidKeys().publicKey.toString("base64url");
}

const json = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const tokens = new Map<string, { header: string; expiresAt: number }>();

/** The `Authorization` header for the push service at `endpoint`; `subject` is an address that says who sends. */
export function vapidAuthorization(
  endpoint: string,
  subject: string,
  now: number,
): string {
  const audience = new URL(endpoint).origin;
  const { publicKey, privateKey } = vapidKeys();
  const key = publicKey.toString("base64url");
  const cacheKey = `${key} ${audience} ${subject}`;
  const seconds = Math.floor(now / 1000);
  const cached = tokens.get(cacheKey);
  if (
    cached &&
    cached.expiresAt - seconds > JWT_RENEW_BEFORE_S &&
    cached.expiresAt - seconds <= JWT_LIFETIME_S
  ) {
    return cached.header;
  }
  const expiresAt = seconds + JWT_LIFETIME_S;
  const unsigned = `${json({ typ: "JWT", alg: "ES256" })}.${json({
    aud: audience,
    exp: expiresAt,
    sub: subject,
  })}`;
  const signature = sign("sha256", Buffer.from(unsigned), {
    key: createPrivateKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        x: publicKey.subarray(1, 33).toString("base64url"),
        y: publicKey.subarray(33).toString("base64url"),
        d: privateKey.toString("base64url"),
      },
    }),
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  const header = `vapid t=${unsigned}.${signature}, k=${key}`;
  tokens.set(cacheKey, { header, expiresAt });
  return header;
}

const hkdf = (secret: Buffer, salt: Buffer, info: Buffer, length: number) =>
  Buffer.from(hkdfSync("sha256", secret, salt, info, length));

/**
 * Encrypts a payload for one browser (`aes128gcm`, RFC 8291): the push service passes it on and cannot read it.
 */
export function encryptPayload(
  payload: string,
  keys: { p256dh: string; auth: string },
): Uint8Array<ArrayBuffer> {
  const plaintext = Buffer.from(payload);
  if (plaintext.length > MAX_PUSH_PAYLOAD_BYTES) {
    throw new Error("The push payload is too large");
  }
  const receiver = Buffer.from(keys.p256dh, "base64url");
  const ecdh = createECDH(CURVE);
  const sender = ecdh.generateKeys();
  const secret = hkdf(
    ecdh.computeSecret(receiver),
    Buffer.from(keys.auth, "base64url"),
    Buffer.concat([Buffer.from("WebPush: info\0"), receiver, sender]),
    32,
  );
  const salt = randomBytes(16);
  const contentKey = hkdf(
    secret,
    salt,
    Buffer.from("Content-Encoding: aes128gcm\0"),
    16,
  );
  const nonce = hkdf(
    secret,
    salt,
    Buffer.from("Content-Encoding: nonce\0"),
    12,
  );
  const cipher = createCipheriv("aes-128-gcm", contentKey, nonce);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD_SIZE);
  return new Uint8Array(
    Buffer.concat([
      salt,
      size,
      Buffer.from([sender.length]),
      sender,
      cipher.update(plaintext),
      // the end mark of the last record
      cipher.update(Buffer.from([2])),
      cipher.final(),
      cipher.getAuthTag(),
    ]),
  );
}

/** Whether a browser's keys can be encrypted for: an uncompressed point on P-256 and a 16 byte secret. */
export function areUsableKeys(keys: { p256dh: string; auth: string }): boolean {
  if (Buffer.from(keys.auth, "base64url").length !== 16) return false;
  try {
    encryptPayload("", keys);
    return true;
  } catch (err) {
    if (err instanceof Error) return false;
    throw err;
  }
}
