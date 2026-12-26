import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The SheetJS tarball the parser is built from (third_party/README.md). */
const SHA512 =
  "oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==";
const SHA256 =
  "8dc73fc3b00203e72d176e85b50938627c7b086e607c682e8d3c22c02bb99fe8";

describe("the vendored SheetJS tarball", () => {
  const bytes = readFileSync("third_party/xlsx-0.20.3.tgz");

  it("is the file whose hashes the README, the Dockerfile and the lockfile pin", () => {
    expect(createHash("sha512").update(bytes).digest("base64")).toBe(SHA512);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(SHA256);
    expect(readFileSync("bun.lock", "utf8")).toContain(`sha512-${SHA512}`);
    const dockerfile = readFileSync("Dockerfile", "utf8");
    expect(
      dockerfile.match(
        new RegExp(`${SHA256}  third_party/xlsx-0.20.3.tgz`, "g"),
      ),
    ).toHaveLength(2);
    expect(readFileSync("third_party/README.md", "utf8")).toContain(SHA512);
  });

  it("is what package.json installs, never npm's xlsx", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies.xlsx).toBe("file:third_party/xlsx-0.20.3.tgz");
  });
});
