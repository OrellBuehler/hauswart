/**
 * Compares the API a released app was built with (`mobile/released-apis/<version>.json`) with the API of today and lists
 * what would break that app. Rules and what to do about a finding: `.claude/rules/api-versions.md`.
 *
 * The app reads answers with the generated Kotlin client (unknown fields are ignored; a missing field, a null or another
 * type where it does not expect one fails the whole answer) and sends what its own version of the schemas allows.
 */

import {
  discriminatorOf,
  refName,
  unwrapNull,
  type OpenApiDoc,
  type Operation,
  type Schema,
} from "./generate.ts";

/** The part of the OpenAPI document an app can use, and the scopes its device token holds. */
export interface ReleasedApi {
  tokenScopes: string[];
  paths: OpenApiDoc["paths"];
  components: OpenApiDoc["components"];
}

const DOC_KEYS = ["description", "summary", "tags"];
const ERROR_SCHEMA = "ErrorEnvelope";

/** Leaves out texts, but not a property that happens to be called `description`. */
function withoutTexts(value: unknown, isPropertyMap = false): unknown {
  if (Array.isArray(value)) return value.map((v) => withoutTexts(v));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => isPropertyMap || !DOC_KEYS.includes(k))
      .map(([k, v]) => [
        k,
        withoutTexts(v, !isPropertyMap && k === "properties"),
      ]),
  );
}

function bearerScopes(op: Operation): string[] | undefined {
  const security = op.security ?? [];
  if (security.length === 0) return [];
  return security.find((s) => "bearerAuth" in s)?.bearerAuth;
}

function refsIn(value: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => refsIn(v, into));
  else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k === "$ref" && typeof v === "string")
        into.add(v.replace("#/components/schemas/", ""));
      else refsIn(v, into);
    }
  }
  return into;
}

/** What an app with these token scopes can call, without texts and error answers. */
export function releasedApiOf(
  doc: OpenApiDoc,
  tokenScopes: readonly string[],
): ReleasedApi {
  const paths: OpenApiDoc["paths"] = {};
  for (const [path, operations] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(operations)) {
      const scopes = bearerScopes(op);
      if (!scopes?.every((s) => tokenScopes.includes(s))) continue;
      const success = Object.entries(op.responses).filter(([code]) =>
        code.startsWith("2"),
      );
      (paths[path] ??= {})[method] = withoutTexts({
        ...op,
        responses: Object.fromEntries(success),
      }) as Operation;
    }
  }
  const all = doc.components.schemas;
  const used = refsIn(paths, new Set([ERROR_SCHEMA]));
  for (const name of used) refsIn(all[name], used);
  return {
    tokenScopes: [...tokenScopes],
    paths,
    components: {
      schemas: Object.fromEntries(
        Object.keys(all)
          .filter((name) => used.has(name))
          .map((name) => [name, withoutTexts(all[name]) as Schema]),
      ),
    },
  };
}

/** One line per operation and schema, so a change shows as one line in a diff. */
export function serializeReleasedApi(api: ReleasedApi): string {
  const lines = (o: object, indent: string) =>
    Object.entries(o)
      .map(([k, v]) => `${indent}${JSON.stringify(k)}: ${JSON.stringify(v)}`)
      .join(",\n");
  return [
    "{",
    `  "tokenScopes": ${JSON.stringify(api.tokenScopes)},`,
    '  "paths": {',
    lines(api.paths, "    "),
    "  },",
    '  "components": {',
    '    "schemas": {',
    lines(api.components.schemas, "      "),
    "    }",
    "  }",
    "}",
    "",
  ].join("\n");
}

type Report = (where: string, problem: string) => void;

const LOWER_LIMITS = [
  "minimum",
  "exclusiveMinimum",
  "minLength",
  "minItems",
] as const;
const UPPER_LIMITS = [
  "maximum",
  "exclusiveMaximum",
  "maxLength",
  "maxItems",
] as const;

function allowedValues(s: Schema): unknown[] | undefined {
  return s.const !== undefined ? [s.const] : s.enum;
}

function kindOf(s: Schema): string {
  if (s.oneOf ?? s.anyOf) return "union";
  if (typeof s.type === "string") return s.type;
  const values = allowedValues(s);
  return values ? typeof values[0] : "any";
}

type Finding = [where: string, problem: string];

class Comparison {
  /**
   * What was found for a pair of named schemas, which is compared once: the finding then starts with the schema's name.
   * The empty list that stands there meanwhile ends the comparison of a schema that contains itself.
   */
  private readonly named = new Map<string, Finding[]>();

  constructor(
    private readonly before: ReleasedApi,
    private readonly now: OpenApiDoc,
  ) {}

  private open(
    s: Schema,
    api: { components: OpenApiDoc["components"] },
  ): { schema: Schema; nullable: boolean; name?: string } {
    const { schema, nullable } = unwrapNull(s);
    const name = refName(schema);
    if (!name) return { schema, nullable };
    const target = this.open(api.components.schemas[name], api);
    return { ...target, nullable: nullable || target.nullable, name };
  }

  private compare(
    direction: "answer" | "request",
    old: Schema,
    now: Schema,
    where: string,
    report: Report,
  ): void {
    const a = this.open(old, this.before);
    const b = this.open(now, this.now);
    if (direction === "answer" && b.nullable && !a.nullable)
      report(where, "can be null now");
    if (direction === "request" && a.nullable && !b.nullable)
      if (kindOf(b.schema) !== "any") report(where, "can no longer be null");
    const run = (at: string, to: Report) =>
      direction === "answer"
        ? this.answerValue(a.schema, b.schema, at, to)
        : this.requestValue(a.schema, b.schema, at, to);
    if (!a.name || !b.name) return run(where, report);
    const key = `${direction} ${a.name} ${b.name}`;
    let found = this.named.get(key);
    if (!found) {
      found = [];
      this.named.set(key, found);
      const list = found;
      run(a.name, (...finding) => list.push(finding));
    }
    for (const finding of found) report(...finding);
  }

  /** Can the app read every value the server may send now? */
  answer(old: Schema, now: Schema, where: string, report: Report): void {
    this.compare("answer", old, now, where, report);
  }

  /** Does the server take every value the app may send? */
  request(old: Schema, now: Schema, where: string, report: Report): void {
    this.compare("request", old, now, where, report);
  }

  private answerValue(a: Schema, b: Schema, where: string, report: Report) {
    const alternatives = a.oneOf ?? a.anyOf;
    if (alternatives) {
      const now = b.oneOf ?? b.anyOf ?? [b];
      const key = discriminatorOf(alternatives);
      for (const alt of now) {
        if (key) {
          const value = this.open(alt, this.now).schema.properties?.[key]
            ?.const;
          if (value === undefined) {
            report(where, `has a variant without the constant "${key}"`);
            continue;
          }
          const match = alternatives.find(
            (x) => x.properties?.[key].const === value,
          );
          if (match) this.answer(match, alt, `${where}<${value}>`, report);
          else report(where, `has the new variant "${String(value)}"`);
        } else if (
          !alternatives.some((x) =>
            this.fits((r) => this.answer(x, alt, where, r)),
          )
        ) {
          report(where, "has a variant the app does not know");
        }
      }
      return;
    }
    const kind = kindOf(a);
    if (kind === "any") return;
    const nowKind = kindOf(b);
    if (nowKind !== kind && !(kind === "number" && nowKind === "integer")) {
      report(where, `was ${kind} and is ${nowKind}`);
      return;
    }
    if ((a.format ?? "") !== (b.format ?? ""))
      report(where, `was ${a.format ?? "plain"} and is ${b.format ?? "plain"}`);
    const known = allowedValues(a);
    if (known) {
      const values = allowedValues(b);
      if (!values) report(where, "can have any value now");
      for (const v of values ?? [])
        if (!known.includes(v))
          report(where, `has the new value "${String(v)}"`);
    }
    if (kind === "array" && a.items)
      this.answer(a.items, b.items ?? {}, `${where}[]`, report);
    if (kind !== "object") return;
    const required = new Set(a.required ?? []);
    const nowRequired = new Set(b.required ?? []);
    for (const [name, prop] of Object.entries(a.properties ?? {})) {
      const at = `${where}.${name}`;
      const nowProp = b.properties?.[name];
      if (!nowProp) {
        report(at, "is gone");
        continue;
      }
      if (required.has(name) && !nowRequired.has(name))
        report(at, "can be missing now");
      this.answer(
        required.has(name) ? prop : { anyOf: [prop, { type: "null" }] },
        nowProp,
        at,
        report,
      );
    }
    if (typeof a.additionalProperties === "object")
      this.answer(
        a.additionalProperties,
        typeof b.additionalProperties === "object"
          ? b.additionalProperties
          : {},
        `${where}{}`,
        report,
      );
  }

  private requestValue(a: Schema, b: Schema, where: string, report: Report) {
    const alternatives = a.oneOf ?? a.anyOf;
    const nowAlternatives = b.oneOf ?? b.anyOf;
    if (alternatives ?? nowAlternatives) {
      const now = nowAlternatives ?? [b];
      const key = discriminatorOf(now);
      for (const alt of alternatives ?? [a]) {
        const value = key
          ? this.open(alt, this.before).schema.properties?.[key]?.const
          : undefined;
        const match =
          value === undefined
            ? undefined
            : now.find((x) => x.properties?.[key!].const === value);
        if (match) this.request(alt, match, `${where}<${value}>`, report);
        else if (
          !now.some((x) => this.fits((r) => this.request(alt, x, where, r)))
        )
          report(
            where,
            `no longer takes ${value === undefined ? "one of its variants" : `"${String(value)}"`}`,
          );
      }
      return;
    }
    const nowKind = kindOf(b);
    if (nowKind === "any") return;
    const kind = kindOf(a);
    if (kind !== nowKind && !(kind === "integer" && nowKind === "number")) {
      report(where, `was ${kind} and is ${nowKind}`);
      return;
    }
    if (b.format && a.format !== b.format)
      report(where, `was ${a.format ?? "plain"} and is ${b.format}`);
    if (b.pattern && a.pattern !== b.pattern)
      report(where, `has another pattern (${b.pattern})`);
    const accepted = allowedValues(b);
    if (accepted) {
      const values = allowedValues(a);
      if (!values) report(where, "no longer takes any value");
      for (const v of values ?? [])
        if (!accepted.includes(v))
          report(where, `no longer takes the value "${String(v)}"`);
    }
    for (const limit of LOWER_LIMITS)
      if ((b[limit] ?? -Infinity) > (a[limit] ?? -Infinity))
        report(where, `${limit} is ${b[limit]} and was ${a[limit] ?? "open"}`);
    for (const limit of UPPER_LIMITS)
      if ((b[limit] ?? Infinity) < (a[limit] ?? Infinity))
        report(where, `${limit} is ${b[limit]} and was ${a[limit] ?? "open"}`);
    if (kind === "array")
      this.request(a.items ?? {}, b.items ?? {}, `${where}[]`, report);
    if (kind !== "object") return;
    const required = new Set(a.required ?? []);
    for (const [name, prop] of Object.entries(a.properties ?? {})) {
      const nowProp = b.properties?.[name];
      if (nowProp) this.request(prop, nowProp, `${where}.${name}`, report);
      else report(`${where}.${name}`, "is no longer taken");
    }
    for (const name of b.required ?? [])
      if (!required.has(name)) report(`${where}.${name}`, "is required now");
    if (typeof b.additionalProperties === "object")
      this.request(
        typeof a.additionalProperties === "object"
          ? a.additionalProperties
          : {},
        b.additionalProperties,
        `${where}{}`,
        report,
      );
  }

  private fits(run: (report: Report) => void): boolean {
    let ok = true;
    run(() => (ok = false));
    return ok;
  }

  operation(path: string, method: string, old: Operation, report: Report) {
    const name = `${method.toUpperCase()} ${path}`;
    const shape = (p: string) => p.replace(/\{[^}]+\}/g, "{}");
    const nowPath = Object.keys(this.now.paths).find(
      (p) => shape(p) === shape(path) && method in this.now.paths[p],
    );
    if (nowPath === undefined) {
      report(name, "is gone");
      return;
    }
    const now = this.now.paths[nowPath][method];
    const scopes = bearerScopes(now);
    if (!scopes) report(name, "no longer takes a device token");
    if ((old.security ?? []).length === 0 && (now.security ?? []).length > 0)
      report(name, "needs a sign-in now");
    for (const s of scopes ?? [])
      if (!this.before.tokenScopes.includes(s))
        report(
          name,
          `needs the scope "${s}", which the app's token does not have`,
        );

    const parameters = (op: Operation) =>
      (op.parameters ?? []).filter((p) => p.in !== "path");
    for (const p of parameters(old)) {
      const nowP = parameters(now).find((x) => x.name === p.name);
      if (!nowP) report(`${name} ?${p.name}`, "is no longer taken");
      else {
        if (nowP.required && !p.required)
          report(`${name} ?${p.name}`, "is required now");
        this.request(p.schema, nowP.schema, `${name} ?${p.name}`, report);
      }
    }
    for (const p of parameters(now))
      if (p.required && !parameters(old).some((x) => x.name === p.name))
        report(`${name} ?${p.name}`, "is required now");

    const body = Object.entries(old.requestBody?.content ?? {})[0];
    const nowBody = now.requestBody?.content;
    if (!body && nowBody) report(`${name} request`, "needs a body now");
    if (body && !nowBody?.[body[0]])
      report(`${name} request`, `no longer takes ${body[0]}`);
    if (body && nowBody?.[body[0]])
      this.request(
        body[1].schema,
        nowBody[body[0]].schema,
        `${name} request`,
        report,
      );

    for (const [status, answer] of Object.entries(old.responses)) {
      const nowAnswer = now.responses[status];
      if (!nowAnswer) {
        report(`${name} answer`, `no longer has the status ${status}`);
        continue;
      }
      const known = Object.keys(answer.content ?? {});
      if (known.length > 0 && !nowAnswer.content)
        report(`${name} answer`, "has no body any more");
      for (const type of known.length > 0
        ? Object.keys(nowAnswer.content ?? {})
        : []) {
        if (!known.includes(type))
          report(`${name} answer`, `can be ${type} now`);
        else if (type === "application/json")
          this.answer(
            answer.content![type].schema,
            nowAnswer.content![type].schema,
            `${name} answer`,
            report,
          );
      }
    }
  }

  errors(report: Report) {
    const error = { $ref: `#/components/schemas/${ERROR_SCHEMA}` };
    this.answer(error, error, ERROR_SCHEMA, report);
  }
}

/**
 * Every difference that can break the app: `GET /api/v1/dashboard answer.today: is gone`, or by the name of the schema when
 * it has one (`Task.title: is gone`), whichever operations use it.
 */
export function incompatibilities(
  before: ReleasedApi,
  now: OpenApiDoc,
): string[] {
  const found = new Set<string>();
  const comparison = new Comparison(before, now);
  for (const [path, operations] of Object.entries(before.paths))
    for (const [method, op] of Object.entries(operations))
      comparison.operation(path, method, op, (where, problem) =>
        found.add(`${where}: ${problem}`),
      );
  comparison.errors((where, problem) => found.add(`${where}: ${problem}`));
  return [...found];
}
