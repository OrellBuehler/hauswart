import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { API_FEATURES } from "#lib/api/features.ts";
import {
  adminNavItems,
  navGroups,
  settingsNavItem,
} from "#lib/components/app/nav.ts";
import pkg from "../../package.json" with { type: "json" };

const SHOTS = "docs/assets/shots";
const html = readFileSync("docs/index.html", "utf8");
const readme = readFileSync("README.md", "utf8");
const script = html.indexOf("const EN = {");
const markup = html.slice(0, script);

function all(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) => match[1]);
}

describe("website", () => {
  it("is written for the version of package.json", () => {
    const versions = [
      ...all(html, /(?<!\bapp[ -])\bversion (\d+\.\d+\.\d+)/gi),
      ...all(html + readme, /hauswart:(\d+\.\d+\.\d+)/g),
    ];
    expect(versions.length).toBeGreaterThan(5);
    expect(
      versions.filter((version) => version !== pkg.version),
      `docs/index.html or README.md is behind ${pkg.version}. Go through what CHANGELOG.md adds since then, bring the texts, the lists of what works and the screenshots of the website up to date in German and English, then change the version (.claude/rules/website.md).`,
    ).toEqual([]);
  });

  it("shows every area of the navigation and every feature of the API", () => {
    const covered = all(markup, /data-covers="([^"]+)"/g).flatMap((names) =>
      names.split(" "),
    );
    const expected = [
      ...navGroups.flatMap((group) => group.items),
      settingsNavItem,
      ...adminNavItems,
    ].map((item): string => item.href);
    expected.push(...API_FEATURES);
    expect(
      expected.filter((name) => !covered.includes(name)),
      "docs/index.html does not show these. Describe them on the website in German and English and name them in the data-covers of that part (.claude/rules/website.md).",
    ).toEqual([]);
    expect(covered.filter((name) => !expected.includes(name))).toEqual([]);
  });

  it("has an English text for every German one", () => {
    const used = [
      ...all(markup, /data-i18n="([^"]+)"/g),
      ...all(markup, /data-i18n-attr="([^"]+)"/g).flatMap((pairs) =>
        pairs.split(",").map((pair) => pair.split(":")[1]),
      ),
    ];
    const english = all(
      html.slice(script, html.indexOf("\n      };", script)),
      /^ {8}"([^"]+)":/gm,
    );
    expect(english.length).toBeGreaterThan(100);
    expect([...new Set(used)].sort()).toEqual([...english].sort());
  });

  it("has every screenshot in both languages and no other files", () => {
    const shown = [
      ...new Set(all(html, /assets\/shots\/de\/([\w-]+\.webp)/g)),
    ].sort();
    for (const locale of ["de", "en"])
      expect(readdirSync(`${SHOTS}/${locale}`).sort(), locale).toEqual(shown);
    for (const file of all(readme, /(docs\/assets\/[\w/.-]+)/g))
      expect(existsSync(file), file).toBe(true);
  });
});
