import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildOpenApiDocument,
  errorCodesFor,
  serializeOpenApiDocument,
} from "./openapi";
import { defineEndpoint, endpointList, endpoints } from "./registry";
import { userSchema } from "./schemas/auth";

type Doc = ReturnType<typeof buildOpenApiDocument> & {
  paths: Record<string, Record<string, Record<string, unknown>>>;
  components: {
    securitySchemes: Record<string, unknown>;
    schemas: Record<string, unknown>;
  };
};

const doc = buildOpenApiDocument() as Doc;

describe("openapi document", () => {
  it("is OpenAPI 3.1 with both security schemes", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.components.securitySchemes).toMatchObject({
      cookieAuth: { type: "apiKey", in: "cookie", name: "hauswart_session" },
      bearerAuth: { type: "http", scheme: "bearer" },
    });
  });

  it("documents every endpoint under its path and method", () => {
    for (const e of endpointList) {
      const op = doc.paths[e.path]?.[e.method.toLowerCase()];
      expect(op, e.id).toBeDefined();
      expect(op.operationId).toBe(e.id);
    }
  });

  it("maps auth modes to security requirements", () => {
    const sec = (id: keyof typeof endpoints) => {
      const e = endpoints[id];
      return doc.paths[e.path][e.method.toLowerCase()].security;
    };
    expect(sec("health")).toEqual([]);
    expect(sec("tokensList")).toEqual([{ cookieAuth: [] }]);
    expect(sec("authRevokeToken")).toEqual([{ bearerAuth: [] }]);
    expect(sec("authMe")).toEqual([{ cookieAuth: [] }, { bearerAuth: [] }]);
    expect(sec("usersList")).toEqual([{ cookieAuth: [] }]);
    expect(doc.paths["/api/v1/users"].get["x-required-scopes"]).toEqual([
      "admin",
    ]);
  });

  it("hoists named schemas into components and references them", () => {
    expect(Object.keys(doc.components.schemas).sort()).toEqual([
      "ActivityChange",
      "ActivityEntry",
      "ActivityValue",
      "AdminUser",
      "AiTask",
      "AiTaskClaim",
      "AiTaskCost",
      "AiTaskCount",
      "AiTaskFuel",
      "AiTaskResult",
      "ApiToken",
      "AppPush",
      "Appointment",
      "Asset",
      "AssetContact",
      "AssetNote",
      "AssetPart",
      "AssetSuggestion",
      "Attachment",
      "CalendarCapabilities",
      "CalendarFeed",
      "CalendarSync",
      "CalendarSyncCounts",
      "CalendarTarget",
      "CalendarTargetConfig",
      "Comment",
      "Completion",
      "Contact",
      "ContactDetail",
      "ContactSuggestion",
      "CostBalances",
      "CostBearer",
      "CostBook",
      "CostBookParticipant",
      "CostBudget",
      "CostBudgetStatus",
      "CostBudgetStatusItem",
      "CostEntry",
      "CostForecast",
      "CostForecastDecision",
      "CostForecastItem",
      "CostForecastLife",
      "CostForecastMonth",
      "CostForecastPayment",
      "CostPayer",
      "CostRecurrence",
      "CostRecurrenceRun",
      "CostShare",
      "CostTag",
      "CostTagRef",
      "CostsOf",
      "CostsSummary",
      "CreatedApiToken",
      "CreatedGuestLink",
      "Dashboard",
      "DashboardBalances",
      "DashboardBudgetAlert",
      "DashboardBudgetAlerts",
      "DashboardCosts",
      "DashboardDefect",
      "DashboardPreparation",
      "DashboardTask",
      "DashboardWarranty",
      "Defect",
      "DefectDetail",
      "DefectEvent",
      "DefectTimelineItem",
      "DirectoryUser",
      "DocPage",
      "DocPageSummary",
      "DocumentLink",
      "DocumentLinkSummary",
      "DocumentUpload",
      "DueResult",
      "Emergency",
      "EmergencyAsset",
      "EmergencyHint",
      "EmergencyInsurance",
      "EmergencyPage",
      "ErrorEnvelope",
      "ExchangeRates",
      "ExternalArea",
      "ExternalCalendar",
      "ExternalCorrespondent",
      "ExternalCustomField",
      "ExternalDevice",
      "ExternalDocument",
      "ExternalDocumentDetail",
      "ExternalEntity",
      "ExternalGroup",
      "ExternalStoragePath",
      "ExternalTag",
      "FinanceAccount",
      "FinanceCategory",
      "FinanceLinkedEntry",
      "FinanceSuggestion",
      "FinanceSuggestionAccepted",
      "FinanceSync",
      "FloorPlan",
      "FloorPlanAsset",
      "FloorPlanGeometry",
      "FloorPlanObject",
      "FloorPlanOpening",
      "FloorPlanPoint",
      "FloorPlanRoom",
      "FloorPlanWall",
      "FuelLog",
      "GroupStats",
      "GuestLink",
      "Heading",
      "Hint",
      "Household",
      "HouseholdSettings",
      "InsurancePolicy",
      "InsurancePolicyAsset",
      "Integration",
      "IntegrationTest",
      "MoveCostsToBookResult",
      "NextAppointment",
      "Notification",
      "NotificationActionResult",
      "NotificationParams",
      "NotificationSettings",
      "NotificationTarget",
      "OdometerReading",
      "OdometerSummary",
      "OrderNowItem",
      "PageBacklink",
      "PageRevision",
      "PageRevisionSummary",
      "Part",
      "PartDetail",
      "PartMovement",
      "PartyBalance",
      "Passkey",
      "Preparation",
      "PushDevice",
      "RecentCategories",
      "Room",
      "RoomAreaImport",
      "SearchHit",
      "ServiceLogEntry",
      "Settlement",
      "SignalReaction",
      "Stats",
      "StepsSource",
      "StepsSourceAttachment",
      "SuggestedTransfer",
      "SyncState",
      "Task",
      "TaskDetail",
      "TaskPart",
      "TaskState",
      "TaskStep",
      "TaskSteps",
      "TireSet",
      "TireSetDetail",
      "TireSetEvent",
      "Trigger",
      "User",
      "Vehicle",
      "VehicleModel",
      "VehicleModelParts",
      "VehicleModelSummary",
      "VehicleStats",
      "VehicleSummary",
      "Warranty",
    ]);
    const login = doc.paths["/api/v1/auth/login"].post as {
      responses: Record<
        string,
        { content: Record<string, { schema: unknown }> }
      >;
    };
    expect(
      login.responses["200"].content["application/json"].schema,
    ).toMatchObject({
      type: "object",
      properties: { user: { $ref: "#/components/schemas/User" } },
    });
    expect(JSON.stringify(doc)).not.toContain("#/$defs/");
  });

  it("documents binary endpoints as files with their content types", () => {
    const content = doc.paths["/api/v1/attachments/{id}/content"].get as {
      responses: Record<string, { content?: Record<string, unknown> }>;
    };
    expect(Object.keys(content.responses["200"].content ?? {}).sort()).toEqual([
      "application/octet-stream",
      "application/pdf",
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);
    expect(content.responses["200"].content!["image/png"]).toEqual({
      schema: { type: "string", format: "binary" },
    });
    expect(content.responses["404"]).toBeDefined();
    const thumb = doc.paths["/api/v1/attachments/{id}/thumb"].get as {
      responses: Record<string, { content?: Record<string, unknown> }>;
    };
    expect(Object.keys(thumb.responses["200"].content ?? {})).toEqual([
      "image/webp",
    ]);
  });

  it("documents the extra response headers of a binary endpoint", () => {
    const preview = doc.paths["/api/v1/attachments/{id}/preview"].get as {
      responses: Record<
        string,
        { headers?: Record<string, { description?: string; schema: unknown }> }
      >;
    };
    expect(preview.responses["200"].headers).toMatchObject({
      "Cache-Control": { schema: { type: "string" } },
      "X-Page-Count": {
        description: expect.stringContaining("pages"),
        schema: { type: "integer" },
      },
    });
    const content = doc.paths["/api/v1/attachments/{id}/content"].get as {
      responses: Record<string, { headers?: Record<string, unknown> }>;
    };
    expect(Object.keys(content.responses["200"].headers ?? {})).toEqual([
      "Content-Disposition",
      "Cache-Control",
    ]);
  });

  it("documents multipart uploads with a binary file field and the upload errors", () => {
    const upload = doc.paths["/api/v1/attachments"].post as {
      requestBody: {
        content: Record<
          string,
          { schema: { properties: Record<string, { format?: string }> } }
        >;
      };
      responses: Record<string, unknown>;
    };
    const schema = upload.requestBody.content["multipart/form-data"].schema;
    expect(schema.properties.file.format).toBe("binary");
    expect(Object.keys(upload.responses)).toEqual(
      expect.arrayContaining(["201", "400", "403", "413", "415"]),
    );
  });

  it("documents params, query and request bodies", () => {
    const revoke = doc.paths["/api/v1/tokens/{id}"].delete as {
      parameters: { name: string; in: string; required: boolean }[];
    };
    expect(revoke.parameters).toEqual([
      expect.objectContaining({ name: "id", in: "path", required: true }),
    ]);
    const token = doc.paths["/api/v1/auth/token"].post as {
      requestBody: { required: boolean; content: Record<string, unknown> };
    };
    expect(token.requestBody.required).toBe(true);
    expect(Object.keys(token.requestBody.content)).toEqual([
      "application/json",
    ]);

    const listing = defineEndpoint({
      id: "thingsList",
      method: "GET",
      path: "/api/v1/things",
      summary: "list",
      tags: ["things"],
      auth: "bearer",
      scopes: ["read"],
      query: z.object({ limit: z.coerce.number().default(5), q: z.string() }),
      response: z.object({ user: userSchema }),
    });
    const small = buildOpenApiDocument([listing]) as Doc;
    const op = small.paths["/api/v1/things"].get as {
      parameters: { name: string; in: string; required: boolean }[];
      security: unknown;
    };
    expect(op.parameters).toEqual([
      expect.objectContaining({ name: "limit", in: "query", required: false }),
      expect.objectContaining({ name: "q", in: "query", required: true }),
    ]);
    expect(op.security).toEqual([{ bearerAuth: ["read"] }]);
  });

  it("documents multipart bodies", () => {
    const upload = defineEndpoint({
      id: "upload",
      method: "POST",
      path: "/api/v1/uploads",
      summary: "upload",
      tags: ["files"],
      auth: "session",
      scopes: ["docs:write"],
      bodyType: "multipart",
      body: z.object({ file: z.file() }),
      response: z.object({ id: z.string() }),
      status: 201,
    });
    const small = buildOpenApiDocument([upload]) as Doc;
    const op = small.paths["/api/v1/uploads"].post as {
      requestBody: { content: Record<string, unknown> };
    };
    expect(Object.keys(op.requestBody.content)).toEqual([
      "multipart/form-data",
    ]);
  });

  it("documents PDF endpoints as application/pdf", () => {
    const op = doc.paths["/api/v1/defects/export.pdf"].get as {
      responses: Record<string, { content?: Record<string, unknown> }>;
    };
    expect(op.responses["200"].content).toEqual({
      "application/pdf": { schema: { type: "string", format: "binary" } },
    });
  });

  it("documents 204 as bodiless and errors with the envelope", () => {
    const logout = doc.paths["/api/v1/auth/logout"].post as {
      responses: Record<string, { content?: unknown; description: string }>;
    };
    expect(logout.responses["204"]).toEqual({ description: "No content" });
    expect(logout.responses["401"].description).toContain("unauthenticated");
    expect(logout.responses["403"].description).toContain("csrf_failed");
    expect(logout.responses["500"].description).toContain("internal");
  });

  it("derives error codes from the endpoint shape", () => {
    expect(errorCodesFor(endpoints.health).sort()).toEqual(["internal"]);
    expect(errorCodesFor(endpoints.authLogin).sort()).toEqual(
      [
        "csrf_failed",
        "internal",
        "invalid_credentials",
        "invalid_request",
        "rate_limited",
      ].sort(),
    );
    expect(errorCodesFor(endpoints.tokensRevoke)).toContain("not_found");
  });

  it("lists setup_required on every endpoint the hook gates, and on none of the public ones", () => {
    for (const e of endpointList) {
      const codes = errorCodesFor(e);
      if (e.auth === "public")
        expect(codes, e.id).not.toContain("setup_required");
      else expect(codes, e.id).toContain("setup_required");
    }
    const logout = doc.paths["/api/v1/auth/logout"].post as {
      responses: Record<string, { description: string }>;
    };
    expect(logout.responses["401"].description).toContain("setup_required");
  });

  it("documents 413 and 415 for endpoints with a request body only", () => {
    for (const e of endpointList) {
      const op = doc.paths[e.path][e.method.toLowerCase()] as {
        responses: Record<string, { description: string }>;
      };
      if (e.body) {
        expect(op.responses["413"].description, e.id).toContain(
          "invalid_request",
        );
        expect(op.responses["415"].description, e.id).toContain(
          "invalid_request",
        );
      } else {
        expect(op.responses["413"], e.id).toBeUndefined();
        expect(op.responses["415"], e.id).toBeUndefined();
      }
    }
  });

  describe("the Idempotency-Key header", () => {
    type Op = {
      parameters?: { name: string; in: string; required?: boolean }[];
      responses: Record<
        string,
        {
          description: string;
          headers?: Record<string, unknown>;
          content?: Record<string, { schema: unknown }>;
        }
      >;
    };
    const operation = (e: { path: string; method: string }) =>
      doc.paths[e.path][e.method.toLowerCase()] as unknown as Op;

    it("is an optional header parameter of exactly the endpoints that take it", () => {
      for (const e of endpointList) {
        const header = operation(e).parameters?.find(
          (p) => p.name === "Idempotency-Key",
        );
        if (e.idempotencyKey) {
          expect(header, e.id).toMatchObject({ in: "header", required: false });
        } else {
          expect(header, e.id).toBeUndefined();
        }
      }
    });

    it("describes the key as 8 to 128 characters", () => {
      const op = doc.paths["/api/v1/defects"].post as unknown as {
        parameters: { name: string; schema: unknown }[];
      };
      expect(
        op.parameters.find((p) => p.name === "Idempotency-Key")?.schema,
      ).toEqual({ type: "string", minLength: 8, maxLength: 128 });
    });

    it("documents the stored answer as a 200 with the same body next to the 201", () => {
      const op = operation(endpoints.defectsCreate);
      expect(Object.keys(op.responses).slice(0, 2)).toEqual(["200", "201"]);
      expect(op.responses["200"].content).toEqual(op.responses["201"].content);
      expect(op.responses["200"].headers).toHaveProperty(
        "Idempotency-Replayed",
      );
      expect(op.responses["201"].headers).toBeUndefined();
    });

    it("adds the replay header to a 200 answer and documents a stored 204", () => {
      const stock = operation(endpoints.partsStock);
      expect(stock.responses["200"].headers).toHaveProperty(
        "Idempotency-Replayed",
      );
      const withEmpty = defineEndpoint({
        id: "emptyPost",
        method: "POST",
        path: "/api/v1/empty-post",
        summary: "x",
        tags: ["x"],
        auth: "both",
        scopes: [],
        response: z.object({}),
        status: 204,
      });
      const document = buildOpenApiDocument([withEmpty]) as Doc;
      const empty = document.paths["/api/v1/empty-post"].post as unknown as Op;
      expect(empty.responses["204"].headers).toHaveProperty(
        "Idempotency-Replayed",
      );
    });

    it("lists the conflict and invalid-request errors on those endpoints", () => {
      for (const e of endpointList.filter((x) => x.idempotencyKey)) {
        expect(errorCodesFor(e), e.id).toEqual(
          expect.arrayContaining(["conflict", "invalid_request"]),
        );
        expect(operation(e).responses["409"], e.id).toBeDefined();
      }
    });

    it("explains the semantics once, in the API description", () => {
      expect(doc.info.description).toContain("Idempotency-Key");
      expect(doc.info.description).toContain("idempotency_key_reused");
      expect(doc.info.description).toContain("idempotency_in_progress");
      expect(doc.info.description).toContain("Retry-After");
      expect(doc.info.description).toContain("privileges");
      expect(doc.info.description).toContain("90 days");
    });

    it("states where no key belongs, and the endpoints that follow it list none", () => {
      expect(doc.info.description).toContain("holds a secret");
      expect(doc.info.description).toContain("a repeat must run again");
      expect(doc.info.description).toContain("nothing is written");
      for (const e of [
        endpoints.costsImport,
        endpoints.integrationsTest,
        endpoints.financeSync,
        endpoints.calendarTargetsSync,
        endpoints.costRecurrencesRun,
        endpoints.usersRevokeTokens,
      ]) {
        const op = operation(e);
        expect(
          op.parameters?.some((p) => p.name === "Idempotency-Key"),
          e.id,
        ).toBeFalsy();
        for (const response of Object.values(op.responses)) {
          expect(response.headers ?? {}, e.id).not.toHaveProperty(
            "Idempotency-Replayed",
          );
        }
      }
    });
  });

  it("rejects a named schema that renders differently as input and output", () => {
    const named = z.object({ n: z.coerce.number() }).meta({ id: "Clash" });
    const clash = defineEndpoint({
      id: "clash",
      method: "POST",
      path: "/api/v1/clash",
      summary: "x",
      tags: ["x"],
      auth: "session",
      scopes: [],
      body: z.object({ a: named }),
      response: z.object({ a: named }),
    });
    expect(() => buildOpenApiDocument([clash])).toThrow(/Clash/);
  });
});

describe("docs/openapi.json", () => {
  it("is up to date: run `bun run openapi` after changing the registry", () => {
    const committed = readFileSync(
      join(process.cwd(), "docs", "openapi.json"),
      "utf8",
    );
    expect(committed).toBe(serializeOpenApiDocument(buildOpenApiDocument()));
  });
});
