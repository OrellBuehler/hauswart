import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiTaskClosedVia } from "#lib/api/enums.ts";
import { createCostRequestSchema } from "#lib/api/schemas/costs.ts";
import { createFuelLogRequestSchema } from "#lib/api/schemas/fuel-logs.ts";
import { createCost } from "#lib/server/costs/costs.ts";
import {
  aiTasks,
  notificationDeliveries,
  notifications,
} from "#lib/server/db.ts";
import { plainPng } from "#lib/server/files/test-images.ts";
import {
  registerNotificationChannel,
  type NotificationChannel,
} from "#lib/server/notifications/channels.ts";
import { saveSettings } from "#lib/server/notifications/settings.ts";
import { createFuelLog } from "#lib/server/vehicles/fuel-logs.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { at, ctxAt, NOW } from "#lib/testing/domain.ts";
import { useTestFilesDir } from "#lib/testing/files.ts";
import { makeVehicle } from "#lib/testing/vehicles.ts";
import { createAiTask } from "./ai-tasks";
import { completeAiTaskAndNotify, dismissAiTaskAndNotify } from "./notify";

describe("telling the uploader that a receipt left the queue", () => {
  const test = useTestDB();
  useTestFilesDir();
  const stops: (() => void)[] = [];
  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    vi.restoreAllMocks();
  });
  const ctx = (now = NOW) => ctxAt(test.db, now);

  async function world() {
    const anna = await createTestUser({ displayName: "Anna", role: "admin" });
    const ben = await createTestUser({ displayName: "Ben" });
    const car = makeVehicle(ctx());
    const upload = (now = NOW) =>
      createAiTask(
        ctx(now),
        {
          kind: "receipt",
          bytes: plainPng(64, 48),
          filename: "beleg.png",
          declaredMime: "image/png",
        },
        anna.id,
      );
    const cost = (taskId: string, title = "Einkauf") =>
      createCost(
        ctx(),
        createCostRequestSchema.parse({
          title,
          amountMinor: 2_340,
          category: "groceries",
          receiptTaskId: taskId,
        }),
        anna.id,
      );
    const fill = (amountMinor: number, odometer = 1_000) =>
      createFuelLog(
        ctx(),
        car.id,
        createFuelLogRequestSchema.parse({
          odometer,
          quantity: 20,
          amountMinor,
          station: "Muster Tankstelle",
        }),
        anna.id,
      );
    return { anna, ben, upload, cost, fill };
  }

  const sent = () =>
    test.db
      .select()
      .from(notifications)
      .all()
      .map(({ userId, kind, titleKey, paramsJson, url, dedupeKey }) => ({
        userId,
        kind,
        titleKey,
        params: paramsJson,
        url,
        dedupeKey,
      }));

  it("tells the uploader alone when their own assistant completed it, with a link to the one entry", async () => {
    const { anna, upload, cost } = await world();
    const task = await upload();
    const entry = cost(task.id);
    await completeAiTaskAndNotify(
      ctx(),
      task.id,
      { createdCostIds: [entry.id] },
      "mcp",
      anna.id,
    );
    expect(sent()).toEqual([
      {
        userId: anna.id,
        kind: "receipt",
        titleKey: "notification_receipt_booked",
        params: { title: "Einkauf" },
        url: `/costs/${entry.id}`,
        dedupeKey: `receipt:${task.id}:done:${anna.id}`,
      },
    ]);
  });

  it("names the first entry and how many more, and leads to the queue for several", async () => {
    const { upload, cost } = await world();
    const task = await upload();
    const a = cost(task.id, "Lebensmittel");
    const b = cost(task.id, "Putzmittel");
    const c = cost(task.id, "Batterien");
    await completeAiTaskAndNotify(
      ctx(),
      task.id,
      { createdCostIds: [a.id, b.id, c.id] },
      "mcp",
      null,
    );
    expect(sent()[0]).toMatchObject({
      titleKey: "notification_receipt_booked_more",
      params: { title: "Lebensmittel", more: 2 },
      url: "/costs/receipts",
    });
  });

  it("counts a free fill, which has no cost entry, and leads to the queue", async () => {
    const { upload, cost, fill } = await world();
    const alone = await upload();
    const free = fill(0);
    await completeAiTaskAndNotify(
      ctx(),
      alone.id,
      { createdFuelLogIds: [free.id] },
      "integration",
      null,
    );
    expect(sent()[0]).toMatchObject({
      params: { title: "Tanken Muster Tankstelle" },
      url: "/costs/receipts",
    });

    const both = await upload();
    const entry = cost(both.id);
    const second = fill(0, 1_100);
    await completeAiTaskAndNotify(
      ctx(),
      both.id,
      { createdCostIds: [entry.id], createdFuelLogIds: [second.id] },
      "mcp",
      null,
    );
    expect(sent()[1]).toMatchObject({
      titleKey: "notification_receipt_booked_more",
      params: { title: "Einkauf", more: 1 },
      url: "/costs/receipts",
    });
  });

  it("names the entry a paid fill booked once, with its link", async () => {
    const { upload, fill } = await world();
    const task = await upload();
    const paid = fill(5_000);
    await completeAiTaskAndNotify(
      ctx(),
      task.id,
      { createdFuelLogIds: [paid.id], createdCostIds: [paid.costEntryId!] },
      "mcp",
      null,
    );
    expect(sent()[0]).toMatchObject({
      params: { title: "Tanken Muster Tankstelle" },
      url: `/costs/${paid.costEntryId}`,
    });
  });

  it("stays silent when the uploader closed it by hand, and speaks when somebody else did", async () => {
    const { anna, ben, upload, cost } = await world();
    for (const via of ["session", "mobile"] satisfies AiTaskClosedVia[]) {
      const done = await upload();
      const entry = cost(done.id);
      await completeAiTaskAndNotify(
        ctx(),
        done.id,
        { createdCostIds: [entry.id] },
        via,
        anna.id,
      );
      const thrownAway = await upload();
      await dismissAiTaskAndNotify(ctx(), thrownAway.id, {}, via, anna.id);
    }
    expect(sent()).toEqual([]);

    const byBen = await upload();
    await dismissAiTaskAndNotify(ctx(), byBen.id, {}, "session", ben.id);
    expect(sent().map((n) => n.userId)).toEqual([anna.id]);
  });

  it("says that a receipt was dismissed, with the day it was uploaded and the reason if there is one", async () => {
    const { upload } = await world();
    // 00:30 on 15 June in Zurich is 14 June in UTC.
    const bare = await upload(at("2026-06-15", "00:30"));
    await dismissAiTaskAndNotify(ctx(), bare.id, {}, "mcp", null);
    const reasoned = await upload();
    await dismissAiTaskAndNotify(
      ctx(),
      reasoned.id,
      { reason: "Schon verbucht" },
      "mcp",
      null,
    );
    expect(sent()).toMatchObject([
      {
        titleKey: "notification_receipt_dismissed",
        params: { date: "2026-06-15" },
        url: "/costs/receipts",
        dedupeKey: expect.stringContaining(`${bare.id}:dismissed:`),
      },
      {
        titleKey: "notification_receipt_dismissed_reason",
        params: { date: "2026-06-15", reason: "Schon verbucht" },
        url: "/costs/receipts",
      },
    ]);
  });

  it("says nothing more for a repeated completion or dismissal", async () => {
    const { upload, cost } = await world();
    const done = await upload();
    const entry = cost(done.id);
    const thrownAway = await upload();
    for (let i = 0; i < 2; i++) {
      await completeAiTaskAndNotify(
        ctx(),
        done.id,
        { createdCostIds: [entry.id] },
        "mcp",
        null,
      );
      await dismissAiTaskAndNotify(ctx(), thrownAway.id, {}, "mcp", null);
    }
    expect(sent()).toHaveLength(2);
  });

  it("is not stored for a task whose uploader is gone", async () => {
    const { upload } = await world();
    const task = await upload();
    test.db
      .update(aiTasks)
      .set({ createdByUserId: null })
      .where(eq(aiTasks.id, task.id))
      .run();
    await dismissAiTaskAndNotify(ctx(), task.id, {}, "mcp", null);
    expect(sent()).toEqual([]);
  });

  describe("outside the app", () => {
    function channel(deliver: NotificationChannel["deliver"]) {
      stops.push(registerNotificationChannel({ name: "test", deliver }));
    }
    const prefs = (userId: string, over: Record<string, unknown> = {}) =>
      saveSettings(ctx(), userId, {
        pushEnabled: true,
        quietStart: null,
        quietEnd: null,
        pushStages: ["receipt"],
        targets: [],
        ...over,
      });

    async function closed() {
      const { anna, upload } = await world();
      const task = await upload();
      return { anna, task };
    }

    it("goes through the channels like any notification", async () => {
      const deliver = vi.fn<NotificationChannel["deliver"]>(() => []);
      channel(deliver);
      const { anna, task } = await closed();
      prefs(anna.id);
      await dismissAiTaskAndNotify(ctx(), task.id, {}, "mcp", null);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(deliver.mock.calls[0][0]).toMatchObject({
        kind: "receipt",
        taskId: null,
      });
      expect(deliver.mock.calls[0][1]).toMatchObject({ id: anna.id });
      expect(deliver.mock.calls[0][2].actions).toEqual([]);
    });

    it("is kept in the app only when the person does not want the kind, and held back in quiet hours", async () => {
      const deliver = vi.fn<NotificationChannel["deliver"]>(() => [
        { status: "sent", target: "phone" },
      ]);
      channel(deliver);
      const { anna, task } = await closed();
      prefs(anna.id, { pushStages: ["due"] });
      await dismissAiTaskAndNotify(ctx(), task.id, {}, "mcp", null);
      expect(sent()).toHaveLength(1);
      expect(deliver).not.toHaveBeenCalled();

      prefs(anna.id, { quietStart: "11:00", quietEnd: "13:00" });
      const quiet = await createAiTask(
        ctx(),
        {
          kind: "receipt",
          bytes: plainPng(65, 48),
          filename: "beleg.png",
          declaredMime: "image/png",
        },
        anna.id,
      );
      await dismissAiTaskAndNotify(ctx(), quiet.id, {}, "mcp", null);
      expect(deliver).not.toHaveBeenCalled();
      expect(test.db.select().from(notificationDeliveries).all()).toMatchObject(
        [{ status: "deferred" }],
      );
    });

    it("never fails or undoes the closing when a channel fails", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      channel(() => {
        throw new Error("phone off");
      });
      const { anna, task } = await closed();
      prefs(anna.id);
      const result = await dismissAiTaskAndNotify(
        ctx(),
        task.id,
        {},
        "mcp",
        null,
      );
      expect(result.status).toBe("dismissed");
      expect(sent()).toHaveLength(1);
    });

    it("never fails or undoes the closing when the notification cannot be stored, and logs no detail", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { task } = await closed();
      test.db.run(
        sql`create trigger no_notes before insert on notifications begin select raise(abort, 'secret text'); end`,
      );
      const result = await dismissAiTaskAndNotify(
        ctx(),
        task.id,
        { reason: "Privat" },
        "mcp",
        null,
      );
      expect(result.status).toBe("dismissed");
      expect(sent()).toEqual([]);
      expect(log.mock.calls).toEqual([
        [
          JSON.stringify({
            event: "ai_tasks.notification_failed",
            name: "SQLiteError",
          }),
        ],
      ]);
    });
  });
});
