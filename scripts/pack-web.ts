import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

/**
 * Puts the built web app where the Go server embeds it (internal/web/dist): text files gzipped, because that is how they
 * are sent, everything else as it is.
 */
const FROM = "build";
const TO = "internal/web/dist";
const TEXT = /\.(?:css|html|js|json|svg)$/;

// The browser fetches one file for the worker: nothing it imports would be revalidated.
if (
  /^\s*import\b|\bimport\s*\(/m.test(
    readFileSync(join(FROM, "service-worker.js"), "utf8"),
  )
)
  throw new Error("The service worker imports other files.");

for (const name of readdirSync(TO))
  if (name !== ".gitkeep") rmSync(join(TO, name), { recursive: true });

let size = 0;
for (const name of readdirSync(FROM, { recursive: true }) as string[]) {
  const source = join(FROM, name);
  if (statSync(source).isDirectory()) continue;
  const text = TEXT.test(name);
  const bytes = readFileSync(source);
  const body = text ? gzipSync(bytes, { level: 9 }) : bytes;
  const target = join(TO, text ? `${name}.gz` : name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, body);
  size += body.length;
}
console.log(`${TO}: ${(size / 1024 / 1024).toFixed(1)} MB`);
