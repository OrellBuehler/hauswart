import { browser } from "$app/env";
import { redirect } from "@sveltejs/kit";
import { createApiClient } from "#lib/api/client.ts";
import { fetchAll } from "#lib/api/fetch-all.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import { forgetBook, loadRememberedBook } from "#lib/costs/book-memory.ts";
import { chooseBook, parseBookParam } from "#lib/costs/books.ts";
import {
  balancesQuery,
  loadCostBooks,
  loadHouseholdToday,
  tryLoadExchangeRates,
} from "#lib/costs/load.ts";
import { isGroupBook } from "#lib/costs/people.ts";

import {
  parseSettlementFilters,
  settlementFilterQuery,
  settlementsQuery,
} from "#lib/costs/settlements.ts";
import { loadDirectory } from "#lib/tasks/load.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, url, parent }) => {
  const client = createApiClient(fetch);
  const redirectTo = url.pathname + url.search;
  const { user } = await parent();
  const [{ household, today }, books, people] = await Promise.all([
    loadHouseholdToday(client, redirectTo),
    loadCostBooks(client, redirectTo),
    loadDirectory(client, redirectTo),
  ]);

  const param = parseBookParam(url.searchParams.get("book"));
  const choice = chooseBook({
    param,
    remembered: browser ? loadRememberedBook(user.id) : null,
    books,
    narrowed: false,
  });
  if (browser && choice.staleMemory) forgetBook(user.id);
  const parsed = parseSettlementFilters(url.searchParams);
  const filters = {
    ...parsed,
    bookId: choice.bookId,
    person: parsed.person === "me" ? user.id : parsed.person,
  };
  if (choice.fromMemory) {
    // The book the person looked at last becomes the address, so the page can be shared and Back leads here.
    redirect(307, `${url.pathname}${settlementFilterQuery(filters)}`);
  }

  // A group book's payments name people outside the household, which the list leaves out unless asked.
  const includeOutside = isGroupBook(
    books.find((book) => book.id === filters.bookId),
  );
  const [balances, settlements, latest, rates] = await Promise.all([
    orFail(
      client.call(endpoints.costsBalances, {
        query: balancesQuery(filters.bookId),
      }),
      redirectTo,
    ),
    orFail(
      fetchAll((cursor) =>
        client.call(endpoints.settlementsList, {
          query: settlementsQuery(filters, cursor, includeOutside),
        }),
      ),
      redirectTo,
    ),
    // Whether anything was ever recorded, whatever the list is narrowed to.
    orFail(
      client.call(endpoints.settlementsList, {
        query: {
          limit: 1,
          ...(includeOutside ? { includeOutside: "true" as const } : {}),
        },
      }),
      redirectTo,
    ),
    tryLoadExchangeRates(client, redirectTo),
  ]);
  return {
    books,
    people,
    currency: household.currency,
    today,
    filters,
    bookExplicit: param !== null,
    balances,
    settlements,
    rates,
    anySettlement: latest.items.length > 0,
  };
};
