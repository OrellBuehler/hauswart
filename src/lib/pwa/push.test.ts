import { describe, expect, it, vi } from "vitest";
import {
  ACTION_DONE,
  ACTION_TOMORROW,
  buttonRequest,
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
      path: "/tasks/t1",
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
    const plain = { ...notification, data: { path: "/costs/c1" } };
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
        options: { data: { path: "/" } },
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
      path: "/api/v1/tasks/t1/complete",
      body: {
        source: "notification",
        idempotencyKey: "push:n1",
        occurrenceKey: "2026-06-15",
      },
    });
  });

  it("moves the task to tomorrow in the household's zone", () => {
    expect(buttonRequest(ACTION_TOMORROW, data, now)).toEqual({
      path: "/api/v1/tasks/t1/snooze",
      body: { until: "2026-06-17" },
    });
  });

  it("is nothing for a tap on the notification itself or without a task", () => {
    expect(buttonRequest("", data, now)).toBeNull();
    expect(buttonRequest(ACTION_DONE, { path: "/" }, now)).toBeNull();
  });
});
