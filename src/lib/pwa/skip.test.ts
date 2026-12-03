import { describe, expect, it } from "vitest";
import { skippedChunks, VIEWER_SOURCE, type ClientManifest } from "./skip";

const chunk = (file: string, rest: object = {}) => ({
  file: `_app/immutable/chunks/${file}.js`,
  ...rest,
});

describe("which chunks the service worker leaves out of its precache", () => {
  it("is the dynamic entry of the viewer", () => {
    const manifest: ClientManifest = {
      "src/lib/garage/viewer/index.ts": chunk("three", {
        src: "src/lib/garage/viewer/index.ts",
        isDynamicEntry: true,
      }),
      "src/lib/money.ts": chunk("money", { src: "src/lib/money.ts" }),
      "_main.js": chunk("main"),
    };
    expect(skippedChunks(manifest)).toEqual(["_app/immutable/chunks/three.js"]);
  });

  it("is nothing when no chunk of the viewer is in the build", () => {
    expect(
      skippedChunks({
        "src/lib/money.ts": chunk("money", {
          src: "src/lib/money.ts",
          isDynamicEntry: true,
        }),
      }),
    ).toEqual([]);
    expect(skippedChunks({})).toEqual([]);
  });

  it("does not skip a viewer that a page imports statically: it is part of the app then", () => {
    expect(
      skippedChunks({
        "src/lib/garage/viewer/index.ts": chunk("viewer", {
          src: "src/lib/garage/viewer/index.ts",
        }),
      }),
    ).toEqual([]);
  });

  it("takes the chunks only the viewer loads along, not the ones the app shares", () => {
    const manifest: ClientManifest = {
      "src/lib/garage/viewer/index.ts": chunk("viewer", {
        src: "src/lib/garage/viewer/index.ts",
        isDynamicEntry: true,
        imports: ["_three.js", "_shared.js"],
      }),
      "_three.js": chunk("three", { imports: ["_deep.js"] }),
      "_deep.js": chunk("deep"),
      "_shared.js": chunk("shared"),
      "_app.js": chunk("app", { imports: ["_shared.js"] }),
    };
    expect(skippedChunks(manifest)).toEqual([
      "_app/immutable/chunks/viewer.js",
      "_app/immutable/chunks/three.js",
      "_app/immutable/chunks/deep.js",
    ]);
  });

  it("gives a chunk back to the app when something outside the group loads it on demand, however far down", () => {
    const manifest: ClientManifest = {
      "src/lib/garage/viewer/index.ts": chunk("viewer", {
        src: "src/lib/garage/viewer/index.ts",
        isDynamicEntry: true,
        imports: ["_a.js"],
      }),
      "_a.js": chunk("a", { imports: ["_b.js"] }),
      "_b.js": chunk("b"),
      "src/routes/page.svelte": chunk("page", {
        src: "src/routes/page.svelte",
        isDynamicEntry: true,
        dynamicImports: ["_b.js"],
      }),
    };
    expect(skippedChunks(manifest)).toEqual([
      "_app/immutable/chunks/viewer.js",
      "_app/immutable/chunks/a.js",
    ]);
  });

  it("looks for the sources of the viewer", () => {
    expect(VIEWER_SOURCE).toBe("src/lib/garage/viewer/");
  });
});
