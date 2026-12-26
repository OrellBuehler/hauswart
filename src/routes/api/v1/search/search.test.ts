import { afterEach, describe, expect, it } from "vitest";
import { createApiClient } from "#lib/api/client.ts";
import { endpoints } from "#lib/api/registry.ts";
import { shutdownMarkdownWorkers } from "#lib/server/docs/markdown-runner.ts";
import {
  createCaller,
  createInProcessFetch,
  errorCode,
} from "#lib/testing/api.ts";
import {
  createTestToken,
  createTestUser,
  loginTestUser,
} from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";

afterEach(() => shutdownMarkdownWorkers());

describe("search API", () => {
  useTestDB();

  async function member() {
    const user = await createTestUser();
    return { user, call: createCaller({ session: loginTestUser(user).token }) };
  }

  it("finds across every searchable kind and links to the UI routes", async () => {
    const { call } = await member();
    await call("POST", "/api/v1/pages", {
      json: { title: "Heizung", bodyMd: "Ventil im Keller" },
    });
    const asset = (
      await call("POST", "/api/v1/assets", {
        json: { name: "Heizkessel", manufacturer: "Acme" },
      })
    ).body as { id: string };
    await call("POST", "/api/v1/defects", {
      json: { title: "Heizkörper tropft" },
    });
    await call("POST", "/api/v1/contacts", {
      json: { name: "Heizungsbauer Muster" },
    });
    await call("POST", "/api/v1/parts", { json: { name: "Heizungsventil" } });
    await call("POST", `/api/v1/assets/${asset.id}/hints`, {
      json: { title: "Heizung entlüften" },
    });
    await call("POST", "/api/v1/rooms", { json: { name: "Heizraum" } });
    await call("POST", "/api/v1/tasks", {
      json: {
        title: "Heizung warten",
        trigger: {
          v: 1,
          type: "interval",
          every: 12,
          unit: "month",
          anchor: "completion",
          startDate: "2026-06-20",
        },
      },
    });
    const r = await call("GET", "/api/v1/search?q=heiz");
    expect(r.res.status).toBe(200);
    const { items } = r.body as {
      items: {
        type: string;
        title: string;
        url: string;
        snippet: string;
        id: string;
      }[];
    };
    expect(items.map((i) => i.type).sort()).toEqual([
      "asset",
      "asset_hint",
      "contact",
      "defect",
      "page",
      "part",
      "room",
      "task",
    ]);
    for (const hit of items) {
      expect(hit.id).toBeTruthy();
      expect(hit.url).toMatch(
        /^\/(docs|assets|rooms|tasks|defects|parts|contacts)\//,
      );
      expect(typeof hit.snippet).toBe("string");
    }
    for (const [type, prefix] of [
      ["asset", "/assets"],
      ["room", "/rooms"],
      ["task", "/tasks"],
      ["defect", "/defects"],
      ["part", "/parts"],
      ["contact", "/contacts"],
    ] as const) {
      const hit = items.find((i) => i.type === type)!;
      expect(hit.url, type).toBe(`${prefix}/${hit.id}`);
    }
    expect(items.find((i) => i.type === "asset_hint")!.url).toBe(
      `/assets/${asset.id}`,
    );
    expect(items.find((i) => i.type === "page")!.url).toBe("/docs/heizung");
    expect(r.res.headers.get("cache-control")).toBe("no-store");

    const onlyRooms = await call("GET", "/api/v1/search?q=heiz&type=room");
    expect(
      (onlyRooms.body as { items: { type: string }[] }).items.map(
        (i) => i.type,
      ),
    ).toEqual(["room"]);
    expect(
      (await call("GET", "/api/v1/search?q=heiz&limit=2")).body,
    ).toMatchObject({ items: [{}, {}] });
    expect(
      (
        (await call("GET", "/api/v1/search?q=acme")).body as {
          items: unknown[];
        }
      ).items,
    ).toHaveLength(1);
    expect((await call("GET", "/api/v1/search?q=nichts")).body).toEqual({
      items: [],
    });
  });

  it("finds costs, recurring costs and budgets, the budgets by their name in the caller's language", async () => {
    const { call } = await member();
    const split = { splitMode: "none", amountMinor: 5000 };
    await call("POST", "/api/v1/costs", {
      json: {
        ...split,
        title: "Lebensmittelladen",
        date: "2026-06-01",
        category: "groceries",
      },
    });
    await call("POST", "/api/v1/cost-recurrences", {
      json: {
        ...split,
        title: "Lebensmittelabo",
        category: "groceries",
        frequency: "monthly",
        startDate: "2050-01-01",
      },
    });
    const budget = (
      await call("POST", "/api/v1/cost-budgets", {
        json: { category: "groceries", period: "month", amountMinor: 60000 },
      })
    ).body as { id: string };
    const find = async (query: string) =>
      (
        (await call("GET", `/api/v1/search?${query}`)).body as {
          items: { type: string; id: string }[];
        }
      ).items;
    expect(
      (await find("q=lebensmittel&costs=true")).map((i) => i.type),
    ).toEqual(["recurring_cost", "cost", "budget"]);
    expect(await find("q=mittel&type=budget")).toEqual([
      {
        type: "budget",
        id: budget.id,
        title: "Lebensmittel",
        snippet: "Monat",
        url: "/costs/budgets",
        cost: { amountMinor: 60000, currency: "CHF", date: null },
      },
    ]);
    expect(await find("q=lebensmitel&type=budget")).toHaveLength(1);
    expect(await find("q=lebensmittel&type=document")).toEqual([]);

    const english = await createTestUser({ locale: "en" });
    const callEnglish = createCaller({ session: loginTestUser(english).token });
    expect(
      (await callEnglish("GET", "/api/v1/search?q=groceries&type=budget")).body,
    ).toMatchObject({ items: [{ title: "Groceries", snippet: "Month" }] });
  });

  it("sends the kinds with an amount only to a caller that asks for them", async () => {
    const { call } = await member();
    const cost = {
      splitMode: "none",
      amountMinor: 5000,
      category: "groceries",
    };
    await call("POST", "/api/v1/costs", {
      json: { ...cost, title: "Lebensmittelladen", date: "2026-06-01" },
    });
    await call("POST", "/api/v1/cost-recurrences", {
      json: {
        ...cost,
        title: "Lebensmittelabo",
        frequency: "monthly",
        startDate: "2050-01-01",
      },
    });
    await call("POST", "/api/v1/cost-budgets", {
      json: { category: "groceries", period: "month", amountMinor: 60000 },
    });
    const types = async (query: string) =>
      (
        (await call("GET", `/api/v1/search?${query}`)).body as {
          items: { type: string }[];
        }
      ).items.map((i) => i.type);
    // an app up to 1.3.0 counts hits of kinds it does not know, and shows nothing for them
    for (const q of ["lebensmittel", "lebensmitel"]) {
      expect(await types(`q=${q}`), q).toEqual([]);
      expect(await types(`q=${q}&costs=false`), q).toEqual([]);
    }
    await call("POST", "/api/v1/rooms", {
      json: { name: "Lebensmittellager" },
    });
    expect(await types("q=lebensmittel&limit=1")).toEqual(["room"]);
    for (const type of ["cost", "recurring_cost", "budget"]) {
      expect(await types(`q=lebensmittel&type=${type}`)).toEqual([type]);
    }
  });

  it("validates the query", async () => {
    const { call } = await member();
    for (const query of [
      "",
      "?q=",
      "?q=%20",
      "?q=x&type=user",
      "?q=x&limit=0",
      "?q=x&costs=yes",
      "?q=x&limit=51",
      `?q=${"x".repeat(101)}`,
    ]) {
      const r = await call("GET", `/api/v1/search${query}`);
      expect([query, r.res.status, errorCode(r)]).toEqual([
        query,
        400,
        "invalid_request",
      ]);
    }
  });

  it("odd characters are answered, not crashed on", async () => {
    const { call } = await member();
    for (const q of [
      '"',
      "*",
      "AND",
      "'; DROP TABLE users; --",
      "(",
      "%",
      "ü",
      "名前",
    ]) {
      const r = await call("GET", `/api/v1/search?q=${encodeURIComponent(q)}`);
      expect([q, r.res.status]).toEqual([q, 200]);
    }
  });

  it("never returns secret text, in titles or snippets", async () => {
    const { call } = await member();
    const SECRET = "geheimcode-4711";
    await call("POST", "/api/v1/pages", {
      json: {
        title: "Tresor",
        bodyMd: `Öffentlich\n\n:::secret\n${SECRET}\n:::`,
      },
    });
    await call("POST", "/api/v1/assets", {
      json: { name: "Safe", notes: `Bekannt\n:::secret\n${SECRET}\n:::` },
    });
    await call("POST", "/api/v1/rooms", {
      json: { name: "Keller", notes: `Hinweis\n\n:::secret\n${SECRET}\n:::` },
    });
    for (const q of [
      SECRET,
      "geheimcode",
      "tresor",
      "safe",
      "keller",
      "öffentlich",
      "bekannt",
      "hinweis",
    ]) {
      const r = await call("GET", `/api/v1/search?q=${encodeURIComponent(q)}`);
      expect(JSON.stringify(r.body), q).not.toContain(SECRET);
    }
    expect(
      (
        (await call("GET", `/api/v1/search?q=${SECRET}`)).body as {
          items: unknown[];
        }
      ).items,
    ).toEqual([]);
  });

  it("works with a read token through the typed client", async () => {
    const { user, call } = await member();
    await call("POST", "/api/v1/rooms", { json: { name: "Waschküche" } });
    const { token } = createTestToken(user, { scopes: ["read"] });
    const api = createApiClient(createInProcessFetch({ bearer: token }));
    const result = await api.call(endpoints.search, { query: { q: "wasch" } });
    expect(result.items).toMatchObject([{ type: "room", title: "Waschküche" }]);
    const none = createApiClient(
      createInProcessFetch({
        bearer: createTestToken(user, { scopes: ["write"] }).token,
      }),
    );
    await expect(
      none.call(endpoints.search, { query: { q: "wasch" } }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });
});
