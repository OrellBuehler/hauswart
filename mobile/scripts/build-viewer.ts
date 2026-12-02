import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildViewerHtml, OUTPUTS } from "../viewer/build.ts";

const root = join(import.meta.dirname, "../..");
const html = await buildViewerHtml();
for (const output of OUTPUTS) {
  const target = join(root, output);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, html);
  console.log(`wrote ${html.length} bytes to ${output}`);
}
