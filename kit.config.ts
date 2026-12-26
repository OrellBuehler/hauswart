import type { Config } from "@sveltejs/kit/vite";

// The SvelteKit options vite.config.ts passes to sveltekit(), apart from the adapter. A module of
// their own so the tests that pin them (csrf, paths, csp) read exactly what the build uses.
export const kitOptions = {
  // Absolute asset links ("/_app/..."). The default renders "./_app/..." relative to the page,
  // which breaks the precached /offline page when the service worker serves it for a nested
  // address such as /tasks/12: its stylesheet would resolve to /tasks/_app/... (src/paths.test.ts).
  paths: { relative: false },
  // src/service-worker is served as /sw.js by the server (internal/web) and registered by
  // components/app/pwa-update.svelte, which also runs the update prompt.
  serviceWorker: { register: false },
} satisfies Config;
