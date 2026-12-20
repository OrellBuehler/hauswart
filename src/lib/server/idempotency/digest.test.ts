import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import {
  MAX_DIGEST_DEPTH,
  privilegesOf,
  requestDigest,
  type DigestInput,
} from "./digest";

const base = (over: Partial<DigestInput> = {}): DigestInput => ({
  operation: "defectsCreate",
  path: "/api/v1/defects",
  query: new URLSearchParams(),
  body: { title: "Riss", severity: "low" },
  privileges: "member|read,write",
  ...over,
});

/** `depth` arrays inside each other: `[[[]]]` for 3. */
function nested(depth: number): unknown {
  let value: unknown = [];
  for (let level = 1; level < depth; level++) value = [value];
  return value;
}

async function refusal(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

describe("requestDigest", () => {
  it("is the same for the same request", async () => {
    expect(await requestDigest(base())).toBe(await requestDigest(base()));
    expect(await requestDigest(base())).toMatch(/^[0-9a-f]{64}$/);
  });

  it("does not depend on the order of keys, at any depth", async () => {
    const a = base({ body: { a: 1, b: { c: [{ x: 1, y: 2 }], d: null } } });
    const b = base({ body: { b: { d: null, c: [{ y: 2, x: 1 }] }, a: 1 } });
    expect(await requestDigest(a)).toBe(await requestDigest(b));
  });

  it("does not depend on the order of query parameters", async () => {
    const a = base({ query: new URLSearchParams("a=1&b=2&a=0") });
    const b = base({ query: new URLSearchParams("a=0&b=2&a=1") });
    expect(await requestDigest(a)).toBe(await requestDigest(b));
  });

  it("tells requests apart by operation, path, query and body", async () => {
    const digests = await Promise.all([
      requestDigest(base()),
      requestDigest(base({ operation: "partsStock" })),
      requestDigest(base({ path: "/api/v1/defects/other" })),
      requestDigest(base({ query: new URLSearchParams("a=1") })),
      requestDigest(base({ body: { title: "Riss", severity: "high" } })),
      requestDigest(base({ body: { title: "Riss" } })),
      requestDigest(base({ body: undefined })),
    ]);
    expect(new Set(digests).size).toBe(digests.length);
  });

  it("keeps the order of a list", async () => {
    const a = base({ body: { ids: ["a", "b"] } });
    const b = base({ body: { ids: ["b", "a"] } });
    expect(await requestDigest(a)).not.toBe(await requestDigest(b));
  });

  it("reads a body without content as no body", async () => {
    expect(await requestDigest(base({ body: undefined }))).toBe(
      await requestDigest(base({ body: null })),
    );
  });

  it("takes a file by its name and bytes, not by how it was encoded", async () => {
    const file = (bytes: string, name = "a.txt", type = "text/plain") =>
      new File([bytes], name, { type });
    const same = await requestDigest(
      base({ body: { ownerId: "x", file: file("hello") } }),
    );
    expect(
      await requestDigest(
        base({
          body: { file: file("hello", "a.txt", "text/other"), ownerId: "x" },
        }),
      ),
    ).toBe(same);
    expect(
      await requestDigest(
        base({ body: { ownerId: "x", file: file("hellp") } }),
      ),
    ).not.toBe(same);
    expect(
      await requestDigest(
        base({ body: { ownerId: "x", file: file("hello", "b.txt") } }),
      ),
    ).not.toBe(same);
  });

  it("tells requests apart by the privileges of the caller", async () => {
    expect(await requestDigest(base())).not.toBe(
      await requestDigest(base({ privileges: "member|read" })),
    );
    expect(await requestDigest(base())).not.toBe(
      await requestDigest(base({ privileges: "admin|read,write" })),
    );
  });

  describe("a body nested deeper than it needs to be", () => {
    it("is read down to the limit", async () => {
      const digest = await requestDigest(
        base({ body: { junk: nested(MAX_DIGEST_DEPTH - 1) } }),
      );
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
      expect(
        await requestDigest(base({ body: nested(MAX_DIGEST_DEPTH) })),
      ).toMatch(/^[0-9a-f]{64}$/);
    });

    it("is refused with a 400 invalid_request beyond it, in a list and in an object", async () => {
      for (const body of [
        nested(MAX_DIGEST_DEPTH + 1),
        { junk: nested(MAX_DIGEST_DEPTH) },
        JSON.parse(
          `${'{"a":'.repeat(MAX_DIGEST_DEPTH + 1)}1${"}".repeat(MAX_DIGEST_DEPTH + 1)}`,
        ),
      ]) {
        const err = await refusal(requestDigest(base({ body })));
        expect([err.status, err.code]).toEqual([400, "invalid_request"]);
        expect(err.details).toMatchObject({
          header: { fieldErrors: { "Idempotency-Key": [expect.any(String)] } },
        });
      }
    });

    it("is refused, not a stack overflow, at a depth that no stack carries", async () => {
      const err = await refusal(requestDigest(base({ body: nested(50_000) })));
      expect(err.code).toBe("invalid_request");
    });
  });
});

describe("privilegesOf", () => {
  const caller = (role: "admin" | "member", scopes: string[]) =>
    privilegesOf({ user: { role }, scopes: scopes as never });

  it("does not depend on the order of the scopes", () => {
    expect(caller("member", ["write", "read"])).toBe(
      caller("member", ["read", "write"]),
    );
  });

  it("tells another set of scopes and another role apart", () => {
    const all = new Set([
      caller("member", ["read", "write"]),
      caller("member", ["read", "write", "docs:write"]),
      caller("member", ["read"]),
      caller("admin", ["read", "write"]),
      caller("admin", ["read", "write", "admin"]),
    ]);
    expect(all.size).toBe(5);
  });
});
