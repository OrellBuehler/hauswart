import { describe, expect, it } from "vitest";
import { createInProcessFetch } from "../../src/lib/testing/api";
import { createTestToken, createTestUser } from "../../src/lib/testing/auth";
import { useTestDB } from "../../src/lib/testing/db";
import { createHauswartServer } from "./server";
import { tools as allTools } from "./tools";
import { useMcp } from "./test-harness";

/** Offered with the read scope, but not read-only: they leave a note on a task (see `get_ai_task`). */
const NOTES_A_LEASE = ["get_ai_task"];

const READ_TOOLS = [
  "whoami",
  "list_upcoming",
  "list_tasks",
  "get_task",
  "get_attachment",
  "preview_trigger",
  "list_rooms",
  "list_assets",
  "get_asset",
  "get_stats",
  "list_notifications",
  "search",
  "list_pages",
  "get_page",
  "list_defects",
  "get_defect",
  "list_parts",
  "list_contacts",
  "get_contact",
  "list_comments",
  "list_hints",
  "list_warranties",
  "list_insurance_policies",
  "list_asset_notes",
  "get_insurance_policy",
  "list_costs",
  "cost_summary",
  "list_cost_books",
  "list_cost_tags",
  "get_budget_status",
  "list_cost_recurrences",
  "get_balances",
  "search_documents",
  "get_document",
  "list_document_links",
  "list_finance_suggestions",
  "get_vehicle",
  "get_vehicle_stats",
  "list_fuel_logs",
  "list_tire_sets",
  "list_appointments",
  "list_calendar_targets",
  "list_ai_tasks",
  "get_ai_task",
  "list_settlements",
  "list_odometer_readings",
  "list_service_log",
  "list_completions",
];
const WRITE_TOOLS = [
  "create_task",
  "update_task",
  "complete_task",
  "skip_task",
  "snooze_task",
  "undo_completion",
  "create_asset",
  "update_asset",
  "create_defect",
  "set_defect_status",
  "adjust_stock",
  "add_comment",
  "add_service_log",
  "add_asset_note",
  "resolve_asset_note",
  "link_document",
  "unlink_document",
  "record_odometer",
  "set_vehicle_details",
  "add_tire_set",
  "mount_tire_set",
  "record_tire_tread",
  "create_appointment",
  "update_appointment",
  "complete_appointment",
  "set_task_steps",
  "attach_from_url",
  "save_insurance_policy",
  "save_contact",
  "link_contact",
  "save_part",
  "link_part",
  "save_room",
  "update_defect",
  "update_tire_set",
  "remove_odometer_reading",
  "update_service_log",
  "save_hint",
  "save_preparation",
  "mark_notifications_read",
];
const DOCS_WRITE_TOOLS = [
  "create_page",
  "update_page",
  "restore_page_revision",
];
const COSTS_WRITE_TOOLS = [
  "create_cost",
  "accept_finance_suggestion",
  "dismiss_finance_suggestion",
  "sync_finance",
  "add_fuel_log",
  "record_settlement",
  "complete_ai_task",
  "dismiss_ai_task",
  "update_cost",
  "update_settlement",
  "save_cost_book",
  "save_cost_tag",
  "save_cost_budget",
  "save_cost_recurrence",
  "update_fuel_log",
];

/**
 * What the tool list may cost a model: the characters of every description and input schema, which a
 * client puts into the context of every conversation. Raise it on purpose, not by accident: say a
 * list of values once, leave bounds to the API, refer to the tool that explains a field.
 */
const CONTEXT_BUDGET = 102_000;

describe("tool registration", () => {
  const mcp = useMcp();

  it("offers every tool to a token with read and write", async () => {
    const { client } = await mcp.connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [...READ_TOOLS, ...WRITE_TOOLS].sort(),
    );
    expect(allTools.map((t) => t.name).sort()).toEqual(
      [
        ...READ_TOOLS,
        ...WRITE_TOOLS,
        ...DOCS_WRITE_TOOLS,
        ...COSTS_WRITE_TOOLS,
      ].sort(),
    );
  });

  it("offers the page writers to a token with docs:write", async () => {
    const { client } = await mcp.connect({
      scopes: ["read", "write", "docs:write"],
    });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [...READ_TOOLS, ...WRITE_TOOLS, ...DOCS_WRITE_TOOLS].sort(),
    );
  });

  it("offers cost booking only to a token with costs:write", async () => {
    const { client } = await mcp.connect({
      scopes: ["read", "write", "costs:write"],
    });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [...READ_TOOLS, ...WRITE_TOOLS, ...COSTS_WRITE_TOOLS].sort(),
    );
  });

  it("hides the write tools from a read-only token", async () => {
    const { client, call } = await mcp.connect({ scopes: ["read"] });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...READ_TOOLS].sort());
    const reply = await call("complete_task", { id: "x" }).catch((e) => e);
    expect(reply instanceof Error || reply.isError).toBe(true);
    expect(client.getInstructions()).toContain("read-only");
  });

  it("annotates every tool and describes it", async () => {
    const { client } = await mcp.connect({
      scopes: ["read", "write", "docs:write", "costs:write"],
    });
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z]+(_[a-z]+)*$/);
      expect(tool.description?.length ?? 0).toBeGreaterThan(40);
      expect(tool.annotations?.title).toBeTruthy();
      expect(typeof tool.annotations?.readOnlyHint).toBe("boolean");
      expect(tool.annotations?.readOnlyHint).toBe(
        READ_TOOLS.includes(tool.name) && !NOTES_A_LEASE.includes(tool.name),
      );
      expect(tool.inputSchema.type).toBe("object");
    }
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.undo_completion.annotations).toMatchObject({
      destructiveHint: true,
      idempotentHint: true,
    });
    expect(byName.complete_task.annotations).toMatchObject({
      destructiveHint: false,
      idempotentHint: false,
    });
    expect(byName.snooze_task.annotations?.idempotentHint).toBe(true);
  });

  it("states the trigger types once and points the task writers there", async () => {
    const { client } = await mcp.connect();
    const { tools } = await client.listTools();
    const describe = (name: string) =>
      tools.find((t) => t.name === name)?.description;
    for (const type of ["interval", "calendar", "min_per_period", "one_off"]) {
      expect(describe("preview_trigger"), type).toContain(type);
    }
    for (const name of ["create_task", "update_task"]) {
      expect(describe(name), name).toContain("preview_trigger");
      expect(describe(name), name).not.toContain("min_per_period");
    }
  });

  it("says that the notes and descriptions the tools write are Markdown", async () => {
    const { client } = await mcp.connect({
      scopes: ["read", "write", "docs:write", "costs:write"],
    });
    const { tools } = await client.listTools();
    const fields: Record<string, string[]> = {
      save_insurance_policy: ["notes"],
      create_cost: ["notes"],
      update_cost: ["notes"],
      save_cost_recurrence: ["notes"],
      accept_finance_suggestion: ["notes"],
      save_contact: ["notes"],
      create_task: ["description"],
      update_task: ["description"],
      create_defect: ["descriptionMd"],
      update_defect: ["descriptionMd", "resolutionMd"],
      set_defect_status: ["note"],
      save_room: ["notes"],
      save_part: ["notes"],
      create_appointment: ["notes"],
      update_appointment: ["notes"],
      add_service_log: ["descriptionMd"],
      update_service_log: ["descriptionMd"],
      add_fuel_log: ["notes"],
      update_fuel_log: ["notes"],
      add_tire_set: ["notes"],
      update_tire_set: ["notes"],
      create_asset: ["notes"],
      update_asset: ["notes"],
      add_asset_note: ["text"],
      set_vehicle_details: ["notes"],
    };
    for (const [name, names] of Object.entries(fields)) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      const properties = tool?.inputSchema.properties ?? {};
      for (const field of names) {
        expect(
          JSON.stringify(properties[field] ?? "").toLowerCase(),
          `${name}.${field}`,
        ).toContain("markdown");
      }
    }
  });

  it("keeps the tool list within its context budget", async () => {
    const { client } = await mcp.connect({
      scopes: ["read", "write", "docs:write", "costs:write"],
    });
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(allTools.length);
    const size = tools.reduce(
      (sum, t) =>
        sum +
        (t.description ?? "").length +
        JSON.stringify(t.inputSchema).length,
      0,
    );
    expect(size).toBeLessThanOrEqual(CONTEXT_BUDGET);
    // A date is a string with a format, never zod's 290-character pattern.
    expect(JSON.stringify(tools.map((t) => t.inputSchema))).not.toContain(
      "[2468][048]",
    );
  });

  it("registers a tool that needs a scope the token lacks only with that scope", async () => {
    const { defineTool } = await import("./tool");
    const costs = defineTool({
      name: "add_cost",
      title: "Add a cost",
      description:
        "Needs the costs:write scope; shows the extension mechanism.",
      mode: "create",
      scopes: ["write", "costs:write"],
      input: {},
      handler: async () => ({ summary: "ok", data: {} }),
    });
    const without = await mcp.connect({ tools: [costs] });
    expect(without.server.tools).toEqual([]);
    const withScope = await mcp.connect({
      tools: [costs],
      scopes: ["read", "write", "costs:write"],
    });
    expect(withScope.server.tools).toEqual(["add_cost"]);
    expect((await withScope.call("add_cost")).summary).toBe("ok");
  });
});

describe("connecting", () => {
  const test = useTestDB();

  it("explains a rejected token", async () => {
    await createTestUser();
    const fetch = createInProcessFetch();
    await expect(
      createHauswartServer({
        url: "http://localhost",
        token: "hw_not-a-real-token",
        fetch,
      }),
    ).rejects.toThrow(/rejected the token \(401\)/);
    expect(test.db).toBeTruthy();
  });

  it("says when hauswart has no users yet", async () => {
    await expect(
      createHauswartServer({
        url: "http://localhost",
        token: "hw_x",
        fetch: createInProcessFetch(),
      }),
    ).rejects.toThrow(/not been set up/);
  });

  it("explains an unreachable server without leaking the token", async () => {
    const error = await createHauswartServer({
      url: "http://hauswart.example.org",
      token: "hw_secret-value",
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(
      /Could not reach http:\/\/hauswart\.example\.org: fetch failed/,
    );
    expect((error as Error).message).not.toContain("hw_secret-value");
  });

  it("refuses a token without the read scope", async () => {
    const user = await createTestUser();
    const { token } = createTestToken(user, { kind: "mcp", scopes: ["write"] });
    await expect(
      createHauswartServer({
        url: "http://localhost",
        token,
        fetch: createInProcessFetch(),
      }),
    ).rejects.toThrow(/read scope|rejected|forbidden/i);
  });
});
