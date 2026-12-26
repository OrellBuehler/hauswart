import type { UserLocale } from "#lib/api/enums.ts";
import { m } from "#lib/paraglide/messages.js";
import { titleMatches, wordsOf } from "#lib/server/search/match.ts";
import type { SearchHit } from "#lib/server/search/search.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import { budgetName } from "./budget-name";
import { listCostBudgets } from "./budgets";

/**
 * Budgets whose name has every word of `text` in it, with `similar` also with a typo. They have no text of their own: the name
 * is that of a category in the caller's language and of a book, so they are not in the full-text index.
 */
export function searchBudgets(
  ctx: Pick<ServiceContext, "db">,
  locale: UserLocale,
  text: string,
  limit: number,
  similar = false,
): SearchHit[] {
  const words = wordsOf(text);
  if (words.length === 0) return [];
  return listCostBudgets(ctx)
    .map((budget) => ({ budget, title: budgetName(budget, locale) }))
    .filter(({ title }) => titleMatches(words, title, similar))
    .slice(0, limit)
    .map(({ budget, title }) => ({
      type: "budget",
      id: budget.id,
      title,
      snippet:
        budget.period === "month"
          ? m.budget_period_month({}, { locale })
          : m.budget_period_year({}, { locale }),
      url: "/costs/budgets",
      cost: {
        amountMinor: budget.amountMinor,
        currency: budget.currency,
        date: null,
      },
    }));
}
