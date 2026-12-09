import { createApiClient } from "#lib/api/client.ts";
import {
  loadCostContext,
  tryLoadExchangeRates,
  tryLoadFinanceConnected,
} from "#lib/costs/load.ts";
import type { PageLoad } from "./$types";

/** A prefill from the address only counts when it names something that exists. */
function known(id: string | null, items: { id: string }[]): string | undefined {
  return id !== null && items.some((item) => item.id === id) ? id : undefined;
}

export const load: PageLoad = async ({ fetch, url }) => {
  const client = createApiClient(fetch);
  const [context, financeConnected, rates] = await Promise.all([
    loadCostContext(client, url.pathname),
    tryLoadFinanceConnected(client, url.pathname),
    tryLoadExchangeRates(client, url.pathname),
  ]);
  return {
    ...context,
    financeConnected,
    rates,
    defaults: {
      bookId: known(url.searchParams.get("book"), context.books),
      assetId: known(url.searchParams.get("asset"), context.assets),
      roomId: known(url.searchParams.get("room"), context.rooms),
      defectId: known(url.searchParams.get("defect"), context.defects),
    },
  };
};
