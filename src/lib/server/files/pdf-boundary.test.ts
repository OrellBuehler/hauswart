import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|svelte|js)$/.test(name)) out.push(full);
  }
  return out;
}

const files = ["src", "mcp/src", "scripts"].flatMap((dir) =>
  walk(join(ROOT, dir)).map((f) => ({
    path: relative(ROOT, f).split(sep).join("/"),
    text: readFileSync(f, "utf8"),
  })),
);
const isTest = (path: string) => /\.test\.ts$/.test(path);

describe("the PDF boundary", () => {
  it("only the PDF process opens PDFs: nothing else imports pdf-lib", () => {
    const offenders = files
      .filter((f) => !isTest(f.path))
      .filter((f) => f.path !== "src/lib/server/files/test-pdfs.ts")
      .filter((f) => f.path !== "src/lib/server/files/pdf-core.ts")
      .filter((f) => /["']pdf-lib["']/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it("only the PDF process imports its core: a request never parses a PDF in the server", () => {
    const offenders = files
      .filter((f) => !isTest(f.path))
      .filter((f) => f.path !== "src/lib/server/files/pdf.child.ts")
      .filter((f) => /["'][^"']*\/pdf-core(?:\.ts)?["']/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it("the production build bundles the PDF process next to the server", () => {
    const build = files.find((f) => f.path === "scripts/build-pdf-child.ts");
    expect(build?.text).toContain("src/lib/server/files/pdf.child.ts");
    expect(build?.text).toContain('"pdf.child.js"');
    const pkg = JSON.parse(
      readFileSync(join(ROOT, "package.json"), "utf8"),
    ) as {
      scripts: { build: string };
    };
    expect(pkg.scripts.build).toContain("bun scripts/build-pdf-child.ts");
  });
});
