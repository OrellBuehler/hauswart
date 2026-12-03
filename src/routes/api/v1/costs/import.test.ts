import { describe, expect, it } from "vitest";
import { createApiClient } from "#lib/api/client.ts";
import { endpoints } from "#lib/api/registry.ts";
import type { CostImportResult } from "#lib/api/schemas/cost-import.ts";
import { COST_IMPORTS_PER_MINUTE } from "#lib/server/auth/rate-limit.ts";
import {
  createCaller,
  createInProcessFetch,
  errorCode,
  errorDetailCode,
} from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { csvBytes, xlsxBytes } from "#lib/testing/fixtures/spreadsheets.ts";
import { callRoute } from "#lib/testing/route.ts";
import { POST } from "./import/+server";

const sheet = () =>
  xlsxBytes([
    {
      name: "Kosten",
      rows: [
        ["Datum", "Titel", "Betrag", "Bezahlt von"],
        ["2026-03-01", "Brot", 4.5, "Anna"],
        ["2026-03-02", "Milch", 1.2, "Anna"],
      ],
    },
  ]);

const fileOf = (bytes: Uint8Array, name = "kosten.xlsx") =>
  new File([bytes as BlobPart], name, {
    type: "application/octet-stream",
  });

describe("POST /api/v1/costs/import", () => {
  useTestDB();

  async function setup() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const call = createCaller({ session: loginTestUser(anna).token });
    const send = (
      options?: object | string,
      bytes: Uint8Array = sheet(),
      c = call,
    ) =>
      c("POST", "/api/v1/costs/import", {
        form: {
          file: fileOf(bytes),
          ...(options === undefined
            ? {}
            : {
                options:
                  typeof options === "string"
                    ? options
                    : JSON.stringify(options),
              }),
        },
      });
    const count = async () =>
      (
        (await call("GET", "/api/v1/costs")).body as {
          items: unknown[];
        }
      ).items.length;
    return { anna, ben, call, send, count };
  }

  it("answers a preview without options and writes nothing", async () => {
    const { send, count } = await setup();
    const r = await send();
    expect(r.res.status).toBe(200);
    const body = r.body as CostImportResult;
    expect(body).toMatchObject({
      dryRun: true,
      layout: "generic",
      headerRow: 1,
      sheet: "Kosten",
      file: { format: "xlsx" },
      counts: { rows: 2, entries: 2, invalid: 0 },
      booked: null,
    });
    expect(body.rows.map((row) => row.entries[0]?.title)).toEqual([
      "Brot",
      "Milch",
    ]);
    expect(await count()).toBe(0);
  });

  it("books with dryRun false, and the same file again books nothing", async () => {
    const { send, count } = await setup();
    const booked = await send({ dryRun: false });
    expect(booked.res.status).toBe(200);
    expect((booked.body as CostImportResult).booked).toEqual({
      entries: 2,
      payments: 0,
      tagsCreated: 0,
      years: [2026],
    });
    expect(await count()).toBe(2);
    const again = await send({ dryRun: false });
    expect((again.body as CostImportResult).counts.alreadyImported).toBe(2);
    expect(await count()).toBe(2);
  });

  it("keeps people apart: what another person booked is a duplicate for them", async () => {
    const { ben, send } = await setup();
    await send({ dryRun: false });
    const byBen = createCaller({ session: loginTestUser(ben).token });
    const preview = await send({}, sheet(), byBen);
    expect((preview.body as CostImportResult).counts).toMatchObject({
      duplicates: 2,
      alreadyImported: 0,
      entries: 0,
    });
  });

  it("is open to an API token with costs:write and closed to one without", async () => {
    const { anna, send } = await setup();
    const writer = createCaller({
      bearer: createTestToken(anna, { scopes: ["read", "costs:write"] }).token,
    });
    expect((await send({}, sheet(), writer)).res.status).toBe(200);
    const reader = createCaller({
      bearer: createTestToken(anna, { scopes: ["read"] }).token,
    });
    const refused = await send({}, sheet(), reader);
    expect([refused.res.status, errorCode(refused)]).toEqual([
      403,
      "forbidden",
    ]);
  });

  it("refuses anonymous callers and cookie requests from another origin", async () => {
    const { anna } = await setup();
    const form = { file: fileOf(sheet()) };
    const anonymous = await callRoute(POST, {
      url: "http://localhost/api/v1/costs/import",
      form,
    });
    expect(anonymous.res.status).toBe(401);
    const session = loginTestUser(anna).token;
    for (const origin of ["https://evil.example", null]) {
      const r = await callRoute(POST, {
        url: "http://localhost/api/v1/costs/import",
        session,
        origin,
        form: { file: fileOf(sheet()) },
      });
      expect([origin, r.res.status, errorCode(r)]).toEqual([
        origin,
        403,
        "csrf_failed",
      ]);
    }
  });

  it("answers the refusals with details.code", async () => {
    const { send } = await setup();
    const html = new TextEncoder().encode("<html><table></table></html>");
    const cases: [Uint8Array, object, number, string][] = [
      [html, {}, 415, "unsupported_type"],
      [new Uint8Array(0), {}, 400, "empty"],
      [new Uint8Array(5 * 1024 * 1024 + 1).fill(65), {}, 413, "too_large"],
      [
        csvBytes([
          ["Wann", "Was"],
          ["2026-01-01", "Brot"],
        ]),
        {},
        400,
        "no_header_row",
      ],
      [sheet(), { sheet: "Andere" }, 400, "unknown_sheet"],
      [sheet(), { defaults: { bookId: "nope" } }, 400, "mapping_invalid"],
      [
        csvBytes([
          ["Datum", "Titel", "Betrag"],
          ["morgen", "Brot", "1"],
        ]),
        { dryRun: false },
        400,
        "invalid_rows",
      ],
    ];
    for (const [bytes, options, status, code] of cases) {
      const r = await send(options, bytes);
      expect([code, r.res.status, errorCode(r), errorDetailCode(r)]).toEqual([
        code,
        status,
        "invalid_request",
        code,
      ]);
    }
  });

  it("refuses options that are not valid JSON or not the schema", async () => {
    const { send } = await setup();
    for (const options of [
      "{not json",
      JSON.stringify({ dryRun: "yes" }),
      JSON.stringify({ unknown: 1 }),
    ]) {
      const r = await send(options);
      expect([options, r.res.status, errorCode(r)]).toEqual([
        options,
        400,
        "invalid_request",
      ]);
    }
    const tooLong = await send("x".repeat(600 * 1024));
    expect(tooLong.res.status).toBe(400);
  });

  it("refuses a body over the request limit with the import's own code", async () => {
    const { send } = await setup();
    const r = await send({}, new Uint8Array(6 * 1024 * 1024).fill(65));
    expect([r.res.status, errorCode(r)]).toEqual([413, "invalid_request"]);
    expect((r.body as { error: { details: unknown } }).error.details).toEqual({
      code: "too_large",
      limit: "request",
    });
  });

  it(`allows ${COST_IMPORTS_PER_MINUTE} imports per person and minute`, async () => {
    const { ben, send } = await setup();
    const small = csvBytes([
      ["Datum", "Titel", "Betrag"],
      ["2026-01-01", "Brot", "1"],
    ]);
    for (let i = 0; i < COST_IMPORTS_PER_MINUTE; i++) {
      expect((await send({}, small)).res.status).toBe(200);
    }
    const limited = await send({}, small);
    expect([limited.res.status, errorCode(limited)]).toEqual([
      429,
      "rate_limited",
    ]);
    expect(limited.res.headers.get("retry-after")).toBeTruthy();
    const other = createCaller({ session: loginTestUser(ben).token });
    expect((await send({}, small, other)).res.status).toBe(200);
  }, 60_000);

  it("works through the typed client", async () => {
    const { anna } = await setup();
    const api = createApiClient(
      createInProcessFetch({ session: loginTestUser(anna).token }),
    );
    const result = await api.call(endpoints.costsImport, {
      body: {
        file: fileOf(sheet()),
        options: JSON.stringify({ dryRun: false }),
      },
    });
    expect(result.booked).toEqual({
      entries: 2,
      payments: 0,
      tagsCreated: 0,
      years: [2026],
    });
  });
});
