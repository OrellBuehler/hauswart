import { describe, expect, it } from "vitest";
import { SYNC_TOPICS, type SyncTopic } from "#lib/api/enums.ts";
import { MOBILE_TOKEN_SCOPES } from "#lib/api/scopes.ts";
import { todayInHouseholdZone } from "#lib/server/config.ts";
import { getDB } from "#lib/server/db.ts";
import { createNotification } from "#lib/server/notifications/notifications.ts";
import { createCaller, errorCode, type ApiCall } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";

type State = { today: string; topics: Record<string, string> };
type Json = Record<string, unknown>;

const URL = "/api/v1/sync/state";
const wait = (ms = 3) => new Promise((resolve) => setTimeout(resolve, ms));

describe("GET /api/v1/sync/state", () => {
  useTestDB();

  async function setup(role: "member" | "admin" = "member") {
    const user = await createTestUser({ displayName: "Anna", role });
    const call = createCaller({ session: loginTestUser(user).token });
    const read = async (c: ApiCall = call) =>
      (await c("GET", URL)).body as State;
    return { user, call, read };
  }

  it("answers today and one token for every topic", async () => {
    const { call } = await setup();
    const r = await call("GET", URL);
    expect(r.res.status).toBe(200);
    const body = r.body as State;
    expect(body.today).toBe(todayInHouseholdZone());
    expect(Object.keys(body.topics).sort()).toEqual([...SYNC_TOPICS].sort());
    for (const token of Object.values(body.topics)) {
      expect(typeof token).toBe("string");
      expect(token).not.toBe("");
    }
  });

  it("answers the same tokens until something changes", async () => {
    const { read } = await setup();
    const a = await read();
    const b = await read();
    expect(b).toEqual(a);
  });

  it("is open to a session and to a token with the read scope, and to nobody else", async () => {
    const { user, read } = await setup();
    const viaToken = createCaller({
      bearer: createTestToken(user, { scopes: ["read"] }).token,
    });
    expect(await read(viaToken)).toEqual(await read());
    const deviceToken = createCaller({
      bearer: createTestToken(user, { scopes: MOBILE_TOKEN_SCOPES }).token,
    });
    expect((await deviceToken("GET", URL)).res.status).toBe(200);
    const noRead = createCaller({
      bearer: createTestToken(user, { scopes: ["write"] }).token,
    });
    expect(errorCode(await noRead("GET", URL))).toBe("forbidden");
    const anonymous = createCaller({ bearer: "hw_unknown" });
    expect((await anonymous("GET", URL)).res.status).toBe(401);
  });

  it("is the same for every member where the data is the household's", async () => {
    const { read, user } = await setup();
    const ben = await createTestUser({ displayName: "Ben" });
    const readBen = (c: ApiCall) => read(c);
    const benCall = createCaller({ session: loginTestUser(ben).token });
    const [a, b] = [await read(), await readBen(benCall)];
    expect(a.topics).toEqual(b.topics);
    expect(user.id).not.toBe(ben.id);
  });

  describe("a write through the API moves the token of its topic", () => {
    interface Action {
      name: string;
      run: (call: ApiCall) => Promise<unknown>;
      moves: SyncTopic[];
      keeps: SyncTopic[];
    }

    const ids: Record<string, string> = {};
    const created =
      (key: string, field = "id") =>
      async (r: unknown) => {
        const result = r as { res: Response; body: Json };
        expect(result.res.status, JSON.stringify(result.body)).toBeLessThan(
          300,
        );
        ids[key] = String(result.body[field]);
      };
    const ok = (r: unknown) => {
      const result = r as { res: Response; body: unknown };
      expect(result.res.status, JSON.stringify(result.body)).toBeLessThan(300);
    };
    const quiet: SyncTopic[] = [
      "notifications",
      "docs",
      "insurance",
      "household",
    ];

    const actions: Action[] = [
      {
        name: "creates a room",
        run: async (c) =>
          created("room")(
            await c("POST", "/api/v1/rooms", { json: { name: "Bad" } }),
          ),
        moves: ["rooms", "assets", "tasks", "defects"],
        keeps: quiet,
      },
      {
        name: "renames a room",
        run: async (c) =>
          ok(
            await c("PATCH", `/api/v1/rooms/${ids.room}`, {
              json: { name: "Gästebad" },
            }),
          ),
        moves: ["rooms", "assets", "tasks", "defects"],
        keeps: [...quiet, "contacts", "parts", "vehicles", "appointments"],
      },
      {
        name: "creates a contact",
        run: async (c) =>
          created("contact")(
            await c("POST", "/api/v1/contacts", {
              json: { name: "Muster Sanitär AG", kind: "installer" },
            }),
          ),
        moves: [
          "contacts",
          "assets",
          "appointments",
          "defects",
          "insurance",
          "vehicles",
        ],
        keeps: [
          "notifications",
          "docs",
          "household",
          "rooms",
          "parts",
          "tasks",
        ],
      },
      {
        name: "creates a device",
        run: async (c) =>
          created("asset")(
            await c("POST", "/api/v1/assets", {
              json: { name: "Boiler", kind: "device" },
            }),
          ),
        moves: [
          "assets",
          "tasks",
          "parts",
          "contacts",
          "defects",
          "appointments",
          "insurance",
          "costs",
          "vehicles",
        ],
        keeps: ["notifications", "docs", "household", "rooms"],
      },
      {
        name: "creates a part",
        run: async (c) =>
          created("part")(
            await c("POST", "/api/v1/parts", {
              json: { name: "Dichtung", stockCount: 2 },
            }),
          ),
        moves: ["parts", "assets", "tasks"],
        keeps: [...quiet, "rooms", "contacts", "costs"],
      },
      {
        name: "books a stock movement",
        run: async (c) =>
          ok(
            await c("POST", `/api/v1/parts/${ids.part}/stock`, {
              json: { delta: -1, reason: "used" },
            }),
          ),
        moves: ["parts", "tasks", "assets"],
        keeps: [...quiet, "rooms", "contacts", "costs"],
      },
      {
        name: "reports a defect",
        run: async (c) =>
          created("defect")(
            await c("POST", "/api/v1/defects", {
              json: { title: "Riss in der Wand" },
            }),
          ),
        moves: ["defects", "documents"],
        keeps: [...quiet, "rooms", "contacts", "parts", "appointments"],
      },
      {
        name: "plans an appointment",
        run: async (c) =>
          created("appointment")(
            await c("POST", "/api/v1/appointments", {
              json: {
                title: "Kaminfeger",
                allDay: true,
                startDate: "2030-03-14",
              },
            }),
          ),
        moves: ["appointments", "tasks"],
        keeps: [...quiet, "rooms", "contacts", "parts", "defects", "assets"],
      },
      {
        name: "comments on a defect",
        run: async (c) =>
          ok(
            await c("POST", "/api/v1/comments", {
              json: {
                entityType: "defect",
                entityId: ids.defect,
                bodyMd: "Foto folgt",
              },
            }),
          ),
        moves: ["defects"],
        keeps: [
          ...quiet,
          "rooms",
          "contacts",
          "parts",
          "appointments",
          "assets",
          "tasks",
        ],
      },
      {
        name: "writes a documentation page",
        run: async (c) =>
          created(
            "page",
            "slug",
          )(
            await c("POST", "/api/v1/pages", {
              json: { title: "Heizung", section: "device", bodyMd: "Text" },
            }),
          ),
        moves: ["docs", "documents"],
        keeps: [
          ...quiet.filter((t) => t !== "docs"),
          "rooms",
          "contacts",
          "parts",
          "defects",
        ],
      },
      {
        name: "creates a task",
        run: async (c) =>
          created("task")(
            await c("POST", "/api/v1/tasks", {
              json: {
                title: "Filter wechseln",
                trigger: {
                  v: 1,
                  type: "interval",
                  every: 3,
                  unit: "month",
                  anchor: "completion",
                  startDate: "2030-01-01",
                },
              },
            }),
          ),
        moves: [
          "tasks",
          "assets",
          "parts",
          "appointments",
          "defects",
          "insurance",
          "costs",
          "vehicles",
          "documents",
        ],
        keeps: ["notifications", "docs", "household", "rooms", "contacts"],
      },
      {
        name: "completes a task",
        run: async (c) =>
          ok(
            await c("POST", `/api/v1/tasks/${ids.task}/complete`, { json: {} }),
          ),
        moves: ["tasks", "parts", "vehicles"],
        keeps: [
          "notifications",
          "docs",
          "household",
          "rooms",
          "contacts",
          "insurance",
        ],
      },
      {
        name: "takes out an insurance policy",
        run: async (c) =>
          created("policy")(
            await c("POST", "/api/v1/insurance-policies", {
              json: {
                title: "Hausrat Muster",
                premiumMinor: 48_000,
                startDate: "2026-01-01",
              },
            }),
          ),
        moves: ["insurance", "assets", "documents"],
        keeps: [
          "notifications",
          "docs",
          "household",
          "rooms",
          "contacts",
          "parts",
          "defects",
        ],
      },
      {
        name: "opens a cost book",
        run: async (c) =>
          created("book")(
            await c("POST", "/api/v1/cost-books", {
              json: { name: "Zweitbuch" },
            }),
          ),
        moves: ["costs", "assets", "defects", "vehicles"],
        keeps: [
          "notifications",
          "docs",
          "household",
          "rooms",
          "contacts",
          "parts",
          "insurance",
        ],
      },
      {
        name: "books a cost",
        run: async (c) =>
          ok(
            await c("POST", "/api/v1/costs", {
              json: {
                title: "Einkauf",
                amountMinor: 2340,
                category: "groceries",
                date: "2026-06-10",
              },
            }),
          ),
        moves: ["costs", "assets", "defects", "vehicles", "documents"],
        keeps: [
          "notifications",
          "docs",
          "household",
          "rooms",
          "contacts",
          "parts",
          "insurance",
          "appointments",
        ],
      },
      {
        name: "reads the odometer of a vehicle",
        run: async (c) => {
          created("car")(
            await c("POST", "/api/v1/assets", {
              json: { name: "Testauto", kind: "vehicle" },
            }),
          );
          await wait();
          ok(
            await c("POST", `/api/v1/assets/${ids.car}/odometer`, {
              json: { value: 82_300, date: "2026-06-10" },
            }),
          );
        },
        moves: ["vehicles", "assets", "contacts", "parts", "insurance"],
        keeps: ["notifications", "docs", "household", "rooms"],
      },
      {
        name: "deletes the defect",
        run: async (c) =>
          ok(await c("DELETE", `/api/v1/defects/${ids.defect}`)),
        moves: ["defects", "documents"],
        keeps: [...quiet, "rooms", "contacts", "parts", "appointments"],
      },
      {
        name: "deletes the page",
        run: async (c) => ok(await c("DELETE", `/api/v1/pages/${ids.page}`)),
        moves: ["docs", "documents"],
        keeps: [
          ...quiet.filter((t) => t !== "docs"),
          "rooms",
          "contacts",
          "parts",
          "defects",
        ],
      },
      {
        name: "deletes the room",
        run: async (c) => ok(await c("DELETE", `/api/v1/rooms/${ids.room}`)),
        moves: ["rooms", "assets", "tasks", "defects"],
        keeps: [...quiet, "contacts", "parts", "vehicles", "appointments"],
      },
    ];

    it("moves the topics each change belongs to, and leaves the unrelated ones", async () => {
      const { call, read } = await setup("admin");
      // The household row is made by the first read of it.
      await call("GET", "/api/v1/household");
      for (const action of actions) {
        const before = await read();
        await wait();
        await action.run(call);
        const after = await read();
        for (const topic of action.moves) {
          expect(
            after.topics[topic],
            `${action.name}: ${topic} should move`,
          ).not.toBe(before.topics[topic]);
        }
        for (const topic of action.keeps) {
          expect(
            after.topics[topic],
            `${action.name}: ${topic} should not move`,
          ).toBe(before.topics[topic]);
        }
      }
    });

    it("moves the household topic when the household changes", async () => {
      const { call, read } = await setup("admin");
      const before = await read();
      await wait();
      ok(
        await call("PATCH", "/api/v1/household", {
          json: { name: "Musterwohnung" },
        }),
      );
      const after = await read();
      expect(after.topics.household).not.toBe(before.topics.household);
      expect(after.topics.rooms).toBe(before.topics.rooms);
      expect(after.topics.notifications).toBe(before.topics.notifications);
    });

    it("moves the notifications topic of the person who marks one as read", async () => {
      const { user, call, read } = await setup();
      const ben = await createTestUser({ displayName: "Ben" });
      const callBen = createCaller({ session: loginTestUser(ben).token });
      const row = createNotification(
        { db: getDB(), now: Date.now() },
        {
          userId: user.id,
          kind: "info",
          taskId: null,
          dedupeKey: "sync-test-1",
          titleKey: "notification_info",
          params: {},
          url: null,
        },
      )!;
      const before = { anna: await read(), ben: await read(callBen) };
      await wait();
      ok(
        await call("POST", `/api/v1/notifications/${row.id}/read`, {
          json: {},
        }),
      );
      const after = { anna: await read(), ben: await read(callBen) };
      expect(after.anna.topics.notifications).not.toBe(
        before.anna.topics.notifications,
      );
      expect(after.ben.topics.notifications).toBe(
        before.ben.topics.notifications,
      );
    });
  });
});
