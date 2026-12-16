import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createCaller } from "#lib/testing/api.ts";
import { createTestUser, loginTestUser } from "#lib/testing/auth.ts";
import { today } from "#lib/testing/dates.ts";
import { useTestDB } from "#lib/testing/db.ts";
import * as markdown from "#lib/server/docs/markdown.ts";
import { shutdownMarkdownWorkers } from "#lib/server/docs/markdown-runner.ts";
import { clearNoteCache } from "#lib/server/docs/note-html.ts";

const SOURCE = "**fett**\n<script>alert(1)</script>\n[x](javascript:alert(2))";

type Call = ReturnType<typeof createCaller>;
type Json = Record<string, unknown>;

function expectRendered(value: unknown) {
  expect(typeof value).toBe("string");
  const html = value as string;
  expect(html).toContain("<strong>fett</strong>");
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toMatch(/<script/i);
  expect(html).not.toMatch(/href="javascript:/i);
  expect(html).not.toMatch(/\son[a-z]+=/i);
}

describe("Markdown notes and descriptions", () => {
  useTestDB();
  beforeEach(() => clearNoteCache());
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => shutdownMarkdownWorkers());

  async function setup() {
    const user = await createTestUser();
    const call = createCaller({ session: loginTestUser(user).token });
    const json = async (call2: Promise<{ body: unknown }>) =>
      (await call2).body as Json;
    const asset = async (name = "Geschirrspüler", kind = "device") =>
      (await json(call("POST", "/api/v1/assets", { json: { name, kind } })))
        .id as string;
    return { call, json, asset };
  }

  async function bothWays(
    call: Call,
    create: Promise<{ res: { status: number }; body: unknown }>,
    path: (record: Json) => string,
    field: string,
  ) {
    const created = await create;
    expect(created.res.status).toBeLessThan(300);
    const record = created.body as Json;
    expectRendered(record[field]);
    const read = (await call("GET", path(record))).body as Json;
    expectRendered(read[field]);
    return { record, read };
  }

  it("rooms", async () => {
    const { call } = await setup();
    const { record } = await bothWays(
      call,
      call("POST", "/api/v1/rooms", { json: { name: "Bad", notes: SOURCE } }),
      (r) => `/api/v1/rooms/${r.id}`,
      "notesHtml",
    );
    expect(record.notes).toBe(SOURCE);
    const patched = (
      await call("PATCH", `/api/v1/rooms/${record.id}`, {
        json: { notes: "kein **Markdown**?" },
      })
    ).body as Json;
    expect(patched.notesHtml).toBe("<p>kein <strong>Markdown</strong>?</p>\n");
    const list = (await call("GET", "/api/v1/rooms")).body as {
      items: Json[];
    };
    expect(list.items[0]).not.toHaveProperty("notesHtml");
  });

  it("leaves the field out when there is no text", async () => {
    const { call } = await setup();
    const none = (
      await call("POST", "/api/v1/rooms", { json: { name: "Flur" } })
    ).body as Json;
    expect(none.notes).toBeNull();
    expect(none).not.toHaveProperty("notesHtml");
    const blank = (
      await call("POST", "/api/v1/defects", {
        json: { title: "Riss", descriptionMd: "   \n" },
      })
    ).body as Json;
    expect(blank).not.toHaveProperty("descriptionHtml");
    expect(blank).not.toHaveProperty("resolutionHtml");
  });

  it("contacts", async () => {
    const { call } = await setup();
    const { read } = await bothWays(
      call,
      call("POST", "/api/v1/contacts", {
        json: { name: "Muster Sanitär AG", notes: SOURCE },
      }),
      (r) => `/api/v1/contacts/${r.id}`,
      "notesHtml",
    );
    expect(read).toHaveProperty("assets");
    const list = (await call("GET", "/api/v1/contacts")).body as {
      items: Json[];
    };
    expect(list.items[0]).not.toHaveProperty("notesHtml");
  });

  it("parts", async () => {
    const { call } = await setup();
    await bothWays(
      call,
      call("POST", "/api/v1/parts", {
        json: { name: "Filter", notes: SOURCE },
      }),
      (r) => `/api/v1/parts/${r.id}`,
      "notesHtml",
    );
  });

  it("insurance policies", async () => {
    const { call } = await setup();
    await bothWays(
      call,
      call("POST", "/api/v1/insurance-policies", {
        json: {
          title: "Hausrat Muster",
          premiumMinor: 48_000,
          startDate: "2026-01-01",
          notes: SOURCE,
        },
      }),
      (r) => `/api/v1/insurance-policies/${r.id}`,
      "notesHtml",
    );
    const list = (await call("GET", "/api/v1/insurance-policies")).body as {
      items: Json[];
    };
    expect(list.items[0]).not.toHaveProperty("notesHtml");
  });

  it("cost entries", async () => {
    const { call } = await setup();
    const { record } = await bothWays(
      call,
      call("POST", "/api/v1/costs", {
        json: {
          title: "Reparatur",
          amountMinor: 12_050,
          category: "repair",
          notes: SOURCE,
        },
      }),
      (r) => `/api/v1/costs/${r.id}`,
      "notesHtml",
    );
    const list = (await call("GET", "/api/v1/costs")).body as {
      items: Json[];
    };
    expect(list.items[0]).not.toHaveProperty("notesHtml");
    const reviewed = (await call("POST", `/api/v1/costs/${record.id}/review`))
      .body as Json;
    expectRendered(reviewed.notesHtml);
  });

  it("recurring costs", async () => {
    const { call } = await setup();
    await bothWays(
      call,
      call("POST", "/api/v1/cost-recurrences", {
        json: {
          title: "Miete",
          amountMinor: 150_000,
          category: "other",
          frequency: "monthly",
          startDate: today(40),
          splitMode: "none",
          notes: SOURCE,
        },
      }),
      (r) => `/api/v1/cost-recurrences/${r.id}`,
      "notesHtml",
    );
  });

  it("assets and the vehicle details", async () => {
    const { call, asset } = await setup();
    const id = await asset();
    const patched = (
      await call("PATCH", `/api/v1/assets/${id}`, { json: { notes: SOURCE } })
    ).body as Json;
    expectRendered(patched.notesHtml);
    expectRendered(
      ((await call("GET", `/api/v1/assets/${id}`)).body as Json).notesHtml,
    );
    const list = (await call("GET", "/api/v1/assets")).body as {
      items: Json[];
    };
    expect(list.items[0]).not.toHaveProperty("notesHtml");

    const car = await asset("Familienauto", "vehicle");
    const put = (
      await call("PUT", `/api/v1/assets/${car}/vehicle`, {
        json: { notes: SOURCE },
      })
    ).body as Json;
    expectRendered(put.notesHtml);
    expectRendered(
      ((await call("GET", `/api/v1/assets/${car}/vehicle`)).body as Json)
        .notesHtml,
    );
  });

  it("defects: description, resolution and the notes of the timeline", async () => {
    const { call } = await setup();
    const created = (
      await call("POST", "/api/v1/defects", {
        json: { title: "Riss", descriptionMd: SOURCE },
      })
    ).body as Json;
    expectRendered(created.descriptionHtml);
    expect(created).not.toHaveProperty("resolutionHtml");

    const fixed = (
      await call("POST", `/api/v1/defects/${created.id}/status`, {
        json: { status: "fixed", note: SOURCE },
      })
    ).body as Json;
    await call("PATCH", `/api/v1/defects/${created.id}`, {
      json: { resolutionMd: SOURCE },
    });
    expectRendered(fixed.descriptionHtml);

    const detail = (await call("GET", `/api/v1/defects/${created.id}`))
      .body as Json;
    expectRendered(detail.descriptionHtml);
    expectRendered(detail.resolutionHtml);

    await call("POST", `/api/v1/defects/${created.id}/events`, {
      json: { type: "correspondence", bodyMd: SOURCE },
    });
    const timeline = (
      await call("GET", `/api/v1/defects/${created.id}/timeline`)
    ).body as { items: Json[] };
    const withNote = timeline.items.filter((i) => i.bodyMd === SOURCE);
    expect(withNote).toHaveLength(2);
    for (const item of withNote) expectRendered(item.bodyHtml);
    const created2 = timeline.items.find((i) => i.type === "created");
    expect(created2).not.toHaveProperty("bodyHtml");

    const list = (await call("GET", "/api/v1/defects")).body as {
      items: Json[];
    };
    expect(list.items[0]).not.toHaveProperty("descriptionHtml");
  });

  it("tasks", async () => {
    const { call } = await setup();
    const created = (
      await call("POST", "/api/v1/tasks", {
        json: {
          title: "Filter wechseln",
          descriptionMd: SOURCE,
          trigger: { v: 1, type: "one_off", date: "2099-01-01" },
        },
      })
    ).body as Json;
    expectRendered(created.descriptionHtml);
    const detail = (await call("GET", `/api/v1/tasks/${created.id}`))
      .body as Json;
    expectRendered(detail.descriptionHtml);
    expect(detail).toHaveProperty("preparations");
    const list = (await call("GET", "/api/v1/tasks")).body as {
      items: Json[];
    };
    expect(list.items[0]).not.toHaveProperty("descriptionHtml");
  });

  it("appointments", async () => {
    const { call } = await setup();
    const { record } = await bothWays(
      call,
      call("POST", "/api/v1/appointments", {
        json: {
          title: "Kaminfeger",
          startsAt: "2030-03-12T08:00:00.000Z",
          endsAt: "2030-03-12T09:30:00.000Z",
          notes: SOURCE,
        },
      }),
      (r) => `/api/v1/appointments/${r.id}`,
      "notesHtml",
    );
    const done = (
      await call("POST", `/api/v1/appointments/${record.id}/complete`, {
        json: {},
      })
    ).body as { appointment: Json };
    expectRendered(done.appointment.notesHtml);
  });

  it("service log entries", async () => {
    const { call, asset } = await setup();
    const id = await asset();
    const { record } = await bothWays(
      call,
      call("POST", `/api/v1/assets/${id}/service-log`, {
        json: { title: "Entkalkt", descriptionMd: SOURCE },
      }),
      (r) => `/api/v1/assets/${id}/service-log/${r.id}`,
      "descriptionHtml",
    );
    const list = (await call("GET", `/api/v1/assets/${id}/service-log`))
      .body as {
      items: Json[];
    };
    expect(list.items).toHaveLength(1);
    expectRendered(list.items[0]!.descriptionHtml);
    const all = (await call("GET", "/api/v1/service-log")).body as {
      items: Json[];
    };
    expect(all.items[0]).not.toHaveProperty("descriptionHtml");
    expect(record.descriptionMd).toBe(SOURCE);
  });

  it("asset notes", async () => {
    const { call, asset } = await setup();
    const id = await asset();
    const created = (
      await call("POST", `/api/v1/assets/${id}/notes`, {
        json: { body: SOURCE },
      })
    ).body as Json;
    expectRendered(created.bodyHtml);
    const list = (await call("GET", `/api/v1/assets/${id}/notes`)).body as {
      items: Json[];
    };
    expectRendered(list.items[0]!.bodyHtml);
    const patched = (
      await call("PATCH", `/api/v1/asset-notes/${created.id}`, {
        json: { status: "resolved" },
      })
    ).body as Json;
    expectRendered(patched.bodyHtml);
    const converted = (
      await call("POST", `/api/v1/asset-notes/${created.id}/to-defect`)
    ).body as { note: Json; defect: Json };
    expectRendered(converted.note.bodyHtml);
  });

  it("fuel log entries and tire sets of a vehicle", async () => {
    const { call, asset } = await setup();
    const car = await asset("Familienauto", "vehicle");
    const fill = (
      await call("POST", `/api/v1/assets/${car}/fuel-logs`, {
        json: {
          date: today(-3),
          odometer: 80_000,
          quantity: 41.2,
          amountMinor: 7_416,
          notes: SOURCE,
        },
      })
    ).body as Json;
    expectRendered(fill.notesHtml);
    const fills = (await call("GET", `/api/v1/assets/${car}/fuel-logs`))
      .body as {
      items: Json[];
    };
    expectRendered(fills.items[0]!.notesHtml);
    expectRendered(
      ((await call("GET", `/api/v1/fuel-logs/${fill.id}`)).body as Json)
        .notesHtml,
    );

    const set = (
      await call("POST", `/api/v1/assets/${car}/tire-sets`, {
        json: { season: "winter", notes: SOURCE },
      })
    ).body as Json;
    expectRendered(set.notesHtml);
    const sets = (await call("GET", `/api/v1/assets/${car}/tire-sets`))
      .body as {
      items: Json[];
    };
    expectRendered(sets.items[0]!.notesHtml);
    const mounted = (
      await call("POST", `/api/v1/assets/${car}/tire-sets/${set.id}/mount`, {
        json: {},
      })
    ).body as Json;
    expectRendered(mounted.notesHtml);
  });

  it("falls back to the escaped text and never fails the request when the renderer is down", async () => {
    const { call } = await setup();
    const room = (
      await call("POST", "/api/v1/rooms", {
        json: { name: "Keller", notes: "**laut** <b>x</b>\nzweite Zeile" },
      })
    ).body as Json;
    clearNoteCache();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const spy = vi
      .spyOn(markdown, "renderMarkdownAsync")
      .mockRejectedValue(new markdown.MarkdownError("unavailable"));
    const res = await call("GET", `/api/v1/rooms/${room.id}`);
    expect(res.res.status).toBe(200);
    expect((res.body as Json).notesHtml).toBe(
      "<p>**laut** &lt;b&gt;x&lt;/b&gt;<br />zweite Zeile</p>\n",
    );
    expect((res.body as Json).notes).toBe("**laut** <b>x</b>\nzweite Zeile");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    const again = (await call("GET", `/api/v1/rooms/${room.id}`)).body as Json;
    expect(again.notesHtml).toBe(
      "<p><strong>laut</strong> &lt;b&gt;x&lt;/b&gt;<br />zweite Zeile</p>\n",
    );
    expect(again.notesHtml).toContain("<strong>");
  });

  it("answers a list with plain text for the notes after one that is too complex, and renders them in the next request", async () => {
    const { call } = await setup();
    const assetId = (
      await call("POST", "/api/v1/assets", {
        json: { name: "Notizen-Gerät", kind: "device" },
      })
    ).body as Json;
    for (const body of ["**erste**", "langsam", "**dritte**"]) {
      await call("POST", `/api/v1/assets/${assetId.id}/notes`, {
        json: { body },
      });
    }
    clearNoteCache();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const spy = vi
      .spyOn(markdown, "renderMarkdownAsync")
      .mockImplementation(async (md) => {
        if (md === "langsam") throw new markdown.MarkdownError("too_complex");
        return `<p>gerendert ${md}</p>\n`;
      });
    const listed = (
      await call("GET", `/api/v1/assets/${assetId.id}/notes?status=all`)
    ).body as { items: Json[] };
    const byBody = Object.fromEntries(
      listed.items.map((note) => [note.body, note.bodyHtml]),
    );
    expect(byBody).toEqual({
      "**dritte**": "<p>gerendert **dritte**</p>\n",
      langsam: "<p>langsam</p>\n",
      "**erste**": "<p>**erste**</p>\n",
    });
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
    const again = (
      await call("GET", `/api/v1/assets/${assetId.id}/notes?status=all`)
    ).body as { items: Json[] };
    expect(again.items.map((note) => note.bodyHtml)).toEqual([
      "<p>gerendert **dritte**</p>\n",
      "<p>langsam</p>\n",
      "<p><strong>erste</strong></p>\n",
    ]);
  });

  it("renders a text once for repeated reads", async () => {
    const { call } = await setup();
    const room = (
      await call("POST", "/api/v1/rooms", {
        json: { name: "Dach", notes: "**einmal**" },
      })
    ).body as Json;
    const spy = vi.spyOn(markdown, "renderMarkdownAsync");
    for (let i = 0; i < 3; i += 1) {
      await call("GET", `/api/v1/rooms/${room.id}`);
    }
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
