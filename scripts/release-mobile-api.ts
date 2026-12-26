import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  incompatibilities,
  releasedApiOf,
  serializeReleasedApi,
  type ReleasedApi,
} from "../mobile/api-generator/compat.ts";
import type { OpenApiDoc } from "../mobile/api-generator/generate.ts";
import { MOBILE_TOKEN_SCOPES } from "../src/lib/api/scopes.ts";

/**
 * Keeps the API a release of the mobile apps is built with, so that every later change is checked against it
 * (`.claude/rules/api-versions.md`). `--check` only says whether that was done; the release workflow runs it first.
 */
const root = join(import.meta.dir, "..");
const read = <T>(path: string) =>
  JSON.parse(readFileSync(join(root, path), "utf8")) as T;

const args = process.argv.slice(2);
const check = args.includes("--check");
const version =
  args.find((a) => !a.startsWith("--")) ??
  read<{ version: string }>("package.json").version;
if (!/^\d+(\.\d+){1,2}$/.test(version)) {
  console.error(`Not a version: ${version}`);
  process.exit(1);
}

const file = `mobile/released-apis/${version}.json`;
const doc = read<OpenApiDoc>("docs/openapi.json");
const text = serializeReleasedApi(releasedApiOf(doc, MOBILE_TOKEN_SCOPES));
const stored = existsSync(join(root, file))
  ? readFileSync(join(root, file), "utf8")
  : undefined;

if (stored === text) {
  console.log(`${file} is up to date`);
} else if (check) {
  console.error(
    `${file} is ${stored === undefined ? "missing" : "not the API of this commit"}. Run \`bun run mobile:release-api ${version}\`, commit the file and start the release again.`,
  );
  process.exit(1);
} else {
  const accepted = read<Record<string, string>>(
    "mobile/released-apis/accepted.json",
  );
  const problems = stored
    ? incompatibilities(JSON.parse(stored) as ReleasedApi, doc).filter(
        (p) => !(p in accepted),
      )
    : [];
  if (problems.length > 0) {
    console.error(
      `An earlier build of ${version} would no longer work, so ${file} stays as it is:\n${problems.join("\n")}`,
    );
    process.exit(1);
  }
  writeFileSync(join(root, file), text);
  console.log(`wrote ${file}`);
}
