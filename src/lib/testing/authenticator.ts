import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";

const FLAG = { present: 1, verified: 4, backupable: 8, backedUp: 16, key: 64 };

interface Ceremony {
  origin?: string;
  rpId?: string;
  userVerified?: boolean;
}

const sha256 = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest();
const b64 = (data: Uint8Array | string) =>
  Buffer.from(data).toString("base64url");

type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;

/** As much CBOR (RFC 8949) as a passkey needs. */
function cbor(value: Cbor): Buffer {
  const head = (major: number, n: number) =>
    Buffer.from(
      n < 24
        ? [(major << 5) | n]
        : n < 256
          ? [(major << 5) | 24, n]
          : [(major << 5) | 25, n >> 8, n & 255],
    );
  if (typeof value === "number")
    return value < 0 ? head(1, -1 - value) : head(0, value);
  if (typeof value === "string")
    return Buffer.concat([head(3, value.length), Buffer.from(value)]);
  if (value instanceof Uint8Array)
    return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([
    head(5, value.size),
    ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)]),
  ]);
}

/** A passkey as a phone holds it: answers the options of the server the way `navigator.credentials` does. */
export class TestAuthenticator {
  readonly id = b64(randomBytes(16));
  counter = 0;
  private readonly privateKey: KeyObject;
  private readonly cose: Uint8Array;

  constructor(private readonly backedUp = false) {
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.privateKey = pair.privateKey;
    const { x, y } = pair.publicKey.export({ format: "jwk" });
    this.cose = cbor(
      new Map<number, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(x!, "base64url")],
        [-3, Buffer.from(y!, "base64url")],
      ]),
    );
  }

  private authData(ceremony: Ceremony, attested?: Buffer): Buffer {
    const flags =
      FLAG.present |
      (ceremony.userVerified === false ? 0 : FLAG.verified) |
      (this.backedUp ? FLAG.backupable | FLAG.backedUp : 0) |
      (attested ? FLAG.key : 0);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    return Buffer.concat([
      sha256(ceremony.rpId ?? "localhost"),
      Buffer.from([flags]),
      counter,
      attested ?? Buffer.alloc(0),
    ]);
  }

  private clientData(type: string, challenge: unknown, ceremony: Ceremony) {
    return JSON.stringify({
      type,
      challenge,
      origin: ceremony.origin ?? "http://localhost",
      crossOrigin: false,
    });
  }

  create(options: Record<string, unknown>, ceremony: Ceremony = {}) {
    const id = Buffer.from(this.id, "base64url");
    const length = Buffer.alloc(2);
    length.writeUInt16BE(id.length);
    const authData = this.authData(
      ceremony,
      Buffer.concat([Buffer.alloc(16), length, id, this.cose]),
    );
    const attestation = cbor(
      new Map<string, Cbor>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key" as const,
      authenticatorAttachment: "platform",
      clientExtensionResults: { credProps: { rk: true } },
      response: {
        clientDataJSON: b64(
          this.clientData("webauthn.create", options.challenge, ceremony),
        ),
        attestationObject: b64(attestation),
        transports: ["internal", "hybrid"],
        publicKeyAlgorithm: -7,
      },
    };
  }

  get(options: Record<string, unknown>, ceremony: Ceremony = {}) {
    const authData = this.authData(ceremony);
    const clientData = this.clientData(
      "webauthn.get",
      options.challenge,
      ceremony,
    );
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key" as const,
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(clientData),
        authenticatorData: b64(authData),
        signature: b64(
          sign(
            "sha256",
            Buffer.concat([authData, sha256(clientData)]),
            this.privateKey,
          ),
        ),
        userHandle: b64("user"),
      },
    };
  }
}
