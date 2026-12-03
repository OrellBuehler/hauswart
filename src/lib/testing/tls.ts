import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TestCertificate {
  /** PEM, also what a client lists as the certificate authority it trusts. */
  cert: string;
  key: string;
}

/**
 * A self-signed certificate for the host name `name` (an EC key, valid for a day), made by the `openssl` command line tool
 * at the time of the test: a key committed to the repository would be one more secret to guard. Null where `openssl` is not
 * installed; the tests that need it skip themselves then.
 */
export async function selfSignedCertificate(
  name: string,
): Promise<TestCertificate | null> {
  const dir = await mkdtemp(join(tmpdir(), "hauswart-test-tls-"));
  try {
    let result;
    try {
      result = Bun.spawnSync(
        [
          "openssl",
          "req",
          "-x509",
          "-newkey",
          "ec",
          "-pkeyopt",
          "ec_paramgen_curve:prime256v1",
          "-nodes",
          "-subj",
          `/CN=${name}`,
          "-addext",
          `subjectAltName=DNS:${name}`,
          "-days",
          "1",
          "-keyout",
          join(dir, "key.pem"),
          "-out",
          join(dir, "cert.pem"),
        ],
        { stdout: "ignore", stderr: "pipe" },
      );
    } catch (err) {
      if ((err as { code?: unknown }).code === "ENOENT") return null;
      throw err;
    }
    if (result.exitCode !== 0) {
      throw new Error(`openssl failed: ${result.stderr.toString()}`);
    }
    return {
      cert: await readFile(join(dir, "cert.pem"), "utf8"),
      key: await readFile(join(dir, "key.pem"), "utf8"),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Whether `selfSignedCertificate` can work here (the `openssl` command exists). */
export const hasOpenssl: boolean = (() => {
  try {
    return Bun.spawnSync(["openssl", "version"], { stdout: "ignore" }).success;
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return false;
    throw err;
  }
})();
