import { redirect } from "@sveltejs/kit";
import { createApiClient } from "#lib/api/client.ts";
import { orFail } from "#lib/api/load.ts";
import { endpoints } from "#lib/api/registry.ts";
import { safeRedirectTo } from "#lib/redirect.ts";
import type { PageLoad } from "./$types";

// Who is signed in already never gets here: the server sends them on.
export const load: PageLoad = async ({ fetch, url }) => {
  const { needsSetup } = await orFail(
    createApiClient(fetch).call(endpoints.setupStatus),
  );
  if (needsSetup) redirect(303, "/setup");
  return { redirectTo: safeRedirectTo(url.searchParams.get("redirectTo")) };
};
