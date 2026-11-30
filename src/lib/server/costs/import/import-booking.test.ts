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
import { buildImport, importKey } from "./import";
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
    expect(result.booked).toMatchObject({
      entries: 4,
      payments: 1,
      tagsCreated: 2,
    });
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
    expect(again.booked).toMatchObject({
      entries: 0,
      payments: 0,
      tagsCreated: 0,
    });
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

  const codes = (row: CostImportRow) => ({
    errors: row.errors.map((e) => e.code),
    warnings: row.warnings.map((w) => w.code),
  });
  const nothingBooked = { entries: 0, payments: 0, tagsCreated: 0 };

  it("takes a row of the same file booked before with other values as imported, says so, and books nothing again", async () => {
    const { run } = await world();
    run(group(), { dryRun: false });
    const options = { categoryMap: [{ text: "Reisen", category: "leisure" }] };
    const recategorised = run(group(), options);
    expect(rowOf(recategorised, 2)).toMatchObject({
      action: "skip",
      skipReason: "already_imported",
      alreadyImported: true,
      errors: [],
    });
    expect(codes(rowOf(recategorised, 2)).warnings).toEqual([
      "imported_differently",
    ]);
    // The rows read as they were booked carry no such warning.
    expect(codes(rowOf(recategorised, 5)).warnings).toEqual([]);
    expect(recategorised.counts).toMatchObject({
      alreadyImported: 4,
      invalid: 0,
      entries: 0,
      payments: 0,
      skipped: 4,
    });
    const booked = run(group(), { ...options, dryRun: false });
    expect(booked.booked).toMatchObject(nothingBooked);
    expect(entries()).toHaveLength(4);
    expect(payments()).toHaveLength(1);
  });

  it("takes a row whose split changed since it was booked from the same file as imported, with the warning", async () => {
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
    const same = run(bytes, persons(anna.id, ben.id));
    expect(same.counts.alreadyImported).toBe(1);
    expect(codes(rowOf(same, 2)).warnings).toEqual([]);
    const swapped = run(bytes, { dryRun: false, ...persons(ben.id, anna.id) });
    expect(rowOf(swapped, 2)).toMatchObject({
      alreadyImported: true,
      skipReason: "already_imported",
      errors: [],
    });
    expect(codes(rowOf(swapped, 2)).warnings).toEqual(["imported_differently"]);
    expect(swapped.booked).toMatchObject(nothingBooked);
    expect(entries()).toHaveLength(1);
  });

  it("takes a row booked as a payment and read as an entry now as imported", async () => {
    const { run } = await world();
    run(group(), { dryRun: false });
    const asEntry = run(group(), {
      dryRun: false,
      rowOverrides: [{ row: 4, action: "entry" }],
    });
    expect(rowOf(asEntry, 4)).toMatchObject({
      action: "skip",
      skipReason: "already_imported",
      alreadyImported: true,
      payment: null,
    });
    // What this run would have booked is still shown.
    expect(rowOf(asEntry, 4).entries).toHaveLength(1);
    expect(codes(rowOf(asEntry, 4)).warnings).toEqual(["imported_differently"]);
    expect(asEntry.booked).toMatchObject(nothingBooked);
    expect(entries()).toHaveLength(4);
    expect(payments()).toHaveLength(1);
  });

  it("takes a row booked as an entry and read as a payment now as imported", async () => {
    const { run } = await world();
    run(group(), {
      dryRun: false,
      rowOverrides: [{ row: 4, action: "entry" }],
    });
    expect(entries()).toHaveLength(5);
    expect(payments()).toHaveLength(0);
    const asPayment = run(group(), { dryRun: false });
    expect(rowOf(asPayment, 4)).toMatchObject({
      action: "skip",
      skipReason: "already_imported",
      alreadyImported: true,
      entries: [],
    });
    expect(rowOf(asPayment, 4).payment).not.toBeNull();
    expect(codes(rowOf(asPayment, 4)).warnings).toEqual([
      "imported_differently",
    ]);
    expect(asPayment.booked).toMatchObject(nothingBooked);
    expect(payments()).toHaveLength(0);
    expect(entries()).toHaveLength(5);
  });

  it("takes a row of several payers read with fewer now as imported, and books no part of it again", async () => {
    const { anna, ben, run } = await world();
    const bytes = group();
    run(bytes, { dryRun: false });
    // Shares only: nobody paid, so every row is one entry (`e0`) without a payer.
    const sharesOnly = {
      mapping: {
        persons: {
          mode: "share",
          columns: [
            { column: 6, role: "share", userId: anna.id },
            { column: 8, role: "share", userId: ben.id },
          ],
        },
      },
    };
    const fewer = run(bytes, sharesOnly);
    expect(rowOf(fewer, 3).entries).toHaveLength(1);
    for (const row of [2, 3, 4, 5]) {
      expect([row, rowOf(fewer, row).skipReason]).toEqual([
        row,
        "already_imported",
      ]);
      expect(codes(rowOf(fewer, row)).warnings, `row ${row}`).toContain(
        "imported_differently",
      );
    }
    // The first part deleted, the second still there: the row is still taken as imported.
    const sha = createHash("sha256").update(bytes).digest("hex");
    const first = entries().find(
      (e) => e.idempotencyKey === importKey(sha, "Ferien", 3, "e0"),
    )!;
    deleteCost(ctx(), first.id);
    const after = run(bytes, { ...sharesOnly, dryRun: false });
    expect(rowOf(after, 3)).toMatchObject({
      alreadyImported: true,
      skipReason: "already_imported",
    });
    expect(after.booked).toMatchObject(nothingBooked);
    expect(entries().filter((e) => e.title === "Mietauto")).toHaveLength(1);
  });

  it("several payers: books a part deleted since while the rest is as this run books it, else the row is an error", async () => {
    const { ben, run } = await world();
    run(group(), { dryRun: false });
    const mietauto = () => entries().filter((e) => e.title === "Mietauto");
    deleteCost(ctx(), mietauto().find((e) => e.paidByUserId === ben.id)!.id);

    const other = { categoryMap: [{ text: "Verkehr", category: "leisure" }] };
    const differently = run(group(), other);
    expect(rowOf(differently, 3)).toMatchObject({
      action: "skip",
      skipReason: "invalid",
      alreadyImported: false,
      entries: [],
    });
    expect(codes(rowOf(differently, 3)).errors).toEqual(["imported_partially"]);
    expect(differently.counts).toMatchObject({
      invalid: 1,
      alreadyImported: 3,
    });
    expect(
      refusal(() => run(group(), { ...other, dryRun: false })),
    ).toMatchObject({
      code: "invalid_rows",
      details: { invalid: 1, errors: [{ row: 3, code: "imported_partially" }] },
    });
    expect(
      run(group(), { ...other, dryRun: false, skipInvalid: true }).booked,
    ).toMatchObject(nothingBooked);
    expect(mietauto()).toHaveLength(1);

    const again = run(group(), { dryRun: false });
    expect(rowOf(again, 3)).toMatchObject({
      action: "entry",
      alreadyImported: false,
    });
    expect(again.counts).toMatchObject({ entries: 1, entryRows: 1 });
    expect(again.booked).toMatchObject({
      entries: 1,
      payments: 0,
      tagsCreated: 0,
    });
    expect(
      mietauto()
        .map((e) => e.amountMinor)
        .sort(),
    ).toEqual([4000, 6000]);
    const complete = run(group());
    expect(rowOf(complete, 3)).toMatchObject({
      alreadyImported: true,
      skipReason: "already_imported",
    });
    expect(codes(rowOf(complete, 3)).warnings).toEqual(["several_payers"]);
  });

  it("takes a row booked before that this run cannot read as imported: its errors stop nothing", async () => {
    const { run } = await world();
    run(group(), { dryRun: false });
    const options = { mapping: { columns: { date: null } } };
    const unreadable = run(group(), options);
    for (const row of [2, 3, 4, 5]) {
      expect([row, rowOf(unreadable, row)]).toMatchObject([
        row,
        { alreadyImported: true, skipReason: "already_imported" },
      ]);
      expect([row, codes(rowOf(unreadable, row)).errors]).toEqual([
        row,
        ["missing_value"],
      ]);
    }
    expect(unreadable.counts).toMatchObject({
      alreadyImported: 4,
      invalid: 0,
      valid: 4,
    });
    expect(run(group(), { ...options, dryRun: false }).booked).toMatchObject(
      nothingBooked,
    );
    expect(entries()).toHaveLength(4);
  });

  it("books a deleted entry of the file again", async () => {
    const { run } = await world();
    run(group(), { dryRun: false });
    const glace = entries().find((e) => e.title === "Glace")!;
    deleteCost(ctx(), glace.id);
    const again = run(group(), { dryRun: false });
    expect(again.booked).toMatchObject({
      entries: 1,
      payments: 0,
      tagsCreated: 0,
    });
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
    expect(anyway.booked).toMatchObject({
      entries: 4,
      payments: 1,
      tagsCreated: 0,
    });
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

  /** The counts add up over one base and agree with the rows they count (all of them on one page). */
  function expectCountsAddUp(result: CostImportResult) {
    const c = result.counts;
    expect(c.rows).toBe(c.entryRows + c.payments + c.skipped);
    expect(c.rows).toBe(c.valid + c.invalid);
    expect(result.preview.total).toBe(c.rows + c.footer);
    expect(result.rows).toHaveLength(result.preview.total);
    const data = result.rows.filter((r) => r.skipReason !== "footer");
    const where = (keep: (r: CostImportRow) => boolean) =>
      data.filter(keep).length;
    expect({
      rows: data.length,
      footer: result.rows.length - data.length,
      entryRows: where((r) => r.action === "entry"),
      payments: where((r) => r.action === "payment"),
      skipped: where((r) => r.action === "skip"),
      invalid: where((r) => r.skipReason === "invalid"),
      alreadyImported: where((r) => r.alreadyImported),
      duplicates: where((r) => r.duplicate),
      warnings: where((r) => r.warnings.length > 0),
    }).toEqual({
      rows: c.rows,
      footer: c.footer,
      entryRows: c.entryRows,
      payments: c.payments,
      skipped: c.skipped,
      invalid: c.invalid,
      alreadyImported: c.alreadyImported,
      duplicates: c.duplicates,
      warnings: c.warnings,
    });
    expect(data.some((r) => r.skipReason === "empty")).toBe(false);
    // Every reason present, adding up to `skipped`, each as many as the rows say.
    expect(c.skippedBy).toEqual({
      override: where((r) => r.skipReason === "override"),
      invalid: where((r) => r.skipReason === "invalid"),
      already_imported: where((r) => r.skipReason === "already_imported"),
      payments_skipped: where((r) => r.skipReason === "payments_skipped"),
      duplicate: where((r) => r.skipReason === "duplicate"),
    });
    expect(Object.values(c.skippedBy ?? {}).reduce((a, b) => a + b, 0)).toBe(
      c.skipped,
    );
  }

  it("counts over one base: rows = entry rows + payments + skipped, empty and total lines apart", async () => {
    const { anna, book, run } = await world();
    recordCost(
      ctx(),
      createCostRequestSchema.parse({
        bookId: book("Wohnung").id,
        date: "2026-04-04",
        title: "Glace",
        amountMinor: 900,
        category: "leisure",
      }),
      anna.id,
    );
    const bytes = xlsxBytes([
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
          ["2026-04-01", "Hotel", 300, "Reisen", null, 300, 150, 0, 150],
          ["2026-04-02", "Mietauto", 100, "Verkehr", null, 60, 50, 40, 50],
          ["2026-04-03", "Zahlung", 50, null, null, 0, 50, 50, 0],
          [],
          ["2026-04-04", "Glace", 9, "Freizeit", null, 0, 4.5, 9, 4.5],
          ["morgen", "Kaputt", 5, null, null, 5, 5, 0, 0],
          ["2026-04-05", "Ausgelassen", 7, null, null, 7, 7, 0, 0],
          [null, "Total", 471, null, null, null, null, null, null],
        ] as FixtureCell[][],
      },
    ]);
    const options = {
      rowOverrides: [{ row: 8, action: "skip" }],
      preview: { limit: 500 },
    };
    const preview = run(bytes, options);
    expect(preview.counts).toMatchObject({
      rows: 6,
      empty: 1,
      footer: 1,
      valid: 5,
      invalid: 1,
      entryRows: 2,
      payments: 1,
      skipped: 3,
      duplicates: 1,
      alreadyImported: 0,
      entries: 3,
    });
    expectCountsAddUp(preview);

    const booked = run(bytes, { ...options, dryRun: false, skipInvalid: true });
    expect(booked.booked).toMatchObject({
      entries: 3,
      payments: 1,
      tagsCreated: 0,
      years: [2026],
    });
    expectCountsAddUp(booked);

    const again = run(bytes, options);
    expect(again.counts).toMatchObject({
      rows: 6,
      entryRows: 0,
      payments: 0,
      skipped: 6,
      alreadyImported: 3,
      duplicates: 1,
      invalid: 1,
    });
    expectCountsAddUp(again);
    expectCountsAddUp(run(group(), { preview: { limit: 500 } }));
  });

  it("says which years it booked, so the list can open on them", async () => {
    const { run } = await world();
    const bytes = csvBytes([
      ["Datum", "Titel", "Betrag"],
      ["2026-03-01", "Brot", "4.50"],
      ["2024-12-31", "Milch", "1.20"],
      ["2025-06-01", "Käse", "8.00"],
      ["2024-01-02", "Butter", "3.00"],
    ]);
    expect(run(bytes).booked).toBeNull();
    expect(run(bytes, { dryRun: false }).booked).toEqual({
      entries: 4,
      payments: 0,
      tagsCreated: 0,
      years: [2024, 2025, 2026],
    });
    expect(run(bytes, { dryRun: false }).booked).toEqual({
      entries: 0,
      payments: 0,
      tagsCreated: 0,
      years: [],
    });
  });

  it("flags no payment as a duplicate when payments are left out", async () => {
    const { anna, ben, book, run } = await world();
    run(group(), { dryRun: false }, ben.id);
    // Ben booked the same file: his payment exists, so Anna's would be a duplicate, unless payments are left out.
    expect(rowOf(run(group()), 4)).toMatchObject({ duplicate: true });
    const skipped = run(group(), { payments: "skip" });
    expect(rowOf(skipped, 4)).toMatchObject({
      duplicate: false,
      skipReason: "payments_skipped",
    });
    expect(skipped.counts.skippedBy).toMatchObject({
      payments_skipped: 1,
      duplicate: 3,
    });
    expect([anna.id, book("Wohnung").id].every(Boolean)).toBe(true);
  });

  it("refuses a file over the entry cap as soon as it is read past it; the cap shrinks with a large household", async () => {
    const { anna, ben, run } = await world();
    for (let i = 0; i < 18; i++) {
      await createTestUser({ displayName: `Gast ${i}`, username: `gast${i}` });
    }
    // 20 members: every entry may book a share for each, so at most 100'000 / 20 = 5000 entries.
    const head = [
      "Datum",
      "Titel",
      "Betrag",
      "Anna bezahlt",
      "Anna Anteil",
      "Ben bezahlt",
      "Ben Anteil",
    ];
    const lines: string[][] = [head];
    for (let i = 0; i < 4_000; i++) {
      lines.push(["2026-03-01", `P${i}`, "40", "20", "20", "20", "20"]);
    }
    const started = performance.now();
    expect(refusal(() => run(csvBytes(lines)))).toEqual({
      code: "too_large",
      details: { limit: "costs", max: 5_000, entries: 5_002 },
    });
    // Refused at row 2501 of 4000: the rest is never read.
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(run(csvBytes(lines.slice(0, 2_501))).counts.entries).toBe(5_000);
    expect([anna, ben].every(Boolean)).toBe(true);
  }, 60_000);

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
    expect(result.booked).toMatchObject({
      entries: 1,
      payments: 0,
      tagsCreated: 0,
    });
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
    ).toMatchObject({ entries: 0, payments: 0, tagsCreated: 0 });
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
