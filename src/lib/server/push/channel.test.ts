import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushMessage } from "#lib/pwa/push.ts";
import { createSession } from "#lib/server/auth/sessions.ts";
import {
  notificationDeliveries,
  notifications,
  pushSubscriptions,
} from "#lib/server/db.ts";
import { registerNotificationChannel } from "#lib/server/notifications/channels.ts";
import {
  notifyPerson,
  retryDeliveries,
} from "#lib/server/notifications/deliveries.ts";
import { generateNotifications } from "#lib/server/notifications/generate.ts";
import { saveSettings } from "#lib/server/notifications/settings.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { at, ctxAt, everyDays, makeTask } from "#lib/testing/domain.ts";
import { useFakeWeb } from "#lib/testing/fake-web.ts";
import { fakePushBrowser } from "#lib/testing/push.ts";
import { createWebPushChannel, sendTestPush } from "./channel";
import { addPushDevice } from "./subscriptions";

const ORIGIN = "https://hauswart.example.org";

describe("web push channel", () => {
  const test = useTestDB();
  const web = useFakeWeb();
  const ctx = (when: string, time = "12:00") => ctxAt(test.db, at(when, time));
  let stop: () => void;
  beforeEach(() => {
    stop = registerNotificationChannel(createWebPushChannel());
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
  });

  /** A push service that answers `status()` and keeps what it was sent. */
  function pushService(status: () => number = () => 201) {
    const received: { path: string; headers: Headers; body: Uint8Array }[] = [];
    const server = web.serve(async (request) => {
      received.push({
        path: new URL(request.url).pathname,
        headers: request.headers,
        body: new Uint8Array(await request.arrayBuffer()),
      });
      return new Response(null, { status: status() });
    });
    return { ...server, origin: server.origin, received };
  }

  function device(userId: string, endpoint: string) {
    const browser = fakePushBrowser();
    const { session } = createSession(userId);
    const row = addPushDevice(
      { db: test.db },
      { userId, sessionId: session.id, origin: ORIGIN },
      { endpoint, keys: browser.keys, label: "Chrome, Android" },
    );
    return {
      row,
      read: (body: Uint8Array) => browser.read(body) as PushMessage,
    };
  }

  const comment = (title = "Boiler") => ({
    kind: "comment" as const,
    taskId: null,
    dedupeKey: `comment:${title}`,
    titleKey: "notification_comment" as const,
    params: { author: "Ben", title },
    url: "/assets/a1",
  });
  const deliveries = () => test.db.select().from(notificationDeliveries).all();

  it("sends an encrypted message in the person's language to each of their devices", async () => {
    const service = pushService();
    const anna = await createTestUser({ locale: "en" });
    const ben = await createTestUser();
    const phone = device(anna.id, `${service.origin}/phone`);
    const laptop = device(anna.id, `${service.origin}/laptop`);
    device(ben.id, `${service.origin}/ben`);

    await notifyPerson(ctx("2026-06-15"), comment(), {
      id: anna.id,
      locale: "en",
    });

    expect(service.received.map((r) => r.path).sort()).toEqual([
      "/laptop",
      "/phone",
    ]);
    const sent = service.received.find((r) => r.path === "/phone")!;
    expect(Buffer.from(sent.body).includes("Boiler")).toBe(false);
    const id = test.db.select().from(notifications).get()!.id;
    expect(phone.read(sent.body)).toEqual({
      web_push: 8030,
      notification: {
        title: "Comment",
        body: expect.stringContaining("Boiler"),
        lang: "en",
        tag: `hw-n-${id}`,
        navigate: `${ORIGIN}/assets/a1`,
        data: { url: "/assets/a1" },
      },
    });
    expect(sent.headers.get("content-encoding")).toBe("aes128gcm");
    expect(sent.headers.get("urgency")).toBe("high");
    expect(Number(sent.headers.get("ttl"))).toBe(24 * 60 * 60);
    expect(sent.headers.get("topic")).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(sent.headers.get("authorization")).toMatch(
      /^vapid t=[^.]+\.[^.]+\.[^,]+, k=/,
    );
    expect(deliveries().map((d) => [d.channel, d.target, d.status])).toEqual(
      expect.arrayContaining([
        ["web_push", phone.row.id, "sent"],
        ["web_push", laptop.row.id, "sent"],
      ]),
    );
    expect(
      test.db
        .select()
        .from(pushSubscriptions)
        .all()
        .filter((r) => r.lastSentAt)
        .map((r) => r.id)
        .sort(),
    ).toEqual([phone.row.id, laptop.row.id].sort());
  });

  it("carries what the two buttons of a task reminder need", async () => {
    const service = pushService();
    const anna = await createTestUser();
    const phone = device(anna.id, `${service.origin}/phone`);
    const task = await makeTask(ctx("2026-06-15"), {
      title: "Filter",
      trigger: everyDays(30, "2026-06-15", "schedule"),
    });
    await generateNotifications(ctx("2026-06-15", "07:00"));
    const due = service.received
      .map((r) => phone.read(r.body).notification)
      .find((n) => n.data.task);
    expect(due).toMatchObject({
      title: "Fällig",
      tag: `hw-task-${task.id}`,
      data: {
        url: expect.stringContaining(task.id),
        task: {
          id: task.id,
          occurrenceKey: "2026-06-15",
          notificationId: expect.any(String),
          timeZone: "Europe/Zurich",
          doneLabel: "Erledigt",
          tomorrowLabel: "Morgen",
        },
      },
    });
  });

  it("fits a very long text into one message", async () => {
    const service = pushService();
    const anna = await createTestUser();
    const phone = device(anna.id, `${service.origin}/phone`);
    await notifyPerson(ctx("2026-06-15"), comment("ü".repeat(5000)), {
      id: anna.id,
      locale: "de",
    });
    const { body } = phone.read(service.received[0]!.body).notification;
    expect(body).toHaveLength(600);
    expect(body.endsWith("…")).toBe(true);
  });

  it.each([404, 410])(
    "forgets a device its push service no longer knows (%i)",
    async (status) => {
      const service = pushService(() => status);
      const anna = await createTestUser();
      device(anna.id, `${service.origin}/phone`);
      await notifyPerson(ctx("2026-06-15"), comment(), {
        id: anna.id,
        locale: "de",
      });
      expect(test.db.select().from(pushSubscriptions).all()).toEqual([]);
      expect(deliveries()).toEqual([]);
    },
  );

  it("keeps a device that renewed itself while the old address was refused", async () => {
    const anna = await createTestUser();
    const renewed = "https://push.example.org/new";
    const service = pushService(() => {
      test.db.update(pushSubscriptions).set({ endpoint: renewed }).run();
      return 410;
    });
    device(anna.id, `${service.origin}/old`);
    await notifyPerson(ctx("2026-06-15"), comment(), {
      id: anna.id,
      locale: "de",
    });
    expect(
      test.db
        .select()
        .from(pushSubscriptions)
        .all()
        .map((r) => r.endpoint),
    ).toEqual([renewed]);
  });

  it("does not replace a task's reminder by a comment on it", async () => {
    const service = pushService();
    const anna = await createTestUser();
    const phone = device(anna.id, `${service.origin}/phone`);
    const task = await makeTask(ctx("2026-06-15"), {
      trigger: everyDays(30, "2026-06-15", "schedule"),
    });
    await notifyPerson(
      ctx("2026-06-15"),
      { ...comment(), taskId: task.id, url: `/tasks/${task.id}` },
      { id: anna.id, locale: "de" },
    );
    const { tag } = phone.read(service.received[0]!.body).notification;
    expect(tag).toMatch(/^hw-n-/);
  });

  it("retries only the device that failed", async () => {
    let down = true;
    const failing = pushService(() => (down ? 503 : 201));
    const working = pushService();
    const anna = await createTestUser();
    const phone = device(anna.id, `${failing.origin}/phone`);
    device(anna.id, `${working.origin}/laptop`);
    await notifyPerson(ctx("2026-06-15"), comment(), {
      id: anna.id,
      locale: "de",
    });
    expect(deliveries().find((d) => d.status === "failed")).toMatchObject({
      target: phone.row.id,
      errorCode: "http_503",
    });
    down = false;
    await retryDeliveries(ctx("2026-06-15", "12:05"));
    expect(failing.received).toHaveLength(2);
    expect(working.received).toHaveLength(1);
    expect(deliveries().every((d) => d.status === "sent")).toBe(true);
  });

  it("records an address that cannot be reached and does not follow a redirect", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const elsewhere = pushService();
    const redirecting = web.serve(() =>
      Response.redirect(`${elsewhere.origin}/x`, 307),
    );
    const anna = await createTestUser();
    device(anna.id, `http://127.0.0.1:${await web.closedPort()}/phone`);
    device(anna.id, `${redirecting.origin}/laptop`);
    device(anna.id, "http://169.254.169.254/latest");
    await notifyPerson(ctx("2026-06-15"), comment(), {
      id: anna.id,
      locale: "de",
    });
    expect(
      deliveries()
        .map((d) => d.errorCode)
        .sort(),
    ).toEqual(["blocked_host", "http_307", "unreachable"]);
    expect(elsewhere.received).toHaveLength(0);
  });

  it("follows the person's preferences like every channel", async () => {
    const service = pushService();
    const anna = await createTestUser();
    device(anna.id, `${service.origin}/phone`);
    saveSettings(ctx("2026-06-15"), anna.id, {
      pushEnabled: true,
      quietStart: null,
      quietEnd: null,
      pushStages: ["due"],
      targets: [],
    });
    await notifyPerson(ctx("2026-06-15"), comment(), {
      id: anna.id,
      locale: "de",
    });
    expect(service.received).toHaveLength(0);
  });

  it("sends a test whatever the preferences say", async () => {
    const service = pushService();
    const anna = await createTestUser();
    const phone = device(anna.id, `${service.origin}/phone`);
    expect(await sendTestPush(ctx("2026-06-15"), phone.row, "de")).toEqual({
      status: "sent",
      target: phone.row.id,
    });
    expect(phone.read(service.received[0]!.body).notification).toMatchObject({
      title: "hauswart",
      navigate: `${ORIGIN}/settings/notifications`,
    });
  });
});
