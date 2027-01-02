import { describe, expect, it } from "vitest";
import { createCaller, errorCode } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
  type TestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { today } from "#lib/testing/dates.ts";

type Json = Record<string, unknown>;
type TaskBody = {
  id: string;
  title: string;
  state: {
    status: string;
    dueDate: string | null;
    occurrenceKey: string;
    currentAssigneeUserId: string | null;
    currentAssigneeUserIds: string[];
  } | null;
  assignMode: string;
  assigneeUserId: string | null;
  assigneeUserIds: string[];
  snoozedUntil: string | null;
  archivedAt: string | null;
};

const interval = (startDate: string, every = 30) => ({
  v: 1,
  type: "interval",
  every,
  unit: "day",
  anchor: "completion",
  startDate,
});

describe("tasks API", () => {
  useTestDB();
  async function member(opts: { displayName?: string } = {}) {
    const user = await createTestUser(opts);
    return { user, call: createCaller({ session: loginTestUser(user).token }) };
  }
  const create = (call: ReturnType<typeof createCaller>, json: Json) =>
    call("POST", "/api/v1/tasks", {
      json: { title: "Filter wechseln", trigger: interval(today(5)), ...json },
    });

  it("creates a task with its due state and reads it back with details", async () => {
    const { call } = await member();
    const created = await create(call, {
      category: "filter",
      priority: "high",
      effortMinutes: 20,
    });
    expect(created.res.status).toBe(201);
    const task = created.body as TaskBody;
    expect(created.body).toMatchObject({
      title: "Filter wechseln",
      category: "filter",
      priority: "high",
      effortMinutes: 20,
      assignMode: "none",
      source: "manual",
      state: { status: "open", dueDate: today(5), occurrenceKey: today(5) },
    });

    const got = await call("GET", `/api/v1/tasks/${task.id}`);
    expect(got.res.status).toBe(200);
    expect(got.body).toMatchObject({
      id: task.id,
      preparations: [],
      recentCompletions: [],
    });
  });

  it("rejects invalid triggers and bodies", async () => {
    const { call } = await member();
    for (const json of [
      { trigger: { v: 1, type: "interval" } },
      { trigger: { v: 1, type: "teleport" } },
      { trigger: { ...interval(today(1)), startDate: "2026-02-30" } },
      { title: "" },
      { category: "nope" },
      { unknown: true },
      { effortMinutes: 0 },
      { externalSource: "seed" },
    ]) {
      const r = await create(call, json);
      expect([r.res.status, errorCode(r)], JSON.stringify(json)).toEqual([
        400,
        "invalid_request",
      ]);
    }
    const noTrigger = await call("POST", "/api/v1/tasks", {
      json: { title: "x" },
    });
    expect(noTrigger.res.status).toBe(400);
  });

  it("checks references and assignment", async () => {
    const { call, user } = await member();
    for (const json of [
      { assetId: "nope" },
      { roomId: "nope" },
      { assignMode: "fixed" },
      { assignMode: "fixed", assigneeUserId: "ghost" },
      { assignMode: "rotate", rotationOrder: [] },
    ]) {
      const r = await create(call, json);
      expect([r.res.status, errorCode(r)], JSON.stringify(json)).toEqual([
        400,
        "invalid_request",
      ]);
    }
    const ok = await create(call, {
      assignMode: "fixed",
      assigneeUserId: user.id,
    });
    expect((ok.body as TaskBody).state?.currentAssigneeUserId).toBe(user.id);
  });

  describe("several assignees", () => {
    async function household() {
      const anna = await member({ displayName: "Anna" });
      const ben = await member({ displayName: "Ben" });
      const cleo = await member({ displayName: "Cleo" });
      return { anna, ben, cleo };
    }
    const assigneesOf = (body: unknown) => {
      const task = body as TaskBody;
      return {
        first: task.assigneeUserId,
        all: task.assigneeUserIds,
        current: task.state?.currentAssigneeUserIds,
        currentFirst: task.state?.currentAssigneeUserId,
      };
    };

    it("creates a fixed task for several people, the single field being the first", async () => {
      const { anna, ben } = await household();
      const created = await create(anna.call, {
        assignMode: "fixed",
        assigneeUserIds: [ben.user.id, anna.user.id],
      });
      expect(created.res.status).toBe(201);
      expect(assigneesOf(created.body)).toEqual({
        first: ben.user.id,
        all: [ben.user.id, anna.user.id],
        current: [ben.user.id, anna.user.id],
        currentFirst: ben.user.id,
      });
      const got = await anna.call(
        "GET",
        `/api/v1/tasks/${(created.body as TaskBody).id}`,
      );
      expect(assigneesOf(got.body).all).toEqual([ben.user.id, anna.user.id]);
    });

    it("an older client sends one person and reads one person, and the list is there too", async () => {
      const { anna } = await household();
      const created = await create(anna.call, {
        assignMode: "fixed",
        assigneeUserId: anna.user.id,
      });
      expect(assigneesOf(created.body)).toEqual({
        first: anna.user.id,
        all: [anna.user.id],
        current: [anna.user.id],
        currentFirst: anna.user.id,
      });
      const none = await create(anna.call, {});
      expect(assigneesOf(none.body)).toEqual({
        first: null,
        all: [],
        current: [],
        currentFirst: null,
      });
    });

    it("the list wins when both fields are sent, on create and on update", async () => {
      const { anna, ben, cleo } = await household();
      const created = await create(anna.call, {
        assignMode: "fixed",
        assigneeUserId: cleo.user.id,
        assigneeUserIds: [anna.user.id, ben.user.id],
      });
      expect(assigneesOf(created.body).all).toEqual([
        anna.user.id,
        ben.user.id,
      ]);
      const id = (created.body as TaskBody).id;
      const patched = await anna.call("PATCH", `/api/v1/tasks/${id}`, {
        json: { assigneeUserId: cleo.user.id, assigneeUserIds: [ben.user.id] },
      });
      expect(assigneesOf(patched.body)).toMatchObject({
        first: ben.user.id,
        all: [ben.user.id],
      });
    });

    it("an older client saving the task it knows one assignee of leaves the others in place", async () => {
      const { anna, ben, cleo } = await household();
      const created = await create(anna.call, {
        assignMode: "fixed",
        assigneeUserIds: [anna.user.id, ben.user.id],
      });
      const id = (created.body as TaskBody).id;
      const resaved = await anna.call("PATCH", `/api/v1/tasks/${id}`, {
        json: {
          title: "Neu benannt",
          assignMode: "fixed",
          assigneeUserId: anna.user.id,
        },
      });
      expect(resaved.res.status).toBe(200);
      expect(assigneesOf(resaved.body).all).toEqual([
        anna.user.id,
        ben.user.id,
      ]);
      const changed = await anna.call("PATCH", `/api/v1/tasks/${id}`, {
        json: { assignMode: "fixed", assigneeUserId: cleo.user.id },
      });
      expect(assigneesOf(changed.body).all).toEqual([cleo.user.id]);
    });

    it("refuses nobody, a person twice, a person that does not exist and more than the cap, on the field of the request", async () => {
      const { anna, ben } = await household();
      const many = Array.from({ length: 21 }, (_, i) => `user-${i}`);
      for (const [json, field] of [
        [{ assignMode: "fixed", assigneeUserIds: [] }, "assigneeUserIds"],
        [
          {
            assignMode: "fixed",
            assigneeUserIds: [anna.user.id, anna.user.id],
          },
          "assigneeUserIds",
        ],
        [
          { assignMode: "fixed", assigneeUserIds: [anna.user.id, "ghost"] },
          "assigneeUserIds",
        ],
        [{ assignMode: "fixed", assigneeUserIds: many }, "assigneeUserIds"],
        [{ assignMode: "fixed", assigneeUserIds: [""] }, "assigneeUserIds"],
        [{ assignMode: "fixed", assigneeUserId: "ghost" }, "assigneeUserId"],
        [{ assignMode: "fixed" }, "assigneeUserId"],
      ] as const) {
        const r = await create(anna.call, json);
        expect([r.res.status, errorCode(r)], JSON.stringify(json)).toEqual([
          400,
          "invalid_request",
        ]);
        const details = (
          r.body as {
            error: {
              details: {
                body: { fieldErrors: Record<string, string[]> };
              };
            };
          }
        ).error.details;
        expect(
          Object.keys(details.body.fieldErrors),
          JSON.stringify(json),
        ).toContain(field);
      }
      const notAList = await create(anna.call, {
        assignMode: "fixed",
        assigneeUserIds: ben.user.id,
      });
      expect(notAList.res.status).toBe(400);
      const nullList = await create(anna.call, {
        assignMode: "fixed",
        assigneeUserIds: null,
      });
      expect(nullList.res.status).toBe(400);
    });

    it("lists a shared task for each assignee under assignee=me and assignee=<id>", async () => {
      const { anna, ben, cleo } = await household();
      await create(anna.call, {
        title: "Gemeinsam",
        assignMode: "fixed",
        assigneeUserIds: [anna.user.id, ben.user.id],
      });
      await create(anna.call, {
        title: "Nur Cleo",
        assignMode: "fixed",
        assigneeUserIds: [cleo.user.id],
      });
      await create(anna.call, { title: "Niemand" });
      const titles = async (call: ReturnType<typeof createCaller>, q: string) =>
        (
          (await call("GET", `/api/v1/tasks${q}`)).body as {
            items: TaskBody[];
          }
        ).items
          .map((t) => t.title)
          .sort();
      expect(await titles(anna.call, "?assignee=me")).toEqual(["Gemeinsam"]);
      expect(await titles(ben.call, "?assignee=me")).toEqual(["Gemeinsam"]);
      expect(await titles(cleo.call, "?assignee=me")).toEqual(["Nur Cleo"]);
      expect(await titles(anna.call, `?assignee=${ben.user.id}`)).toEqual([
        "Gemeinsam",
      ]);
      expect(await titles(anna.call, `?assignee=${cleo.user.id}`)).toEqual([
        "Nur Cleo",
      ]);
    });

    it("any assignee completing the task completes it for all of them", async () => {
      const { anna, ben } = await household();
      const created = await create(anna.call, {
        assignMode: "fixed",
        assigneeUserIds: [anna.user.id, ben.user.id],
        trigger: interval(today(-1), 30),
      });
      const task = created.body as TaskBody;
      expect(task.state?.status).toBe("overdue");
      const done = await ben.call("POST", `/api/v1/tasks/${task.id}/complete`, {
        json: {},
      });
      expect(done.res.status).toBe(201);
      const after = (await anna.call("GET", `/api/v1/tasks/${task.id}`))
        .body as TaskBody;
      expect(after.state?.status).toBe("ok");
      expect(after.state?.currentAssigneeUserIds).toEqual([
        anna.user.id,
        ben.user.id,
      ]);
      expect(
        (
          (await anna.call("GET", "/api/v1/completions")).body as {
            items: { taskId: string; userId: string }[];
          }
        ).items.filter((c) => c.taskId === task.id),
      ).toHaveLength(1);
    });

    it("a rotation still has one person at a time, in both fields", async () => {
      const { anna, ben } = await household();
      const created = await create(anna.call, {
        assignMode: "rotate",
        rotationOrder: [ben.user.id, anna.user.id],
      });
      expect(assigneesOf(created.body)).toEqual({
        first: null,
        all: [],
        current: [ben.user.id],
        currentFirst: ben.user.id,
      });
    });
  });

  it("conflicts on a duplicate external reference", async () => {
    const { call } = await member();
    const json = { externalSource: "seed", externalRef: "putzen" };
    expect((await create(call, json)).res.status).toBe(201);
    const dup = await create(call, json);
    expect([dup.res.status, errorCode(dup)]).toEqual([409, "conflict"]);
  });

  it("lists with filters and cursor", async () => {
    const { call, user } = await member();
    await create(call, {
      title: "Überfällig",
      trigger: interval(today(-3)),
      category: "cleaning",
    });
    await create(call, {
      title: "Bald",
      trigger: interval(today(2)),
      assignMode: "fixed",
      assigneeUserId: user.id,
    });
    await create(call, { title: "Später", trigger: interval(today(40)) });
    const titles = async (q = "") =>
      (
        (await call("GET", `/api/v1/tasks${q}`)).body as { items: TaskBody[] }
      ).items.map((t) => t.title);
    expect(await titles()).toEqual(["Überfällig", "Bald", "Später"]);
    expect(await titles("?status=overdue")).toEqual(["Überfällig"]);
    expect(await titles("?category=cleaning")).toEqual(["Überfällig"]);
    expect(await titles("?assignee=me")).toEqual(["Bald"]);
    expect(await titles(`?assignee=${user.id}`)).toEqual(["Bald"]);
    expect(await titles("?q=spät")).toEqual(["Später"]);
    const page = (await call("GET", "/api/v1/tasks?limit=2")).body as {
      items: TaskBody[];
      nextCursor: string;
    };
    expect(page.items).toHaveLength(2);
    const rest = (
      await call("GET", `/api/v1/tasks?limit=2&cursor=${page.nextCursor}`)
    ).body as { items: TaskBody[]; nextCursor: null };
    expect(rest.items.map((t) => t.title)).toEqual(["Später"]);
    expect((await call("GET", "/api/v1/tasks?status=weird")).res.status).toBe(
      400,
    );
  });

  it("updates a task, re-evaluating its due state, and archives it", async () => {
    const { call } = await member();
    const task = (await create(call, {})).body as TaskBody;
    const updated = await call("PATCH", `/api/v1/tasks/${task.id}`, {
      json: {
        title: "Neuer Titel",
        trigger: interval(today(-1)),
        graceDays: 0,
      },
    });
    expect(updated.body).toMatchObject({
      title: "Neuer Titel",
      state: { status: "overdue", dueDate: today(-1) },
    });
    const archived = await call("PATCH", `/api/v1/tasks/${task.id}`, {
      json: { archived: true },
    });
    expect((archived.body as TaskBody).archivedAt).toMatch(/Z$/);
    expect(
      ((await call("GET", "/api/v1/tasks")).body as { items: unknown[] }).items,
    ).toHaveLength(0);
    expect(
      (
        (await call("GET", "/api/v1/tasks?includeArchived=true")).body as {
          items: unknown[];
        }
      ).items,
    ).toHaveLength(1);
    const invalid = await call("PATCH", `/api/v1/tasks/${task.id}`, {
      json: {},
    });
    expect(invalid.res.status).toBe(400);
    expect(
      (
        await call("PATCH", `/api/v1/tasks/${task.id}`, {
          json: { status: "ok" },
        })
      ).res.status,
    ).toBe(400);
  });

  it("deletes a task", async () => {
    const { call } = await member();
    const task = (await create(call, {})).body as TaskBody;
    expect((await call("DELETE", `/api/v1/tasks/${task.id}`)).res.status).toBe(
      204,
    );
    expect(errorCode(await call("GET", `/api/v1/tasks/${task.id}`))).toBe(
      "not_found",
    );
  });

  it("answers 404 for unknown tasks everywhere", async () => {
    const { call } = await member();
    for (const [method, path, json] of [
      ["GET", "/api/v1/tasks/nope", undefined],
      ["PATCH", "/api/v1/tasks/nope", { title: "x" }],
      ["DELETE", "/api/v1/tasks/nope", undefined],
      ["POST", "/api/v1/tasks/nope/complete", {}],
      ["POST", "/api/v1/tasks/nope/skip", {}],
      ["POST", "/api/v1/tasks/nope/snooze", { until: today(3) }],
    ] as const) {
      const r = await call(method, path, { json });
      expect([r.res.status, errorCode(r)], `${method} ${path}`).toEqual([
        404,
        "not_found",
      ]);
    }
  });

  describe("preview", () => {
    it("evaluates a trigger without storing anything", async () => {
      const { call } = await member();
      const r = await call("POST", "/api/v1/tasks/preview", {
        json: { trigger: interval(today(3)) },
      });
      expect(r.res.status).toBe(200);
      expect(r.body).toMatchObject({
        status: "open",
        dueDate: today(3),
        dueKind: "exact",
        reasons: ["never_completed"],
      });
      expect(
        ((await call("GET", "/api/v1/tasks")).body as { items: unknown[] })
          .items,
      ).toHaveLength(0);
    });

    it("takes a date, grace and lead window", async () => {
      const { call } = await member();
      const r = await call("POST", "/api/v1/tasks/preview", {
        json: {
          trigger: interval("2026-06-20"),
          today: "2026-06-21",
          graceDays: 2,
          dueSoonDays: 30,
        },
      });
      expect(r.body).toMatchObject({ status: "due", dueDate: "2026-06-20" });
    });

    it("validates the trigger", async () => {
      const { call } = await member();
      expect(
        (
          await call("POST", "/api/v1/tasks/preview", {
            json: { trigger: { v: 1, type: "nope" } },
          })
        ).res.status,
      ).toBe(400);
      expect(
        (await call("POST", "/api/v1/tasks/preview", { json: {} })).res.status,
      ).toBe(400);
    });

    it("refuses trigger dates outside 1900 to 2200, on preview, create and update", async () => {
      const { call } = await member();
      const task = (await create(call, { trigger: interval(today(3)) }))
        .body as TaskBody;
      for (const date of [
        "0001-01-05",
        "1899-12-31",
        "2201-01-01",
        "9999-12-31",
      ]) {
        for (const trigger of [
          interval(date),
          { v: 1, type: "one_off", date },
          { v: 1, type: "warranty", until: today(30), extendedUntil: date },
          {
            v: 1,
            type: "calendar",
            freq: "weekly",
            interval: 1,
            byWeekday: [1],
            startDate: date,
          },
        ]) {
          const label = `${trigger.type} ${date}`;
          for (const r of [
            await call("POST", "/api/v1/tasks/preview", { json: { trigger } }),
            await create(call, { trigger }),
            await call("PATCH", `/api/v1/tasks/${task.id}`, {
              json: { trigger },
            }),
          ]) {
            expect([r.res.status, errorCode(r)], label).toEqual([
              400,
              "invalid_request",
            ]);
          }
        }
      }
      for (const date of ["1900-01-01", "2200-12-31"]) {
        expect(
          (await create(call, { trigger: { v: 1, type: "one_off", date } })).res
            .status,
          date,
        ).toBe(201);
      }
      const list = await call("GET", "/api/v1/tasks");
      expect((list.body as { items: unknown[] }).items).toHaveLength(3);
      expect((await call("GET", "/api/v1/dashboard")).res.status).toBe(200);
    });

    it("works with read-only tokens", async () => {
      const user = await createTestUser();
      const reader = createCaller({
        bearer: createTestToken(user, { scopes: ["read"], kind: "mcp" }).token,
      });
      const r = await reader("POST", "/api/v1/tasks/preview", {
        json: { trigger: interval(today(3)) },
      });
      expect(r.res.status).toBe(200);
    });
  });

  describe("complete, skip and snooze", () => {
    it("completes: returns the completion and the re-evaluated task", async () => {
      const { call, user } = await member({ displayName: "Anna" });
      const task = (
        await create(call, { trigger: interval(today(-2)), title: "Putzen" })
      ).body as TaskBody;
      const r = await call("POST", `/api/v1/tasks/${task.id}/complete`, {
        json: { note: "erledigt", counterValue: 12.5 },
      });
      expect(r.res.status).toBe(201);
      expect(r.body).toMatchObject({
        completion: {
          taskId: task.id,
          taskTitle: "Putzen",
          kind: "done",
          source: "manual",
          userId: user.id,
          userName: "Anna",
          note: "erledigt",
          counterValue: 12.5,
          completedDate: today(),
          occurrenceKey: today(-2),
          dueDateAtCompletion: today(-2),
          revokedAt: null,
        },
        task: { id: task.id, state: { status: "ok", dueDate: today(30) } },
      });
    });

    it("shows completions in the task detail and the global list", async () => {
      const { call } = await member();
      const task = (await create(call, {})).body as TaskBody;
      await call("POST", `/api/v1/tasks/${task.id}/complete`, { json: {} });
      const detail = (await call("GET", `/api/v1/tasks/${task.id}`)).body as {
        recentCompletions: unknown[];
      };
      expect(detail.recentCompletions).toHaveLength(1);
      const list = (await call("GET", "/api/v1/completions")).body as {
        items: unknown[];
      };
      expect(list.items).toHaveLength(1);
    });

    it("attributes sessions as manual or qr, and ignores a token's claim", async () => {
      const { call, user } = await member();
      const task = (await create(call, {})).body as TaskBody;
      const source = async (
        c: ReturnType<typeof createCaller>,
        body: Json = {},
      ) =>
        (
          (await c("POST", `/api/v1/tasks/${task.id}/complete`, { json: body }))
            .body as { completion: { source: string } }
        ).completion.source;
      expect(await source(call)).toBe("manual");
      expect(await source(call, { source: "qr" })).toBe("qr");
      expect(await source(call, { source: "notification" })).toBe(
        "notification",
      );
      for (const [kind, expected] of [
        ["mcp", "mcp"],
        ["ha", "ha"],
        ["integration", "api"],
        ["mobile", "api"],
      ] as const) {
        const token = createTestToken(user, {
          kind,
          scopes: ["read", "write"],
        }).token;
        const tokenCall = createCaller({ bearer: token });
        expect(await source(tokenCall), kind).toBe(expected);
        expect(
          await source(tokenCall, { source: "qr" }),
          `${kind} claiming qr`,
        ).toBe(expected);
      }
    });

    it("rejects sources a client may not choose", async () => {
      const { call } = await member();
      const task = (await create(call, {})).body as TaskBody;
      for (const source of ["mcp", "ha", "system", "api", "kept"]) {
        const r = await call("POST", `/api/v1/tasks/${task.id}/complete`, {
          json: { source },
        });
        expect(r.res.status, source).toBe(400);
      }
    });

    it("is idempotent by key: the replay answers 200 with the first completion", async () => {
      const { call } = await member();
      const task = (await create(call, {})).body as TaskBody;
      const first = await call("POST", `/api/v1/tasks/${task.id}/complete`, {
        json: { idempotencyKey: "same-tap-aaaa" },
      });
      const second = await call("POST", `/api/v1/tasks/${task.id}/complete`, {
        json: { idempotencyKey: "same-tap-aaaa", note: "x" },
      });
      expect([first.res.status, second.res.status]).toEqual([201, 200]);
      expect(
        (second.body as { completion: { id: string } }).completion.id,
      ).toBe((first.body as { completion: { id: string } }).completion.id);
      const list = (await call("GET", `/api/v1/completions?taskId=${task.id}`))
        .body as { items: unknown[] };
      expect(list.items).toHaveLength(1);
      const other = (await create(call, {})).body as TaskBody;
      const clash = await call("POST", `/api/v1/tasks/${other.id}/complete`, {
        json: { idempotencyKey: "same-tap-aaaa" },
      });
      expect([clash.res.status, errorCode(clash)]).toEqual([409, "conflict"]);
    });

    it("supports backdating but not the future", async () => {
      const { call } = await member();
      const task = (await create(call, { trigger: interval(today(-10)) }))
        .body as TaskBody;
      const past = new Date(Date.now() - 3 * 86_400_000).toISOString();
      const r = await call("POST", `/api/v1/tasks/${task.id}/complete`, {
        json: { completedAt: past },
      });
      expect(r.res.status).toBe(201);
      expect(
        (r.body as { completion: { completedAt: string } }).completion
          .completedAt,
      ).toBe(past);
      const future = new Date(Date.now() + 2 * 86_400_000).toISOString();
      const bad = await call("POST", `/api/v1/tasks/${task.id}/complete`, {
        json: { completedAt: future },
      });
      expect([bad.res.status, errorCode(bad)]).toEqual([
        400,
        "invalid_request",
      ]);
      expect(
        (
          await call("POST", `/api/v1/tasks/${task.id}/complete`, {
            json: { completedAt: "yesterday" },
          })
        ).res.status,
      ).toBe(400);
    });

    it("validates the body", async () => {
      const { call } = await member();
      const task = (await create(call, {})).body as TaskBody;
      for (const json of [
        { extra: 1 },
        { note: 5 },
        { idempotencyKey: "short" },
        { counterValue: "x" },
      ]) {
        expect(
          (await call("POST", `/api/v1/tasks/${task.id}/complete`, { json }))
            .res.status,
        ).toBe(400);
      }
      const noBody = await call("POST", `/api/v1/tasks/${task.id}/complete`, {
        rawBody: "",
      });
      expect(noBody.res.status).toBe(400);
    });

    it("skips an occurrence", async () => {
      const { call } = await member();
      const task = (await create(call, { trigger: interval(today(-1)) }))
        .body as TaskBody;
      const r = await call("POST", `/api/v1/tasks/${task.id}/skip`, {
        json: { note: "verreist" },
      });
      expect(r.res.status).toBe(201);
      expect(r.body).toMatchObject({
        completion: { kind: "skipped", note: "verreist" },
        task: { state: { status: "ok" } },
      });
      expect(
        (
          await call("POST", `/api/v1/tasks/${task.id}/skip`, {
            json: { counterValue: 3 },
          })
        ).res.status,
      ).toBe(400);
    });

    describe("an occurrence that is done", () => {
      const oneOff = { v: 1, type: "one_off", date: today(-5) };
      const warranty = { v: 1, type: "warranty", until: today(5) };
      type Done = {
        completion: { id: string; kind: string };
        task: { state: { reasons: string[]; occurrenceKey: string } };
        alreadySettled?: boolean;
      };
      const entries = async (
        call: ReturnType<typeof createCaller>,
        taskId: string,
      ) =>
        (
          (await call("GET", `/api/v1/completions?taskId=${taskId}`)).body as {
            items: { id: string; kind: string }[];
          }
        ).items;

      it.each([
        ["one-off", oneOff],
        ["warranty", warranty],
      ])(
        "takes no second completion (%s), whoever sends it and however",
        async (_, trigger) => {
          const { call } = await member();
          const other = await member();
          const task = (await create(call, { trigger })).body as TaskBody;
          const path = `/api/v1/tasks/${task.id}/complete`;
          const first = await call("POST", path, { json: { note: "gemacht" } });
          expect(first.res.status).toBe(201);
          const { completion, alreadySettled } = first.body as Done;
          expect(alreadySettled).toBeUndefined();
          const device = createCaller({
            bearer: createTestToken(other.user, {
              kind: "mobile",
              scopes: ["read", "write"],
            }).token,
          });
          for (const [caller, json] of [
            [call, {}],
            [other.call, { idempotencyKey: "another-tap-aaaa" }],
            [
              device,
              {
                idempotencyKey: "another-tap-bbbb",
                occurrenceKey: task.state?.occurrenceKey,
                completedAt: new Date(Date.now() - 3_600_000).toISOString(),
              },
            ],
          ] as const) {
            const again = await caller("POST", path, { json });
            expect(again.res.status).toBe(200);
            expect(again.body).toMatchObject({
              completion: { id: completion.id, note: "gemacht" },
              task: { state: { status: "ok", reasons: ["completed"] } },
              alreadySettled: true,
            });
          }
          const skipped = await call("POST", `/api/v1/tasks/${task.id}/skip`, {
            json: {},
          });
          expect(skipped.res.status).toBe(200);
          expect(skipped.body).toMatchObject({
            completion: { id: completion.id, kind: "done" },
            alreadySettled: true,
          });
          expect(await entries(call, task.id)).toHaveLength(1);
        },
      );

      it("takes one of several that arrive at once", async () => {
        const { call } = await member();
        const task = (await create(call, { trigger: oneOff })).body as TaskBody;
        const answers = await Promise.all(
          Array.from({ length: 5 }, () =>
            call("POST", `/api/v1/tasks/${task.id}/complete`, { json: {} }),
          ),
        );
        expect(answers.map((r) => r.res.status).sort()).toEqual([
          200, 200, 200, 200, 201,
        ]);
        expect(await entries(call, task.id)).toHaveLength(1);
      });

      it("answers the repeat of the same request as before", async () => {
        const { call } = await member();
        const task = (await create(call, { trigger: oneOff })).body as TaskBody;
        const path = `/api/v1/tasks/${task.id}/complete`;
        const json = { idempotencyKey: "same-tap-aaaa", note: "gemacht" };
        const first = await call("POST", path, { json });
        const second = await call("POST", path, { json });
        expect([first.res.status, second.res.status]).toEqual([201, 200]);
        expect((second.body as Done).completion.id).toBe(
          (first.body as Done).completion.id,
        );
        expect((second.body as Done).alreadySettled).toBeUndefined();
      });

      it("refuses what would be lost: a note or a service log entry", async () => {
        const { call } = await member();
        const asset = (
          await call("POST", "/api/v1/assets", {
            json: { name: "Lüftung", kind: "device" },
          })
        ).body as { id: string };
        const task = (
          await create(call, { trigger: oneOff, assetId: asset.id })
        ).body as TaskBody;
        const path = `/api/v1/tasks/${task.id}/complete`;
        await call("POST", path, { json: {} });
        for (const json of [
          { note: "noch etwas" },
          { serviceLog: { kind: "maintenance", title: "Service" } },
        ]) {
          const r = await call("POST", path, { json });
          expect([r.res.status, errorCode(r)]).toEqual([409, "conflict"]);
          expect(r.body).toMatchObject({
            error: { details: { code: "already_settled" } },
          });
        }
        expect(await entries(call, task.id)).toHaveLength(1);
        const log = (
          await call("GET", `/api/v1/assets/${asset.id}/service-log`)
        ).body as { items: unknown[] };
        expect(log.items).toHaveLength(0);
      });

      it("takes one again after the first was undone", async () => {
        const { call } = await member();
        const task = (await create(call, { trigger: oneOff })).body as TaskBody;
        const path = `/api/v1/tasks/${task.id}/complete`;
        const first = (await call("POST", path, { json: {} })).body as Done;
        await call("DELETE", `/api/v1/completions/${first.completion.id}`);
        const again = await call("POST", path, { json: {} });
        expect(again.res.status).toBe(201);
        expect(await entries(call, task.id)).toHaveLength(1);
      });

      it("can still be done after it was skipped, once", async () => {
        const { call } = await member();
        const task = (await create(call, { trigger: oneOff })).body as TaskBody;
        const skip = `/api/v1/tasks/${task.id}/skip`;
        expect((await call("POST", skip, { json: {} })).res.status).toBe(201);
        expect((await call("POST", skip, { json: {} })).res.status).toBe(200);
        const path = `/api/v1/tasks/${task.id}/complete`;
        const done = await call("POST", path, { json: {} });
        expect(done.res.status).toBe(201);
        expect((done.body as Done).task.state.reasons).toEqual(["completed"]);
        expect((await call("POST", path, { json: {} })).res.status).toBe(200);
        expect((await entries(call, task.id)).map((c) => c.kind)).toEqual([
          "done",
          "skipped",
        ]);
      });

      it("leaves a recurring task its next one", async () => {
        const { call } = await member();
        const task = (await create(call, { trigger: interval(today(-1)) }))
          .body as TaskBody;
        const path = `/api/v1/tasks/${task.id}/complete`;
        for (let i = 0; i < 2; i++)
          expect((await call("POST", path, { json: {} })).res.status).toBe(201);
        const late = await call("POST", path, {
          json: { occurrenceKey: task.state?.occurrenceKey },
        });
        expect(late.res.status).toBe(201);
        expect(await entries(call, task.id)).toHaveLength(3);
      });

      it("counts every completion a period asks for", async () => {
        const { call } = await member();
        const task = (
          await create(call, {
            trigger: { v: 1, type: "min_per_period", count: 3, period: "year" },
          })
        ).body as TaskBody;
        for (let i = 0; i < 3; i++)
          expect(
            (
              await call("POST", `/api/v1/tasks/${task.id}/complete`, {
                json: {},
              })
            ).res.status,
          ).toBe(201);
        expect(await entries(call, task.id)).toHaveLength(3);
      });
    });

    it("refuses to complete an archived task", async () => {
      const { call } = await member();
      const task = (await create(call, {})).body as TaskBody;
      await call("PATCH", `/api/v1/tasks/${task.id}`, {
        json: { archived: true },
      });
      const r = await call("POST", `/api/v1/tasks/${task.id}/complete`, {
        json: {},
      });
      expect([r.res.status, errorCode(r)]).toEqual([409, "conflict"]);
    });

    it("snoozes and ends the snooze", async () => {
      const { call } = await member();
      const task = (await create(call, { trigger: interval(today(2)) }))
        .body as TaskBody;
      const snoozed = await call("POST", `/api/v1/tasks/${task.id}/snooze`, {
        json: { until: today(10) },
      });
      expect(snoozed.body).toMatchObject({
        snoozedUntil: today(10),
        state: { status: "snoozed" },
      });
      const woken = await call("POST", `/api/v1/tasks/${task.id}/snooze`, {
        json: { until: null },
      });
      expect(woken.body).toMatchObject({
        snoozedUntil: null,
        state: { status: "open" },
      });
      for (const until of [today(), today(-1), "soon"]) {
        expect(
          (
            await call("POST", `/api/v1/tasks/${task.id}/snooze`, {
              json: { until },
            })
          ).res.status,
          until,
        ).toBe(400);
      }
      expect(
        (await call("POST", `/api/v1/tasks/${task.id}/snooze`, { json: {} }))
          .res.status,
      ).toBe(400);
    });
  });

  describe("rotation through the API", () => {
    it("hands the turn to the next person after each completion", async () => {
      const anna = await createTestUser();
      const ben = await createTestUser();
      const asAnna = createCaller({ session: loginTestUser(anna).token });
      const asBen = createCaller({ session: loginTestUser(ben).token });
      const task = (
        await create(asAnna, {
          trigger: interval(today(-1), 7),
          assignMode: "rotate",
          rotationOrder: [anna.id, ben.id],
        })
      ).body as TaskBody;
      expect(task.state?.currentAssigneeUserId).toBe(anna.id);
      const first = await asAnna("POST", `/api/v1/tasks/${task.id}/complete`, {
        json: {},
      });
      expect(
        (first.body as { task: TaskBody }).task.state?.currentAssigneeUserId,
      ).toBe(ben.id);
      const second = await asBen("POST", `/api/v1/tasks/${task.id}/complete`, {
        json: {},
      });
      expect(
        (second.body as { task: TaskBody }).task.state?.currentAssigneeUserId,
      ).toBe(anna.id);
    });
  });

  describe("access", () => {
    it("lets read tokens look but not change", async () => {
      const user: TestUser = await createTestUser();
      const reader = createCaller({
        bearer: createTestToken(user, { scopes: ["read"], kind: "mcp" }).token,
      });
      expect((await reader("GET", "/api/v1/tasks")).res.status).toBe(200);
      const denied = await reader("POST", "/api/v1/tasks", {
        json: { title: "x", trigger: interval(today(1)) },
      });
      expect([denied.res.status, errorCode(denied)]).toEqual([
        403,
        "forbidden",
      ]);
    });

    it("domain data is shared: another member sees and completes the same task", async () => {
      const { call } = await member();
      const other = await member();
      const task = (await create(call, {})).body as TaskBody;
      expect(
        (await other.call("GET", `/api/v1/tasks/${task.id}`)).res.status,
      ).toBe(200);
      expect(
        (
          await other.call("POST", `/api/v1/tasks/${task.id}/complete`, {
            json: {},
          })
        ).res.status,
      ).toBe(201);
    });
  });
});
