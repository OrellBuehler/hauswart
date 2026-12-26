import type { UserLocale } from "#lib/api/enums.ts";
import { locales } from "#lib/paraglide/runtime.js";
import type { EntryGenerator, PageLoad } from "./$types";

// The service worker shows this page, once cached, in place of an app page it could not load. It is plain HTML made by
// the build, one for each language (the server answers /offline with the visitor's): nothing hydrates, or SvelteKit would
// route on the address of the page that failed, not on this one.
export const prerender = true;
export const ssr = true;
export const csr = false;

export const entries: EntryGenerator = () =>
  locales.map((locale) => ({ locale }));

export const load: PageLoad = ({ params }) => ({
  locale: params.locale as UserLocale,
});
