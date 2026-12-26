import { describe, expect, it } from "vitest";
import {
  registerNotificationChannel,
  type DeliverableNotification,
} from "#lib/server/notifications/channels.ts";
import { createCaller } from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";

type Item = {
  kind: string;
  titleKey: string;
  params: Record<string, string>;
  url: string;
  taskId: string | null;
};

describe("a reported defect tells the others", () => {
  useTestDB();

  async function household() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ username: "ben" });
    const cleo = await createTestUser({});
    const callerOf = (user: typeof anna) =>
      createCaller({ session: loginTestUser(user).token });
    const inbox = async (call: ReturnType<typeof createCaller>) =>
      ((await call("GET", "/api/v1/notifications")).body as { items: Item[] })
        .items;
    return {
      anna,
      ben,
      callAnna: callerOf(anna),
      callBen: callerOf(ben),
      callCleo: callerOf(cleo),
      inbox,
    };
  }

  it("everybody but the person who reported it", async () => {
    const { callAnna, callBen, callCleo, inbox } = await household();
    const { id } = (
      await callAnna("POST", "/api/v1/defects", { json: { title: "Riss" } })
    ).body as { id: string };
    for (const call of [callBen, callCleo]) {
      expect(await inbox(call)).toMatchObject([
        {
          kind: "defect",
          titleKey: "notification_defect",
          params: { author: "Anna", title: "Riss" },
          url: `/defects/${id}`,
          taskId: null,
        },
      ]);
    }
    expect(await inbox(callAnna)).toEqual([]);
  });

  it("names a person without a display name by the user name, and a token's owner as the reporter", async () => {
    const { ben, callAnna, callBen, inbox } = await household();
    const viaToken = createCaller({
      bearer: createTestToken(ben, { kind: "mcp", scopes: ["read", "write"] })
        .token,
    });
    await viaToken("POST", "/api/v1/defects", { json: { title: "Riss" } });
    expect((await inbox(callAnna))[0]!.params.author).toBe("ben");
    expect(await inbox(callBen)).toEqual([]);
  });

  it("also for a note that becomes a defect, and once for a repeated request", async () => {
    const { callAnna, callBen, inbox } = await household();
    const asset = (
      await callAnna("POST", "/api/v1/assets", {
        json: { kind: "device", name: "Ofen" },
      })
    ).body as { id: string };
    const note = (
      await callAnna("POST", `/api/v1/assets/${asset.id}/notes`, {
        json: { body: "Tür klemmt" },
      })
    ).body as { id: string };
    await callAnna("POST", `/api/v1/asset-notes/${note.id}/to-defect`);
    expect(await inbox(callBen)).toHaveLength(1);
    for (let i = 0; i < 2; i += 1) {
      await callAnna("POST", "/api/v1/defects", {
        json: { title: "Riss" },
        headers: { "idempotency-key": "defect-riss-1" },
      });
    }
    expect(await inbox(callBen)).toHaveLength(2);
  });

  it("goes out through the channels unless the person does not want it, and a failing channel does not fail the report", async () => {
    const { callAnna, callBen } = await household();
    const sent: DeliverableNotification[] = [];
    const stop = registerNotificationChannel({
      name: "test",
      async deliver(notification) {
        sent.push(notification);
        throw new Error("down");
      },
    });
    try {
      const settings = (
        await callBen("GET", "/api/v1/me/notification-settings")
      ).body as { pushStages: string[] };
      expect(settings.pushStages).toContain("defect");
      await callBen("PUT", "/api/v1/me/notification-settings", {
        json: {
          pushEnabled: true,
          quietStart: null,
          quietEnd: null,
          pushStages: ["comment"],
          knownStages: ["comment", "defect"],
          targets: [],
        },
      });
      const res = await callAnna("POST", "/api/v1/defects", {
        json: { title: "Riss" },
      });
      expect(res.res.status).toBe(201);
      expect(sent.map((n) => [n.kind, n.params.title])).toEqual([
        ["defect", "Riss"],
      ]);
    } finally {
      stop();
    }
  });
});
