import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAssetRequestSchema } from "#lib/api/schemas/assets.ts";
import { createPageRequestSchema } from "#lib/api/schemas/docs.ts";
import {
  createAsset,
  deleteAsset,
  updateAsset,
} from "#lib/server/assets/assets.ts";
import { assets, rooms, tasks } from "#lib/server/db.ts";
import { shutdownMarkdownWorkers } from "#lib/server/docs/markdown-runner.ts";
import { createCostRecurrenceRequestSchema } from "#lib/api/schemas/cost-recurrences.ts";
import {
  createCostRequestSchema,
  updateCostRequestSchema,
} from "#lib/api/schemas/costs.ts";
import { createCost, deleteCost, updateCost } from "#lib/server/costs/costs.ts";
import {
  createCostRecurrence,
  deleteCostRecurrence,
} from "#lib/server/costs/recurrences.ts";
import { createContactRequestSchema } from "#lib/api/schemas/contacts.ts";
import { createDefectRequestSchema } from "#lib/api/schemas/defects.ts";
import { createHintRequestSchema } from "#lib/api/schemas/hints.ts";
import { createPartRequestSchema } from "#lib/api/schemas/parts.ts";
import {
  createContact,
  deleteContact,
  updateContact,
} from "#lib/server/contacts/contacts.ts";
import {
  createDefect,
  deleteDefect,
  updateDefect,
} from "#lib/server/defects/defects.ts";
import { createHint, deleteHint, updateHint } from "#lib/server/hints/hints.ts";
import { createPart, deletePart, updatePart } from "#lib/server/parts/parts.ts";
import { createPage, deletePage, updatePage } from "#lib/server/docs/pages.ts";
import { createRoom, deleteRoom, updateRoom } from "#lib/server/rooms/rooms.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt, makeTask } from "#lib/testing/domain.ts";
import { ftsExpression, search, searchRefs } from "./search";
import { deleteTask, updateTask } from "#lib/server/tasks/tasks.ts";

const SECRET = "tresor-code-4711";

afterEach(() => shutdownMarkdownWorkers());

describe("ftsExpression", () => {
  it.each([
    ["Heizung", '"heizung"*'],
    ["  Heizung   Keller ", '"heizung"* AND "keller"*'],
    [
      "Küche-Boiler 2000",
      '("küche"* AND "boiler"* AND "2000"*) OR "kücheboiler2000"*',
    ],
    ['a" OR "b', '"a"* AND "or"* AND "b"*'],
    ["NEAR(x y) AND -z *", '"near"* AND "x"* AND "y"* AND "and"* AND "z"*'],
    ["col:value", '"col"* AND ("value"* OR "valü"*)'],
    ["Kueche", '("kueche"* OR "küche"*)'],
    ["kuechenfeuer", '("kuechenfeuer"* OR "küchenfeuer"*)'],
    ["Bauer", '"bauer"*'],
    ["Mueller Oel", '("mueller"* OR "müller"*) AND ("oel"* OR "öl"*)'],
    ["SN 12-345", '("sn"* AND "12"* AND "345"*) OR "sn12345"*'],
    ["2 l", '"2"* AND "l"*'],
  ])("%j -> %s", (input, expected) => {
    expect(ftsExpression(input)).toBe(expected);
  });

  it("returns null when there is nothing to search for and caps the number of words", () => {
    expect(ftsExpression("")).toBeNull();
    expect(ftsExpression('"*()-:^')).toBeNull();
    expect(ftsExpression("a b c d e f g h i j")!.split(" AND ")).toHaveLength(
      8,
    );
    expect(ftsExpression("x".repeat(500))!.length).toBeLessThan(80);
  });
});

describe("search", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);
  let userId: string | undefined;
  beforeEach(() => {
    userId = undefined;
  });
  const page = async (input: Record<string, unknown>) => {
    userId ??= (await createTestUser()).id;
    return createPage(ctx(), createPageRequestSchema.parse(input), userId!);
  };
  const asset = (input: Record<string, unknown>) =>
    createAsset(ctx(), createAssetRequestSchema.parse(input));
  const find = (q: string, extra: Record<string, unknown> = {}) =>
    search(ctx(), { q, limit: 20, costs: true, ...extra });

  it("finds pages, assets, rooms and tasks with typed hits, urls and plain snippets", async () => {
    const p = await page({
      title: "Heizung entlüften",
      bodyMd: "Das Ventil im **Keller** öffnen",
    });
    const a = asset({
      name: "Heizkessel",
      manufacturer: "Wärmetech",
      model: "HK-200",
      serialNumber: "SN-123",
      notes: "Heizung im Keller",
    });
    const plant = asset({
      kind: "plant",
      name: "Monstera Heizungsnähe",
      species: "Monstera",
    });
    const r = createRoom(ctx(), {
      name: "Heizungsraum",
      notes: "Kellertür klemmt",
    });
    const t = await makeTask(ctx(), {
      title: "Heizung warten",
      descriptionMd: "Jährlich den Kessel prüfen",
    });

    const hits = find("heizung");
    expect(hits.map((h) => `${h.type}:${h.id}`).sort()).toEqual(
      [
        `page:${p.id}`,
        `asset:${a.id}`,
        `asset:${plant.id}`,
        `room:${r.id}`,
        `task:${t.id}`,
      ].sort(),
    );
    const byType = Object.fromEntries(hits.map((h) => [h.id, h]));
    expect(byType[p.id]).toMatchObject({
      type: "page",
      title: "Heizung entlüften",
      url: `/docs/${p.slug}`,
    });
    expect(byType[a.id]!.url).toBe(`/assets/${a.id}`);
    expect(byType[plant.id]!.url).toBe(`/assets/${plant.id}`);
    expect(byType[r.id]!.url).toBe(`/rooms/${r.id}`);
    expect(byType[t.id]!.url).toBe(`/tasks/${t.id}`);
    expect(byType[p.id]!.snippet).toContain("Ventil im Keller");
    expect(byType[p.id]!.snippet).not.toContain("**");
  });

  it("finds an umlaut word typed without umlauts", async () => {
    const room = createRoom(ctx(), { name: "Küche" });
    const task = await makeTask(ctx(), { title: "Schränke ausmisten" });
    expect(find("kueche").map((h) => h.id)).toEqual([room.id]);
    expect(find("Küche").map((h) => h.id)).toEqual([room.id]);
    expect(find("schraenke").map((h) => h.id)).toEqual([task.id]);
  });

  describe("defects, contacts, parts and care hints", () => {
    const defect = (input: Record<string, unknown>) =>
      createDefect(
        ctx(),
        createDefectRequestSchema.parse({ title: "Riss", ...input }),
        null,
      );
    const contact = (input: Record<string, unknown>) =>
      createContact(
        ctx(),
        createContactRequestSchema.parse({ name: "Muster AG", ...input }),
      );
    const part = (input: Record<string, unknown>) =>
      createPart(
        ctx(),
        createPartRequestSchema.parse({ name: "Dichtung", ...input }),
        null,
      );
    const hint = (assetId: string, input: Record<string, unknown>) =>
      createHint(
        ctx(),
        assetId,
        createHintRequestSchema.parse({ title: "Tipp", ...input }),
      );

    it("finds them with the route of their detail page", async () => {
      const a = asset({ name: "Geschirrspüler" });
      const d = await defect({
        title: "Sprung im Parkett",
        descriptionMd: "Beim **Fenster** links",
        locationDetail: "Wohnzimmer, Ostseite",
      });
      const c = contact({
        name: "Kaminfeger Meier",
        company: "Russ und Funke GmbH",
        notes: "Kommt im Herbst",
      });
      const p = part({
        name: "Dichtungsring",
        partNumber: "DR-4711-X",
        supplier: "Ersatzteilhandel Nord",
        notes: "Passt auch beim Vorgängermodell",
      });
      const h = hint(a.id, {
        title: "Salz nachfüllen",
        bodyMd: "Regeneriersalz alle zwei Monate",
      });
      const urlOf = (q: string, type: string) => {
        const hits = find(q).filter((hit) => hit.type === type);
        expect(hits, `${type} for ${q}`).toHaveLength(1);
        return hits[0]!.url;
      };
      for (const q of ["parkett", "fenster", "ostseite"]) {
        expect(urlOf(q, "defect")).toBe(`/defects/${d.id}`);
      }
      for (const q of ["kaminfeger", "russ", "herbst"]) {
        expect(urlOf(q, "contact")).toBe(`/contacts/${c.id}`);
      }
      for (const q of [
        "dichtungsring",
        "DR-4711",
        "ersatzteilhandel",
        "vorgänger",
      ]) {
        expect(urlOf(q, "part")).toBe(`/parts/${p.id}`);
      }
      for (const q of ["salz", "regeneriersalz"]) {
        expect(urlOf(q, "asset_hint")).toBe(`/assets/${a.id}`);
      }
      expect(find("salz").find((hit) => hit.type === "asset_hint")!.id).toBe(
        h.id,
      );
      expect(find("parkett", { type: "defect" })).toHaveLength(1);
      expect(find("parkett", { type: "contact" })).toEqual([]);
    });

    it("never indexes a contact's phone, e-mail or address", () => {
      contact({
        name: "Elektro Blitz",
        phone: "044 123 45 67",
        email: "service@blitz-example.org",
        address: "Seestrasse 12, 8000 Beispielstadt",
        url: "https://blitz-example.org",
      });
      for (const q of ["044", "123", "blitz-example", "seestrasse", "8000"]) {
        expect(find(q, { type: "contact" }), q).toEqual([]);
      }
      expect(find("elektro", { type: "contact" })).toHaveLength(1);
    });

    it("cuts markdown and notes at the first block when they mention a secret", async () => {
      const a = asset({ name: "Tresor" });
      await defect({
        title: "Schloss klemmt",
        descriptionMd: `Sichtbar\n\n:::secret\nCode ${SECRET}\n:::`,
      });
      contact({
        name: "Schlüsseldienst",
        notes: `Erreichbar\n:::secret\n${SECRET}\n:::`,
      });
      part({ name: "Zylinder", notes: `Typ A\n::: secret\n${SECRET}` });
      hint(a.id, {
        title: "Öffnen",
        bodyMd: `Kurz\n:::secret\n${SECRET}\n:::`,
      });
      expect(find(SECRET)).toEqual([]);
      for (const q of ["sichtbar", "erreichbar", "typ", "kurz"]) {
        expect(find(q), q).toHaveLength(1);
      }
      expect(find("code")).toEqual([]);
    });

    it("follows edits, archiving and deletion", async () => {
      const a = asset({ name: "Boiler" });
      const d = await defect({ title: "Alt gefunden" });
      const c = contact({ name: "Alt Kontakt" });
      const p = part({ name: "Alt Teil" });
      const h = hint(a.id, { title: "Alt Tipp" });
      expect(find("alt")).toHaveLength(4);

      await updateDefect(ctx(), d.id, { title: "Neu gefunden" });
      updateContact(ctx(), c.id, { name: "Neu Kontakt" });
      updatePart(ctx(), p.id, { name: "Neu Teil" });
      updateHint(ctx(), h.id, { title: "Neu Tipp" });
      expect(find("alt")).toEqual([]);
      expect(find("neu")).toHaveLength(4);

      updatePart(ctx(), p.id, { archived: true });
      expect(find("neu").map((hit) => hit.type)).not.toContain("part");
      updatePart(ctx(), p.id, { archived: false });
      expect(find("neu").map((hit) => hit.type)).toContain("part");

      deleteDefect(ctx(), d.id);
      deleteContact(ctx(), c.id);
      deletePart(ctx(), p.id);
      deleteHint(ctx(), h.id);
      expect(find("neu")).toEqual([]);
    });

    it("drops hints with their asset", () => {
      const a = asset({ name: "Kaffeemaschine" });
      hint(a.id, { title: "Entkalken", bodyMd: "Alle drei Monate" });
      expect(find("entkalken")).toHaveLength(1);
      deleteAsset(ctx(), a.id);
      expect(find("entkalken")).toEqual([]);
    });
  });

  it("searches the documented asset fields", async () => {
    const a = asset({
      name: "Kessel",
      manufacturer: "Wärmetech",
      model: "HK-200",
      serialNumber: "SN-123456",
      notes: "hinten links",
    });
    for (const q of [
      "kessel",
      "wärmetech",
      "hk-200",
      "SN-123456",
      "hinten",
      "SN-12",
    ]) {
      expect(
        find(q).map((h) => h.id),
        q,
      ).toEqual([a.id]);
    }
    expect(find("unauffindbar")).toEqual([]);
  });

  it("finds a device by its barcode and by its serial number however it is written", () => {
    const a = asset({
      name: "Kessel",
      serialNumber: "SN 12-34.56/A",
      barcode: "2098765432109",
    });
    const ids = (q: string) => find(q).map((h) => h.id);
    for (const q of [
      "2098765432109",
      "20987654",
      "SN 12-34.56/A",
      "sn123456a",
      "SN1234",
    ]) {
      expect(ids(q), q).toEqual([a.id]);
    }

    updateAsset(ctx(), a.id, { barcode: "GTIN-77 01", serialNumber: null });
    for (const q of ["GTIN-77 01", "gtin7701"]) {
      expect(ids(q), q).toEqual([a.id]);
    }
    expect(ids("2098765432109")).toEqual([]);
    expect(ids("sn123456a")).toEqual([]);

    updateAsset(ctx(), a.id, { barcode: null });
    expect(ids("gtin7701")).toEqual([]);
  });

  it("finds a number stored without separators when it is typed with them", () => {
    const a = asset({
      name: "Kessel",
      serialNumber: "SN12345",
      barcode: "2098765432109",
    });
    for (const q of [
      "SN 12-345",
      "sn-12345",
      "2 098765 432109",
      "2 098765",
      "2098-7654-3210-9",
    ]) {
      expect(
        find(q).map((h) => h.id),
        q,
      ).toEqual([a.id]);
    }
    expect(find("SN 12-346")).toEqual([]);
  });

  it("combines a word that may stand for an umlaut with other words", () => {
    const a = asset({ name: "Küchenfilter blau", manufacturer: "Muster" });
    for (const q of ["kuechenfilter muster", "muster kuechen", "blau kueche"]) {
      expect(
        find(q).map((h) => h.id),
        q,
      ).toEqual([a.id]);
    }
    expect(find("kuechenfilter rot")).toEqual([]);
  });

  describe("words inside of others and typos", () => {
    const titles = (q: string, extra: Record<string, unknown> = {}) =>
      find(q, extra).map((h) => h.title);

    it("finds a word inside a compound, after the words that begin with it", async () => {
      await makeTask(ctx(), { title: "Winterreifen aufziehen" });
      await makeTask(ctx(), { title: "Reifendruck prüfen" });
      createRoom(ctx(), { name: "Vorratskammer" });
      expect(titles("reifen")).toEqual([
        "Reifendruck prüfen",
        "Winterreifen aufziehen",
      ]);
      expect(titles("reifen", { limit: 1 })).toEqual(["Reifendruck prüfen"]);
      expect(titles("kammer")).toEqual(["Vorratskammer"]);
      expect(titles("rats")).toEqual(["Vorratskammer"]);
    });

    it("wants every word, wherever each of them is", async () => {
      await makeTask(ctx(), {
        title: "Winterreifen aufziehen",
        descriptionMd: "Im Kellerabteil",
      });
      expect(titles("reifen keller")).toHaveLength(1);
      expect(titles("abteil reifen")).toHaveLength(1);
      expect(titles("abteil sommer")).toEqual([]);
    });

    it("finds an umlaut inside a compound, typed without it", () => {
      createRoom(ctx(), { name: "Teeküche" });
      expect(titles("kueche")).toEqual(["Teeküche"]);
      expect(titles("küche")).toEqual(["Teeküche"]);
      expect(titles("kuche")).toEqual(["Teeküche"]);
    });

    it("does not look for a word of two letters or a short number inside of others", () => {
      asset({ name: "Kontrolllampe", serialNumber: "X8123" });
      expect(titles("ol")).toEqual([]);
      expect(titles("812")).toEqual([]);
      expect(titles("8123")).toEqual(["Kontrolllampe"]);
    });

    it("finds the end of a number, however it is written", () => {
      asset({ name: "Kessel", barcode: "2098765432109" });
      expect(titles("5432109")).toEqual(["Kessel"]);
      expect(titles("5432 109")).toEqual(["Kessel"]);
    });

    it("forgives a typo when the word is nowhere, in a compound too", async () => {
      await makeTask(ctx(), { title: "Winterreifen aufziehen" });
      asset({ name: "Geschirrspüler" });
      for (const q of ["winterriefen", "reiffen", "aufzihen reifen"]) {
        expect(titles(q), q).toEqual(["Winterreifen aufziehen"]);
      }
      for (const q of ["geschirspüler", "Geschirspuehler", "spüller"]) {
        expect(titles(q), q).toEqual(["Geschirrspüler"]);
      }
    });

    it("does not take a word that exists for a typo", async () => {
      asset({ name: "Golf" });
      asset({ name: "Gold" });
      expect(titles("golf")).toEqual(["Golf"]);
      expect(titles("golw").sort()).toEqual(["Gold", "Golf"]);
    });

    it("never forgives a typo in a number", () => {
      asset({ name: "Kessel", serialNumber: "SN12345678" });
      expect(titles("SN12345679")).toEqual([]);
    });

    it("leads from a page's filter to the same pages", async () => {
      const p = await page({ title: "Privathaftpflicht", bodyMd: "kurz" });
      expect(searchRefs(ctx(), "page", "haftpflicht")).toEqual([p.id]);
      expect(searchRefs(ctx(), "page", "haftplicht")).toEqual([p.id]);
    });

    it("forgets a word with the last thing that had it", () => {
      const a = asset({ name: "Winterreifen" });
      expect(titles("reifen")).toHaveLength(1);
      deleteAsset(ctx(), a.id);
      expect(titles("reifen")).toEqual([]);
      expect(titles("reiffen")).toEqual([]);
    });
  });

  describe("costs", () => {
    const cost = (input: Record<string, unknown>) =>
      createCost(
        ctx(),
        createCostRequestSchema.parse({
          title: "Einkauf",
          date: "2026-06-10",
          amountMinor: 1250,
          category: "groceries",
          splitMode: "none",
          ...input,
        }),
        null,
      );

    it("finds an entry by title, payee and notes, with its amount and day", () => {
      const c = cost({
        title: "Wochenmarkt",
        payee: "Gemüsehof Muster",
        notes: "Vorrat für **Gäste**",
      });
      for (const q of [
        "wochenmarkt",
        "markt",
        "gemüse",
        "gaeste",
        "wochemarkt",
      ]) {
        expect(find(q), q).toEqual([
          {
            type: "cost",
            id: c.id,
            title: "Wochenmarkt",
            snippet: expect.stringContaining("Gemüsehof Muster"),
            url: `/costs/${c.id}`,
            cost: { amountMinor: 1250, currency: "CHF", date: "2026-06-10" },
          },
        ]);
      }
    });

    it("lists entries the newest first, after everything else and with a limit of their own", () => {
      for (const day of ["01", "03", "02"]) {
        cost({ title: "Strom", date: `2026-05-${day}` });
      }
      createRoom(ctx(), { name: "Raum für Strom" });
      createRoom(ctx(), { name: "Stromkasten" });
      const hits = find("strom", { limit: 2 });
      expect(hits.map((h) => h.type)).toEqual(["room", "room", "cost", "cost"]);
      expect(hits.slice(2).map((h) => h.cost?.date)).toEqual([
        "2026-05-03",
        "2026-05-02",
      ]);
      expect(find("strom", { type: "cost" })).toHaveLength(3);
      expect(find("strom", { type: "room" })).toHaveLength(2);
    });

    it("follows edits and deletion, and keeps secrets out", () => {
      const c = cost({
        title: "Alt",
        notes: `Tresor\n:::secret\n${SECRET}\n:::`,
      });
      expect(find("tresor")).toHaveLength(1);
      expect(find(SECRET)).toEqual([]);
      updateCost(ctx(), c.id, updateCostRequestSchema.parse({ title: "Neu" }));
      expect(find("alt")).toEqual([]);
      expect(find("neu")).toHaveLength(1);
      deleteCost(ctx(), c.id);
      expect(find("neu")).toEqual([]);
    });

    it("finds a recurring cost with its amount and its page", () => {
      const r = createCostRecurrence(
        ctx(),
        createCostRecurrenceRequestSchema.parse({
          title: "Internetanschluss",
          payee: "Provider Muster",
          amountMinor: 4900,
          category: "subscriptions",
          frequency: "monthly",
          startDate: "2030-01-01",
          splitMode: "none",
        }),
        null,
      );
      for (const q of ["anschluss", "provider"]) {
        expect(find(q), q).toEqual([
          {
            type: "recurring_cost",
            id: r.id,
            title: "Internetanschluss",
            snippet: expect.any(String),
            url: `/costs/recurring/${r.id}`,
            cost: { amountMinor: 4900, currency: "CHF", date: null },
          },
        ]);
      }
      deleteCostRecurrence(ctx(), r.id);
      expect(find("anschluss")).toEqual([]);
    });
  });

  it("matches word prefixes, all words, ignoring case and diacritics", async () => {
    const a = asset({ name: "Waschmaschine", notes: "Schleudern Ablaufpumpe" });
    expect(find("wasch").map((h) => h.id)).toEqual([a.id]);
    expect(find("WASCHMASCHINE schleud").map((h) => h.id)).toEqual([a.id]);
    expect(find("waschmaschine fernseher")).toEqual([]);
    const kueche = createRoom(ctx(), { name: "Küche" });
    expect(find("kuche").map((h) => h.id)).toEqual([kueche.id]);
    expect(find("KÜCHE").map((h) => h.id)).toEqual([kueche.id]);
  });

  it("ranks title matches above body matches", async () => {
    const body = await page({
      title: "Anleitung",
      bodyMd: "Alles über den Thermostat",
    });
    const title = await page({ title: "Thermostat", bodyMd: "kurz" });
    expect(find("thermostat").map((h) => h.id)).toEqual([title.id, body.id]);
    expect(searchRefs(ctx(), "page", "thermostat")).toEqual([
      title.id,
      body.id,
    ]);
  });

  it("filters by type and limits the number of hits", async () => {
    for (const name of ["Lampe A", "Lampe B", "Lampe C"]) asset({ name });
    createRoom(ctx(), { name: "Lampenraum" });
    expect(find("lampe", { type: "room" }).map((h) => h.type)).toEqual([
      "room",
    ]);
    expect(find("lampe", { type: "asset" })).toHaveLength(3);
    expect(find("lampe", { limit: 2 })).toHaveLength(2);
  });

  it("is safe against query syntax", async () => {
    asset({ name: "Normal" });
    for (const q of [
      '"',
      "AND",
      "NEAR(",
      "a OR",
      "*",
      "name:x",
      "'; DROP TABLE assets; --",
      "\\",
      "()",
    ]) {
      expect(() => find(q), q).not.toThrow();
    }
    expect(test.db.select().from(assets).all()).toHaveLength(1);
  });

  describe("secrets", () => {
    it("never indexes secret blocks of pages", async () => {
      const p = await page({
        title: "WLAN",
        bodyMd: `Netzwerk Zuhause\n\n:::secret\nPasswort ${SECRET}\n:::\n\nDanach geht es weiter`,
      });
      expect(find(SECRET)).toEqual([]);
      expect(find("passwort")).toEqual([]);
      expect(find("weiter").map((h) => h.id)).toEqual([p.id]);
      for (const hit of find("netzwerk"))
        expect(hit.snippet).not.toContain(SECRET);
    });

    it("cuts free text of assets, rooms and tasks at the first block when it mentions a secret", async () => {
      const a = asset({
        name: "Router",
        notes: `Steht im Flur\n\n:::secret\nPIN ${SECRET}\n:::\n\nnach dem Block`,
      });
      const r = createRoom(ctx(), {
        name: "Büro",
        notes: `Offen\n\n::: secret\n${SECRET}\n:::`,
      });
      const t = await makeTask(ctx(), {
        title: "Zugang prüfen",
        descriptionMd: `Prüfen\n\n> :::secret\n> ${SECRET}`,
      });
      for (const id of [a.id, r.id, t.id]) expect(id).toBeTruthy();
      expect(find(SECRET)).toEqual([]);
      expect(find("pin")).toEqual([]);
      expect(find("flur").map((h) => h.id)).toEqual([a.id]);
      expect(find("offen").map((h) => h.id)).toEqual([r.id]);
      expect(find("prüfen").map((h) => h.type)).toContain("task");
      for (const hit of [
        ...find("router"),
        ...find("büro"),
        ...find("zugang"),
      ]) {
        expect(hit.snippet).not.toContain(SECRET);
      }
    });

    it("text without a secret keeps its blocks searchable", async () => {
      const a = asset({
        name: "Boiler",
        notes: "Vor\n\n:::warning\nHeiss nach dem Duschen\n:::\n\nEnde",
      });
      expect(find("heiss").map((h) => h.id)).toEqual([a.id]);
    });

    it("a secret added later disappears from the index", async () => {
      const a = asset({ name: "Safe", notes: `Code ${SECRET}` });
      expect(find(SECRET)).toHaveLength(1);
      updateAsset(ctx(), a.id, { notes: `Code\n:::secret\n${SECRET}\n:::` });
      expect(find(SECRET)).toEqual([]);
    });
  });

  describe("the index follows the data", () => {
    it("updates on edit and drops deleted and archived entries", async () => {
      const a = asset({ name: "Alt" });
      const r = createRoom(ctx(), { name: "Altraum" });
      const t = await makeTask(ctx(), { title: "Alte Aufgabe" });
      const p = await page({ title: "Alte Seite" });
      expect(find("alt")).toHaveLength(4);

      updateAsset(ctx(), a.id, { name: "Neu" });
      updateRoom(ctx(), r.id, { name: "Neuraum" });
      await updateTask(ctx(), t.id, { title: "Neue Aufgabe" });
      await updatePage(ctx(), p.slug, { rev: 1, title: "Neue Seite" }, userId!);
      expect(find("alt")).toEqual([]);
      expect(find("neu")).toHaveLength(4);

      updateAsset(ctx(), a.id, { archived: true });
      await updateTask(ctx(), t.id, { archived: true });
      await updatePage(ctx(), p.slug, { rev: 2, archived: true }, userId!);
      expect(find("neu").map((h) => h.type)).toEqual(["room"]);
      updateAsset(ctx(), a.id, { archived: false });
      expect(
        find("neu")
          .map((h) => h.type)
          .sort(),
      ).toEqual(["asset", "room"]);

      deleteAsset(ctx(), a.id);
      deleteRoom(ctx(), r.id);
      deleteTask(ctx(), t.id);
      deletePage(ctx(), p.slug);
      expect(find("neu")).toEqual([]);
      expect(
        test.db.$client.query("select count(*) as n from search_fts").get(),
      ).toEqual({ n: 0 });
    });

    it("does not touch the index for unrelated updates", async () => {
      const a = asset({ name: "Stabil" });
      updateAsset(ctx(), a.id, { showOnEmergency: true });
      expect(find("stabil")).toHaveLength(1);
    });
  });

  it("a hit whose entity is gone is not returned", () => {
    const r = createRoom(ctx(), { name: "Geisterzimmer" });
    // Simulate drift: the row vanishes without the triggers running.
    test.db.$client.run("PRAGMA recursive_triggers = OFF");
    test.db.$client.run("DROP TRIGGER search_rooms_ad");
    test.db.delete(rooms).where(eq(rooms.id, r.id)).run();
    expect(find("geisterzimmer")).toEqual([]);
    void tasks;
  });
});
