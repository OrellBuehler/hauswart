import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildViewerHtml, OUTPUTS } from "./build.ts";

const root = join(import.meta.dirname, "../..");
const fresh = await buildViewerHtml();

describe("the car viewer page of the mobile apps", () => {
  it("is up to date: run `bun run mobile:viewer` after changing the viewer or the page", () => {
    for (const output of OUTPUTS) {
      const path = join(root, output);
      expect(existsSync(path), output).toBe(true);
      expect(readFileSync(path, "utf8") === fresh, output).toBe(true);
    }
  });

  it("is one self-contained file with a strict policy", () => {
    expect(fresh).toMatch(/default-src 'none'/);
    expect(fresh).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'/);
    expect(fresh).toMatch(/img-src blob:;/);
    expect(fresh.includes("unsafe-inline")).toBe(false);
    expect(fresh.includes("unsafe-eval")).toBe(false);
    expect(fresh.match(/<script/g)).toHaveLength(1);
    const markup =
      fresh.slice(0, fresh.indexOf("<script>")) +
      fresh.slice(fresh.lastIndexOf("</script>") + "</script>".length);
    expect(markup).not.toMatch(/<(link|img|iframe)\b/);
    expect(markup).not.toMatch(/\bsrc=|\bhref=/);
  });

  it("allows exactly the script and the style that are in it", () => {
    const hash = (text: string) =>
      `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
    const script = fresh.slice(
      fresh.indexOf("<script>") + "<script>".length,
      fresh.lastIndexOf("</script>"),
    );
    const style = /<style>([\s\S]*?)<\/style>/.exec(fresh)?.[1] ?? "";
    expect(script.length).toBeGreaterThan(1000);
    expect(fresh.includes(`script-src ${hash(script)};`)).toBe(true);
    expect(fresh.includes(`style-src ${hash(style)};`)).toBe(true);
  });

  it("names exactly the two addresses the apps answer on", () => {
    const connect = /connect-src ([^;]+);/.exec(fresh)?.[1];
    expect(connect).toBe("https://viewer.hauswart.invalid hauswart-viewer:");
  });
});
