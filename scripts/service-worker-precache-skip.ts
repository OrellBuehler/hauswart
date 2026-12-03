// A Vite plugin for the build of the service worker: the module `virtual:precache-skip` lists the built files the
// worker leaves out of its precache (the chunk of the 3D viewer, see src/lib/pwa/skip.ts). The client build has
// finished by the time SvelteKit builds the worker, so its manifest is there to read. A production build without
// the viewer's chunk in it fails instead of quietly precaching three.js again after a rename.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";
import {
  skippedChunks,
  VIEWER_SOURCE,
  type ClientManifest,
} from "../src/lib/pwa/skip.ts";

const ID = "virtual:precache-skip";
const RESOLVED = `\0${ID}`;
const MANIFEST = ".svelte-kit/output/client/.vite/manifest.json";

export function precacheSkip(): Plugin {
  let root = process.cwd();
  let building = false;
  return {
    name: "hauswart:precache-skip",
    configResolved(config) {
      root = config.root;
      building = config.command === "build";
    },
    resolveId(id) {
      return id === ID ? RESOLVED : undefined;
    },
    load(id) {
      if (id !== RESOLVED) return undefined;
      const file = join(root, MANIFEST);
      if (!existsSync(file)) {
        if (building) {
          this.error(
            `${MANIFEST} is missing: the client build must come first.`,
          );
        }
        // `bun dev` has no build files at all
        return "export default [];";
      }
      const manifest = JSON.parse(readFileSync(file, "utf8")) as ClientManifest;
      const skipped = skippedChunks(manifest);
      if (building && skipped.length === 0) {
        this.error(
          `No chunk of ${VIEWER_SOURCE} in the client manifest: the 3D viewer must be imported dynamically, ` +
            "and src/lib/pwa/skip.ts must name where it lives, or the service worker would precache three.js.",
        );
      }
      return `export default ${JSON.stringify(skipped)};`;
    },
  };
}
