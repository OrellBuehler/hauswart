import { describe, expect, it } from "vitest";
import { encodeCursor } from "#lib/server/pagination.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt, NOW } from "#lib/testing/domain.ts";
import {
  createNotification,
  listNotifications,
  markAllRead,
  markRead,
  unreadCount,
  type NewNotification,
} from "./notifications";

describe("notifications", () => {
  const test = useTestDB();
  const ctx = (now = NOW) => ctxAt(test.db, now);
  let n = 0;
  const make = (
    userId: string | null,
    over: Partial<NewNotification> = {},
    now = NOW,
  ) =>
    createNotification(ctx(now), {
      userId,
      kind: "info",
      taskId: null,
      dedupeKey: `k${(n += 1)}`,
      titleKey: "notification_info",
      params: { message: "Hallo" },
      url: null,
      ...over,
    })!;
  const ids = (
    userId: string,
    filter = {},
    page = { limit: 50 } as { limit: number; cursor?: string },
  ) => listNotifications(ctx(), userId, filter, page);

  it("ignores a second notification with the same dedupe key", async () => {
    const user = await createTestUser();
    expect(make(user.id, { dedupeKey: "same" })).toBeTruthy();
    expect(
      createNotification(ctx(), {
        userId: user.id,
        kind: "info",
        taskId: null,
        dedupeKey: "same",
        titleKey: "notification_info",
        params: {},
        url: null,
      }),
    ).toBeNull();
    expect(ids(user.id).items).toHaveLength(1);
  });

  it("shows a person their own and the household's notifications, never another person's", async () => {
    const [anna, ben] = [await createTestUser(), await createTestUser()];
    const mine = make(anna.id);
    const theirs = make(ben.id);
    const shared = make(null);
    const seen = (userId: string) =>
      ids(userId)
        .items.map((r) => r.id)
        .sort();
    expect(seen(anna.id)).toEqual([mine.id, shared.id].sort());
    expect(seen(ben.id)).toEqual([theirs.id, shared.id].sort());
    expect(unreadCount(ctx(), anna.id)).toBe(2);
  });

  it("lists newest first, and a row marked read keeps its place", async () => {
    const user = await createTestUser();
    const old = make(user.id, {}, NOW - 3000);
    const mid = make(user.id, {}, NOW - 2000);
    const fresh = make(user.id, {}, NOW - 1000);
    const order = () => ids(user.id).items.map((r) => r.id);
    expect(order()).toEqual([fresh.id, mid.id, old.id]);
    markRead(ctx(), user.id, fresh.id);
    expect(order()).toEqual([fresh.id, mid.id, old.id]);
    markRead(ctx(), user.id, mid.id);
    expect(order()).toEqual([fresh.id, mid.id, old.id]);
    expect(ids(user.id, { unread: true }).items.map((r) => r.id)).toEqual([
      old.id,
    ]);
  });

  it("filters to unread", async () => {
    const user = await createTestUser();
    const a = make(user.id);
    make(user.id);
    markRead(ctx(), user.id, a.id);
    expect(ids(user.id, { unread: true }).items).toHaveLength(1);
    expect(ids(user.id, { unread: false }).items).toHaveLength(2);
  });

  it("pages in order without losing anything when items are marked read in between", async () => {
    const user = await createTestUser();
    const all = Array.from({ length: 7 }, (_, i) =>
      make(user.id, {}, NOW - i * 1000),
    );
    const first = ids(user.id, {}, { limit: 3 });
    expect(first.items.map((r) => r.id)).toEqual(
      all.slice(0, 3).map((r) => r.id),
    );
    for (const row of first.items) markRead(ctx(), user.id, row.id);
    const seen = first.items.map((r) => r.id);
    let cursor = first.nextCursor ?? undefined;
    while (cursor) {
      const page = ids(user.id, {}, { limit: 3, cursor });
      seen.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor ?? undefined;
    }
    expect(seen).toEqual(all.map((r) => r.id));
  });

  it("pages through equal timestamps and read rows", async () => {
    const user = await createTestUser();
    const rows = Array.from({ length: 6 }, () => make(user.id));
    for (const row of rows.slice(0, 3)) markRead(ctx(), user.id, row.id);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = ids(user.id, {}, { limit: 2, cursor });
      seen.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(
      rows.map((r) => r.id).sort((a, b) => (a < b ? 1 : -1)),
    );
  });

  it("still reads a cursor issued while unread items came first", async () => {
    const user = await createTestUser();
    const all = Array.from({ length: 5 }, (_, i) =>
      make(user.id, {}, NOW - i * 1000),
    );
    const old = encodeCursor({
      u: 1,
      t: all[1].createdAt.getTime(),
      id: all[1].id,
    });
    const page = ids(user.id, {}, { limit: 10, cursor: old });
    expect(page.items.map((r) => r.id)).toEqual(all.slice(2).map((r) => r.id));
  });

  it("marks one read, keeping the first read time", async () => {
    const user = await createTestUser();
    const row = make(user.id);
    expect(markRead(ctx(NOW + 1000), user.id, row.id).readAt?.getTime()).toBe(
      NOW + 1000,
    );
    expect(markRead(ctx(NOW + 9000), user.id, row.id).readAt?.getTime()).toBe(
      NOW + 1000,
    );
    expect(unreadCount(ctx(), user.id)).toBe(0);
  });

  it("someone else's notification does not exist for you", async () => {
    const [anna, ben] = [await createTestUser(), await createTestUser()];
    const row = make(anna.id);
    expect(() => markRead(ctx(), ben.id, row.id)).toThrow(
      "Notification not found",
    );
    expect(() => markRead(ctx(), ben.id, "nope")).toThrow(
      "Notification not found",
    );
    expect(unreadCount(ctx(), anna.id)).toBe(1);
  });

  it("marks all read for the caller only; household notifications are shared", async () => {
    const [anna, ben] = [await createTestUser(), await createTestUser()];
    make(anna.id);
    make(anna.id);
    make(ben.id);
    make(null);
    expect(markAllRead(ctx(), anna.id)).toBe(3);
    expect(unreadCount(ctx(), anna.id)).toBe(0);
    expect(unreadCount(ctx(), ben.id)).toBe(1);
    expect(markAllRead(ctx(), anna.id)).toBe(0);
  });

  it("rejects a forged cursor", async () => {
    const user = await createTestUser();
    expect(() => ids(user.id, {}, { limit: 5, cursor: "garbage" })).toThrow(
      "Invalid request",
    );
  });
});
