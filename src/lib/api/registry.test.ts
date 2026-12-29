import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  HTTP_METHODS,
  defineEndpoint,
  endpointList,
  endpoints,
  pathParamNames,
} from "./registry";
import { VERSIONED_API_PATH } from "./constants";
import { emptySchema, idParamsSchema, inputDateSchema } from "./schemas/common";
import type { CallInput } from "./client";

describe("registry", () => {
  it("keys endpoints by their id", () => {
    for (const [key, endpoint] of Object.entries(endpoints)) {
      expect(endpoint.id, key).toBe(key);
    }
    expect(endpointList).toHaveLength(Object.keys(endpoints).length);
  });

  it("has unique ids and unique method+path pairs", () => {
    const ids = endpointList.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    const routes = endpointList.map((e) => `${e.method} ${e.path}`);
    expect(new Set(routes).size).toBe(routes.length);
  });

  it("uses versioned paths and known methods", () => {
    for (const e of endpointList) {
      expect(e.path, e.id).toMatch(VERSIONED_API_PATH);
      expect(e.path, e.id).toMatch(/^(\/([a-z0-9.-]+|\{[A-Za-z0-9]+\}))+$/);
      expect(HTTP_METHODS).toContain(e.method);
      expect(e.summary, e.id).not.toBe("");
      expect(e.tags.length, e.id).toBeGreaterThan(0);
    }
  });

  it("keeps path parameters and the params schema in step", () => {
    for (const e of endpointList) {
      expect(pathParamNames(e.path).sort(), e.id).toEqual(
        Object.keys(e.params?.shape ?? {}).sort(),
      );
    }
  });

  it("is consistent about auth, scopes and bodies", () => {
    for (const e of endpointList) {
      if (e.auth === "public") expect(e.scopes, e.id).toEqual([]);
      if (e.scopes.includes("admin")) expect(e.auth, e.id).not.toBe("public");
      if (e.method === "GET") expect(e.body, e.id).toBeUndefined();
      if (e.status === 204) expect(e.response, e.id).toBe(emptySchema);
      if (e.setsSession) expect(e.method, e.id).toBe("POST");
    }
  });

  it("registers the documented surface", () => {
    expect(
      endpointList.map((e) => `${e.method} ${e.path} ${e.auth}`).sort(),
    ).toEqual(
      [
        "GET /api/v1/health public",
        "GET /api/v1/activity both",
        "GET /api/v1/activity/{id} both",
        "GET /api/v1/openapi.json public",
        "GET /api/v1/setup public",
        "POST /api/v1/setup public",
        "POST /api/v1/auth/login public",
        "POST /api/v1/auth/logout session",
        "GET /api/v1/auth/me both",
        "PATCH /api/v1/auth/me session",
        "POST /api/v1/auth/token public",
        "POST /api/v1/auth/passkey public",
        "POST /api/v1/auth/passkey/options public",
        "GET /api/v1/me/security session",
        "POST /api/v1/me/two-factor/setup session",
        "POST /api/v1/me/two-factor/enable session",
        "POST /api/v1/me/two-factor/disable session",
        "POST /api/v1/me/two-factor/recovery-codes session",
        "POST /api/v1/me/passkeys/options session",
        "POST /api/v1/me/passkeys session",
        "DELETE /api/v1/me/passkeys/{id} session",
        "POST /api/v1/auth/token/code public",
        "POST /api/v1/auth/sign-in-code session",
        "DELETE /api/v1/auth/token bearer",
        "GET /api/v1/tokens session",
        "POST /api/v1/tokens session",
        "DELETE /api/v1/tokens/{id} session",
        "GET /api/v1/users session",
        "POST /api/v1/users session",
        "PATCH /api/v1/users/{id} session",
        "GET /api/v1/rooms both",
        "POST /api/v1/rooms both",
        "POST /api/v1/rooms/import-areas both",
        "GET /api/v1/rooms/{id} both",
        "PATCH /api/v1/rooms/{id} both",
        "DELETE /api/v1/rooms/{id} both",
        "GET /api/v1/assets both",
        "POST /api/v1/assets both",
        "GET /api/v1/assets/by-qr/{qrSlug} both",
        "GET /api/v1/assets/{id} both",
        "PATCH /api/v1/assets/{id} both",
        "DELETE /api/v1/assets/{id} both",
        "GET /api/v1/tasks both",
        "POST /api/v1/tasks both",
        "POST /api/v1/tasks/preview both",
        "GET /api/v1/tasks/{id} both",
        "PATCH /api/v1/tasks/{id} both",
        "DELETE /api/v1/tasks/{id} both",
        "PUT /api/v1/tasks/{id}/steps both",
        "POST /api/v1/tasks/{id}/complete both",
        "POST /api/v1/tasks/{id}/skip both",
        "POST /api/v1/tasks/{id}/snooze both",
        "GET /api/v1/tasks/{id}/preparations both",
        "POST /api/v1/tasks/{id}/preparations both",
        "PATCH /api/v1/tasks/{id}/preparations/{prepId} both",
        "DELETE /api/v1/tasks/{id}/preparations/{prepId} both",
        "POST /api/v1/tasks/{id}/preparations/{prepId}/complete both",
        "GET /api/v1/completions both",
        "DELETE /api/v1/completions/{id} both",
        "GET /api/v1/dashboard both",
        "GET /api/v1/stats both",
        "GET /api/v1/notifications both",
        "GET /api/v1/notifications/unread-count both",
        "POST /api/v1/notifications/read-all both",
        "POST /api/v1/notifications/{id}/read both",
        "GET /api/v1/household both",
        "GET /api/v1/sync/state both",
        "PATCH /api/v1/household both",
        "GET /api/v1/users/directory both",
        "POST /api/v1/users/{id}/revoke-tokens session",
        "GET /api/v1/pages both",
        "POST /api/v1/pages both",
        "POST /api/v1/pages/preview both",
        "GET /api/v1/pages/{slug} both",
        "PATCH /api/v1/pages/{slug} both",
        "DELETE /api/v1/pages/{slug} both",
        "GET /api/v1/pages/{slug}/revisions both",
        "GET /api/v1/pages/{slug}/revisions/{rev} both",
        "POST /api/v1/pages/{slug}/revisions/{rev}/restore both",
        "GET /api/v1/search both",
        "POST /api/v1/attachments both",
        "POST /api/v1/attachments/from-url both",
        "GET /api/v1/attachments both",
        "GET /api/v1/attachments/{id} both",
        "PATCH /api/v1/attachments/{id} both",
        "DELETE /api/v1/attachments/{id} both",
        "GET /api/v1/attachments/{id}/content both",
        "GET /api/v1/attachments/{id}/preview both",
        "GET /api/v1/attachments/{id}/thumb both",
        "GET /api/v1/calendar-feeds session",
        "GET /api/v1/calendar-targets both",
        "POST /api/v1/calendar-feeds session",
        "PATCH /api/v1/calendar-feeds/{id} session",
        "PATCH /api/v1/calendar-targets/{id} both",
        "DELETE /api/v1/calendar-feeds/{id} session",
        "DELETE /api/v1/calendar-targets/{id} both",
        "POST /api/v1/calendar-feeds/{id}/rotate session",
        "POST /api/v1/calendar-targets both",
        "POST /api/v1/calendar-targets/{id}/sync both",
        "GET /api/v1/emergency both",
        "GET /api/v1/emergency/export.pdf both",
        "GET /api/v1/guest-links session",
        "POST /api/v1/guest-links session",
        "PATCH /api/v1/guest-links/{id} session",
        "DELETE /api/v1/guest-links/{id} session",
        "POST /api/v1/guest-links/{id}/rotate session",
        "GET /api/v1/contacts both",
        "POST /api/v1/contacts both",
        "GET /api/v1/contacts/{id} both",
        "PATCH /api/v1/contacts/{id} both",
        "DELETE /api/v1/contacts/{id} both",
        "GET /api/v1/assets/{id}/contacts both",
        "POST /api/v1/assets/{id}/contacts both",
        "DELETE /api/v1/assets/{id}/contacts/{linkId} both",
        "GET /api/v1/parts both",
        "POST /api/v1/parts both",
        "GET /api/v1/parts/order-now both",
        "GET /api/v1/parts/{id} both",
        "PATCH /api/v1/parts/{id} both",
        "DELETE /api/v1/parts/{id} both",
        "POST /api/v1/parts/{id}/stock both",
        "GET /api/v1/parts/{id}/movements both",
        "POST /api/v1/parts/{id}/ordered both",
        "GET /api/v1/assets/{id}/parts both",
        "POST /api/v1/assets/{id}/parts both",
        "DELETE /api/v1/assets/{id}/parts/{partId} both",
        "GET /api/v1/tasks/{id}/parts both",
        "POST /api/v1/tasks/{id}/parts both",
        "PATCH /api/v1/tasks/{id}/parts/{partId} both",
        "DELETE /api/v1/tasks/{id}/parts/{partId} both",
        "GET /api/v1/service-log both",
        "GET /api/v1/assets/{id}/service-log both",
        "POST /api/v1/assets/{id}/service-log both",
        "GET /api/v1/assets/{id}/service-log/{entryId} both",
        "PATCH /api/v1/assets/{id}/service-log/{entryId} both",
        "DELETE /api/v1/assets/{id}/service-log/{entryId} both",
        "GET /api/v1/assets/{id}/vehicle both",
        "PUT /api/v1/assets/{id}/vehicle both",
        "GET /api/v1/assets/{id}/odometer both",
        "POST /api/v1/assets/{id}/odometer both",
        "DELETE /api/v1/odometer-readings/{id} both",
        "GET /api/v1/assets/{id}/tire-sets both",
        "POST /api/v1/assets/{id}/tire-sets both",
        "POST /api/v1/assets/{id}/tire-sets/{setId}/mount both",
        "GET /api/v1/tire-sets/{id} both",
        "PATCH /api/v1/tire-sets/{id} both",
        "DELETE /api/v1/tire-sets/{id} both",
        "POST /api/v1/tire-sets/{id}/tread both",
        "GET /api/v1/assets/{id}/vehicle/stats both",
        "GET /api/v1/assets/{id}/vehicle/model both",
        "PUT /api/v1/assets/{id}/vehicle/model both",
        "PUT /api/v1/cost-books/{id}/participants both",
        "PATCH /api/v1/assets/{id}/vehicle/model both",
        "DELETE /api/v1/assets/{id}/vehicle/model both",
        "GET /api/v1/assets/{id}/vehicle/model/file both",
        "GET /api/v1/assets/{id}/fuel-logs both",
        "POST /api/v1/assets/{id}/fuel-logs both",
        "GET /api/v1/fuel-logs/{id} both",
        "PATCH /api/v1/fuel-logs/{id} both",
        "DELETE /api/v1/assets/{id}/floor-plan-place both",
        "PUT /api/v1/assets/{id}/floor-plan-place both",
        "GET /api/v1/floor-plans both",
        "POST /api/v1/floor-plans/scan both",
        "GET /api/v1/floor-plans/{id} both",
        "PATCH /api/v1/floor-plans/{id} both",
        "DELETE /api/v1/floor-plans/{id} both",
        "PATCH /api/v1/floor-plans/{id}/rooms/{planRoomId} both",
        "DELETE /api/v1/floor-plans/{id}/rooms/{planRoomId} both",
        "DELETE /api/v1/fuel-logs/{id} both",
        "GET /api/v1/defects both",
        "POST /api/v1/defects both",
        "GET /api/v1/defects/export.pdf both",
        "GET /api/v1/defects/{id} both",
        "PATCH /api/v1/defects/{id} both",
        "DELETE /api/v1/defects/{id} both",
        "POST /api/v1/defects/{id}/status both",
        "POST /api/v1/defects/{id}/events both",
        "GET /api/v1/defects/{id}/timeline both",
        "GET /api/v1/insurance-policies both",
        "POST /api/v1/insurance-policies both",
        "GET /api/v1/insurance-policies/{id} both",
        "PATCH /api/v1/insurance-policies/{id} both",
        "DELETE /api/v1/insurance-policies/{id} both",
        "GET /api/v1/assets/{id}/insurance-policies both",
        "GET /api/v1/appointments both",
        "POST /api/v1/appointments both",
        "GET /api/v1/appointments/{id} both",
        "PATCH /api/v1/appointments/{id} both",
        "DELETE /api/v1/appointments/{id} both",
        "POST /api/v1/appointments/{id}/complete both",
        "GET /api/v1/assets/{id}/notes both",
        "POST /api/v1/assets/{id}/notes both",
        "PATCH /api/v1/asset-notes/{id} both",
        "DELETE /api/v1/asset-notes/{id} both",
        "POST /api/v1/asset-notes/{id}/to-defect both",
        "GET /api/v1/warranties both",
        "GET /api/v1/comments both",
        "POST /api/v1/comments both",
        "PATCH /api/v1/comments/{id} both",
        "DELETE /api/v1/comments/{id} both",
        "GET /api/v1/assets/{id}/hints both",
        "POST /api/v1/assets/{id}/hints both",
        "GET /api/v1/hints both",
        "GET /api/v1/hints/{id} both",
        "PATCH /api/v1/hints/{id} both",
        "DELETE /api/v1/hints/{id} both",
        "POST /api/v1/me/password session",
        "POST /api/v1/mcp bearer",
        "GET /api/v1/me/notification-settings both",
        "PUT /api/v1/me/notification-settings both",
        "GET /api/v1/me/push-devices session",
        "POST /api/v1/me/push-devices session",
        "PUT /api/v1/me/push-devices/{id} session",
        "DELETE /api/v1/me/push-devices/{id} session",
        "POST /api/v1/me/push-devices/{id}/test session",
        "GET /api/v1/me/app-push bearer",
        "POST /api/v1/me/app-push bearer",
        "PUT /api/v1/me/app-push bearer",
        "DELETE /api/v1/me/app-push bearer",
        "POST /api/v1/me/app-push/test bearer",
        "GET /api/v1/integrations both",
        "PUT /api/v1/integrations/{kind} both",
        "DELETE /api/v1/integrations/{kind} both",
        "POST /api/v1/integrations/{kind}/test both",
        "GET /api/v1/integrations/{kind}/entities both",
        "GET /api/v1/integrations/{kind}/notify-services both",
        "GET /api/v1/integrations/{kind}/calendars both",
        "GET /api/v1/integrations/{kind}/devices both",
        "GET /api/v1/costs both",
        "POST /api/v1/costs both",
        "GET /api/v1/costs/summary both",
        "GET /api/v1/costs/recent-categories both",
        "POST /api/v1/costs/import both",
        "GET /api/v1/costs/export.csv both",
        "GET /api/v1/costs/{id} both",
        "PATCH /api/v1/costs/{id} both",
        "DELETE /api/v1/costs/{id} both",
        "POST /api/v1/costs/{id}/review both",
        "GET /api/v1/costs/balances both",
        "POST /api/v1/costs/move-to-book both",
        "GET /api/v1/cost-books both",
        "POST /api/v1/cost-books both",
        "GET /api/v1/cost-books/{id} both",
        "PATCH /api/v1/cost-books/{id} both",
        "DELETE /api/v1/cost-books/{id} both",
        "GET /api/v1/cost-tags both",
        "POST /api/v1/cost-tags both",
        "GET /api/v1/cost-tags/{id} both",
        "PATCH /api/v1/cost-tags/{id} both",
        "DELETE /api/v1/cost-tags/{id} both",
        "GET /api/v1/cost-budgets both",
        "POST /api/v1/cost-budgets both",
        "GET /api/v1/costs/budgets/status both",
        "GET /api/v1/costs/forecast both",
        "PUT /api/v1/costs/forecast/choices both",
        "GET /api/v1/costs/exchange-rates both",
        "GET /api/v1/cost-budgets/{id} both",
        "PATCH /api/v1/cost-budgets/{id} both",
        "DELETE /api/v1/cost-budgets/{id} both",
        "GET /api/v1/cost-recurrences both",
        "POST /api/v1/cost-recurrences both",
        "GET /api/v1/cost-recurrences/{id} both",
        "PATCH /api/v1/cost-recurrences/{id} both",
        "DELETE /api/v1/cost-recurrences/{id} both",
        "POST /api/v1/cost-recurrences/{id}/run-now both",
        "GET /api/v1/settlements both",
        "POST /api/v1/settlements both",
        "GET /api/v1/settlements/{id} both",
        "PATCH /api/v1/settlements/{id} both",
        "DELETE /api/v1/settlements/{id} both",
        "GET /api/v1/finance/suggestions both",
        "POST /api/v1/finance/suggestions/{id}/accept both",
        "POST /api/v1/finance/suggestions/{id}/dismiss both",
        "GET /api/v1/finance/matches both",
        "POST /api/v1/finance/sync both",
        "GET /api/v1/integrations/{kind}/categories both",
        "GET /api/v1/integrations/{kind}/accounts both",
        "GET /api/v1/integrations/{kind}/areas both",
        "GET /api/v1/integrations/{kind}/tags both",
        "GET /api/v1/integrations/{kind}/correspondents both",
        "GET /api/v1/integrations/{kind}/custom-fields both",
        "GET /api/v1/integrations/{kind}/groups both",
        "GET /api/v1/integrations/{kind}/storage-paths both",
        "GET /api/v1/documents both",
        "GET /api/v1/documents/suggestions both",
        "GET /api/v1/documents/uploads/{jobId} both",
        "GET /api/v1/documents/{provider}/{externalId} both",
        "GET /api/v1/documents/{provider}/{externalId}/preview both",
        "GET /api/v1/documents/{provider}/{externalId}/thumb both",
        "GET /api/v1/documents/{provider}/{externalId}/download both",
        "GET /api/v1/document-links both",
        "POST /api/v1/document-links both",
        "DELETE /api/v1/document-links/{id} both",
        "POST /api/v1/attachments/{id}/push-to-documents both",
        "POST /api/v1/ha/action bearer",
        "GET /api/v1/ai-tasks both",
        "POST /api/v1/ai-tasks both",
        "GET /api/v1/ai-tasks/count both",
        "GET /api/v1/ai-tasks/{id} both",
        "DELETE /api/v1/ai-tasks/{id} both",
        "GET /api/v1/ai-tasks/{id}/preview both",
        "POST /api/v1/ai-tasks/{id}/claim both",
        "POST /api/v1/ai-tasks/{id}/complete both",
        "POST /api/v1/ai-tasks/{id}/dismiss both",
      ].sort(),
    );
  });
});

describe("calendar dates in requests", () => {
  /** Every calendar date field of a request schema that takes `value`, by its path in the schema. */
  function datesAccepting(schema: z.ZodType, value: string): string[] {
    const found: string[] = [];
    z.toJSONSchema(schema, {
      io: "input",
      override: ({ zodSchema, jsonSchema, path }) => {
        if (
          jsonSchema.format === "date" &&
          z.safeParse(zodSchema, value).success
        ) {
          found.push(path.join("."));
        }
      },
    });
    return found;
  }

  it.each([
    "0000-06-01",
    "0001-01-01",
    "1899-12-31",
    "2201-01-01",
    "9999-12-31",
  ])("no endpoint takes %s in a body or a query string", (value) => {
    const open = endpointList.flatMap((e) =>
      [e.query, e.body].flatMap((schema) =>
        schema
          ? datesAccepting(schema, value).map((path) => `${e.id} ${path}`)
          : [],
      ),
    );
    expect(open).toEqual([]);
  });

  it("finds the calendar dates of a schema", () => {
    const schema = z.object({
      day: z.iso.date().optional(),
      days: z.array(z.object({ day: z.iso.date().nullable() })),
    });
    expect(datesAccepting(schema, "9999-12-31")).not.toEqual([]);
    expect(datesAccepting(schema, "not a date")).toEqual([]);
    const bounded = z.object({ day: inputDateSchema.optional() });
    expect(datesAccepting(bounded, "2026-06-15")).not.toEqual([]);
    expect(datesAccepting(bounded, "9999-12-31")).toEqual([]);
  });
});

describe("the odometer refusal in the descriptions", () => {
  const fields: Record<string, string> = {
    tasksComplete: "counterValue",
    assetServiceLogCreate: "odometer",
    assetServiceLogUpdate: "odometer",
    fuelLogsCreate: "odometer",
    fuelLogsUpdate: "odometer",
    tireSetsMount: "odometer",
    tireSetsTread: "odometer",
  };

  it("names the field each endpoint reports an out-of-order reading on", () => {
    for (const [id, field] of Object.entries(fields)) {
      const { description } = endpoints[id as keyof typeof endpoints];
      expect(description, id).toContain(`(\`${field}\` here)`);
      expect(description, id).toContain("`lower_than_previous`");
      expect(description, id).toContain("`higher_than_next`");
      for (const other of new Set(Object.values(fields))) {
        if (other !== field)
          expect(description, id).not.toContain(`(\`${other}\` here)`);
      }
    }
  });

  it("states it after a full stop or colon, never as a sentence inside parentheses", () => {
    for (const [id, field] of Object.entries(fields)) {
      const { description } = endpoints[id as keyof typeof endpoints];
      expect(description, id).not.toMatch(/\(\s*A reading below/);
      expect(description, id).toMatch(
        new RegExp(
          `(^|[.:] )A reading below the one before its date or above the one after it is a 400 on the value field \\(\`${field}\` here\\)`,
        ),
      );
    }
  });
});

describe("defineEndpoint", () => {
  const base = {
    id: "thing",
    method: "GET",
    summary: "s",
    tags: ["t"],
    auth: "session",
    scopes: [],
    response: z.object({ ok: z.boolean() }),
  } as const;

  it("rejects paths outside /api/v1", () => {
    expect(() => defineEndpoint({ ...base, path: "/api/things" })).toThrow(
      /must start with/,
    );
    expect(() => defineEndpoint({ ...base, path: "/api/v99/things" })).toThrow(
      /must start with/,
    );
    expect(defineEndpoint({ ...base, path: "/api/v2/things" }).path).toBe(
      "/api/v2/things",
    );
  });

  it("rejects path parameters without a schema, and the reverse", () => {
    expect(() =>
      defineEndpoint({ ...base, path: "/api/v1/things/{id}" }),
    ).toThrow(/path parameters/);
    expect(() =>
      defineEndpoint({
        ...base,
        path: "/api/v1/things",
        params: idParamsSchema,
      }),
    ).toThrow(/path parameters/);
  });

  it("rejects bodies on GET and DELETE", () => {
    expect(() =>
      defineEndpoint({
        ...base,
        path: "/api/v1/things",
        body: z.object({}),
      }),
    ).toThrow(/cannot have a body/);
  });

  it("binary endpoints must be GET or POST and list their content types", () => {
    const binary = {
      ...base,
      path: "/api/v1/things",
      responseType: "binary",
    } as const;
    expect(() => defineEndpoint(binary)).toThrow(/must list contentTypes/);
    for (const method of ["PUT", "PATCH", "DELETE"] as const) {
      expect(() =>
        defineEndpoint({ ...binary, method, contentTypes: ["image/png"] }),
      ).toThrow(/must be GET or POST/);
    }
    const e = defineEndpoint({ ...binary, contentTypes: ["image/png"] });
    expect(e.responseType).toBe("binary");
    expect(e.contentTypes).toEqual(["image/png"]);
    expect(
      defineEndpoint({ ...binary, method: "POST", contentTypes: ["image/png"] })
        .method,
    ).toBe("POST");
  });

  it("fills in defaults", () => {
    const e = defineEndpoint({ ...base, path: "/api/v1/things" });
    expect(e.responseType).toBe("json");
    expect(e.contentTypes).toEqual([]);
    expect(e.status).toBe(200);
    expect(e.bodyType).toBe("json");
    expect(e.errors).toEqual([]);
    expect(e.setsSession).toBe(false);
  });
});

describe("the Idempotency-Key header", () => {
  const base = {
    id: "thing",
    method: "POST",
    path: "/api/v1/things",
    summary: "s",
    tags: ["t"],
    auth: "both",
    scopes: [],
    response: z.object({ ok: z.boolean() }),
  } as const;

  it("is taken by default by an authenticated POST that answers JSON", () => {
    expect(defineEndpoint(base).idempotencyKey).toBe(true);
    expect(defineEndpoint({ ...base, auth: "session" }).idempotencyKey).toBe(
      true,
    );
    expect(defineEndpoint({ ...base, auth: "bearer" }).idempotencyKey).toBe(
      true,
    );
  });

  it("is not taken by a GET, a PUT, a PATCH, a DELETE, a public endpoint or a file answer", () => {
    for (const method of ["GET", "PUT", "PATCH", "DELETE"] as const) {
      expect(defineEndpoint({ ...base, method }).idempotencyKey, method).toBe(
        false,
      );
    }
    expect(defineEndpoint({ ...base, auth: "public" }).idempotencyKey).toBe(
      false,
    );
    expect(
      defineEndpoint({
        ...base,
        responseType: "binary",
        contentTypes: ["application/pdf"],
      }).idempotencyKey,
    ).toBe(false);
  });

  it("can be switched off, and cannot be forced where it does not apply", () => {
    expect(
      defineEndpoint({ ...base, idempotencyKey: false }).idempotencyKey,
    ).toBe(false);
    expect(() =>
      defineEndpoint({ ...base, method: "PUT", idempotencyKey: true }),
    ).toThrow(/Idempotency-Key/);
    expect(() =>
      defineEndpoint({ ...base, auth: "public", idempotencyKey: true }),
    ).toThrow(/Idempotency-Key/);
    expect(() =>
      defineEndpoint({
        ...base,
        responseType: "binary",
        contentTypes: ["application/pdf"],
        idempotencyKey: true,
      }),
    ).toThrow(/Idempotency-Key/);
  });

  it("is taken by every POST of the registry but the listed ones", () => {
    const withoutKey = endpointList
      .filter((e) => e.method === "POST" && !e.idempotencyKey)
      .map((e) => e.id)
      .sort();
    expect(withoutKey).toEqual(
      [
        "authChangePassword",
        "authLogin",
        "authLogout",
        "appPushTest",
        "authPasskey",
        "authPasskeyOptions",
        "authSignInCode",
        "authToken",
        "authTokenFromCode",
        "calendarFeedsCreate",
        "calendarFeedsRotate",
        "calendarTargetsSync",
        "costRecurrencesRun",
        "costsImport",
        "financeSync",
        "guestLinksCreate",
        "guestLinksRotate",
        "integrationsTest",
        "mcp",
        "pagesPreview",
        "passkeysOptions",
        "pushDevicesTest",
        "setup",
        "tasksPreview",
        "tokensCreate",
        "twoFactorDisable",
        "twoFactorEnable",
        "twoFactorRecoveryCodes",
        "twoFactorSetup",
        "usersCreate",
        "usersRevokeTokens",
      ].sort(),
    );
  });

  it("is never taken by an endpoint that is not a POST", () => {
    for (const e of endpointList) {
      if (e.method !== "POST") expect(e.idempotencyKey, e.id).toBe(false);
    }
  });
});

describe("typed call input", () => {
  it("requires params and body exactly where the schemas do", () => {
    expectTypeOf<CallInput<typeof endpoints.health>>().toEqualTypeOf<unknown>();
    expectTypeOf<CallInput<typeof endpoints.tokensRevoke>>().toEqualTypeOf<{
      params: { id: string };
    }>();
    expectTypeOf<CallInput<typeof endpoints.authLogin>>().toEqualTypeOf<{
      body: {
        username: string;
        password: string;
        code?: string | undefined;
      };
    }>();
  });
});
