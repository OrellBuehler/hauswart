import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|svelte|js)$/.test(name) && !/\.test\.ts$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

const files = ["src", "scripts", "mcp/src"].flatMap((dir) =>
  walk(join(ROOT, dir)).map((f) => ({
    path: relative(ROOT, f).split(sep).join("/"),
    text: readFileSync(f, "utf8"),
  })),
);

/** Where the select a `.from(...)` belongs to starts: the nearest `.select(` before it. */
function selectBefore(text: string, at: number): string | null {
  const start = text.lastIndexOf(".select(", at);
  return start === -1 || at - start > 600 ? null : text.slice(start, at);
}

/** Every `.from(costEntryShares)` whose select does not take `shareColumns`, as `path:line`. */
function readersWithoutColumns(path: string, text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\.from\(\s*costEntryShares\s*\)/g)) {
    const select = selectBefore(text, m.index);
    if (select === null || !/\bshareColumns\b/.test(select)) {
      out.push(`${path}:${text.slice(0, m.index).split("\n").length}`);
    }
  }
  return out;
}

/** Every `.from(costEntryPayers)` whose select does not take `payerColumns`, as `path:line`. */
function payerReadersWithoutColumns(path: string, text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\.from\(\s*costEntryPayers\s*\)/g)) {
    const select = selectBefore(text, m.index);
    if (select === null || !/\bpayerColumns\b/.test(select)) {
      out.push(`${path}:${text.slice(0, m.index).split("\n").length}`);
    }
  }
  return out;
}

describe("readers of the payers", () => {
  it("select payerColumns, so every reader sees a payer's person the way payers.ts reads it (a member or an outside person)", () => {
    expect(
      files
        .filter((f) => f.path !== "src/lib/server/schema.ts")
        .flatMap((f) => payerReadersWithoutColumns(f.path, f.text)),
    ).toEqual([]);
  });
});

describe("readers of the frozen shares", () => {
  it("select shareColumns, so none of them splits a split entered as amounts by its basis points", () => {
    expect(
      files
        .filter((f) => f.path !== "src/lib/server/schema.ts")
        .flatMap((f) => readersWithoutColumns(f.path, f.text)),
    ).toEqual([]);
  });

  it("tells a reader that picks its own columns from one that takes shareColumns", () => {
    const bad = [
      "const rows = db",
      "  .select({ entryId: costEntryShares.entryId, shareBps: costEntryShares.shareBps })",
      "  .from(costEntryShares)",
      "  .all();",
    ].join("\n");
    const good = [
      "const rows = db",
      "  .select({ ...shareColumns, name: users.username })",
      "  .from(costEntryShares)",
      "  .all();",
    ].join("\n");
    expect(readersWithoutColumns("bad.ts", bad)).toEqual(["bad.ts:3"]);
    expect(readersWithoutColumns("good.ts", good)).toEqual([]);
  });

  it("tells a reader of the payers that picks its own columns from one that takes payerColumns", () => {
    const bad = [
      "const rows = db",
      "  .select({ entryId: costEntryPayers.entryId })",
      "  .from(costEntryPayers)",
      "  .all();",
    ].join("\n");
    const good = [
      "const rows = db",
      "  .select({ ...payerColumns, name: users.username })",
      "  .from(costEntryPayers)",
      "  .all();",
    ].join("\n");
    expect(payerReadersWithoutColumns("bad.ts", bad)).toEqual(["bad.ts:3"]);
    expect(payerReadersWithoutColumns("good.ts", good)).toEqual([]);
  });

  it("do not read the table in raw SQL", () => {
    expect(
      files
        .filter((f) => f.path !== "src/lib/server/schema.ts")
        .filter((f) =>
          /\b(?:from|join|into|update)\s+["'`]?cost_entry_shares\b/i.test(
            f.text,
          ),
        )
        .map((f) => f.path),
    ).toEqual([]);
  });
});

describe("the order of people in money", () => {
  it("is the code unit order of their ids (compareIds), never the locale's", () => {
    expect(
      files
        .filter((f) => f.path.startsWith("src/lib/server/costs/"))
        .filter((f) =>
          /(?:\.id|\.userId|Id|\[0\])\.localeCompare\(/.test(f.text),
        )
        .map((f) => f.path),
    ).toEqual([]);
  });
});
