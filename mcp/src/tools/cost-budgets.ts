import { z } from "zod";
import {
  COST_BUDGET_PERIODS,
  COST_CATEGORIES,
} from "../../../src/lib/api/enums";
import { endpoints } from "../../../src/lib/api/registry";
import type { CostBudget } from "../../../src/lib/api/schemas/cost-budgets";
import { changes, idOf, need } from "../changes";
import { plural } from "../format";
import { clearable, oneOf, text } from "../input";
import { defineTool } from "../tool";
import { money, toMinor } from "./costs";

const budgetRow = (b: CostBudget) => ({
  id: b.id,
  book: b.bookName,
  category: b.category,
  period: b.period,
  budget: money(b.amountMinor, b.currency),
  active: b.active ? null : false,
});

export const getBudgetStatus = defineTool({
  name: "get_budget_status",
  title: "Budget status",
  description:
    "Where the household's cost budgets stand. A budget is a limit for a book, a category or both per calendar month or year (save_cost_budget). For every active budget: what was spent in the period (entries that count as an expense, refunds netted off, in the budget's currency), what is left, the whole percent used and a state: ok, warning from 80 % or exceeded from 100 %. Monthly budgets are measured for month (1 to 12) of year, yearly ones for the whole year; both default to today. The budgets with the highest use come first. Paused budgets are listed apart as inactive. Nothing is notified by itself, so look here when asked about spending limits.",
  mode: "read",
  input: {
    year: z.number().int().min(1990).max(2200).optional(),
    month: z.number().int().min(1).max(12).optional(),
  },
  async handler({ year, month }, ctx) {
    const [s, all] = await Promise.all([
      ctx.api.call(endpoints.costBudgetsStatus, { query: { year, month } }),
      ctx.api.call(endpoints.costBudgetsList),
    ]);
    const inactive = all.items.filter((b) => !b.active);
    const items = [...s.items].sort(
      (a, b) =>
        b.percentUsed - a.percentUsed ||
        a.periodFrom.localeCompare(b.periodFrom),
    );
    const flagged = items.filter((i) => i.state !== "ok").length;
    return {
      summary: `${plural(items.length, "active budget")} for ${s.year}-${String(s.month).padStart(2, "0")}${
        flagged ? `: ${flagged} at 80 % or more` : ""
      }.`,
      data: {
        year: s.year,
        month: s.month,
        budgets: items.map((i) => ({
          id: i.budget.id,
          book: i.budget.bookName,
          category: i.budget.category,
          period: i.budget.period,
          from: i.periodFrom,
          to: i.periodTo,
          budget: money(i.budget.amountMinor, i.budget.currency),
          spent: money(i.spentMinor, i.budget.currency),
          remaining: money(i.remainingMinor, i.budget.currency),
          percentUsed: i.percentUsed,
          state: i.state,
        })),
        inactive: inactive.length ? inactive.map(budgetRow) : null,
      },
    };
  },
});

export const saveCostBudget = defineTool({
  name: "save_cost_budget",
  title: "Set or change a cost budget",
  description:
    "Without id sets a budget (period and amount required, and a book, a category or both); with id (from get_budget_status) changes only the fields passed. amount is a decimal in the household currency, category as in list_costs, book a name or id; null removes the book or the category from the scope. active: false pauses the budget.",
  mode: "create",
  scopes: ["costs:write"],
  input: {
    id: text,
    book: clearable,
    category: oneOf(COST_CATEGORIES).nullable().optional(),
    period: z.enum(COST_BUDGET_PERIODS).optional(),
    amount: text,
    active: z.boolean().optional(),
  },
  async handler({ id, book, category, period, amount, active }, ctx) {
    const bookId = await idOf(book, ctx.resolveBook);
    const amountMinor =
      amount === undefined
        ? undefined
        : toMinor(amount, ctx.household.currency);
    const saved = id
      ? await ctx.api.call(endpoints.costBudgetsUpdate, {
          params: { id },
          body: changes({ bookId, category, period, amountMinor, active }),
        })
      : await ctx.api.call(endpoints.costBudgetsCreate, {
          body: {
            bookId,
            category,
            period: need(period, "period", "a budget"),
            amountMinor: need(amountMinor, "amount", "a budget"),
            active,
          },
        });
    return {
      summary: `${id ? "Saved" : "Set"} a budget of ${money(saved.amountMinor, saved.currency)} per ${saved.period} for ${[saved.bookName, saved.category].filter(Boolean).join(", ")}.`,
      data: budgetRow(saved),
    };
  },
});

export const costBudgetTools = [getBudgetStatus, saveCostBudget];
