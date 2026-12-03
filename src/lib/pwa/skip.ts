/**
 * Which built files the service worker leaves out of its precache, worked out from the client build's manifest
 * (`.svelte-kit/output/client/.vite/manifest.json`): the chunk of the 3D viewer, which is three.js and several
 * hundred kilobytes that a person who never opens a model of a car must not download on install. SvelteKit names
 * every chunk by its hash (`chunks/<hash>.js`), so the path says nothing about what a chunk holds; the manifest names
 * the source of a chunk that is the target of a dynamic `import()`, and the viewer is imported that way
 * (`components/garage/car-viewer.svelte`). Pure, so the rule is tested without a build; `scripts/service-worker-
 * precache-skip.ts` feeds it the manifest and hands the result to the worker as `virtual:precache-skip`.
 */

export interface ClientManifestEntry {
  /** The file of the chunk, relative to the client output (`_app/immutable/chunks/<hash>.js`). */
  file: string;
  /** The source module a chunk is the entry of. */
  src?: string;
  isDynamicEntry?: boolean;
  /** Keys of the manifest this chunk loads along with it. */
  imports?: string[];
  /** Keys of the manifest this chunk loads on demand. */
  dynamicImports?: string[];
}

export type ClientManifest = Record<string, ClientManifestEntry>;

/** The sources of the viewer (`lib/garage/viewer/`), the only code that imports three.js. */
export const VIEWER_SOURCE = "src/lib/garage/viewer/";

/**
 * The files of the chunks that load only for the code under `prefix` and are fetched on demand: the dynamic entries
 * from there, and the chunks they import that no other chunk needs (a chunk the rest of the app shares is precached
 * like any other). Paths as in `$app/manifest`: relative, without a leading slash.
 */
export function skippedChunks(
  manifest: ClientManifest,
  prefix: string = VIEWER_SOURCE,
): string[] {
  const skipped = new Set<string>();
  for (const [key, entry] of Object.entries(manifest)) {
    if (entry.isDynamicEntry && entry.src?.startsWith(prefix)) {
      skipped.add(key);
    }
  }
  if (skipped.size === 0) return [];

  const candidates = new Set<string>();
  const queue = [...skipped];
  for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
    for (const next of manifest[key]?.imports ?? []) {
      if (!skipped.has(next) && !candidates.has(next) && manifest[next]) {
        candidates.add(next);
        queue.push(next);
      }
    }
  }

  // a candidate that something outside the group loads belongs to the app
  for (let changed = true; changed;) {
    changed = false;
    for (const [key, entry] of Object.entries(manifest)) {
      if (skipped.has(key) || candidates.has(key)) continue;
      for (const used of [
        ...(entry.imports ?? []),
        ...(entry.dynamicImports ?? []),
      ]) {
        if (candidates.delete(used)) changed = true;
      }
    }
  }

  return [...skipped, ...candidates].map((key) => manifest[key]!.file);
}
