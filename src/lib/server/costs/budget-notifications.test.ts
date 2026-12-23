import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCostBookRequestSchema } from "#lib/api/schemas/cost-books.ts";
import { createCostBudgetRequestSchema } from "#lib/api/schemas/cost-budgets.ts";
import { createCostRequestSchema } from "#lib/api/schemas/costs.ts";
import { costBudgets, notifications, users } from "#lib/server/db.ts";
import {
  registerNotificationChannel,
  type NotificationChannel,
} from "#lib/server/notifications/channels.ts";
import { saveSettings } from "#lib/server/notifications/settings.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { at, ctxAt, NOW } from "#lib/testing/domain.ts";
import { createCostBook } from "./books";
import { notifyBudgets } from "./budget-notifications";
import { createCostBudget, updateCostBudget } from "./budgets";
import { createCost } from "./costs";

describe("budget notifications", () => {
  const test = useTestDB();
  const stops: (() => void)[] = [];
  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    vi.restoreAllMocks();
  });
  const ctx = (now = NOW) => ctxAt(test.db, now);

  async function world() {
    const anna = await createTestUser({ displayName: "Anna", role: "admin" });
    const ben = await createTestUser({ displayName: "Ben" });
    const budget = (over: Record<string, unknown> = {}) =>
      createCostBudget(
        ctx(),
        createCostBudgetRequestSchema.parse({
          category: "groceries",
          period: "month",
          amountMinor: 100_000,
          ...over,
        }),
      );
    const spend = (amountMinor: number, date = "2026-06-10", over = {}) =>
      createCost(
        ctx(),
        createCostRequestSchema.parse({
          title: "Einkauf",
          amountMinor,
          category: "groceries",
          date,
          ...over,
        }),
        anna.id,
      );
    return { anna, ben, budget, spend };
  }

  const sent = () =>
    test.db
      .select()
      .from(notifications)
      .orderBy(notifications.createdAt, notifications.dedupeKey)
      .all()
      .map(({ userId, kind, titleKey, paramsJson, url, dedupeKey }) => ({
        userId,
        kind,
        titleKey,
        params: paramsJson,
        url,
        dedupeKey,
      }));
  const keys = () => sent().map((n) => n.titleKey);

  it("says nothing below 80 %", async () => {
    const { budget, spend } = await world();
    budget();
    spend(79_999);
    expect(await notifyBudgets(ctx())).toBe(0);
    expect(sent()).toEqual([]);
  });

  it("tells every member from 80 %, each in their own row, and only once", async () => {
    const { anna, ben, budget, spend } = await world();
    test.db
      .update(users)
      .set({ locale: "en" })
      .where(eq(users.id, ben.id))
      .run();
    const made = budget();
    spend(80_000);
    expect(await notifyBudgets(ctx())).toBe(2);
    const rows = sent();
    expect(rows).toHaveLength(2);
    expect(rows.find((n) => n.userId === anna.id)).toEqual({
      userId: anna.id,
      kind: "budget",
      titleKey: "notification_budget_warning",
      params: { name: "Lebensmittel", percent: 80 },
      url: "/costs/budgets",
      dedupeKey: `budget:${made.id}:2026-06-01:80:${anna.id}`,
    });
    expect(rows.find((n) => n.userId === ben.id)?.params).toEqual({
      name: "Groceries",
      percent: 80,
    });
    spend(1_000);
    expect(await notifyBudgets(ctx())).toBe(0);
    expect(sent()).toHaveLength(2);
  });

  it("sends only the 100 % message when a budget jumps past it", async () => {
    const { budget, spend } = await world();
    budget();
    spend(130_000);
    expect(await notifyBudgets(ctx())).toBe(2);
    expect(keys()).toEqual([
      "notification_budget_exceeded",
      "notification_budget_exceeded",
    ]);
    expect(sent()[0].params).toEqual({ name: "Lebensmittel", percent: 130 });
  });

  it("sends 80 and then 100 as the spending rises", async () => {
    const { budget, spend } = await world();
    const made = budget();
    spend(85_000);
    await notifyBudgets(ctx());
    spend(15_000);
    await notifyBudgets(ctx());
    await notifyBudgets(ctx());
    expect(
      sent()
        .map((n) => n.dedupeKey.split(":")[3])
        .sort(),
    ).toEqual(["100", "100", "80", "80"]);
    expect(
      sent().every((n) => n.dedupeKey.startsWith(`budget:${made.id}:`)),
    ).toBe(true);
  });

  it("never announces 80 % after 100 % for the same period, after a refund or a raised amount", async () => {
    const { budget, spend } = await world();
    const made = budget();
    spend(100_000);
    await notifyBudgets(ctx());
    spend(-15_000);
    expect(await notifyBudgets(ctx())).toBe(0);
    updateCostBudget(ctx(), made.id, { amountMinor: 120_000 });
    expect(await notifyBudgets(ctx())).toBe(0);
    expect(keys()).toEqual([
      "notification_budget_exceeded",
      "notification_budget_exceeded",
    ]);
  });

  it("announces a new period again", async () => {
    const { budget, spend } = await world();
    budget();
    spend(90_000);
    spend(90_000, "2026-07-01");
    await notifyBudgets(ctx());
    expect(await notifyBudgets(ctx(at("2026-07-01")))).toBe(2);
    expect(
      sent()
        .map((n) => n.dedupeKey.split(":")[2])
        .sort(),
    ).toEqual(["2026-06-01", "2026-06-01", "2026-07-01", "2026-07-01"]);
  });

  it("measures a yearly budget from the start of the year", async () => {
    const { budget, spend } = await world();
    const made = budget({ period: "year", amountMinor: 200_000 });
    spend(90_000, "2026-01-05");
    spend(90_000, "2026-06-01");
    await notifyBudgets(ctx());
    expect(sent()[0].dedupeKey).toContain(`budget:${made.id}:2026-01-01:80:`);
    expect(await notifyBudgets(ctx(at("2026-12-31")))).toBe(0);
  });

  it("names a budget by its category, its book or both", async () => {
    const { budget, spend } = await world();
    const book = createCostBook(
      ctx(),
      createCostBookRequestSchema.parse({ name: "Ferien" }),
    );
    budget({ category: "dining" });
    budget({ category: null, bookId: book.id });
    budget({ category: "travel", bookId: book.id });
    for (const category of ["dining", "travel"]) {
      spend(100_000, "2026-06-10", { category, bookId: book.id });
    }
    await notifyBudgets(ctx());
    expect([...new Set(sent().map((n) => n.params.name))].sort()).toEqual([
      "Ferien",
      "Reisen (Ferien)",
      "Restaurant und Take-away",
    ]);
  });

  it("says nothing for a paused budget", async () => {
    const { budget, spend } = await world();
    const made = budget();
    spend(150_000);
    test.db
      .update(costBudgets)
      .set({ active: false })
      .where(eq(costBudgets.id, made.id))
      .run();
    expect(await notifyBudgets(ctx())).toBe(0);
    expect(sent()).toEqual([]);
  });

  it("goes outside the app to those who want the kind", async () => {
    const { anna, ben, budget, spend } = await world();
    const deliver = vi.fn<NotificationChannel["deliver"]>(() => []);
    stops.push(registerNotificationChannel({ name: "test", deliver }));
    saveSettings(ctx(), anna.id, {
      pushEnabled: true,
      quietStart: null,
      quietEnd: null,
      pushStages: ["budget"],
      targets: [],
    });
    saveSettings(ctx(), ben.id, {
      pushEnabled: true,
      quietStart: null,
      quietEnd: null,
      pushStages: ["due"],
      targets: [],
    });
    budget();
    spend(100_000);
    await notifyBudgets(ctx());
    expect(deliver.mock.calls.map(([, person]) => person.id)).toEqual([
      anna.id,
    ]);
  });
});
