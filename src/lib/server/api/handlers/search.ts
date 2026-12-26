import type { endpoints } from "#lib/api/registry.ts";
import type { SEARCH_HIT_TYPES } from "#lib/api/schemas/search.ts";
import { searchBudgets } from "#lib/server/costs/budget-search.ts";
import { searchLinkedDocuments } from "#lib/server/documents/search.ts";
import {
  search as runSearch,
  type SearchHit,
} from "#lib/server/search/search.ts";
import type { Handler } from "../bind";

export const search: Handler<typeof endpoints.search> = ({ ctx, query }) => {
  const { q, type, limit, costs = false } = query;
  const wanted = (kind: (typeof SEARCH_HIT_TYPES)[number]) =>
    type === undefined || type === kind;
  const items =
    type === "document" || type === "budget"
      ? []
      : runSearch(ctx, { q, limit, costs, ...(type ? { type } : {}) });
  const others = (similar: boolean): SearchHit[] => [
    ...(type === "budget" || (costs && wanted("budget"))
      ? searchBudgets(ctx, ctx.user.locale, q, limit, similar)
      : []),
    ...(wanted("document")
      ? searchLinkedDocuments(ctx, ctx.user.id, q, limit, similar).map(
          (hit) => ({ type: "document" as const, ...hit }),
        )
      : []),
  ];
  const found = [...items, ...others(false)];
  return { items: found.length > 0 ? found : others(true) };
};
