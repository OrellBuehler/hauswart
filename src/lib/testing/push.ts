import {
  createDecipheriv,
  createECDH,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/** A browser's side of a push subscription: its keys, and reading what a server encrypted for them (RFC 8291). */
export function fakePushBrowser() {
  const ecdh = createECDH("prime256v1");
  const receiver = ecdh.generateKeys();
  const auth = randomBytes(16);
  const hkdf = (secret: Buffer, salt: Buffer, info: Buffer, length: number) =>
    Buffer.from(hkdfSync("sha256", secret, salt, info, length));
  return {
    keys: {
      p256dh: receiver.toString("base64url"),
      auth: auth.toString("base64url"),
    },
    read(body: Uint8Array): unknown {
      const bytes = Buffer.from(body);
      const salt = bytes.subarray(0, 16);
      const sender = bytes.subarray(21, 21 + bytes[20]!);
      const sealed = bytes.subarray(21 + bytes[20]!);
      const secret = hkdf(
        ecdh.computeSecret(sender),
        auth,
        Buffer.concat([Buffer.from("WebPush: info\0"), receiver, sender]),
        32,
      );
      const decipher = createDecipheriv(
        "aes-128-gcm",
        hkdf(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
        hkdf(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
        { authTagLength: 16 },
      );
      decipher.setAuthTag(sealed.subarray(-16));
      const plain = Buffer.concat([
        decipher.update(sealed.subarray(0, -16)),
        decipher.final(),
      ]);
      if (plain.at(-1) !== 2) throw new Error("no end mark");
      return JSON.parse(plain.subarray(0, -1).toString());
    },
  };
}
