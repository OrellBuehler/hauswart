import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { endpoints } from "#lib/api/registry.ts";
import { scopesForRole } from "#lib/api/scopes.ts";
import { bind } from "#lib/server/api/bind.ts";
import { create as createDefect } from "#lib/server/api/handlers/defects.ts";
import {
  CALENDAR_ID,
  connectCalendarSystem,
  PROVIDER,
  useFakeCalendars,
} from "#lib/server/calendar-sync/testing.ts";
import {
  attachments,
  calendarTargets,
  defects,
  getDB,
  idempotencyKeys,
  partMovements,
} from "#lib/server/db.ts";
import { createCaller, errorCode, errorDetailCode } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
  setUserRole,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { callRoute } from "#lib/testing/route.ts";
import { plainPng } from "#lib/server/files/test-images.ts";
import { useTestFilesDir } from "#lib/testing/files.ts";
import { today } from "#lib/testing/dates.ts";

const KEY = "retry-key-0001";
const HEADER = "idempotency-key";
const REPLAYED = "idempotency-replayed";

const count = (
  table:
    | typeof defects
    | typeof partMovements
    | typeof attachments
    | typeof calendarTargets,
) => getDB().select().from(table).all().length;
const keyRows = () => getDB().select().from(idempotencyKeys).all();

/** The `event` of every line a spy on `console.error` was given: JSON lines, as the server logs them. */
const loggedEvents = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((call) => JSON.parse(String(call[0])).event as string);

describe("Idempotency-Key header", () => {
  useTestDB();
  useTestFilesDir();

  async function setup() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const call = createCaller({ session: loginTestUser(anna).token });
    const callBen = createCaller({ session: loginTestUser(ben).token });
    // A session holds every scope of a member; a token of the same person with the same scopes is the same caller.
    const viaToken = createCaller({
      bearer: createTestToken(anna, { scopes: scopesForRole("member") }).token,
    });
    const withKey = (key = KEY) => ({ headers: { [HEADER]: key } });
    const report = (c = call, key: string | null = KEY, title = "Riss") =>
      c("POST", "/api/v1/defects", {
        json: { title },
        ...(key === null ? {} : withKey(key)),
      });
    const part = async () =>
      (
        (
          await call("POST", "/api/v1/parts", {
            json: { name: "Dichtung", stockCount: 5 },
          })
        ).body as { id: string }
      ).id;
    return { anna, ben, call, callBen, viaToken, withKey, report, part };
  }

  describe("a JSON endpoint without a key of its own", () => {
    it("carries a request out once and answers a repeat with the first answer", async () => {
      const { report } = await setup();
      const first = await report();
      expect(first.res.status).toBe(201);
      expect(first.res.headers.get(REPLAYED)).toBeNull();
      const again = await report();
      expect(again.res.status).toBe(200);
      expect(again.res.headers.get(REPLAYED)).toBe("true");
      expect(again.res.headers.get("content-type")).toMatch(
        /application\/json/,
      );
      expect(again.body).toEqual(first.body);
      expect(count(defects)).toBe(1);
      expect(keyRows()).toMatchObject([
        { key: KEY, operation: "defectsCreate", state: "done", status: 201 },
      ]);
    });

    it("treats a body with its keys in another order as the same request", async () => {
      const { call, withKey } = await setup();
      const first = await call("POST", "/api/v1/defects", {
        json: { title: "Riss", severity: "low" },
        ...withKey(),
      });
      const again = await call("POST", "/api/v1/defects", {
        rawBody: '{"severity":"low","title":"Riss"}',
        ...withKey(),
      });
      expect(again.res.status).toBe(200);
      expect(again.body).toEqual(first.body);
      expect(count(defects)).toBe(1);
    });

    it("carries out every request without a header", async () => {
      const { report } = await setup();
      expect((await report(undefined, null)).res.status).toBe(201);
      expect((await report(undefined, null)).res.status).toBe(201);
      expect(count(defects)).toBe(2);
      expect(keyRows()).toHaveLength(0);
    });

    it("refuses the key for another body with 409 idempotency_key_reused", async () => {
      const { report } = await setup();
      await report(undefined, KEY, "Riss");
      const other = await report(undefined, KEY, "Fleck");
      expect(other.res.status).toBe(409);
      expect(errorCode(other)).toBe("conflict");
      expect(errorDetailCode(other)).toBe("idempotency_key_reused");
      expect(count(defects)).toBe(1);
    });

    it("refuses the key for another operation", async () => {
      const { call, part, withKey } = await setup();
      const id = await part();
      await call("POST", "/api/v1/defects", {
        json: { title: "Riss" },
        ...withKey(),
      });
      const other = await call("POST", `/api/v1/parts/${id}/ordered`, {
        json: {},
        ...withKey(),
      });
      expect([other.res.status, errorDetailCode(other)]).toEqual([
        409,
        "idempotency_key_reused",
      ]);
    });

    it("keeps keys per person: another person's key is their own", async () => {
      const { report, callBen } = await setup();
      const a = await report();
      const b = await report(callBen);
      expect([a.res.status, b.res.status]).toEqual([201, 201]);
      expect((b.body as { id: string }).id).not.toBe(
        (a.body as { id: string }).id,
      );
      expect(count(defects)).toBe(2);
      expect(keyRows()).toHaveLength(2);
    });

    it("keeps a key per person whatever credential they use", async () => {
      const { report, viaToken } = await setup();
      const first = await report();
      const again = await report(viaToken);
      expect(again.res.status).toBe(200);
      expect(again.body).toEqual(first.body);
      expect(count(defects)).toBe(1);
    });

    it("frees the key of a request that failed validation, so a corrected retry works", async () => {
      const { call, withKey } = await setup();
      const bad = await call("POST", "/api/v1/defects", {
        json: { title: "" },
        ...withKey(),
      });
      expect(bad.res.status).toBe(400);
      expect(keyRows()).toHaveLength(0);
      const good = await call("POST", "/api/v1/defects", {
        json: { title: "Riss" },
        ...withKey(),
      });
      expect(good.res.status).toBe(201);
      expect(count(defects)).toBe(1);
    });

    it("frees the key of a request the service refused, so a corrected retry works", async () => {
      const { call, part, withKey } = await setup();
      const id = await part();
      const refused = await call("POST", `/api/v1/parts/${id}/stock`, {
        json: { delta: -9, reason: "used" },
        ...withKey(),
      });
      expect(refused.res.status).toBe(400);
      expect(keyRows()).toHaveLength(0);
      const fixed = await call("POST", `/api/v1/parts/${id}/stock`, {
        json: { delta: -2, reason: "used" },
        ...withKey(),
      });
      expect(fixed.res.status).toBe(200);
      expect(fixed.body).toMatchObject({ stockCount: 3 });
      expect(keyRows()).toMatchObject([{ state: "done" }]);
    });

    it("frees the key of a request for something that does not exist", async () => {
      const { call, withKey } = await setup();
      const missing = await call("POST", "/api/v1/parts/nope/stock", {
        json: { delta: 1, reason: "bought" },
        ...withKey(),
      });
      expect(errorCode(missing)).toBe("not_found");
      expect(keyRows()).toHaveLength(0);
    });

    it("does not book a stock movement twice", async () => {
      const { call, part, withKey } = await setup();
      const id = await part();
      const send = () =>
        call("POST", `/api/v1/parts/${id}/stock`, {
          json: { delta: -1, reason: "used" },
          ...withKey(),
        });
      const first = await send();
      const again = await send();
      expect(first.res.status).toBe(200);
      expect(first.res.headers.get(REPLAYED)).toBeNull();
      expect(again.res.status).toBe(200);
      expect(again.res.headers.get(REPLAYED)).toBe("true");
      expect(again.body).toEqual(first.body);
      expect(first.body).toMatchObject({ stockCount: 4 });
      expect(
        getDB()
          .select()
          .from(partMovements)
          .where(eq(partMovements.reason, "used"))
          .all(),
      ).toHaveLength(1);
    });
  });

  describe("the key itself", () => {
    it.each([
      ["too short", "short"],
      ["too long", "k".repeat(129)],
    ])("is a 400 when it is %s", async (_name, key) => {
      const { call, withKey } = await setup();
      const r = await call("POST", "/api/v1/defects", {
        json: { title: "Riss" },
        ...withKey(key),
      });
      expect(r.res.status).toBe(400);
      expect(errorCode(r)).toBe("invalid_request");
      expect(count(defects)).toBe(0);
      expect(keyRows()).toHaveLength(0);
    });

    it("names the header in the error", async () => {
      const { call, withKey } = await setup();
      const r = await call("POST", "/api/v1/defects", {
        json: { title: "Riss" },
        ...withKey("short"),
      });
      expect(
        (r.body as { error: { details: { header: { fieldErrors: object } } } })
          .error.details.header.fieldErrors,
      ).toHaveProperty("Idempotency-Key");
    });

    it.each([8, 128])("is accepted at %i characters", async (length) => {
      const { call, withKey } = await setup();
      const r = await call("POST", "/api/v1/defects", {
        json: { title: "Riss" },
        ...withKey("k".repeat(length)),
      });
      expect(r.res.status).toBe(201);
    });
  });

  describe("a request that is still being carried out", () => {
    async function pendingAfter(ageMs: number) {
      const s = await setup();
      const first = await s.report();
      getDB()
        .update(idempotencyKeys)
        .set({
          state: "pending",
          status: null,
          response: null,
          updatedAt: new Date(Date.now() - ageMs),
        })
        .run();
      return { ...s, first };
    }

    it("answers 409 idempotency_in_progress within a minute", async () => {
      const { report } = await pendingAfter(10_000);
      const again = await report();
      expect(again.res.status).toBe(409);
      expect(errorCode(again)).toBe("conflict");
      expect(errorDetailCode(again)).toBe("idempotency_in_progress");
      expect(count(defects)).toBe(1);
      expect(keyRows()).toMatchObject([{ state: "pending" }]);
    });

    it("says when to come back: Retry-After is the time left until a takeover, at least a second", async () => {
      const { report } = await pendingAfter(10_000);
      const again = await report();
      const seconds = Number(again.res.headers.get("retry-after"));
      expect(seconds).toBeGreaterThanOrEqual(49);
      expect(seconds).toBeLessThanOrEqual(50);
      expect(
        (again.body as { error: { details: object } }).error.details,
      ).toEqual({
        code: "idempotency_in_progress",
        retryAfterSeconds: seconds,
      });

      getDB()
        .update(idempotencyKeys)
        .set({ updatedAt: new Date(Date.now() - 59_900) })
        .run();
      const nearly = await report();
      expect(errorDetailCode(nearly)).toBe("idempotency_in_progress");
      expect(nearly.res.headers.get("retry-after")).toBe("1");
    });

    it("sends no Retry-After with the other 409", async () => {
      const { report } = await pendingAfter(10_000);
      const other = await report(undefined, KEY, "Fleck");
      expect(errorDetailCode(other)).toBe("idempotency_key_reused");
      expect(other.res.headers.get("retry-after")).toBeNull();
    });

    it("takes a request over that has been silent for more than a minute", async () => {
      const { report } = await pendingAfter(61_000);
      const again = await report();
      expect(again.res.status).toBe(201);
      expect(again.res.headers.get(REPLAYED)).toBeNull();
      expect(count(defects)).toBe(2);
      expect(keyRows()).toMatchObject([{ state: "done", status: 201 }]);
    });

    it("tells a different request with the same key it is reused, not in progress", async () => {
      const { report } = await pendingAfter(10_000);
      const other = await report(undefined, KEY, "Fleck");
      expect(errorDetailCode(other)).toBe("idempotency_key_reused");
    });
  });

  describe("two requests at the same time", () => {
    it("answers the second with idempotency_in_progress while the first is still running, then replays the first's answer", async () => {
      const { anna } = await setup();
      const session = loginTestUser(anna).token;
      let started!: () => void;
      const running = new Promise<void>((resolve) => (started = resolve));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const slow = bind(endpoints.defectsCreate, async (args) => {
        started();
        await gate;
        return createDefect(args);
      });
      const send = (handler: typeof slow) =>
        callRoute(handler, {
          url: "http://localhost/api/v1/defects",
          method: "POST",
          session,
          json: { title: "Riss" },
          headers: { [HEADER]: KEY },
        });

      const first = send(slow);
      await running;
      expect(keyRows()).toMatchObject([{ state: "pending" }]);

      const second = await send(slow);
      expect(second.res.status).toBe(409);
      expect(errorDetailCode(second)).toBe("idempotency_in_progress");
      expect(Number(second.res.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(count(defects)).toBe(0);

      release();
      const done = await first;
      expect(done.res.status).toBe(201);
      expect(count(defects)).toBe(1);
      expect(keyRows()).toMatchObject([{ state: "done", status: 201 }]);

      const third = await send(slow);
      expect(third.res.status).toBe(200);
      expect(third.res.headers.get(REPLAYED)).toBe("true");
      expect(third.body).toEqual(done.body);
      expect(count(defects)).toBe(1);
    });

    it("keeps the key when the first of two requests fails after the second was turned away", async () => {
      const { anna, report } = await setup();
      const session = loginTestUser(anna).token;
      let started!: () => void;
      const running = new Promise<void>((resolve) => (started = resolve));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const failing = bind(endpoints.defectsCreate, async () => {
        started();
        await gate;
        throw new Error("boom");
      });
      const first = callRoute(failing, {
        url: "http://localhost/api/v1/defects",
        method: "POST",
        session,
        json: { title: "Riss" },
        headers: { [HEADER]: KEY },
      });
      await running;
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(errorDetailCode(await report())).toBe("idempotency_in_progress");
      release();
      expect((await first).res.status).toBe(500);
      error.mockRestore();
      expect(keyRows()).toHaveLength(0);
      expect((await report()).res.status).toBe(201);
    });
  });

  describe("when the key cannot be written", () => {
    const sql = (statement: string) => getDB().$client.exec(statement);

    it("still answers a request whose answer could not be stored, and carries out a retry after a minute again", async () => {
      const { report } = await setup();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      sql(
        "CREATE TRIGGER no_store BEFORE UPDATE ON idempotency_keys BEGIN SELECT RAISE(ABORT, 'disk is full'); END",
      );
      const first = await report();
      expect(first.res.status).toBe(201);
      expect(first.res.headers.get(REPLAYED)).toBeNull();
      expect(count(defects)).toBe(1);
      expect(loggedEvents(error)).toEqual(["idempotency.store_failed"]);
      expect(JSON.parse(String(error.mock.calls[0][0]))).toEqual({
        event: "idempotency.store_failed",
        endpoint: "defectsCreate",
        name: expect.any(String),
      });
      expect(JSON.stringify(error.mock.calls)).not.toContain(KEY);
      expect(JSON.stringify(error.mock.calls)).not.toContain("Riss");
      expect(keyRows()).toMatchObject([{ state: "pending", response: null }]);

      sql("DROP TRIGGER no_store");
      const soon = await report();
      expect(errorDetailCode(soon)).toBe("idempotency_in_progress");
      expect(count(defects)).toBe(1);

      getDB()
        .update(idempotencyKeys)
        .set({ updatedAt: new Date(Date.now() - 61_000) })
        .run();
      const later = await report();
      expect(later.res.status).toBe(201);
      expect(later.res.headers.get(REPLAYED)).toBeNull();
      expect(count(defects)).toBe(2);
      expect(keyRows()).toMatchObject([{ state: "done", status: 201 }]);
      error.mockRestore();
    });

    it("answers with the failure of the request, not with the failure to free its key", async () => {
      const { call, part, withKey } = await setup();
      const id = await part();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      sql(
        "CREATE TRIGGER no_release BEFORE DELETE ON idempotency_keys BEGIN SELECT RAISE(ABORT, 'disk is full'); END",
      );
      const refused = await call("POST", `/api/v1/parts/${id}/stock`, {
        json: { delta: -9, reason: "used" },
        ...withKey(),
      });
      expect(refused.res.status).toBe(400);
      expect(errorCode(refused)).toBe("invalid_request");
      expect(loggedEvents(error)).toEqual(["idempotency.release_failed"]);
      expect(JSON.parse(String(error.mock.calls[0][0]))).toEqual({
        event: "idempotency.release_failed",
        endpoint: "partsStock",
        name: expect.any(String),
      });
      expect(JSON.stringify(error.mock.calls)).not.toContain(KEY);
      expect(keyRows()).toMatchObject([{ state: "pending" }]);

      sql("DROP TRIGGER no_release");
      const send = () =>
        call("POST", `/api/v1/parts/${id}/stock`, {
          json: { delta: -9, reason: "used" },
          ...withKey(),
        });
      expect(errorDetailCode(await send())).toBe("idempotency_in_progress");
      getDB()
        .update(idempotencyKeys)
        .set({ updatedAt: new Date(Date.now() - 61_000) })
        .run();
      // The retry after a minute runs again (and is refused again), and this time its key is freed.
      expect((await send()).res.status).toBe(400);
      expect(keyRows()).toHaveLength(0);
      error.mockRestore();
    });

    it("keeps the answer of the request that took the key over when the first one finishes late, and logs it", async () => {
      const { anna, report } = await setup();
      const session = loginTestUser(anna).token;
      let started!: () => void;
      const running = new Promise<void>((resolve) => (started = resolve));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const slow = bind(endpoints.defectsCreate, async (args) => {
        started();
        await gate;
        return createDefect(args);
      });
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      const late = callRoute(slow, {
        url: "http://localhost/api/v1/defects",
        method: "POST",
        session,
        json: { title: "Riss" },
        headers: { [HEADER]: KEY },
      });
      await running;
      getDB()
        .update(idempotencyKeys)
        .set({ updatedAt: new Date(Date.now() - 61_000) })
        .run();
      const taker = await report();
      expect(taker.res.status).toBe(201);

      release();
      const lateAnswer = await late;
      expect(lateAnswer.res.status).toBe(201);
      expect((lateAnswer.body as { id: string }).id).not.toBe(
        (taker.body as { id: string }).id,
      );
      expect(count(defects)).toBe(2);
      expect(loggedEvents(error)).toEqual(["idempotency.claim_lost"]);
      expect(JSON.stringify(error.mock.calls)).not.toContain(KEY);
      error.mockRestore();

      const repeat = await report();
      expect(repeat.res.status).toBe(200);
      expect(repeat.body).toEqual(taker.body);
      expect(keyRows()).toMatchObject([{ state: "done", status: 201 }]);
    });
  });

  describe("an endpoint with a key in its body", () => {
    async function costSetup() {
      const s = await setup();
      const pay = (json: object, headers: Record<string, string> = {}) =>
        s.call("POST", "/api/v1/costs", {
          json: {
            title: "Einkauf",
            amountMinor: 2340,
            category: "groceries",
            date: "2026-06-10",
            ...json,
          },
          headers,
        });
      return { ...s, pay };
    }

    it("behaves as before and ignores the header", async () => {
      const { pay } = await costSetup();
      const first = await pay(
        { idempotencyKey: "body-key-0001" },
        { [HEADER]: KEY },
      );
      expect(first.res.status).toBe(201);
      const retry = await pay(
        { idempotencyKey: "body-key-0001" },
        { [HEADER]: "other-header-key" },
      );
      expect(retry.res.status).toBe(200);
      expect(retry.res.headers.get(REPLAYED)).toBeNull();
      expect(retry.body).toEqual(first.body);
      expect(keyRows()).toHaveLength(0);
    });

    it("does not read a header that would be invalid", async () => {
      const { pay } = await costSetup();
      const r = await pay(
        { idempotencyKey: "body-key-0001" },
        { [HEADER]: "x" },
      );
      expect(r.res.status).toBe(201);
    });

    it("still answers the body key's own 409", async () => {
      const { pay } = await costSetup();
      await pay({ idempotencyKey: "body-key-0001" }, { [HEADER]: KEY });
      const other = await pay(
        { idempotencyKey: "body-key-0001", amountMinor: 5 },
        { [HEADER]: KEY },
      );
      expect([other.res.status, errorDetailCode(other)]).toEqual([
        409,
        "idempotency_key_reused",
      ]);
      expect(keyRows()).toHaveLength(0);
    });

    it("uses the header when the body carries no key", async () => {
      const { pay, call } = await costSetup();
      const first = await pay({}, { [HEADER]: KEY });
      const again = await pay({}, { [HEADER]: KEY });
      expect([first.res.status, again.res.status]).toEqual([201, 200]);
      expect(again.res.headers.get(REPLAYED)).toBe("true");
      expect(again.body).toEqual(first.body);
      const list = (await call("GET", "/api/v1/costs")).body as {
        items: unknown[];
      };
      expect(list.items).toHaveLength(1);
    });
  });

  describe("an endpoint that takes no key", () => {
    it("ignores the header on a read-only POST", async () => {
      const { call, withKey } = await setup();
      const send = (key: string) =>
        call("POST", "/api/v1/tasks/preview", {
          json: {
            trigger: {
              v: 1,
              type: "interval",
              every: 30,
              unit: "day",
              anchor: "completion",
              startDate: today(5),
            },
          },
          ...withKey(key),
        });
      const first = await send(KEY);
      const again = await send(KEY);
      expect([first.res.status, again.res.status]).toEqual([200, 200]);
      expect(again.res.headers.get(REPLAYED)).toBeNull();
      expect((await send("x")).res.status).toBe(200);
      expect(keyRows()).toHaveLength(0);
    });

    it("ignores the header where the request or the answer holds a secret", async () => {
      const { call, withKey } = await setup();
      const send = () =>
        call("POST", "/api/v1/tokens", {
          json: {
            name: "Home Assistant",
            scopes: ["read"],
            kind: "integration",
          },
          ...withKey(),
        });
      const a = await send();
      const b = await send();
      expect([a.res.status, b.res.status]).toEqual([201, 201]);
      expect(b.res.headers.get(REPLAYED)).toBeNull();
      expect(keyRows()).toHaveLength(0);
    });
  });

  describe("a multipart upload", () => {
    const upload = (
      call: ReturnType<typeof createCaller>,
      ownerId: string,
      bytes: Uint8Array,
      key: string | null = KEY,
      name = "bild.png",
    ) =>
      call("POST", "/api/v1/attachments", {
        form: {
          file: new File([bytes as BlobPart], name, { type: "image/png" }),
          ownerType: "defect",
          ownerId,
        },
        ...(key === null ? {} : { headers: { [HEADER]: key } }),
      });

    async function withDefect() {
      const s = await setup();
      const defect = (await s.report(s.call, null)).body as { id: string };
      return { ...s, defectId: defect.id };
    }

    it("stores the file once and answers a repeat with the first answer", async () => {
      const { call, defectId } = await withDefect();
      const png = plainPng(30, 20);
      const first = await upload(call, defectId, png);
      expect(first.res.status).toBe(201);
      const again = await upload(call, defectId, png);
      expect(again.res.status).toBe(200);
      expect(again.res.headers.get(REPLAYED)).toBe("true");
      expect(again.body).toEqual(first.body);
      expect(count(attachments)).toBe(1);
    });

    it("treats another file under the same key as another request", async () => {
      const { call, defectId } = await withDefect();
      await upload(call, defectId, plainPng(30, 20));
      const other = await upload(call, defectId, plainPng(31, 20));
      expect([other.res.status, errorDetailCode(other)]).toEqual([
        409,
        "idempotency_key_reused",
      ]);
      expect(count(attachments)).toBe(1);
    });

    it("treats the same bytes under another name as another request", async () => {
      const { call, defectId } = await withDefect();
      const png = plainPng(30, 20);
      await upload(call, defectId, png);
      const other = await upload(call, defectId, png, KEY, "anders.png");
      expect(errorDetailCode(other)).toBe("idempotency_key_reused");
    });

    it("frees the key when the upload is refused", async () => {
      const { call, defectId } = await withDefect();
      const refused = await upload(call, "no-such-owner", plainPng(30, 20));
      expect(refused.res.status).toBeGreaterThanOrEqual(400);
      expect(keyRows()).toHaveLength(0);
      const fixed = await upload(call, defectId, plainPng(30, 20));
      expect(fixed.res.status).toBe(201);
    });
  });

  describe("a request from a browser session", () => {
    it("still needs the app's origin", async () => {
      const { call, withKey } = await setup();
      const r = await call("POST", "/api/v1/defects", {
        json: { title: "Riss" },
        origin: "https://evil.example.org",
        ...withKey(),
      });
      expect(r.res.status).toBe(403);
      expect(errorCode(r)).toBe("csrf_failed");
      expect(count(defects)).toBe(0);
      expect(keyRows()).toHaveLength(0);
    });

    it("does not let a refused cross-origin request answer from a stored one", async () => {
      const { call, withKey } = await setup();
      await call("POST", "/api/v1/defects", {
        json: { title: "Riss" },
        ...withKey(),
      });
      const r = await call("POST", "/api/v1/defects", {
        json: { title: "Riss" },
        origin: "https://evil.example.org",
        ...withKey(),
      });
      expect(r.res.status).toBe(403);
      expect(r.res.headers.get(REPLAYED)).toBeNull();
    });

    it("does not answer an anonymous caller from a stored request", async () => {
      const { call, withKey } = await setup();
      await call("POST", "/api/v1/defects", {
        json: { title: "Riss" },
        ...withKey(),
      });
      const anonymous = await createCaller({ bearer: "hw_invalid" })(
        "POST",
        "/api/v1/defects",
        { json: { title: "Riss" }, ...withKey() },
      );
      expect(anonymous.res.status).toBe(401);
      expect(anonymous.res.headers.get(REPLAYED)).toBeNull();
    });

    it("scopes by user id in the table", async () => {
      const { anna, report, callBen } = await setup();
      await report();
      await report(callBen);
      const mine = getDB()
        .select()
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.userId, anna.id),
            eq(idempotencyKeys.key, KEY),
          ),
        )
        .all();
      expect(mine).toHaveLength(1);
    });
  });

  describe("the privileges of the caller", () => {
    const fake = useFakeCalendars();
    const png = plainPng(30, 20);
    const uploadToPage = (
      call: ReturnType<typeof createCaller>,
      pageId: string,
      key = KEY,
    ) =>
      call("POST", "/api/v1/attachments", {
        form: {
          file: new File([png as BlobPart], "bild.png", { type: "image/png" }),
          ownerType: "page",
          ownerId: pageId,
        },
        headers: { [HEADER]: key },
      });

    it("does not give a demoted administrator the stored answer of what only an administrator may do", async () => {
      const admin = await createTestUser({ role: "admin" });
      const call = createCaller({ session: loginTestUser(admin).token });
      connectCalendarSystem(ctxAt(getDB(), Date.now()));
      fake.add(CALENDAR_ID, { name: "Haushalt" });
      const target = (key = KEY) =>
        call("POST", "/api/v1/calendar-targets", {
          json: {
            provider: PROVIDER,
            remoteCalendarId: CALENDAR_ID,
            config: { kinds: ["appointments"] },
          },
          headers: { [HEADER]: key },
        });

      const first = await target();
      expect(first.res.status).toBe(201);
      const stillAdmin = await target();
      expect([stillAdmin.res.status, stillAdmin.body]).toEqual([
        200,
        first.body,
      ]);

      setUserRole(admin.id, "member");
      const demoted = await target();
      expect([demoted.res.status, errorDetailCode(demoted)]).toEqual([
        409,
        "idempotency_key_reused",
      ]);
      expect(demoted.res.headers.get(REPLAYED)).toBeNull();
      expect(JSON.stringify(demoted.body)).not.toContain(
        (first.body as { id: string }).id,
      );
      expect(errorCode(await target("another-key-0001"))).toBe("forbidden");
      expect(count(calendarTargets)).toBe(1);
    });

    it("does not repeat an upload that needed docs:write to a token that lacks it", async () => {
      const { anna, call } = await setup();
      const page = (
        await call("POST", "/api/v1/pages", { json: { title: "Doku" } })
      ).body as { id: string };
      const narrow = createCaller({
        bearer: createTestToken(anna, { scopes: ["read", "write"] }).token,
      });

      const first = await uploadToPage(call, page.id);
      expect(first.res.status).toBe(201);
      const narrowed = await uploadToPage(narrow, page.id);
      expect([narrowed.res.status, errorDetailCode(narrowed)]).toEqual([
        409,
        "idempotency_key_reused",
      ]);
      expect(narrowed.res.headers.get(REPLAYED)).toBeNull();
      expect(count(attachments)).toBe(1);
      expect(
        errorCode(await uploadToPage(narrow, page.id, "other-key-0001")),
      ).toBe("forbidden");
    });

    it("repeats an answer to the same person with the same privileges through another credential", async () => {
      const { call, viaToken, anna, report } = await setup();
      const first = await report(call);
      const again = await report(viaToken);
      expect(again.res.status).toBe(200);
      expect(again.res.headers.get(REPLAYED)).toBe("true");
      expect(again.body).toEqual(first.body);
      const sameScopes = createCaller({
        bearer: createTestToken(anna, {
          scopes: [...scopesForRole("member")].reverse(),
        }).token,
      });
      expect((await report(sameScopes)).res.status).toBe(200);
      expect(count(defects)).toBe(1);
    });

    it("tells a token with fewer scopes than the session apart", async () => {
      const { call, anna, report } = await setup();
      await report(call);
      const mobile = createCaller({ bearer: createTestToken(anna).token });
      const again = await report(mobile);
      expect([again.res.status, errorDetailCode(again)]).toEqual([
        409,
        "idempotency_key_reused",
      ]);
      expect(count(defects)).toBe(1);
    });
  });

  describe("an endpoint whose repeat must run again", () => {
    it("revokes the tokens that exist at the time of every request, whatever the header says", async () => {
      const admin = await createTestUser({ role: "admin" });
      const member = await createTestUser();
      const call = createCaller({ session: loginTestUser(admin).token });
      const revoke = () =>
        call("POST", `/api/v1/users/${member.id}/revoke-tokens`, {
          headers: { [HEADER]: KEY },
        });
      createTestToken(member);
      const first = await revoke();
      expect([first.res.status, first.body]).toEqual([200, { revoked: 1 }]);
      createTestToken(member);
      const again = await revoke();
      expect([again.res.status, again.body]).toEqual([200, { revoked: 1 }]);
      expect(again.res.headers.get(REPLAYED)).toBeNull();
      expect(keyRows()).toHaveLength(0);
    });
  });

  describe("a body nested far deeper than any endpoint needs", () => {
    // The `trigger` of a task is not a strict object: the schema strips what it does not know, so the body is accepted.
    const nestedJunk = (levels: number) =>
      `{"title":"Filter","trigger":{"v":1,"type":"interval","every":3,"unit":"month","anchor":"completion","startDate":"2026-06-20","junk":${"[".repeat(levels)}${"]".repeat(levels)}}}`;
    const tasks = (call: ReturnType<typeof createCaller>) =>
      call("GET", "/api/v1/tasks").then(
        (r) => (r.body as { items: unknown[] }).items.length,
      );

    it("is a 400 with the header, not a 500, and carried out without it", async () => {
      const { call, withKey } = await setup();
      const refused = await call("POST", "/api/v1/tasks", {
        rawBody: nestedJunk(20_000),
        ...withKey(),
      });
      expect([refused.res.status, errorCode(refused)]).toEqual([
        400,
        "invalid_request",
      ]);
      expect(
        (
          refused.body as {
            error: { details: { header: { fieldErrors: object } } };
          }
        ).error.details.header.fieldErrors,
      ).toHaveProperty("Idempotency-Key");
      expect(await tasks(call)).toBe(0);
      expect(keyRows()).toHaveLength(0);

      const without = await call("POST", "/api/v1/tasks", {
        rawBody: nestedJunk(20_000),
      });
      expect(without.res.status).toBe(201);
    });

    it("is read as long as it stays within the limit", async () => {
      const { call, withKey } = await setup();
      const send = () =>
        call("POST", "/api/v1/tasks", {
          rawBody: nestedJunk(60),
          ...withKey(),
        });
      expect((await send()).res.status).toBe(201);
      const again = await send();
      expect(again.res.status).toBe(200);
      expect(again.res.headers.get(REPLAYED)).toBe("true");
      expect(await tasks(call)).toBe(1);
    });
  });
});
