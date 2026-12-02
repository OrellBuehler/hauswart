import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * Bundles the car viewer and the page script into one self-contained HTML file for the native apps' web view: the
 * script and the style inline, no external request. Both apps ship the same file (see OUTPUTS).
 */

const here = import.meta.dirname;

/** Where the committed copies live: the Android assets and the iOS bundle. A test fails when one differs from a fresh build. */
export const OUTPUTS = [
  "mobile/androidApp/src/androidMain/assets/car-viewer.html",
  "mobile/iosApp/Hauswart/Resources/car-viewer.html",
];

/** The address the apps answer on: a fake https origin on Android, a custom scheme on iOS (see `ModelBridge.kt`). */
export const ANDROID_ORIGIN = "https://viewer.hauswart.invalid";
export const IOS_SCHEME = "hauswart-viewer:";

const STYLE =
  "html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;" +
  "-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}" +
  "#stage{position:fixed;inset:0}canvas{display:block;width:100%;height:100%;outline:none}";

const sha = (text: string) =>
  `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

/**
 * What may not appear as text inside an inline script: "</script" (HTML ends the element at an end tag whatever its case)
 * and "<!--" (it starts a comment that swallows the script). Both occur only inside string, template or regex literals of a
 * minified bundle, where `<\/` and `<\!` mean what `</` and `<!` do.
 */
export function escapeInlineScript(code: string): string {
  return code.replace(/<\/(script)/gi, "<\\/$1").replaceAll("<!--", "<\\!--");
}

export async function buildViewerHtml(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [join(here, "page.ts")],
    target: "browser",
    format: "iife",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!result.success || result.outputs.length !== 1) {
    throw new Error(
      `the viewer bundle failed: ${result.logs.map(String).join("\n")}`,
    );
  }
  const script = escapeInlineScript(await result.outputs[0]!.text());
  const csp = [
    "default-src 'none'",
    `script-src ${sha(script)}`,
    `style-src ${sha(STYLE)}`,
    "img-src blob:",
    `connect-src ${ANDROID_ORIGIN} ${IOS_SCHEME}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return readFileSync(join(here, "template.html"), "utf8")
    .replace("__CSP__", () => csp)
    .replace("__STYLE__", () => STYLE)
    .replace("__SCRIPT__", () => script);
}
