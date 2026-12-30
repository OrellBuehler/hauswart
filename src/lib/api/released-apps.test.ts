import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  incompatibilities,
  type ReleasedApi,
} from "../../../mobile/api-generator/compat.ts";
import type { OpenApiDoc } from "../../../mobile/api-generator/generate.ts";
import { LATEST_APPS } from "./app-releases";
import { buildOpenApiDocument } from "./openapi";

const dir = join(process.cwd(), "mobile/released-apis");
const read = <T>(name: string) =>
  JSON.parse(readFileSync(join(dir, name), "utf8")) as T;

const accepted = read<Record<string, string>>("accepted.json");
const releases = readdirSync(dir).filter((name) => name !== "accepted.json");
const now = JSON.parse(JSON.stringify(buildOpenApiDocument())) as OpenApiDoc;

describe("released apps keep working (.claude/rules/api-versions.md)", () => {
  const met = new Set<string>();

  it.each(releases)(
    "%s: v1 stays as this app knows it, a change that breaks it is a new version of the endpoint",
    (name) => {
      const found = incompatibilities(read<ReleasedApi>(name), now);
      found.forEach((problem) => met.add(problem));
      expect(found.filter((problem) => !(problem in accepted))).toEqual([]);
    },
  );

  afterAll(() => {
    expect(
      Object.keys(accepted).filter((problem) => !met.has(problem)),
      "accepted.json lists what no released app meets any more",
    ).toEqual([]);
  });
});

describe("LATEST_APPS", () => {
  const versions = [
    ...new Set(
      releases.map((name) => name.replace(/(-build-\d+)?\.json$/, "")),
    ),
  ].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

  it("names released versions, and the newest one for at least one app", () => {
    const latest: string[] = Object.values(LATEST_APPS);
    expect(latest.filter((version) => !versions.includes(version))).toEqual([]);
    expect(
      latest,
      "A new version of an app was kept in mobile/released-apis: set it in src/lib/api/app-releases.ts for the platforms it is released on",
    ).toContain(versions.at(-1));
  });
});
