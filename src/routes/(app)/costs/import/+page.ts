import { createApiClient } from "#lib/api/client.ts";
import { importBook } from "#lib/costs/import-form.ts";
import { loadCostBooks, loadHouseholdToday } from "#lib/costs/load.ts";
import { loadDirectory } from "#lib/tasks/load.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, url, untrack }) => {
  const client = createApiClient(fetch);
  // The book in the address only preselects where rows without a book go; the page never loads again for it.
  const redirectTo = untrack(() => url.pathname + url.search);
  const requested = untrack(() => url.searchParams.get("book"));
  const [{ household, today }, books, people] = await Promise.all([
    loadHouseholdToday(client, redirectTo),
    loadCostBooks(client, redirectTo),
    loadDirectory(client, redirectTo),
  ]);
  return {
    books,
    people,
    currency: household.currency,
    today,
    bookId: importBook(books, requested)?.id ?? "",
  };
};
