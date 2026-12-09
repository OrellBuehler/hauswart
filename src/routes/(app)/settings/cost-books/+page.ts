import { createApiClient } from "#lib/api/client.ts";
import { loadCostBooks } from "#lib/costs/load.ts";
import { loadDirectory } from "#lib/tasks/load.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = async ({ fetch, url }) => {
  const client = createApiClient(fetch);
  const [books, people] = await Promise.all([
    loadCostBooks(client, url.pathname),
    loadDirectory(client, url.pathname),
  ]);
  return { books, people };
};
