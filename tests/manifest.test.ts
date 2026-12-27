import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { THEME_COLORS } from "#lib/pwa/colors.ts";
import { isAppNavigation } from "#lib/pwa/worker.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { callRoute } from "#lib/testing/route.ts";

interface Icon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

interface Manifest {
  scope: string;
  icons: Icon[];
  shortcuts: { name: string; url: string; icons: Icon[] }[];
  [key: string]: unknown;
}

const html = readFileSync("src/app.html", "utf8");

/** Width and height from the IHDR chunk of a PNG. */
function pngSize(path: string): string {
  const bytes = readFileSync(path);
  expect(bytes.subarray(1, 4).toString("latin1"), path).toBe("PNG");
  return `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
}

describe("web app manifest", () => {
  useTestDB();
  let manifest: Manifest;
  let german: Manifest;

  beforeAll(async () => {
    const ask = async (language: string) =>
      (
        await callRoute(null, {
          url: "http://localhost/manifest.webmanifest",
          headers: { "accept-language": language },
        })
      ).body as Manifest;
    manifest = await ask("en");
    german = await ask("de");
  });

  it("makes the app installable as a standalone window", () => {
    expect(manifest).toMatchObject({
      id: "/",
      name: "hauswart",
      short_name: "hauswart",
      lang: "en",
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: THEME_COLORS.light,
      theme_color: THEME_COLORS.light,
    });
  });

  it("lists a 192 and a 512 pixel icon and a maskable 512 pixel icon", () => {
    expect(manifest.icons.map((i) => [i.sizes, i.purpose, i.type])).toEqual([
      ["192x192", "any", "image/png"],
      ["512x512", "any", "image/png"],
      ["512x512", "maskable", "image/png"],
    ]);
  });

  it("points at icon files that exist and have the declared size", () => {
    for (const icon of manifest.icons) {
      expect(icon.src).toMatch(/^\/icons\/[\w-]+\.png$/);
      expect(pngSize(`static${icon.src}`), icon.src).toBe(icon.sizes);
    }
    expect(pngSize("static/icons/apple-touch-icon.png")).toBe("180x180");
  });

  it("offers the dark palette to platforms that follow the colour scheme", () => {
    expect(manifest.color_scheme_dark).toEqual({
      theme_color: THEME_COLORS.dark,
      background_color: THEME_COLORS.dark,
    });
  });

  it("is filed under the app categories", () => {
    expect(manifest.categories).toEqual([
      "lifestyle",
      "productivity",
      "utilities",
    ]);
  });

  describe("shortcuts", () => {
    it("jump to the places used from the home screen, named in the given language", () => {
      expect(manifest.shortcuts.map((s) => [s.name, s.url])).toEqual([
        ["Add expense", "/costs/quick"],
        ["Submit receipt", "/costs/quick?mode=receipt"],
        ["New task", "/tasks/new"],
        ["Record defect", "/defects/new"],
        ["Emergency", "/emergency"],
        ["Search", "/search"],
      ]);
    });

    it("stay inside the scope of the app and use an icon the manifest ships", () => {
      const shipped = manifest.icons.map((i) => i.src);
      for (const shortcut of manifest.shortcuts) {
        expect(shortcut.url.startsWith(manifest.scope), shortcut.url).toBe(
          true,
        );
        expect(shortcut.url).not.toContain("//");
        expect(shortcut.icons).toHaveLength(1);
        expect(shortcut.icons[0]).toMatchObject({
          sizes: "192x192",
          type: "image/png",
        });
        expect(shipped).toContain(shortcut.icons[0]!.src);
      }
    });

    it("put the two ways to book an expense first, where a phone's launcher shows them", () => {
      expect(manifest.shortcuts.slice(0, 2).map((s) => s.url)).toEqual([
        "/costs/quick",
        "/costs/quick?mode=receipt",
      ]);
    });

    it("open pages of the app that the service worker leaves to the network", () => {
      // an address with a query is still an app navigation: no cache, no special case
      for (const shortcut of manifest.shortcuts) {
        const url = new URL(shortcut.url, "https://example.org");
        const request = { mode: "navigate", method: "GET" } as const;
        expect(isAppNavigation(request, url), shortcut.url).toBe(true);
      }
    });

    it("name the shortcuts short enough for a long-press menu", () => {
      for (const shortcut of [...manifest.shortcuts, ...german.shortcuts]) {
        expect(shortcut.name.length, shortcut.name).toBeGreaterThan(0);
        expect(shortcut.name.length, shortcut.name).toBeLessThanOrEqual(24);
      }
    });
  });

  it("is linked from app.html together with the Apple touch icon", () => {
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest"');
    expect(html).toContain(
      '<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png"',
    );
    expect(html).toContain('name="apple-mobile-web-app-capable"');
    expect(html).toContain('name="mobile-web-app-capable"');
  });

  it("keeps iOS from turning serial and part numbers into phone links", () => {
    // Real telephone numbers are written as tel: links.
    expect(html).toContain(
      '<meta name="format-detection" content="telephone=no" />',
    );
  });

  it("does not extend under the status bar (viewport-fit=cover brings iOS 26's edge blur back)", () => {
    expect(html).not.toContain("viewport-fit");
  });
});
