import { like } from "drizzle-orm";
import type { UserLocale } from "#lib/api/enums.ts";
import { notifications, users } from "#lib/server/db.ts";
import { notifyPerson } from "#lib/server/notifications/deliveries.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import { costBudgetStatus, type CostBudgetRecord } from "./budgets";
import { categoryLabel } from "./import/categories";

/** A budget by what it covers: the category, the book, or "category (book)". */
function budgetName(budget: CostBudgetRecord, locale: UserLocale): string {
  const category = budget.category
    ? categoryLabel(budget.category, locale)
    : null;
  if (category && budget.bookName) return `${category} (${budget.bookName})`;
  return category ?? budget.bookName ?? "";
}

/** `prefix` holds a budget id and a date, so nothing in it is a wildcard. */
const announced = (ctx: Pick<ServiceContext, "db">, prefix: string): boolean =>
  ctx.db
    .select({ id: notifications.id })
    .from(notifications)
    .where(like(notifications.dedupeKey, `${prefix}%`))
    .limit(1)
    .get() !== undefined;

/**
 * Tells everybody in the household about each active budget that has reached 80 % or 100 % of its amount in the month or
 * year of today: once per budget, period and threshold. A budget already past 100 % sends only that one, and after 100 %
 * was announced for a period 80 % never is (a refund or a raised amount brought it down). Returns how many
 * notifications were made. Run by the evaluation cycle, not by the writes that spend the money.
 */
export async function notifyBudgets(ctx: ServiceContext): Promise<number> {
  const reached = costBudgetStatus(ctx).items.filter(
    (item) => item.state !== "ok",
  );
  if (reached.length === 0) return 0;
  const people = ctx.db
    .select({ id: users.id, locale: users.locale })
    .from(users)
    .all();
  let made = 0;
  for (const { budget, periodFrom, state, percentUsed } of reached) {
    const exceeded = state === "exceeded";
    const prefix = `budget:${budget.id}:${periodFrom}:`;
    if (!exceeded && announced(ctx, `${prefix}100:`)) continue;
    for (const person of people) {
      const isNew = await notifyPerson(
        ctx,
        {
          kind: "budget",
          taskId: null,
          dedupeKey: `${prefix}${exceeded ? 100 : 80}:${person.id}`,
          titleKey: exceeded
            ? "notification_budget_exceeded"
            : "notification_budget_warning",
          params: {
            name: budgetName(budget, person.locale),
            percent: percentUsed,
          },
          url: "/costs/budgets",
        },
        person,
      );
      if (isNew) made += 1;
    }
  }
  return made;
}
