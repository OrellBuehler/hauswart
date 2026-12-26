import type { Handle } from "@sveltejs/kit/hooks";

const END = "</script>";

function withoutScript(html: string): string {
  const start = html.indexOf("<script>");
  if (start < 0) return html;
  return (
    html.slice(0, start) + html.slice(html.indexOf(END, start) + END.length)
  );
}

/**
 * Runs in `bun dev` and in the build only: the app has no server of its own. The pages the build makes (/offline) have
 * their language in the address and no script; they are light only, so the one that sets the colour mode goes too.
 */
export const handle: Handle = ({ event, resolve }) => {
  const { locale } = event.params;
  return resolve(event, {
    transformPageChunk: ({ html }) =>
      locale
        ? withoutScript(html.replace('lang="de"', `lang="${locale}"`))
        : html,
  });
};
