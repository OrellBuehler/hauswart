import type { ApiClient } from "#lib/api/client.ts";
import type { CostCategory } from "#lib/api/enums.ts";
import { isApiError } from "#lib/api/errors.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { CostEntry } from "#lib/api/schemas/costs.ts";

/**
 * What ranks the categories: a row of `GET /costs/recent-categories` (the book, the category, how often the newest entries
 * of the book used it). An entry without a count is one use.
 */
export type CategoryHistory = Pick<CostEntry, "bookId" | "category"> & {
  count?: number;
};

/**
 * The recent categories for the picker. They only order it, so when they cannot be read (logged by code) it keeps its fixed
 * order and the form works as it is.
 */
export async function loadRecentCategories(
  client: Pick<ApiClient, "call">,
): Promise<CategoryHistory[]> {
  try {
    const recent = await client.call(endpoints.costsRecentCategories, {
      query: {},
    });
    return recent.items;
  } catch (err) {
    console.warn(
      "recent categories unavailable",
      isApiError(err) ? err.code : err instanceof Error ? err.name : "unknown",
    );
    return [];
  }
}

/** Everyday spending first, for a book that has no history of its own yet. */
const EVERYDAY_ORDER: readonly CostCategory[] = [
  "groceries",
  "household",
  "dining",
  "transport",
  "leisure",
  "health",
  "gifts",
  "travel",
  "subscriptions",
  "fuel",
  "repair",
  "maintenance",
  "utilities",
  "insurance",
  "purchase",
  "renovation",
  "taxes_fees",
  "renewal_fund",
  "mortgage_interest",
  "mortgage_principal",
  "other",
];

/** The same for a tax relevant book (the apartment): the costs of owning it first. */
const APARTMENT_ORDER: readonly CostCategory[] = [
  "repair",
  "maintenance",
  "utilities",
  "insurance",
  "renovation",
  "purchase",
  "taxes_fees",
  "renewal_fund",
  "mortgage_interest",
  "mortgage_principal",
  "household",
  "groceries",
  "dining",
  "transport",
  "leisure",
  "health",
  "gifts",
  "travel",
  "subscriptions",
  "fuel",
  "other",
];

/** The orders every category appears in exactly once (a test pins that against `COST_CATEGORIES`). */
export const CATEGORY_ORDERS = {
  everyday: EVERYDAY_ORDER,
  apartment: APARTMENT_ORDER,
} as const;

export type RankOptions = {
  /** The book the entry goes to: what it was used for there counts first. */
  bookId?: string | undefined;
  /** Without history the order depends on the kind of book. */
  taxRelevant?: boolean | undefined;
};

/**
 * Every category, the most used first: by how often the recent entries of the book used it, then how often all recent
 * entries did, then the fixed order for the kind of book. Categories never used keep that order behind the used ones.
 */
export function rankCategories(
  history: readonly CategoryHistory[],
  options: RankOptions = {},
): CostCategory[] {
  const inBook = new Map<CostCategory, number>();
  const overall = new Map<CostCategory, number>();
  for (const entry of history) {
    const uses = entry.count ?? 1;
    overall.set(entry.category, (overall.get(entry.category) ?? 0) + uses);
    if (options.bookId !== undefined && entry.bookId === options.bookId) {
      inBook.set(entry.category, (inBook.get(entry.category) ?? 0) + uses);
    }
  }
  const order = options.taxRelevant ? APARTMENT_ORDER : EVERYDAY_ORDER;
  return [...order].sort(
    (a, b) =>
      (inBook.get(b) ?? 0) - (inBook.get(a) ?? 0) ||
      (overall.get(b) ?? 0) - (overall.get(a) ?? 0) ||
      order.indexOf(a) - order.indexOf(b),
  );
}

/** How many categories stand under "often used", above all the others. */
export const FREQUENT_CATEGORIES = 6;

/** The categories as the picker shows them: the most used ones first, the others by name so they can be found. */
export function groupCategories(
  ranked: readonly CostCategory[],
  label: (category: CostCategory) => string,
  locale: string,
): { frequent: CostCategory[]; others: CostCategory[] } {
  return {
    frequent: ranked.slice(0, FREQUENT_CATEGORIES),
    others: ranked
      .slice(FREQUENT_CATEGORIES)
      .sort((a, b) => label(a).localeCompare(label(b), locale)),
  };
}
