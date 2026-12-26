import type { Handle } from "@sveltejs/kit/hooks";

const SCRIPTS = /<script\b[^>]*>[\s\S]*?<\/script>/g;

/**
 * Runs in `bun dev` and in the build only: the app has no server of its own. The pages the build makes (/offline) have
 * their language in the address and no script; they are light only, so the one that sets the colour mode goes too.
 */
export const handle: Handle = ({ event, resolve }) => {
  const { locale } = event.params;
  return resolve(event, {
    transformPageChunk: ({ html }) =>
      locale
        ? html.replace('lang="de"', `lang="${locale}"`).replace(SCRIPTS, "")
        : html,
  });
};
