import type { UserLocale } from "#lib/api/enums.ts";
import type { CostBudgetRecord } from "./budgets";
import { categoryLabel } from "./import/categories";

/** A budget by what it covers: the category, the book, or "category (book)". */
export function budgetName(
  budget: CostBudgetRecord,
  locale: UserLocale,
): string {
  const category = budget.category
    ? categoryLabel(budget.category, locale)
    : null;
  if (category && budget.bookName) return `${category} (${budget.bookName})`;
  return category ?? budget.bookName ?? "";
}
