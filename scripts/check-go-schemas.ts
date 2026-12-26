// Compares the Go validation of every request with Zod's, on generated input: valid values and values with one or
// several mistakes. `bun scripts/check-go-schemas.ts [rounds] [seed]`; exits 1 with the first differences.
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { endpointList } from "../src/lib/api/registry.ts";

/* eslint-disable @typescript-eslint/no-explicit-any -- walks Zod's internals */

const rounds = Number(process.argv[2] ?? 60);
let state = Number(process.argv[3] ?? 1);
const random = () => {
  state = (state * 1103515245 + 12345) % 2147483648;
  return state / 2147483648;
};
const int = (n: number) => Math.floor(random() * n);
const pick = <T>(list: readonly T[]): T => list[int(list.length)]!;

const UUID = "0190a5b0-1c2d-7e3f-8a4b-5c6d7e8f9a0b";
const STRINGS = [
  "",
  " ",
  "a",
  "abc",
  "Küche",
  "  padded  ",
  "x".repeat(40),
  "x".repeat(300),
  "😀",
  "line\nbreak",
  "ABC",
  "abc-def",
  "a_b.c",
  UUID,
  UUID.toUpperCase(),
  "0190A5B0-1c2d-7e3f-8a4b-5c6d7e8f9a0c",
  "2026-02-28",
  "2026-02-30",
  "2024-02-29",
  "1899-12-31",
  "2201-01-01",
  "0000-01-01",
  "2026-1-1",
  "2026-03",
  "2026-13",
  "2026",
  "08:30",
  "24:00",
  "8:30",
  "2026-01-31T09:15:00Z",
  "2026-01-31T09:15:00.123Z",
  "2026-01-31T09:15:00+02:00",
  "2026-01-31T09:15:00.123456789Z",
  "2026-01-31T25:15:00Z",
  "1800-01-31T09:15:00Z",
  "2026-02-10T09:15:00Z",
  "2026-01-31T09:15",
  "CHF",
  "chf",
  "EUR",
  "ZZ",
  "0",
  "1",
  "-1",
  "1.5",
  "1e3",
  "0x10",
  " 12 ",
  "12",
  "50",
  "100000",
  "NaN",
  "Infinity",
  "true",
  "false",
  "https://example.org/a?b=c",
  "http://user:pw@example.org",
  "example.org",
  "example.org:8080",
  "https://",
  "ftp://example.org",
  "[::1]:80",
  "127.1",
  "a:99999",
  "192.168.1.1/24",
  "http://exa mple.org",
  "javascript:alert(1)",
  "me@example.org",
  "me@example",
  "0.95",
  "1234567.1",
  "0123",
  "3-8",
  "3-80",
  "8-3",
  "sensor.water_softener",
  "#aabbcc",
  "de",
  "en",
  "Europe/Zurich",
  "4025",
  '{"a":1}',
  "[]",
  "{",
  "application/pdf",
  "tasks:read",
  "hw_abc",
  "new",
  "a/b",
  "a\u0000b",
  "\u00a0nbsp\u00a0",
  "1234",
  "123456",
  "abcdefghijkl",
];
const NUMBERS = [
  0, 1, -1, 2, 3, 5, 7, 12, 15, 28, 31, 32, 50, 100, 1000, 12345, 1.5, 0.5,
  -0.5, 1e9, 2e9, 9007199254740991, 9007199254740992, 1e21, 1e-7,
];
const ODD = [
  null,
  true,
  false,
  0,
  1,
  -3,
  1.5,
  "",
  "abc",
  [],
  {},
  [1],
  ["a", "a"],
  { a: 1 },
  ...STRINGS.slice(13, 24),
];

const valid = new Map<any, unknown[]>();
function candidates(s: any, pool: readonly unknown[]) {
  let known = valid.get(s);
  if (!known)
    valid.set(s, (known = pool.filter((v) => s.safeParse(v).success)));
  return known;
}

function sample(s: any, depth = 0): unknown {
  const d = s._zod.def;
  switch (d.type) {
    case "string": {
      const good = candidates(s, STRINGS);
      return good.length && random() < 0.93 ? pick(good) : pick(STRINGS);
    }
    case "number": {
      const good = candidates(s, [...NUMBERS, ...(d.coerce ? STRINGS : [])]);
      return good.length && random() < 0.93 ? pick(good) : pick(NUMBERS);
    }
    case "boolean":
      return random() < 0.5;
    case "null":
      return null;
    case "unknown":
    case "any":
      return pick(ODD);
    case "enum":
      return pick(Object.values(d.entries));
    case "literal":
      return pick(d.values);
    case "file":
      return { $file: "a.txt" };
    case "array":
      return Array.from({ length: pick([0, 1, 1, 2, 3]) }, () =>
        sample(d.element, depth + 1),
      );
    case "record":
      return Object.fromEntries(
        Array.from({ length: int(3) }, () => [
          sample(d.keyType, depth + 1),
          sample(d.valueType, depth + 1),
        ]),
      );
    case "optional":
    case "default":
      return random() < 0.4 ? undefined : sample(d.innerType, depth);
    case "nullable":
      return random() < 0.25 ? null : sample(d.innerType, depth);
    case "readonly":
      return sample(d.innerType, depth);
    case "pipe":
      return sample(d.in._zod.def.type === "transform" ? d.out : d.in, depth);
    case "union":
      return sample(pick(d.options), depth);
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(d.shape)) {
        const v = sample(value, depth + 1);
        if (v !== undefined) out[key] = v;
      }
      return out;
    }
    case "transform":
      return pick(STRINGS);
  }
  throw new Error(d.type);
}

function mutate(value: any): any {
  if (
    random() < 0.3 ||
    value === null ||
    typeof value !== "object" ||
    "$file" in value
  )
    return pick(ODD);
  const copy = Array.isArray(value) ? [...value] : { ...value };
  const keys = Object.keys(copy);
  if (keys.length === 0 || random() < 0.15) {
    if (Array.isArray(copy)) copy.push(pick(ODD));
    else copy[pick(["zz", "extra"])] = pick(ODD);
    return copy;
  }
  const key = pick(keys) as any;
  if (!Array.isArray(copy) && random() < 0.2) delete copy[key];
  else copy[key] = mutate(copy[key]);
  return copy;
}

const revive = (v: any): any =>
  Array.isArray(v)
    ? v.map(revive)
    : v && typeof v === "object"
      ? "$file" in v
        ? new File([v.$file], v.$file, { type: "text/plain" })
        : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)]))
      : v;
const plain = (v: any): any =>
  JSON.parse(
    JSON.stringify(v, (_k, x) => (x instanceof File ? { $file: x.name } : x)) ??
      "null",
  );

const cases: { id: string; part: string; value: unknown; expected: unknown }[] =
  [];
let passes = 0;
for (const e of endpointList) {
  for (const part of ["params", "query", "body"] as const) {
    const s = e[part] as any;
    if (!s) continue;
    for (let i = 0; i < rounds; i++) {
      let value = sample(s);
      for (let n = int(4); n > 1; n--) value = mutate(value);
      value = plain(value);
      const result = s.safeParse(revive(value));
      if (result.success) {
        passes += 1;
        cases.push({
          id: e.id,
          part,
          value,
          expected: { data: plain(result.data) },
        });
      } else {
        const { formErrors, fieldErrors } = z.flattenError(result.error);
        const unknownKeys = result.error.issues.flatMap((issue: any) =>
          issue.code === "unrecognized_keys" && issue.path.length === 0
            ? issue.keys
            : [],
        );
        cases.push({
          id: e.id,
          part,
          value,
          expected: {
            issues: {
              formErrors,
              fieldErrors,
              ...(unknownKeys.length ? { unknownKeys } : {}),
            },
          },
        });
      }
    }
  }
}

const go = spawnSync("go", ["run", "./internal/contract/zodcheck"], {
  input: cases
    .map(({ id, part, value }) => JSON.stringify({ id, part, value }))
    .join("\n"),
  encoding: "utf8",
  maxBuffer: 1 << 30,
});
if (go.status !== 0) {
  console.error(go.stderr);
  process.exit(1);
}
const answers = go.stdout.trimEnd().split("\n");
/** Go holds an instant in milliseconds, so the typed value is compared with every instant written that way. */
const instants = (v: unknown) =>
  JSON.parse(JSON.stringify(v), (_k, x) =>
    typeof x === "string" &&
    /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(x) &&
    !Number.isNaN(Date.parse(x))
      ? new Date(x).toISOString()
      : x,
  );
/** Date.parse reads "1" as a year, so Zod's checks after a failed format can see a date where Go sees none. */
const laxDate = (v: unknown) =>
  JSON.stringify(v).includes("Invalid ISO datetime");
let wrong = 0;
const reported = new Set<string>();
cases.forEach((c, i) => {
  const actual = JSON.parse(answers[i]!);
  const { typed, ...value } = actual;
  const expected = JSON.parse(JSON.stringify(c.expected));
  if (
    isDeepStrictEqual(value, expected) &&
    ("issues" in value ||
      isDeepStrictEqual(instants(typed), instants(expected.data)))
  )
    return;
  if (laxDate(value) && laxDate(expected)) return;
  wrong += 1;
  if (reported.has(c.id + c.part) || reported.size > 15) return;
  reported.add(c.id + c.part);
  console.error(
    `${c.id} ${c.part} ${JSON.stringify(c.value)}\n  zod ${JSON.stringify(c.expected)}\n  go  ${JSON.stringify(actual)}`,
  );
});
console.log(`${cases.length} requests (${passes} valid), ${wrong} differ`);
process.exit(wrong > 0 ? 1 : 0);
