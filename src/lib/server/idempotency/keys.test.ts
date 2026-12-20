import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { ApiError } from "#lib/api/errors.ts";
import { idempotencyKeys } from "#lib/server/db.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import {
  claimKey,
  completeKey,
  KEY_RETENTION_MS,
  PENDING_TAKEOVER_MS,
  pruneIdempotencyKeys,
  releaseKey,
  type KeyRequest,
} from "./keys";

const NOW = 1_800_000_000_000;

function refusal(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

describe("idempotency keys", () => {
  const t = useTestDB();

  async function request(over: Partial<KeyRequest> = {}): Promise<KeyRequest> {
    const user = await createTestUser();
    return {
      userId: user.id,
      key: "retry-0001",
      operation: "defectsCreate",
      digest: "digest-a",
      ...over,
    };
  }
  const rows = () => t.db.select().from(idempotencyKeys).all();

  it("lets a new key run and keeps it pending until the answer is stored", async () => {
    const req = await request();
    const claim = claimKey({ db: t.db, now: NOW }, req);
    expect(claim.kind).toBe("run");
    expect(rows()).toMatchObject([
      { key: "retry-0001", state: "pending", status: null, response: null },
    ]);
  });

  it("answers a repeat of a finished request with the stored answer", async () => {
    const req = await request();
    const first = claimKey({ db: t.db, now: NOW }, req);
    if (first.kind !== "run") throw new Error("expected run");
    completeKey({ db: t.db, now: NOW + 5 }, first, {
      status: 201,
      body: '{"id":"x"}',
    });
    expect(claimKey({ db: t.db, now: NOW + 10 }, req)).toEqual({
      kind: "replay",
      status: 201,
      body: '{"id":"x"}',
    });
    expect(rows()).toHaveLength(1);
  });

  it("repeats an answer without a body", async () => {
    const req = await request();
    const first = claimKey({ db: t.db, now: NOW }, req);
    if (first.kind !== "run") throw new Error("expected run");
    completeKey({ db: t.db, now: NOW }, first, { status: 204, body: null });
    expect(claimKey({ db: t.db, now: NOW + 1 }, req)).toEqual({
      kind: "replay",
      status: 204,
      body: null,
    });
  });

  it("refuses the key for another operation or other content", async () => {
    const req = await request();
    const first = claimKey({ db: t.db, now: NOW }, req);
    if (first.kind !== "run") throw new Error("expected run");
    completeKey({ db: t.db, now: NOW }, first, { status: 201, body: "{}" });
    for (const other of [{ digest: "digest-b" }, { operation: "partsStock" }]) {
      const err = refusal(() =>
        claimKey({ db: t.db, now: NOW + 1 }, { ...req, ...other }),
      );
      expect([err.status, err.code, err.details]).toEqual([
        409,
        "conflict",
        { code: "idempotency_key_reused" },
      ]);
    }
  });

  it("refuses another content even while the first request is pending", async () => {
    const req = await request();
    claimKey({ db: t.db, now: NOW }, req);
    const err = refusal(() =>
      claimKey({ db: t.db, now: NOW + 1 }, { ...req, digest: "digest-b" }),
    );
    expect(err.details).toEqual({ code: "idempotency_key_reused" });
  });

  it("keeps a pending request exclusive for a minute, then takes it over", async () => {
    const req = await request();
    const first = claimKey({ db: t.db, now: NOW }, req);
    if (first.kind !== "run") throw new Error("expected run");
    const err = refusal(() =>
      claimKey({ db: t.db, now: NOW + PENDING_TAKEOVER_MS - 1 }, req),
    );
    expect([err.status, err.details]).toEqual([
      409,
      { code: "idempotency_in_progress", retryAfterSeconds: 1 },
    ]);
    const taken = claimKey({ db: t.db, now: NOW + PENDING_TAKEOVER_MS }, req);
    expect(taken).toEqual({
      kind: "run",
      id: first.id,
      updatedAt: new Date(NOW + PENDING_TAKEOVER_MS),
    });
    expect(rows()).toHaveLength(1);
    const again = refusal(() =>
      claimKey({ db: t.db, now: NOW + PENDING_TAKEOVER_MS + 1 }, req),
    );
    expect(again.details).toEqual({
      code: "idempotency_in_progress",
      retryAfterSeconds: 60,
    });
  });

  it("says how many seconds are left until a pending request is taken over, at least one", async () => {
    const req = await request();
    claimKey({ db: t.db, now: NOW }, req);
    const left = (afterMs: number) =>
      (
        refusal(() => claimKey({ db: t.db, now: NOW + afterMs }, req))
          .details as { retryAfterSeconds: number }
      ).retryAfterSeconds;
    expect(left(0)).toBe(60);
    expect(left(1)).toBe(60);
    expect(left(10_000)).toBe(50);
    expect(left(10_001)).toBe(50);
    expect(left(PENDING_TAKEOVER_MS - 1500)).toBe(2);
    expect(left(PENDING_TAKEOVER_MS - 1)).toBe(1);
  });

  describe("a request that was taken over", () => {
    async function takenOver() {
      const req = await request();
      const a = claimKey({ db: t.db, now: NOW }, req);
      const b = claimKey({ db: t.db, now: NOW + PENDING_TAKEOVER_MS }, req);
      if (a.kind !== "run" || b.kind !== "run") throw new Error("expected run");
      expect(b.id).toBe(a.id);
      return { req, a, b };
    }

    it("leaves the key to the request that took it over when the first one fails", async () => {
      const { req, a, b } = await takenOver();
      releaseKey({ db: t.db }, a);
      expect(rows()).toMatchObject([{ id: b.id, state: "pending" }]);
      const err = refusal(() =>
        claimKey({ db: t.db, now: NOW + PENDING_TAKEOVER_MS + 5 }, req),
      );
      expect(err.details).toMatchObject({ code: "idempotency_in_progress" });
      expect(
        completeKey({ db: t.db, now: NOW + PENDING_TAKEOVER_MS + 9 }, b, {
          status: 201,
          body: '{"by":"b"}',
        }),
      ).toBe(true);
      expect(rows()).toMatchObject([{ state: "done", response: '{"by":"b"}' }]);
    });

    it("still frees the key when the request that took it over fails", async () => {
      const { a, b } = await takenOver();
      releaseKey({ db: t.db }, b);
      expect(rows()).toHaveLength(0);
      releaseKey({ db: t.db }, a);
      expect(rows()).toHaveLength(0);
    });

    it("does not overwrite the answer of the request that took it over when the first one finishes later", async () => {
      const { req, a, b } = await takenOver();
      const later = NOW + PENDING_TAKEOVER_MS + 20;
      expect(
        completeKey({ db: t.db, now: later }, b, {
          status: 201,
          body: '{"by":"b"}',
        }),
      ).toBe(true);
      expect(
        completeKey({ db: t.db, now: later + 5 }, a, {
          status: 201,
          body: '{"by":"a"}',
        }),
      ).toBe(false);
      expect(rows()).toMatchObject([{ state: "done", response: '{"by":"b"}' }]);
      expect(claimKey({ db: t.db, now: later + 10 }, req)).toEqual({
        kind: "replay",
        status: 201,
        body: '{"by":"b"}',
      });
      releaseKey({ db: t.db }, a);
      expect(rows()).toHaveLength(1);
    });

    it("does not store the answer of the first request while the one that took it over is still running", async () => {
      const { a, b } = await takenOver();
      expect(
        completeKey({ db: t.db, now: NOW + PENDING_TAKEOVER_MS + 20 }, a, {
          status: 201,
          body: '{"by":"a"}',
        }),
      ).toBe(false);
      expect(rows()).toMatchObject([{ state: "pending", response: null }]);
      expect(
        completeKey({ db: t.db, now: NOW + PENDING_TAKEOVER_MS + 30 }, b, {
          status: 201,
          body: '{"by":"b"}',
        }),
      ).toBe(true);
      expect(rows()).toMatchObject([{ state: "done", response: '{"by":"b"}' }]);
    });

    it("names the claim by the time it wrote, so a second takeover is another claim", async () => {
      const { req, a, b } = await takenOver();
      const c = claimKey({ db: t.db, now: NOW + 2 * PENDING_TAKEOVER_MS }, req);
      if (c.kind !== "run") throw new Error("expected run");
      expect(
        [a.updatedAt, b.updatedAt, c.updatedAt].map((d) => d.getTime()),
      ).toEqual([
        NOW,
        NOW + PENDING_TAKEOVER_MS,
        NOW + 2 * PENDING_TAKEOVER_MS,
      ]);
      releaseKey({ db: t.db }, b);
      expect(rows()).toHaveLength(1);
      expect(
        completeKey({ db: t.db, now: NOW + 3 * PENDING_TAKEOVER_MS }, c, {
          status: 200,
          body: "{}",
        }),
      ).toBe(true);
    });
  });

  it("scopes a key to the person", async () => {
    const a = await request();
    const b = await request({ userId: (await createTestUser()).id });
    expect(claimKey({ db: t.db, now: NOW }, a).kind).toBe("run");
    expect(claimKey({ db: t.db, now: NOW }, b).kind).toBe("run");
    expect(rows()).toHaveLength(2);
  });

  it("frees a pending key and leaves a finished one", async () => {
    const req = await request();
    const first = claimKey({ db: t.db, now: NOW }, req);
    if (first.kind !== "run") throw new Error("expected run");
    releaseKey({ db: t.db }, first);
    expect(rows()).toHaveLength(0);
    const second = claimKey({ db: t.db, now: NOW + 1 }, req);
    if (second.kind !== "run") throw new Error("expected run");
    completeKey({ db: t.db, now: NOW + 2 }, second, {
      status: 201,
      body: "{}",
    });
    releaseKey({ db: t.db }, second);
    expect(rows()).toHaveLength(1);
  });

  it("deletes the keys made more than 90 days ago", async () => {
    const req = await request();
    const old = claimKey({ db: t.db, now: NOW - KEY_RETENTION_MS - 1 }, req);
    const edge = claimKey(
      { db: t.db, now: NOW - KEY_RETENTION_MS },
      { ...req, key: "retry-0002" },
    );
    const fresh = claimKey(
      { db: t.db, now: NOW },
      { ...req, key: "retry-0003" },
    );
    if (old.kind !== "run" || edge.kind !== "run" || fresh.kind !== "run") {
      throw new Error("expected run");
    }
    expect(pruneIdempotencyKeys({ db: t.db, now: NOW })).toBe(1);
    expect(
      rows()
        .map((r) => r.id)
        .sort(),
    ).toEqual([edge.id, fresh.id].sort());
    expect(
      t.db
        .select()
        .from(idempotencyKeys)
        .where(eq(idempotencyKeys.id, old.id))
        .all(),
    ).toEqual([]);
  });

  it("keeps a recent key when pruning", async () => {
    const req = await request();
    claimKey({ db: t.db, now: NOW }, req);
    expect(pruneIdempotencyKeys({ db: t.db, now: NOW })).toBe(0);
    expect(rows()).toHaveLength(1);
  });
});
