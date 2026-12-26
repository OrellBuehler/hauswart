import { describe, expect, it } from "vitest";
import {
  incompatibilities,
  releasedApiOf,
  serializeReleasedApi,
  type ReleasedApi,
} from "./compat.ts";
import type { OpenApiDoc, Operation, Schema } from "./generate.ts";

const text: Schema = { type: "string" };
const count: Schema = { type: "integer" };
const nothing: Schema = { type: "null" };
const object = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

function docOf(
  op: Partial<Operation> = {},
  schemas: Record<string, Schema> = {},
  path = "/api/v1/things/{id}",
): OpenApiDoc {
  return {
    paths: {
      [path]: {
        post: {
          operationId: "things",
          security: [{ cookieAuth: [] }, { bearerAuth: ["write"] }],
          responses: { "200": {} },
          ...op,
        },
      },
    },
    components: {
      schemas: {
        ErrorEnvelope: object({ error: object({ code: text }) }),
        ...schemas,
      },
    },
  };
}

const answering = (schema: Schema, schemas?: Record<string, Schema>) =>
  docOf(
    { responses: { "200": { content: { "application/json": { schema } } } } },
    schemas,
  );
const taking = (schema: Schema) =>
  docOf({ requestBody: { content: { "application/json": { schema } } } });
const asking = (...parameters: NonNullable<Operation["parameters"]>) =>
  docOf({ parameters });

const between = (before: OpenApiDoc, now: OpenApiDoc) =>
  incompatibilities(releasedApiOf(before, ["read", "write"]), now).map((p) =>
    p.replace("POST /api/v1/things/{id} ", ""),
  );

const interval = object({
  type: { type: "string", const: "interval" },
  days: count,
});
const manual = object({ type: { type: "string", const: "manual" } });

describe("what an app reads", () => {
  it.each<[string, Schema, Schema, string[]]>([
    ["the same", object({ a: text }), object({ a: text }), []],
    ["a new field", object({ a: text }), object({ a: text, b: text }), []],
    [
      "a field that is gone",
      object({ a: text, b: text }),
      object({ a: text }),
      ["answer.b: is gone"],
    ],
    [
      "an optional field that is gone",
      object({ a: text }, []),
      object({}),
      ["answer.a: is gone"],
    ],
    [
      "a field that can be missing now",
      object({ a: text }),
      object({ a: text }, []),
      ["answer.a: can be missing now"],
    ],
    [
      "a field that can be null now",
      object({ a: text }),
      object({ a: { anyOf: [text, nothing] } }),
      ["answer.a: can be null now"],
    ],
    [
      "null where the field could be missing before",
      object({ a: text }, []),
      object({ a: { type: ["string", "null"] } }),
      [],
    ],
    [
      "a field that is never null any more",
      object({ a: { anyOf: [text, nothing] } }),
      object({ a: text }),
      [],
    ],
    [
      "another type",
      object({ a: count }),
      object({ a: { type: "number" } }),
      ["answer.a: was integer and is number"],
    ],
    [
      "a whole number where fractions were possible",
      object({ a: { type: "number" } }),
      object({ a: count }),
      [],
    ],
    [
      "another format",
      object({ a: { type: "string", format: "date" } }),
      object({ a: { type: "string", format: "date-time" } }),
      ["answer.a: was date and is date-time"],
    ],
    [
      "a new and a removed value",
      { type: "string", enum: ["a", "b"] },
      { type: "string", enum: ["b", "c"] },
      ['answer: has the new value "c"'],
    ],
    [
      "lists and maps",
      object({
        list: { type: "array", items: object({ a: text }) },
        map: { type: "object", additionalProperties: text },
      }),
      object({
        list: { type: "array", items: object({}) },
        map: { type: "object", additionalProperties: count },
      }),
      ["answer.list[].a: is gone", "answer.map{}: was string and is integer"],
    ],
    [
      "a new variant and a changed one",
      { oneOf: [interval, manual] },
      {
        oneOf: [
          object({ type: { type: "string", const: "interval" } }),
          manual,
          object({ type: { type: "string", const: "season" } }),
        ],
      },
      [
        "answer<interval>.days: is gone",
        'answer: has the new variant "season"',
      ],
    ],
    [
      "variants without a common constant",
      { anyOf: [text, count] },
      { anyOf: [text, { type: "boolean" }] },
      ["answer: has a variant the app does not know"],
    ],
  ])("%s", (_name, before, now, expected) => {
    expect(between(answering(before), answering(now))).toEqual(expected);
  });

  it("names a shared schema once, also one that contains itself", () => {
    const list = (item: Schema): Schema => ({ type: "array", items: item });
    const ref: Schema = { $ref: "#/components/schemas/Room" };
    const body = object({ first: ref, all: list(ref) });
    const room = (more: Record<string, Schema>) => ({
      Room: object({ rooms: list(ref), ...more }),
    });
    expect(
      between(answering(body, room({ name: text })), answering(body, room({}))),
    ).toEqual(["Room.name: is gone"]);
  });

  it("the error envelope", () => {
    const now = docOf({}, { ErrorEnvelope: object({ message: text }) });
    expect(between(docOf(), now)).toEqual(["ErrorEnvelope.error: is gone"]);
  });

  it("an answer without a body or with another content type", () => {
    const image = (...types: string[]) =>
      docOf({
        responses: {
          "200": {
            content: Object.fromEntries(types.map((t) => [t, { schema: {} }])),
          },
        },
      });
    expect(between(image("image/png"), image("image/avif"))).toEqual([
      "answer: can be image/avif now",
    ]);
    expect(between(answering(text), docOf())).toEqual([
      "answer: has no body any more",
    ]);
    expect(between(docOf(), docOf({ responses: { "204": {} } }))).toEqual([
      "answer: no longer has the status 200",
    ]);
  });
});

describe("what an app sends", () => {
  it.each<[string, Schema, Schema, string[]]>([
    [
      "a new optional field",
      object({ a: text }),
      object({ a: text, b: text }, ["a"]),
      [],
    ],
    [
      "a new required field",
      object({ a: text }),
      object({ a: text, b: text }),
      ["request.b: is required now"],
    ],
    [
      "a field that became required",
      object({ a: text }, []),
      object({ a: text }),
      ["request.a: is required now"],
    ],
    [
      "a field that is gone",
      object({ a: text }),
      object({}),
      ["request.a: is no longer taken"],
    ],
    [
      "null",
      object({ a: { anyOf: [text, nothing] } }),
      object({ a: text }),
      ["request.a: can no longer be null"],
    ],
    [
      "a new and a removed value",
      { type: "string", enum: ["a", "b"] },
      { type: "string", enum: ["b", "c"] },
      ['request: no longer takes the value "a"'],
    ],
    [
      "tighter limits",
      { type: "string", maxLength: 100 },
      { type: "string", maxLength: 50, minLength: 1 },
      [
        "request: minLength is 1 and was open",
        "request: maxLength is 50 and was 100",
      ],
    ],
    [
      "wider limits",
      { type: "integer", minimum: 1, maximum: 5 },
      { type: "number", minimum: 0, maximum: 10 },
      [],
    ],
    [
      "another pattern",
      { type: "string", pattern: "^a" },
      { type: "string", pattern: "^b" },
      ["request: has another pattern (^b)"],
    ],
    [
      "a variant that is gone",
      { oneOf: [interval, manual] },
      interval,
      ["request: no longer takes one of its variants"],
    ],
    ["a variant more", interval, { oneOf: [interval, manual] }, []],
    [
      "a changed variant",
      { oneOf: [interval, manual] },
      { oneOf: [object({ ...interval.properties, from: text }), manual] },
      ["request<interval>.from: is required now"],
    ],
  ])("%s", (_name, before, now, expected) => {
    expect(between(taking(before), taking(now))).toEqual(expected);
  });

  it("query parameters", () => {
    const q = (name: string, required = false, schema = text) => ({
      name,
      in: "query" as const,
      required,
      schema,
    });
    expect(between(asking(q("a")), asking(q("a"), q("b")))).toEqual([]);
    expect(
      between(
        asking(q("a"), q("b"), q("c")),
        asking(q("a", true), q("c", false, count), q("d", true)),
      ),
    ).toEqual([
      "?a: is required now",
      "?b: is no longer taken",
      "?c: was string and is integer",
      "?d: is required now",
    ]);
  });
});

describe("the endpoint itself", () => {
  const of = (now: OpenApiDoc, before = docOf()) =>
    incompatibilities(releasedApiOf(before, ["read", "write"]), now);

  it("may have another name for a path parameter, and versions next to it", () => {
    const now = docOf({}, {}, "/api/v1/things/{thingId}");
    now.paths["/api/v2/things/{id}"] = docOf().paths["/api/v1/things/{id}"];
    expect(of(now)).toEqual([]);
  });

  it("must stay when a later version comes", () => {
    expect(of(docOf({}, {}, "/api/v2/things/{id}"))).toEqual([
      "POST /api/v1/things/{id}: is gone",
    ]);
  });

  it("must take the token an app already has", () => {
    const needs = (...scopes: string[]) =>
      docOf({ security: [{ bearerAuth: scopes }] });
    expect(of(needs("read"))).toEqual([]);
    expect(of(needs("costs:write"))).toEqual([
      'POST /api/v1/things/{id}: needs the scope "costs:write", which the app\'s token does not have',
    ]);
    expect(of(docOf({ security: [{ cookieAuth: [] }] }))).toEqual([
      "POST /api/v1/things/{id}: no longer takes a device token",
    ]);
    expect(of(docOf(), docOf({ security: [] }))).toEqual([
      "POST /api/v1/things/{id}: needs a sign-in now",
    ]);
  });
});

describe("what is kept of a release", () => {
  it("leaves out texts and what the app cannot call, not a field called description", () => {
    const doc = answering(object({ description: text }), { Unused: text });
    const op = doc.paths["/api/v1/things/{id}"].post;
    op.summary = "A text";
    op.responses["404"] = {};
    doc.paths["/api/v1/admin"] = {
      get: { ...op, security: [{ bearerAuth: ["admin"] }] },
    };
    doc.paths["/api/v1/session"] = {
      get: { ...op, security: [{ cookieAuth: [] }] },
    };
    const api = releasedApiOf(doc, ["read", "write"]);
    expect(Object.keys(api.paths)).toEqual(["/api/v1/things/{id}"]);
    expect(Object.keys(api.components.schemas)).toEqual(["ErrorEnvelope"]);
    const kept = serializeReleasedApi(api);
    expect(kept).not.toContain("A text");
    expect(kept).not.toContain("404");
    expect(kept).toContain('"properties":{"description":{"type":"string"}}');
    expect(JSON.parse(kept) as ReleasedApi).toEqual(api);
  });
});
