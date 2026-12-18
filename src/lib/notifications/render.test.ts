import { describe, expect, it } from "vitest";
import type { Notification } from "#lib/api/schemas/notifications.ts";
import { formatDateShort } from "#lib/format.ts";
import { notificationText } from "./render.ts";

const notification = (
  titleKey: Notification["titleKey"],
  params: Notification["params"],
): Notification => ({
  id: "n1",
  kind: "due",
  taskId: null,
  titleKey,
  params,
  url: null,
  createdAt: "2026-12-17T08:00:00.000Z",
  readAt: null,
});

describe("notification text", () => {
  // The rest of the app writes a date as "Do., 17. Dez. 2026"; a numeric one in the middle of a sentence read as another app.
  it("writes a date the way the lists do", () => {
    const text = notificationText(
      notification("notification_due", {
        title: "Filter wechseln",
        date: "2026-12-17",
      }),
    );
    expect(text).toContain(`(${formatDateShort("2026-12-17")})`);
    expect(text).not.toContain("17.12.2026");
  });

  it("shows a dash for a date that is not a calendar date", () => {
    const text = notificationText(
      notification("notification_due", { title: "Filter", date: "bald" }),
    );
    expect(text).toContain("(–)");
  });
});
