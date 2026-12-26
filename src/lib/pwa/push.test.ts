import { describe, expect, it, vi } from "vitest";
import {
  ACTION_DONE,
  ACTION_TOMORROW,
  buttonRequest,
  pressButton,
  shownByBrowser,
  shownNotification,
  type PushMessage,
} from "./push";

const message: PushMessage = {
  web_push: 8030,
  notification: {
    title: "Fällig",
    body: "Filter reinigen ist heute fällig",
    lang: "de",
    tag: "hw-task-t1",
    navigate: "https://hauswart.example.org/tasks/t1",
    data: {
      url: "/tasks/t1",
      task: {
        id: "t1",
        occurrenceKey: "2026-06-15",
        notificationId: "n1",
        timeZone: "Europe/Zurich",
        doneLabel: "Erledigt",
        tomorrowLabel: "Morgen",
      },
    },
  },
};

describe("shownNotification", () => {
  it("shows the message with the buttons of a task", () => {
    expect(shownNotification(JSON.stringify(message))).toEqual({
      title: "Fällig",
      options: {
        body: "Filter reinigen ist heute fällig",
        lang: "de",
        tag: "hw-task-t1",
        renotify: true,
        icon: "/icons/icon-192.png",
        data: message.notification.data,
        actions: [
          { action: "done", title: "Erledigt" },
          { action: "tomorrow", title: "Morgen" },
        ],
      },
    });
  });

  it("has no buttons without a task", () => {
    const { notification } = message;
    const plain = { ...notification, data: { url: "/costs/c1" } };
    expect(
      shownNotification(JSON.stringify({ ...message, notification: plain }))
        .options,
    ).not.toHaveProperty("actions");
  });

  it("always shows something, as a push must", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const text of [undefined, "", "not json", "{}"]) {
      expect(shownNotification(text)).toMatchObject({
        title: "hauswart",
        options: { data: { url: "/" } },
      });
    }
    vi.restoreAllMocks();
  });
});

describe("buttonRequest", () => {
  const { data } = message.notification;
  // 23:30 UTC is the next day in Zurich already
  const now = Date.UTC(2026, 5, 15, 23, 30);

  it("completes the occurrence the message was about, once", () => {
    expect(buttonRequest(ACTION_DONE, data, now)).toEqual({
      url: "/api/v1/tasks/t1/complete",
      body: {
        source: "notification",
        idempotencyKey: "push:n1",
        occurrenceKey: "2026-06-15",
      },
    });
  });

  it("moves the task to tomorrow in the household's zone", () => {
    expect(buttonRequest(ACTION_TOMORROW, data, now)).toEqual({
      url: "/api/v1/tasks/t1/snooze",
      body: { until: "2026-06-17" },
    });
  });

  it("is nothing for a tap on the notification itself or without a task", () => {
    expect(buttonRequest("", data, now)).toBeNull();
    expect(buttonRequest(ACTION_DONE, { url: "/" }, now)).toBeNull();
  });
});

describe("shownByBrowser", () => {
  it("leaves the notification to Safari, which read the message itself", () => {
    expect(shownByBrowser({ data: null, notification: {} })).toBe(true);
  });

  it("shows it itself when it gets the text, or nothing at all", () => {
    expect(shownByBrowser({ data: {}, notification: {} })).toBe(false);
    expect(shownByBrowser({ data: {} })).toBe(false);
    expect(shownByBrowser({ data: null, notification: null })).toBe(false);
    expect(shownByBrowser({ data: null })).toBe(false);
  });
});

describe("pressButton", () => {
  const { data } = message.notification;
  const now = Date.UTC(2026, 5, 15, 12);
  const due = { occurrenceKey: "2026-06-15", status: "due", reasons: [] };

  function server(state: object | null, answers = { get: 200, post: 200 }) {
    return vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? Response.json({}, { status: answers.post })
        : Response.json({ state }, { status: answers.get }),
    );
  }
  const posted = (fetcher: ReturnType<typeof server>) =>
    fetcher.mock.calls
      .filter(([, init]) => init?.method === "POST")
      .map(([url, init]) => [url, JSON.parse(String(init!.body))]);

  it.each([ACTION_DONE, ACTION_TOMORROW])(
    "does what the button says while the reminder is still true (%s)",
    async (action) => {
      const fetcher = server(due);
      expect(await pressButton(action, data, now, fetcher)).toBe(true);
      const { url, body } = buttonRequest(action, data, now)!;
      expect(posted(fetcher)).toEqual([[url, body]]);
    },
  );

  it.each([
    ["at another occurrence", { ...due, occurrenceKey: "2026-07-15" }],
    ["completed", { ...due, status: "ok", reasons: ["completed"] }],
    ["skipped", { ...due, status: "ok", reasons: ["skipped"] }],
    ["without a state", null],
  ])("changes nothing when the task is %s by now", async (_name, state) => {
    for (const action of [ACTION_DONE, ACTION_TOMORROW]) {
      const fetcher = server(state);
      expect(await pressButton(action, data, now, fetcher)).toBe(false);
      expect(posted(fetcher)).toEqual([]);
    }
  });

  it("does not move a task somebody postponed already, but completes it", async () => {
    const snoozed = { ...due, status: "snoozed", reasons: ["snoozed"] };
    const tomorrow = server(snoozed);
    expect(await pressButton(ACTION_TOMORROW, data, now, tomorrow)).toBe(false);
    expect(posted(tomorrow)).toEqual([]);
    expect(await pressButton(ACTION_DONE, data, now, server(snoozed))).toBe(
      true,
    );
  });

  it("opens the page when the server refuses or cannot be reached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const press = (fetcher: Parameters<typeof pressButton>[3]) =>
      pressButton(ACTION_DONE, data, now, fetcher);
    expect(await press(server(due, { get: 401, post: 200 }))).toBe(false);
    expect(await press(server(due, { get: 200, post: 403 }))).toBe(false);
    expect(await press(() => Promise.reject(new TypeError("offline")))).toBe(
      false,
    );
    vi.restoreAllMocks();
  });

  it("asks nothing for a tap on the notification itself", async () => {
    const fetcher = server(due);
    expect(await pressButton("", data, now, fetcher)).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
