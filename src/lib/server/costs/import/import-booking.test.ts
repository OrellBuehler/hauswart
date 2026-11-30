import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAssetRequestSchema } from "#lib/api/schemas/assets.ts";
import {
  costImportOptionsSchema,
  type CostImportResult,
  type CostImportRow,
} from "#lib/api/schemas/cost-import.ts";
import { createCostRequestSchema } from "#lib/api/schemas/costs.ts";
import { createDefectRequestSchema } from "#lib/api/schemas/defects.ts";
import { createRoomRequestSchema } from "#lib/api/schemas/rooms.ts";
import { createAsset } from "#lib/server/assets/assets.ts";
import { costEntries, costTags, settlements } from "#lib/server/db.ts";
import { createDefect } from "#lib/server/defects/defects.ts";
import { createRoom } from "#lib/server/rooms/rooms.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import {
  csvBytes,
  xlsxBytes,
  type FixtureCell,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { costBalances } from "../balances";
import { listCostBooks } from "../books";
import { deleteCost, listCosts, recordCost } from "../costs";
import { costsCsv } from "../csv";
import { createCostTag, deleteCostTag, listCostTags } from "../tags";
import { parseCsv } from "./csv-text";
import { CostImportError } from "./errors";
import { buildImport } from "./import";
import { parseFile } from "./parse";

const TODAY = "2026-06-15";

describe("booking an imported spreadsheet", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  async function world() {
    const anna = await createTestUser({
      displayName: "Anna",
      username: "anna",
    });
    const ben = await createTestUser({ username: "ben" });
    const book = (name: string) =>
      listCostBooks(ctx(), { includeArchived: true }, { limit: 50 }).items.find(
        (b) => b.name === name,
      )!;
    const run = (bytes: Uint8Array, options: object = {}, userId = anna.id) =>
      buildImport(ctx(), parseFile({ bytes }), {
        fileSha: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
        options: costImportOptionsSchema.parse(options),
        today: TODAY,
        userId,
      });
    return { anna, ben, book, run };
  }

  const entries = () => test.db.select().from(costEntries).all();
  const payments = () => test.db.select().from(settlements).all();
  const tags = () => test.db.select().from(costTags).all();
  const rowOf = (result: CostImportResult, row: number): CostImportRow =>
    [...result.rows, ...result.issues].find((r) => r.row === row)!;
  const refusal = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      if (err instanceof CostImportError)
        return { code: err.code, details: err.details };
      throw err;
    }
    throw new Error("expected a refusal");
  };

  const group = () =>
    xlsxBytes([
      {
        name: "Ferien",
        rows: [
          [
            "Datum",
            "Titel",
            "Betrag",
            "Kategorie",
            "Tags",
            "Anna bezahlt",
            "Anna Anteil",
            "Ben bezahlt",
            "Ben Anteil",
          ],
          [
            "2026-04-01",
            "Hotel",
            300,
            "Reisen",
            "Ferien, Tessin",
            300,
            150,
            0,
            150,
          ],
          [
            "2026-04-02",
            "Mietauto",
            100,
            "Verkehr",
            "ferien",
            60,
            33.34,
            40,
            66.66,
          ],
          ["2026-04-03", "Zahlung", 50, null, null, 0, 50, 50, 0],
          ["2026-04-04", "Glace", 9, "Freizeit", null, 0, 4.5, 9, 4.5],
        ] as FixtureCell[][],
      },
    ]);

  it("books entries, payments and new tags in one go, and the balances come out to the cent", async () => {
    const { anna, ben, book, run } = await world();
    const preview = run(group());
    expect(preview.newTags).toEqual([
      { text: "Ferien", count: 2 },
      { text: "Tessin", count: 1 },
    ]);
    expect(preview.counts).toMatchObject({
      entries: 4,
      payments: 1,
      severalPayers: 1,
      invalid: 0,
    });
    expect(entries()).toHaveLength(0);

    const result = run(group(), { dryRun: false });
    expect(result.dryRun).toBe(false);
    expect(result.booked).toEqual({ entries: 4, payments: 1, tagsCreated: 2 });
    const booked = listCosts(ctx(), {}, { limit: 50 }, anna.id).items;
    expect(booked).toHaveLength(4);
    for (const e of booked) {
      expect(e).toMatchObject({
        source: "manual",
        createdBy: anna.id,
        bookId: book("Wohnung").id,
      });
      expect(e.idempotencyKey).toMatch(/^imp1\.[A-Za-z0-9_-]{43}$/);
    }
    const hotel = booked.find((e) => e.title === "Hotel")!;
    expect(hotel).toMatchObject({
      amountMinor: 30000,
      category: "travel",
      paidByUserId: anna.id,
      splitMode: "equal",
    });
    expect(hotel.tags.map((t) => t.name).sort()).toEqual(["Ferien", "Tessin"]);
    expect(
      booked
        .filter((e) => e.title === "Mietauto")
        .map((e) => e.tags.map((t) => t.name)),
    ).toEqual([["Ferien"], ["Ferien"]]);
    expect(payments()).toEqual([
      expect.objectContaining({
        fromUserId: ben.id,
        toUserId: anna.id,
        amountMinor: 5000,
        bookId: book("Wohnung").id,
        date: "2026-04-03",
        note: "Zahlung",
      }),
    ]);
    // Anna paid 300 + 60, bears 150 + 33.34 + 4.50, received 50; Ben the rest.
    const balances = costBalances(ctx(), { bookId: book("Wohnung").id });
    const balanceOf = (id: string) =>
      balances.people.find((p) => p.userId === id)!;
    expect(balanceOf(anna.id)).toMatchObject({
      paidMinor: 36000,
      shareMinor: 18784,
      receivedMinor: 5000,
      balanceMinor: 36000 - 18784 - 5000,
    });
    expect(balanceOf(ben.id)).toMatchObject({
      paidMinor: 4900,
      shareMinor: 22116,
      sentMinor: 5000,
      balanceMinor: 4900 - 22116 + 5000,
    });
  });

  it("books nothing twice: the same file again is already imported", async () => {
    const { run } = await world();
    run(group(), { dryRun: false });
    const again = run(group(), { dryRun: false });
    expect(again.booked).toEqual({ entries: 0, payments: 0, tagsCreated: 0 });
    expect(again.counts).toMatchObject({
      alreadyImported: 4,
      entries: 0,
      payments: 0,
      duplicates: 0,
    });
    expect(rowOf(again, 3)).toMatchObject({
      action: "skip",
      skipReason: "already_imported",
      alreadyImported: true,
    });
    // A skipped row still shows what it stands for.
    expect(
      rowOf(again, 3)
        .entries.map((e) => e.amountMinor)
        .sort(),
    ).toEqual([4000, 6000]);
    expect(entries()).toHaveLength(4);
    expect(payments()).toHaveLength(1);
  });

  it("refuses a row of the same file booked before with other values, rather than booking a near-duplicate", async () => {
    const { run } = await world();
    run(group(), { dryRun: false });
    const recategorised = run(group(), {
      categoryMap: [{ text: "Reisen", category: "leisure" }],
    });
    expect(rowOf(recategorised, 2).errors.map((e) => e.code)).toEqual([
      "imported_differently",
    ]);
    expect(
      refusal(() =>
        run(group(), {
          dryRun: false,
          categoryMap: [{ text: "Reisen", category: "leisure" }],
        }),
      ),
    ).toMatchObject({
      code: "invalid_rows",
      details: {
        invalid: 1,
        errors: [{ row: 2, code: "imported_differently" }],
      },
    });
    const skipped = run(group(), {
      dryRun: false,
      skipInvalid: true,
      categoryMap: [{ text: "Reisen", category: "leisure" }],
    });
    expect(skipped.booked).toEqual({ entries: 0, payments: 0, tagsCreated: 0 });
    expect(entries()).toHaveLength(4);
  });

  it("refuses a row whose split changed since it was booked from the same file", async () => {
    const { anna, ben, run } = await world();
    const bytes = csvBytes([
      ["Datum", "Titel", "Betrag", "Anna", "Ben"],
      ["2026-03-01", "Möbel", "1000", "300", "700"],
    ]);
    const persons = (first: string, second: string) => ({
      mapping: {
        persons: {
          mode: "share",
          columns: [
            { column: 3, role: "share", userId: first },
            { column: 4, role: "share", userId: second },
          ],
        },
      },
    });
    expect(
      run(bytes, { dryRun: false, ...persons(anna.id, ben.id) }).booked
        ?.entries,
    ).toBe(1);
    expect(run(bytes, persons(anna.id, ben.id)).counts.alreadyImported).toBe(1);
    const swapped = run(bytes, persons(ben.id, anna.id));
    expect(rowOf(swapped, 2).errors.map((e) => e.code)).toEqual([
      "imported_differently",
    ]);
  });

  it("books a deleted entry of the file again", async () => {
    const { run } = await world();
    run(group(), { dryRun: false });
    const glace = entries().find((e) => e.title === "Glace")!;
    deleteCost(ctx(), glace.id);
    const again = run(group(), { dryRun: false });
    expect(again.booked).toEqual({ entries: 1, payments: 0, tagsCreated: 0 });
    expect(entries().filter((e) => e.title === "Glace")).toHaveLength(1);
  });

  it("flags what another person booked already as duplicates and leaves them out unless asked", async () => {
    const { ben, run } = await world();
    run(group(), { dryRun: false });
    const byBen = run(group(), {}, ben.id);
    expect(byBen.counts).toMatchObject({
      duplicates: 4,
      alreadyImported: 0,
      entries: 0,
      payments: 0,
    });
    expect(rowOf(byBen, 2)).toMatchObject({
      duplicate: true,
      skipReason: "duplicate",
    });
    expect(rowOf(byBen, 4)).toMatchObject({
      duplicate: true,
      skipReason: "duplicate",
      action: "skip",
    });
    const anyway = run(
      group(),
      { dryRun: false, includeDuplicates: true },
      ben.id,
    );
    expect(anyway.booked).toEqual({ entries: 4, payments: 1, tagsCreated: 0 });
    expect(entries()).toHaveLength(8);
  });

  it("counts duplicates one for one: one existing entry absorbs one of two identical rows", async () => {
    const { anna, book, run } = await world();
    recordCost(
      ctx(),
      createCostRequestSchema.parse({
        bookId: book("Wohnung").id,
        date: "2026-03-01",
        title: "kaffee ",
        amountMinor: 450,
        category: "dining",
      }),
      anna.id,
    );
    const result = run(
      csvBytes([
        ["Datum", "Titel", "Betrag"],
        ["2026-03-01", "Kaffee", "4.50"],
        ["2026-03-01", "Kaffee", "4.50"],
        ["2026-03-01", "Kaffee", "4.60"],
      ]),
    );
    expect([2, 3, 4].map((r) => rowOf(result, r).duplicate)).toEqual([
      true,
      false,
      false,
    ]);
    expect(result.counts).toMatchObject({ duplicates: 1, entries: 2 });
  });

  it("is all or nothing: a row that fails while booking leaves nothing behind", async () => {
    const { run } = await world();
    test.db.$client.run(
      "CREATE TRIGGER import_test_boom BEFORE INSERT ON cost_entries WHEN NEW.title = 'Glace' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
    );
    expect(() => run(group(), { dryRun: false })).toThrow();
    expect(entries()).toHaveLength(0);
    expect(payments()).toHaveLength(0);
    expect(tags()).toHaveLength(0);
  });

  it("refuses to book while rows have errors, books the valid ones with skipInvalid", async () => {
    const { run } = await world();
    const bytes = csvBytes([
      ["Datum", "Titel", "Betrag"],
      ["2026-03-01", "Brot", "4.50"],
      ["morgen", "Milch", "1.20"],
    ]);
    expect(refusal(() => run(bytes, { dryRun: false }))).toEqual({
      code: "invalid_rows",
      details: {
        invalid: 1,
        errors: [
          {
            row: 3,
            field: "date",
            code: "invalid_date",
            message: "Not a date",
            value: "morgen",
          },
        ],
      },
    });
    expect(entries()).toHaveLength(0);
    const result = run(bytes, { dryRun: false, skipInvalid: true });
    expect(result.booked).toEqual({ entries: 1, payments: 0, tagsCreated: 0 });
    expect(rowOf(result, 3)).toMatchObject({
      action: "skip",
      skipReason: "invalid",
    });
  });

  it("creates tags by name, reuses existing ones without regard to case, and refuses what does not fit", async () => {
    const { run } = await world();
    createCostTag(ctx(), { name: "Ferien", color: "blue" });
    const many = Array.from({ length: 11 }, (_, i) => `t${i}`).join(", ");
    const result = run(
      csvBytes([
        ["Datum", "Titel", "Betrag", "Tags"],
        ["2026-03-01", "A", "1", "ferien, Neu"],
        ["2026-03-02", "B", "2", many],
        ["2026-03-03", "C", "3", "x".repeat(41)],
      ]),
      { dryRun: false, skipInvalid: true },
    );
    expect(rowOf(result, 3).errors.map((e) => e.code)).toEqual([
      "too_many_tags",
    ]);
    expect(rowOf(result, 4).errors.map((e) => e.code)).toEqual(["tag_invalid"]);
    expect(
      listCostTags(ctx()).map((t) => [t.name, t.color, t.entryCount]),
    ).toEqual([
      ["Ferien", "blue", 1],
      ["Neu", "gray", 1],
    ]);
  });

  it("creates no tag for rows that are not booked", async () => {
    const { anna, book, run } = await world();
    recordCost(
      ctx(),
      createCostRequestSchema.parse({
        bookId: book("Wohnung").id,
        date: "2026-03-01",
        title: "Kaffee",
        amountMinor: 450,
        category: "dining",
      }),
      anna.id,
    );
    const bytes = csvBytes([
      ["Datum", "Titel", "Betrag", "Tags"],
      ["2026-03-01", "Kaffee", "4.50", "Neu"],
      ["2026-03-02", "Tee", "3.00", "Auch neu"],
    ]);
    const preview = run(bytes, { rowOverrides: [{ row: 3, action: "skip" }] });
    expect(rowOf(preview, 2)).toMatchObject({
      duplicate: true,
      skipReason: "duplicate",
      entries: [expect.objectContaining({ title: "Kaffee" })],
    });
    expect(preview.newTags).toEqual([]);
    expect(
      run(bytes, { dryRun: false, rowOverrides: [{ row: 3, action: "skip" }] })
        .booked,
    ).toEqual({ entries: 0, payments: 0, tagsCreated: 0 });
    expect(tags()).toHaveLength(0);
  });

  it("does not create more tags than there is room for", async () => {
    const { run } = await world();
    for (let i = 0; i < 199; i++) createCostTag(ctx(), { name: `Tag ${i}` });
    const result = run(
      csvBytes([
        ["Datum", "Titel", "Betrag", "Tags"],
        ["2026-03-01", "A", "1", "Eins"],
        ["2026-03-02", "B", "2", "Zwei"],
        ["2026-03-03", "C", "3", "eins"],
      ]),
    );
    expect(
      [2, 3, 4].map((r) => rowOf(result, r).errors.map((e) => e.code)),
    ).toEqual([[], ["tag_limit"], []]);
    expect(result.newTags).toEqual([{ text: "Eins", count: 2 }]);
  });

  it("refuses an import that would book more entries than one booking takes (several payers multiply rows)", async () => {
    const { anna, ben, run } = await world();
    const chris = await createTestUser({ displayName: "Chris" });
    const dora = await createTestUser({ displayName: "Dora" });
    const head = ["Datum", "Titel", "Betrag"];
    for (const name of ["Anna", "Ben", "Chris", "Dora"])
      head.push(`${name} bezahlt`, `${name} Anteil`);
    const lines: (string | number)[][] = [head];
    for (let i = 0; i < 3_751; i++) {
      lines.push([
        "2026-03-01",
        `P${i}`,
        "40",
        "10",
        "10",
        "10",
        "10",
        "10",
        "10",
        "10",
        "10",
      ]);
    }
    expect(refusal(() => run(csvBytes(lines)))).toEqual({
      code: "too_large",
      details: { limit: "costs", max: 15_000, entries: 15_004 },
    });
    expect([anna, ben, chris, dora].every(Boolean)).toBe(true);
  }, 60_000);

  it("round-trips the hauswart CSV export: export, import into an empty ledger, the same export", async () => {
    const { anna, ben, book } = await world();
    const room = createRoom(
      ctx(),
      createRoomRequestSchema.parse({ name: "Küche" }),
    );
    const asset = createAsset(
      ctx(),
      createAssetRequestSchema.parse({ name: "Backofen", roomId: room.id }),
    );
    const defect = await createDefect(
      ctx(),
      createDefectRequestSchema.parse({
        title: "Riss in der Wand",
        roomId: room.id,
      }),
      anna.id,
    );
    const bio = createCostTag(ctx(), { name: "Bio" });
    const ferien = createCostTag(ctx(), { name: "Ferien" });
    const book1 = (over: object) =>
      recordCost(
        ctx(),
        createCostRequestSchema.parse({
          date: "2026-01-10",
          category: "other",
          ...over,
        }),
        anna.id,
      );
    book1({
      bookId: book("Wohnung").id,
      title: "Heizungsservice",
      amountMinor: 32000,
      category: "maintenance",
      payee: "Beispiel Haustechnik AG",
      paidByUserId: anna.id,
      deductible: "maintenance",
      assetId: asset.id,
      notes: 'Jahreswartung; mit "Ersatzteil"\nzweite Zeile',
      tagIds: [bio.id],
    });
    book1({
      bookId: book("Haushalt").id,
      title: "Wocheneinkauf",
      amountMinor: 8435,
      category: "groceries",
      paidByUserId: ben.id,
      tagIds: [ferien.id, bio.id],
    });
    book1({
      bookId: book("Haushalt").id,
      title: "Pfand",
      amountMinor: -250,
      category: "groceries",
      paidByUserId: anna.id,
      splitMode: "none",
    });
    book1({
      bookId: book("Auto").id,
      date: "2026-02-01",
      title: "Vignette",
      amountMinor: 4000,
      currency: "EUR",
      category: "taxes_fees",
      paidByUserId: anna.id,
    });
    book1({
      bookId: book("Wohnung").id,
      date: "2026-03-31",
      title: "Amortisation",
      amountMinor: 100000,
      category: "mortgage_principal",
      paidByUserId: anna.id,
    });
    book1({
      bookId: book("Wohnung").id,
      date: "2026-03-31",
      title: "Hypozins",
      amountMinor: 50000,
      category: "mortgage_interest",
      countsAsExpense: false,
      paidByUserId: ben.id,
    });
    book1({
      bookId: book("Wohnung").id,
      date: "2026-04-02",
      title: "Reparatur Riss",
      amountMinor: 12050,
      category: "repair",
      defectId: defect.id,
      paidByUserId: anna.id,
      splitMode: "equal",
    });
    book1({
      bookId: book("Haushalt").id,
      date: "2026-05-05",
      title: '=Formel; "quoted"',
      amountMinor: 100,
      category: "household",
      payee: "-minus",
    });

    const before = costsCsv(ctx(), 2026);
    for (const e of entries()) deleteCost(ctx(), e.id);
    for (const t of listCostTags(ctx())) deleteCostTag(ctx(), t.id);
    expect(entries()).toHaveLength(0);

    const bytes = new TextEncoder().encode(before);
    const run = (options: object) =>
      buildImport(ctx(), parseFile({ bytes }), {
        fileSha: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
        options: costImportOptionsSchema.parse(options),
        today: TODAY,
        userId: anna.id,
      });
    const preview = run({});
    expect(preview.layout).toBe("hauswart_csv");
    expect(preview.counts).toMatchObject({ rows: 8, invalid: 0, entries: 8 });
    // The one entry that had no payer says so.
    expect(
      preview.issues.map((r) => [
        r.summary.title,
        r.warnings.map((w) => w.code),
      ]),
    ).toEqual([['=Formel; "quoted"', ["payer_missing"]]]);
    run({ dryRun: false });
    const after = costsCsv(ctx(), 2026);
    const withoutIds = (csv: string) =>
      parseCsv(csv).rows.map((r) => r.cells.filter((_, i) => i !== 15));
    expect(withoutIds(after)).toEqual(withoutIds(before));
    expect(withoutIds(after)).toHaveLength(9);
    expect(after).not.toBe(before);
  });
});
