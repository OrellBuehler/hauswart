import { redirect } from "@sveltejs/kit";
import type { PageLoad } from "./$types";

/** What the two pages that replaced the quick entry understand of its address. */
const CARRIED = { expense: ["book"], receipt: ["kind", "asset"] } as const;

/** Installed apps keep the addresses of their home screen shortcuts, and so do bookmarks. */
export const load: PageLoad = ({ url }) => {
  const receipt = url.searchParams.get("mode") === "receipt";
  const query = new URLSearchParams();
  for (const name of CARRIED[receipt ? "receipt" : "expense"]) {
    const value = url.searchParams.get(name);
    if (value) query.set(name, value);
  }
  const path = receipt ? "/costs/receipts/new" : "/costs/new";
  redirect(307, query.size > 0 ? `${path}?${query}` : path);
};
