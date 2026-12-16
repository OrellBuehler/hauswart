import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { COST_IMPORT_TOO_LARGE_LIMITS } from "#lib/api/enums.ts";
import {
  COST_PAYEE_MAX,
  createCostRequestSchema,
} from "#lib/api/schemas/costs.ts";
import {
  costImportOptionsSchema,
  type CostImportResult,
  type CostImportRow,
} from "#lib/api/schemas/cost-import.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import {
  SHEET_NS,
  csvBytes,
  dateCell,
  handmadeXlsx,
  dateCell1904,
  formulaCell,
  xlsBytes,
  xlsxBytes,
  type FixtureCell,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { costBooks, costEntries, settlements } from "#lib/server/db.ts";
import { msOf } from "#lib/testing/timing.ts";
import type { Minor } from "#lib/money.ts";
import { createCostBook, listCostBooks, updateCostBook } from "../books";
import { CostImportError } from "./errors";
import { buildImport, importCosts } from "./import";
import { parseFile } from "./parse";

const TODAY = "2026-06-15";

describe("importing a spreadsheet: mapping and rows", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  async function world() {
    const anna = await createTestUser({
      displayName: "Anna",
      username: "anna",
    });
    const ben = await createTestUser({ displayName: "Ben", username: "ben" });
    const book = (name: string) =>
      listCostBooks(ctx(), { includeArchived: true }, { limit: 50 }).items.find(
        (b) => b.name === name,
      )!;
    const run = (bytes: Uint8Array, options: object = {}, userId = anna.id) =>
      buildImport(
        ctx(),
        parseFile({ bytes, sheet: (options as { sheet?: string }).sheet }),
        {
          fileSha: createHash("sha256").update(bytes).digest("hex"),
          bytes: bytes.length,
          options: costImportOptionsSchema.parse(options),
          today: TODAY,
          caller: { id: userId, role: "admin" },
        },
      );
    return { anna, ben, book, run };
  }

  const rowOf = (result: CostImportResult, row: number): CostImportRow =>
    [...result.rows, ...result.issues].find((r) => r.row === row)!;
  const codes = (row: CostImportRow) => ({
    errors: row.errors.map((e) => e.code),
    warnings: row.warnings.map((w) => w.code),
  });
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
  const xlsx = (rows: FixtureCell[][], name = "Kosten") =>
    xlsxBytes([{ name, rows }]);

  describe("a plain German sheet", () => {
    const sheet = () =>
      xlsx([
        ["Haushaltsbuch 2026"],
        [],
        ["Datum", "Titel", "Betrag", "Kategorie", "Notiz"],
        [
          dateCell("2026-03-02"),
          "Wocheneinkauf",
          84.35,
          "Lebensmittel",
          "Markt",
        ],
        [dateCell("2026-03-04"), "Rückgabe Pfand", -2.5, "Einkauf", null],
        [],
        ["04.03.2026", "Kino", "18,00", "Freizeit", null],
        [dateCell("2026-03-05"), "Nichts", 0, null, null],
        [null, "Ohne Datum", 12, null, null],
        [dateCell("2026-03-06"), "Velo", 450, "Fahrräder", null],
        [null, "Total", 540.85, null, null],
      ]);

    it("finds the header under the preamble, proposes the mapping and reads every row", async () => {
      const { book, run } = await world();
      const result = run(sheet());
      expect(result).toMatchObject({
        dryRun: true,
        sheet: "Kosten",
        layout: "generic",
        headerRow: 3,
        file: { format: "xlsx", date1904: false, delimiter: null },
        defaults: {
          bookId: book("Wohnung").id,
          category: "other",
          currency: "CHF",
          paidByUserId: null,
        },
      });
      expect(result.mapping.columns).toMatchObject({
        date: 0,
        title: 1,
        amount: 2,
        category: 3,
        notes: 4,
        payer: null,
      });
      expect(result.columns.map((c) => [c.letter, c.header, c.kind])).toEqual([
        ["A", "Datum", "date"],
        ["B", "Titel", "text"],
        ["C", "Betrag", "number"],
        ["D", "Kategorie", "text"],
        ["E", "Notiz", "text"],
      ]);
      expect(result.columns[1]!.samples).toEqual([
        "Wocheneinkauf",
        "Rückgabe Pfand",
        "Kino",
      ]);
      expect(rowOf(result, 4).entries).toEqual([
        expect.objectContaining({
          date: "2026-03-02",
          title: "Wocheneinkauf",
          amountMinor: 8435,
          currency: "CHF",
          category: "groceries",
          notes: "Markt",
          bookId: book("Wohnung").id,
          splitMode: "ownership",
          tags: [],
        }),
      ]);
      expect(rowOf(result, 5).entries[0]).toMatchObject({
        amountMinor: -250,
        category: "groceries",
      });
      expect(rowOf(result, 7).entries[0]).toMatchObject({
        date: "2026-03-04",
        amountMinor: 1800,
        category: "leisure",
      });
      expect(codes(rowOf(result, 8)).errors).toEqual(["zero_amount"]);
      expect(rowOf(result, 9).errors.map((e) => [e.field, e.code])).toEqual([
        ["date", "missing_value"],
      ]);
      expect(rowOf(result, 10).entries[0]).toMatchObject({ category: "other" });
      expect(rowOf(result, 11)).toMatchObject({
        action: "skip",
        skipReason: "footer",
      });
      expect(result.counts).toEqual({
        rows: 6,
        empty: 1,
        footer: 1,
        valid: 4,
        invalid: 2,
        duplicates: 0,
        alreadyImported: 0,
        entryRows: 4,
        payments: 0,
        skipped: 2,
        skippedBy: {
          override: 0,
          invalid: 2,
          already_imported: 0,
          payments_skipped: 0,
          duplicate: 0,
        },
        entries: 4,
        severalPayers: 0,
        otherCurrency: 0,
        warnings: 0,
      });
      expect(result.preview.total).toBe(6 + 1);
      expect(result.totals).toEqual([
        {
          currency: "CHF",
          entries: 4,
          amountMinor: 8435 - 250 + 1800 + 45000,
          payments: 0,
          paymentsMinor: 0,
        },
      ]);
      expect(result.unmatched.categories).toEqual([
        { text: "Fahrräder", count: 1 },
      ]);
      // The total line too, as information.
      expect(result.issues.map((r) => r.row)).toEqual([8, 9, 11]);
      expect(test.db.select().from(costEntries).all()).toHaveLength(0);
    });

    it("maps categories by the request's map and applies the defaults", async () => {
      const { anna, book, run } = await world();
      const result = run(sheet(), {
        categoryMap: [{ text: "fahrräder", category: "transport" }],
        defaults: {
          bookId: book("Haushalt").id,
          paidByUserId: anna.id,
          category: "household",
          splitMode: "none",
        },
      });
      expect(rowOf(result, 10).entries[0]).toMatchObject({
        category: "transport",
        bookId: book("Haushalt").id,
        paidByUserId: anna.id,
        splitMode: "none",
        parts: [],
      });
      expect(result.unmatched.categories).toEqual([]);
      // The map's text as the request gave it, the rows it applied to, and what it stands for.
      expect(result.mapped.categories).toEqual([
        { text: "fahrräder", count: 1, category: "transport" },
      ]);
    });

    it("keeps a real last row titled Total with a warning, and lists the total lines it leaves out among the issues", async () => {
      const { run } = await world();
      const result = run(
        csvBytes([
          ["Datum", "Titel", "Betrag", "Händler"],
          ["2026-05-01", "Brot", "4.50", ""],
          ["2026-05-02", "Kaffee", "25.50", ""],
          // The sum of the rows above, with a date: booked, but said.
          ["2026-05-03", "Total", "30.00", ""],
          // A real expense at a payee called Total: no footer, a row (without a date: an error to fix).
          ["", "Mittagessen", "12.00", "Total"],
          ["", "Total", "42.00", ""],
          ["2026-05-04", "Summe", "", ""],
        ]),
      );
      expect(rowOf(result, 4).entries[0]).toMatchObject({
        title: "Total",
        amountMinor: 3000,
      });
      expect(rowOf(result, 4).warnings).toEqual([
        expect.objectContaining({ field: "title", code: "looks_like_total" }),
      ]);
      expect(codes(rowOf(result, 5)).errors).toEqual(["missing_value"]);
      expect(result.counts).toMatchObject({ rows: 4, footer: 2, entries: 3 });
      expect(
        result.issues
          .filter((r) => r.skipReason === "footer")
          .map((r) => [r.row, r.summary.title]),
      ).toEqual([
        [6, "Total"],
        [7, "Summe"],
      ]);
    });

    it("warns about rows hidden in the workbook, and reads them", async () => {
      const { run } = await world();
      const bytes = handmadeXlsx([
        {
          name: "Kosten",
          xml: `<worksheet xmlns="${SHEET_NS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Datum</t></is></c><c r="B1" t="inlineStr"><is><t>Titel</t></is></c><c r="C1" t="inlineStr"><is><t>Betrag</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>2026-01-02</t></is></c><c r="B2" t="inlineStr"><is><t>Brot</t></is></c><c r="C2"><v>4.5</v></c></row><row r="3" hidden="1"><c r="A3" t="inlineStr"><is><t>2026-01-03</t></is></c><c r="B3" t="inlineStr"><is><t>Alt</t></is></c><c r="C3"><v>9</v></c></row></sheetData></worksheet>`,
        },
      ]);
      const result = run(bytes);
      expect(codes(rowOf(result, 2)).warnings).toEqual([]);
      expect(rowOf(result, 3)).toMatchObject({ action: "entry" });
      expect(codes(rowOf(result, 3)).warnings).toEqual(["hidden_row"]);
    });

    it("pages the rows and keeps the counts of the whole sheet", async () => {
      const { run } = await world();
      const rows: FixtureCell[][] = [["Datum", "Titel", "Betrag"]];
      for (let i = 0; i < 250; i++)
        rows.push(["2026-01-02", `Posten ${i}`, i === 7 ? "x" : i + 1]);
      const result = run(xlsx(rows), { preview: { offset: 100, limit: 50 } });
      expect(result.rows.map((r) => r.row)).toEqual(
        Array.from({ length: 50 }, (_, i) => 102 + i),
      );
      expect(result.preview).toEqual({ offset: 100, limit: 50, total: 250 });
      expect(result.counts).toMatchObject({
        rows: 250,
        invalid: 1,
        entries: 249,
      });
      expect(result.issues.map((r) => r.row)).toEqual([9]);
    });
  });

  describe("per-person columns", () => {
    it("share: exact amounts as amounts, the equal split as equal, sub-cent values as weights", async () => {
      const { anna, ben, run } = await world();
      const result = run(
        xlsx([
          ["Datum", "Titel", "Betrag", "Bezahlt von", "Anna", "Ben"],
          ["2026-02-01", "Möbel", 1000, "Anna", 300, 700],
          ["2026-02-02", "Pizza", 45, "Ben", 22.5, 22.5],
          ["2026-02-03", "Buch", 20, "Anna", 20, 0],
          ["2026-02-04", "Ferien", 100, "Anna", 33.333333, 66.666667],
          ["2026-02-05", "Gutschrift", -30, "Ben", -10, -20],
          ["2026-02-06", "Falsch", 100, "Anna", 30, 30],
          ["2026-02-07", "Leer", 100, "Anna", null, null],
        ]),
      );
      expect(result.mapping.persons).toEqual({
        mode: "share",
        shareUnit: "amount",
        columns: [
          { column: 4, role: "share", userId: anna.id },
          { column: 5, role: "share", userId: ben.id },
        ],
      });
      const sorted = [anna.id, ben.id].sort();
      expect(rowOf(result, 2).entries[0]).toMatchObject({
        paidByUserId: anna.id,
        splitMode: "custom",
        shareAmounts: [
          { userId: anna.id, amountMinor: 30000 },
          { userId: ben.id, amountMinor: 70000 },
        ].sort((a, b) => a.userId.localeCompare(b.userId)),
      });
      expect(rowOf(result, 3).entries[0]).toMatchObject({
        splitMode: "equal",
        participantIds: null,
        shareAmounts: null,
      });
      expect(rowOf(result, 4).entries[0]).toMatchObject({
        splitMode: "equal",
        participantIds: [anna.id],
      });
      const weighted = rowOf(result, 5);
      expect(codes(weighted).warnings).toEqual(["shares_as_weights"]);
      expect(
        weighted.entries[0]!.parts.reduce((a, p) => a + p.amountMinor, 0),
      ).toBe(10000);
      expect(
        Object.fromEntries(
          weighted.entries[0]!.parts.map((p) => [p.userId, p.amountMinor]),
        ),
      ).toEqual({
        [anna.id]: 3333,
        [ben.id]: 6667,
      });
      expect(rowOf(result, 6).entries[0]).toMatchObject({
        amountMinor: -3000,
        splitMode: "custom",
        parts: sorted.map((id) => ({
          userId: id,
          amountMinor: id === anna.id ? -1000 : -2000,
        })),
      });
      expect(codes(rowOf(result, 7)).errors).toEqual(["shares_do_not_add_up"]);
      expect(codes(rowOf(result, 8)).errors).toEqual(["no_share"]);
    });

    it("paid and share: payments a cent off are divided in proportion and the row says so", async () => {
      const { anna, ben, run } = await world();
      const result = run(
        xlsx([
          [
            "Datum",
            "Titel",
            "Betrag",
            "Anna bezahlt",
            "Anna Anteil",
            "Ben bezahlt",
            "Ben Anteil",
          ],
          ["2026-02-01", "Möbel", 100, 60, 50, 40.01, 50],
        ]),
      );
      const row = rowOf(result, 2);
      expect(codes(row).warnings).toEqual([
        "shares_as_weights",
        "several_payers",
      ]);
      expect(
        row.entries.map((e) => [e.paidByUserId, e.amountMinor]).sort(),
      ).toEqual(
        [
          [anna.id, 5999],
          [ben.id, 4001],
        ].sort(),
      );
    });

    it("reads values named like object properties as plain text", async () => {
      const { run } = await world();
      const result = run(
        csvBytes([
          [
            "date",
            "title",
            "amount",
            "currency",
            "category",
            "payee",
            "paid_by",
            "split",
            "counts_as_expense",
            "deductible",
            "asset",
            "room",
            "defect",
            "notes",
            "source",
            "id",
          ],
          [
            "2026-01-02",
            "A",
            "1",
            "CHF",
            "__proto__",
            "",
            "",
            "constructor",
            "true",
            "toString",
            "",
            "",
            "",
            "",
            "manual",
            "x",
          ],
        ]),
      );
      expect(
        rowOf(result, 2).errors.map((e) => [e.field, e.code, e.message]),
      ).toEqual([
        ["split", "invalid_value", "Not a split"],
        ["deductible", "invalid_value", "Not a tax class"],
      ]);
      expect(result.unmatched.categories).toEqual([
        { text: "__proto__", count: 1 },
      ]);
    });

    it("share: a column of somebody who is not a member must stay empty", async () => {
      const { anna, ben, run } = await world();
      const result = run(
        xlsx([
          ["Datum", "Titel", "Betrag", "Anna", "Ben", "Gast"],
          ["2026-02-01", "Grill", 90, 30, 30, 30],
          ["2026-02-02", "Brot", 6, 3, 3, 0],
        ]),
        {
          mapping: {
            persons: {
              mode: "share",
              columns: [
                { column: 3, role: "share", userId: anna.id },
                { column: 4, role: "share", userId: ben.id },
                { column: 5, role: "share", userId: null },
              ],
            },
          },
        },
      );
      expect(codes(rowOf(result, 2)).errors).toEqual([
        "non_member_value",
        "shares_do_not_add_up",
      ]);
      expect(rowOf(result, 2).errors[0]!.value).toBe("30");
      expect(rowOf(result, 3).entries).toHaveLength(1);
    });

    it("share in percent and as weights", async () => {
      const { anna, ben, run } = await world();
      const bytes = xlsx([
        ["Datum", "Titel", "Betrag", "Anna", "Ben"],
        ["2026-02-01", "Strom", 100, { t: "n", v: 0.25, z: "0%" }, "75 %"],
      ]);
      const persons = (shareUnit: string) => ({
        mapping: {
          persons: {
            mode: "share",
            shareUnit,
            columns: [
              { column: 3, role: "share", userId: anna.id },
              { column: 4, role: "share", userId: ben.id },
            ],
          },
        },
      });
      expect(
        rowOf(run(bytes, persons("percent")), 2).entries[0]!.parts,
      ).toEqual(
        expect.arrayContaining([
          { userId: anna.id, amountMinor: 2500 },
          { userId: ben.id, amountMinor: 7500 },
        ]),
      );
      const weights = xlsx([
        ["Datum", "Titel", "Betrag", "Anna", "Ben"],
        ["2026-02-01", "Strom", 90, 1, 2],
      ]);
      expect(
        rowOf(run(weights, persons("weight")), 2).entries[0]!.parts,
      ).toEqual(
        expect.arrayContaining([
          { userId: anna.id, amountMinor: 3000 },
          { userId: ben.id, amountMinor: 6000 },
        ]),
      );
    });

    it("Splid's export as it is: a row without a date takes the day it was created, a dash is no category", async () => {
      const { anna, ben, run } = await world();
      const result = run(
        xlsBytes([
          {
            name: "Summary",
            rows: [
              ["Gruppe"],
              ["Created with Splid (splid.app)"],
              [
                "Title",
                "Amount",
                "Currency",
                "By",
                "Date",
                "Created On",
                "Category",
                "Anna",
                null,
                "Ben",
              ],
              [
                "Brot",
                9,
                "CHF",
                "Anna",
                "–",
                "09.04.2026",
                "–",
                9,
                -4.5,
                null,
                -4.5,
              ],
              [
                "Hotel",
                300,
                "CHF",
                "Ben",
                "01.04.2026",
                "12.04.2026",
                "–",
                null,
                -150,
                300,
                -150,
              ],
              ["Kino", 20, "CHF", "Anna", "–", "–", "–", 20, -10, null, -10],
            ],
          },
        ]),
      );
      expect(result.layout).toBe("splid");
      expect(result.mapping.columns).toMatchObject({ date: 4, createdOn: 5 });
      expect(result.unmatched.categories).toEqual([]);
      const bread = rowOf(result, 4);
      expect(codes(bread)).toEqual({
        errors: [],
        warnings: ["date_from_created"],
      });
      expect(bread.entries[0]).toMatchObject({
        date: "2026-04-09",
        paidByUserId: anna.id,
        amountMinor: 900,
      });
      const hotel = rowOf(result, 5);
      expect(codes(hotel)).toEqual({ errors: [], warnings: [] });
      expect(hotel.entries[0]).toMatchObject({
        date: "2026-04-01",
        paidByUserId: ben.id,
      });
      expect(codes(rowOf(result, 6)).errors).toEqual(["missing_value"]);
    });

    it("paid and share (Splid): one payer, several payers, a payment and one that only looks like one", async () => {
      const { anna, ben, run } = await world();
      const chris = await createTestUser({ displayName: "Chris" });
      const result = run(
        xlsBytes([
          {
            name: "Gruppe",
            rows: [
              [
                "Titel",
                "Betrag",
                "Währung",
                "Von",
                "Datum",
                "Erstellt am",
                "Anna",
                null,
                "Ben",
                null,
                "Chris",
                null,
              ],
              [
                "Hotel",
                300,
                "CHF",
                "Anna",
                dateCell("2026-04-01"),
                dateCell("2026-04-01"),
                300,
                100,
                0,
                100,
                0,
                100,
              ],
              [
                "Mietauto",
                100,
                "CHF",
                "Anna, Ben",
                dateCell("2026-04-02"),
                dateCell("2026-04-02"),
                60,
                33.34,
                40,
                33.33,
                0,
                33.33,
              ],
              [
                "Zahlung",
                50,
                "CHF",
                "Ben",
                dateCell("2026-04-03"),
                dateCell("2026-04-03"),
                0,
                50,
                50,
                0,
                0,
                0,
              ],
              [
                "Ticket für Ben",
                25,
                "CHF",
                "Anna",
                dateCell("2026-04-04"),
                dateCell("2026-04-04"),
                25,
                0,
                0,
                25,
                0,
                0,
              ],
              [
                "Zu viel",
                100,
                "CHF",
                "Anna",
                dateCell("2026-04-05"),
                dateCell("2026-04-05"),
                80,
                50,
                0,
                50,
                0,
                0,
              ],
            ],
          },
        ]),
      );
      expect(result.layout).toBe("splid");
      expect(result.mapping.persons.mode).toBe("paid_and_share");
      // Thirds to the cent stay exact amounts: the equal split divides basis points first and would book 100.02, 99.99, 99.99.
      expect(rowOf(result, 2).entries).toEqual([
        expect.objectContaining({
          amountMinor: 30000,
          paidByUserId: anna.id,
          splitMode: "custom",
          shareAmounts: [anna.id, ben.id, chris.id]
            .sort()
            .map((userId) => ({ userId, amountMinor: 10000 })),
        }),
      ]);
      const several = rowOf(result, 3);
      expect(codes(several).warnings).toEqual(["several_payers"]);
      expect(
        several.entries.map((e) => [e.paidByUserId, e.amountMinor, e.title]),
      ).toEqual(
        [
          [anna.id, 6000, "Mietauto"],
          [ben.id, 4000, "Mietauto"],
        ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      );
      const share = (id: string) =>
        several.entries.reduce(
          (acc, e) =>
            acc + (e.parts.find((p) => p.userId === id)?.amountMinor ?? 0),
          0,
        );
      expect([share(anna.id), share(ben.id), share(chris.id)]).toEqual([
        3334, 3333, 3333,
      ]);
      expect(rowOf(result, 4)).toMatchObject({
        action: "payment",
        entries: [],
        payment: {
          fromUserId: ben.id,
          toUserId: anna.id,
          amountMinor: 5000,
          currency: "CHF",
          date: "2026-04-03",
          note: "Zahlung",
        },
      });
      const looks = rowOf(result, 5);
      expect(looks.action).toBe("entry");
      expect(codes(looks).warnings).toEqual(["looks_like_payment"]);
      expect(codes(rowOf(result, 6)).errors).toEqual(["paid_does_not_add_up"]);
      expect(result.counts).toMatchObject({
        entries: 4,
        payments: 1,
        severalPayers: 1,
        invalid: 1,
      });

      const decided = run(
        xlsBytes([
          {
            name: "Gruppe",
            rows: [
              [
                "Titel",
                "Betrag",
                "Währung",
                "Von",
                "Datum",
                "Erstellt am",
                "Anna",
                null,
                "Ben",
                null,
              ],
              [
                "Ticket für Ben",
                25,
                "CHF",
                "Anna",
                dateCell("2026-04-04"),
                dateCell("2026-04-04"),
                25,
                0,
                0,
                25,
              ],
              [
                "Zahlung",
                50,
                "CHF",
                "Ben",
                dateCell("2026-04-03"),
                dateCell("2026-04-03"),
                0,
                50,
                50,
                0,
              ],
            ],
          },
        ]),
        { rowOverrides: [{ row: 2, action: "payment" }], payments: "skip" },
      );
      expect(rowOf(decided, 2)).toMatchObject({
        action: "skip",
        skipReason: "payments_skipped",
        payment: { fromUserId: anna.id, toUserId: ben.id },
      });
      expect(rowOf(decided, 3)).toMatchObject({
        action: "skip",
        skipReason: "payments_skipped",
      });
    });

    it("net (Splitwise CSV): the payer from the balance changes, payments, the total line", async () => {
      const { anna, ben, run } = await world();
      const result = run(
        csvBytes(
          [
            [
              "Date",
              "Description",
              "Category",
              "Cost",
              "Currency",
              "Anna",
              "Ben",
            ],
            [],
            [
              "2026-05-01",
              "Groceries",
              "Groceries",
              "84.00",
              "CHF",
              "42.00",
              "-42.00",
            ],
            [
              "2026-05-02",
              "Dinner",
              "Dining out",
              "100.00",
              "CHF",
              "-33.333333",
              "33.333333",
            ],
            [
              "2026-05-03",
              "Anna paid Ben",
              "Payment",
              "20.00",
              "CHF",
              "20.00",
              "-20.00",
            ],
            ["2026-05-04", "Unklar", "General", "10.00", "CHF", "5.00", "5.00"],
            [
              "2026-05-05",
              "Train",
              "Bus/train",
              "12.00",
              "EUR",
              "6.00",
              "-6.00",
            ],
            [
              "2026-05-07",
              "Ticket for Ben",
              "Bus/train",
              "25.00",
              "CHF",
              "25.00",
              "-25.00",
            ],
            ["2026-05-06", "Total balance", " ", " ", "CHF", "34.67", "-34.67"],
          ],
          { delimiter: ",", bom: false },
        ),
      );
      expect(result.layout).toBe("splitwise");
      expect(result.file.delimiter).toBe(",");
      expect(rowOf(result, 3).entries[0]).toMatchObject({
        paidByUserId: anna.id,
        category: "groceries",
        splitMode: "equal",
        participantIds: null,
      });
      const dinner = rowOf(result, 4);
      expect(dinner.entries[0]).toMatchObject({
        paidByUserId: ben.id,
        category: "dining",
      });
      expect(codes(dinner).warnings).toEqual(["shares_as_weights"]);
      expect(
        dinner.entries[0]!.parts.reduce((a, p) => a + p.amountMinor, 0),
      ).toBe(10000);
      expect(rowOf(result, 5)).toMatchObject({
        action: "payment",
        payment: { fromUserId: anna.id, toUserId: ben.id, amountMinor: 2000 },
      });
      expect(codes(rowOf(result, 6)).errors).toEqual(["shares_do_not_add_up"]);
      expect(rowOf(result, 7).entries[0]).toMatchObject({
        currency: "EUR",
        category: "transport",
      });
      const ticket = rowOf(result, 8);
      expect(ticket.action).toBe("entry");
      expect(codes(ticket).warnings).toEqual(["looks_like_payment"]);
      expect(ticket.entries[0]).toMatchObject({
        paidByUserId: anna.id,
        splitMode: "equal",
        participantIds: [ben.id],
      });
      // Named by its total word, not by its first cell (the date).
      expect(rowOf(result, 9)).toMatchObject({
        skipReason: "footer",
        summary: { title: "Total balance" },
      });
      expect(result.counts).toMatchObject({
        rows: 6,
        empty: 1,
        footer: 1,
        payments: 1,
        otherCurrency: 1,
      });
      expect(result.totals.map((t) => t.currency)).toEqual(["CHF", "EUR"]);
      expect(result.unmatched.categories).toEqual([
        { text: "General", count: 1 },
      ]);
    });

    it("net: several people gaining cannot tell the payer, unless a payer column does", async () => {
      const { anna, ben, run } = await world();
      const chris = await createTestUser({ displayName: "Chris" });
      const bytes = csvBytes(
        [
          [
            "Date",
            "Description",
            "Category",
            "Cost",
            "Currency",
            "Anna",
            "Ben",
            "Chris",
          ],
          [
            "2026-05-01",
            "Two paid",
            "General",
            "90.00",
            "CHF",
            "30.00",
            "30.00",
            "-60.00",
          ],
        ],
        { delimiter: "," },
      );
      expect(codes(rowOf(run(bytes), 2)).errors).toEqual([
        "payer_undetermined",
      ]);
      expect(chris.id).toBeTruthy();
      expect(ben.id).toBeTruthy();
      expect(anna.id).toBeTruthy();
    });

    it("Tricount's paid by / paid for columns", async () => {
      const { anna, ben, run } = await world();
      const result = run(
        csvBytes(
          [
            [
              "Title",
              "Amount",
              "Currency",
              "Date",
              "Paid by Anna",
              "Paid by Ben",
              "Paid for Anna",
              "Paid for Ben",
            ],
            [
              "Groceries",
              "50.00",
              "CHF",
              "2026-05-01",
              "50.00",
              "0",
              "25.00",
              "25.00",
            ],
          ],
          { delimiter: "," },
        ),
      );
      expect(result.layout).toBe("tricount");
      expect(rowOf(result, 2).entries[0]).toMatchObject({
        paidByUserId: anna.id,
        splitMode: "equal",
      });
      expect(ben.id).not.toBe(anna.id);
    });
  });

  describe("dates", () => {
    it("asks for the date order when slashed dates read both ways, and reads them with it", async () => {
      const { run } = await world();
      const bytes = csvBytes([
        ["Datum", "Titel", "Betrag"],
        ["03/04/2026", "A", "1"],
        ["05/06/2026", "B", "2"],
      ]);
      const unsure = run(bytes);
      expect(unsure.dates).toEqual({ order: null, needsOrder: true });
      expect(codes(rowOf(unsure, 2)).errors).toEqual(["date_ambiguous"]);
      const sure = run(bytes, { mapping: { dateOrder: "mdy" } });
      expect(sure.dates).toEqual({ order: "mdy", needsOrder: false });
      expect(sure.mapping.dateOrder).toBe("mdy");
      expect(rowOf(sure, 2).entries[0]!.date).toBe("2026-03-04");
      const decided = run(
        csvBytes([
          ["Datum", "Titel", "Betrag"],
          ["03/04/2026", "A", "1"],
          ["25/06/2026", "B", "2"],
        ]),
      );
      expect(decided.dates.order).toBe("dmy");
      expect(rowOf(decided, 2).entries[0]!.date).toBe("2026-04-03");
    });

    it("reads a 1904 workbook's dates", async () => {
      const { run } = await world();
      const bytes = xlsxBytes(
        [
          {
            name: "Mac",
            rows: [
              ["Datum", "Titel", "Betrag"],
              [dateCell1904("2026-03-15"), "Brot", 4],
            ],
          },
        ],
        { date1904: true },
      );
      const result = run(bytes);
      expect(result.file.date1904).toBe(true);
      expect(rowOf(result, 2).entries[0]!.date).toBe("2026-03-15");
    });

    it("refuses dates before 1990 and more than a year ahead", async () => {
      const { run } = await world();
      const result = run(
        csvBytes([
          ["Datum", "Titel", "Betrag"],
          ["1989-12-31", "Alt", "1"],
          ["2027-06-17", "Zukunft", "1"],
          ["2027-06-15", "Nächstes Jahr", "1"],
        ]),
      );
      expect([2, 3, 4].map((r) => codes(rowOf(result, r)).errors)).toEqual([
        ["date_out_of_range"],
        ["date_out_of_range"],
        [],
      ]);
    });
  });

  describe("cells", () => {
    it("reads the cached value of a formula, never the formula", async () => {
      const { run } = await world();
      const result = run(
        xlsx([
          ["Datum", "Titel", "Betrag"],
          ["2026-02-01", "Summe", formulaCell("1+2", 19.989999999999998)],
          ["2026-02-02", "Drittel", formulaCell("100/3", 33.333333333333336)],
        ]),
      );
      expect(rowOf(result, 2).entries[0]!.amountMinor).toBe(1999);
      expect(rowOf(result, 3).entries[0]!.amountMinor).toBe(3333);
      expect(codes(rowOf(result, 3)).warnings).toEqual(["amount_rounded"]);
    });

    it("cuts a long title, takes the payee for a missing title, and refuses a row with neither", async () => {
      const { run } = await world();
      const result = run(
        xlsx([
          ["Datum", "Titel", "Betrag", "Händler"],
          ["2026-02-01", "x".repeat(250), 5, null],
          ["2026-02-02", null, 5, "Beispiel Markt"],
          ["2026-02-03", null, 5, null],
        ]),
      );
      expect(rowOf(result, 2).entries[0]!.title).toHaveLength(200);
      expect(codes(rowOf(result, 2)).warnings).toEqual(["title_truncated"]);
      expect(rowOf(result, 3).entries[0]).toMatchObject({
        title: "Beispiel Markt",
        payee: "Beispiel Markt",
      });
      expect(codes(rowOf(result, 3)).warnings).toEqual(["title_from_payee"]);
      expect(codes(rowOf(result, 4)).errors).toEqual(["missing_value"]);
    });

    it("cuts a long payee to the cap of the cost field", async () => {
      const { run } = await world();
      const result = run(
        xlsx([
          ["Datum", "Titel", "Betrag", "Händler"],
          ["2026-02-01", "Brot", 5, "y".repeat(COST_PAYEE_MAX + 1)],
          ["2026-02-02", "Milch", 5, "z".repeat(COST_PAYEE_MAX)],
        ]),
      );
      expect(rowOf(result, 2).entries[0]!.payee).toHaveLength(COST_PAYEE_MAX);
      expect(rowOf(result, 2).warnings).toEqual([
        expect.objectContaining({ field: "payee", code: "payee_truncated" }),
      ]);
      expect(rowOf(result, 3).warnings).toEqual([]);
      expect(
        createCostRequestSchema.shape.payee.safeParse(
          "y".repeat(COST_PAYEE_MAX + 1),
        ).success,
      ).toBe(false);
    });

    it("types the limit a file is too large by", () => {
      // @ts-expect-error -- not one of COST_IMPORT_TOO_LARGE_LIMITS
      const wrong = new CostImportError("too_large", { limit: "nope" });
      const right = new CostImportError("too_large", { limit: "request" });
      expect([wrong.code, right.details]).toEqual([
        "too_large",
        { limit: "request" },
      ]);
      expect(COST_IMPORT_TOO_LARGE_LIMITS).toContain("costs");
    });

    it("reads amounts with currencies and asks for the decimal separator where the column does not tell", async () => {
      const { run } = await world();
      const result = run(
        csvBytes([
          ["Datum", "Titel", "Betrag"],
          ["2026-02-01", "A", "EUR 12,50"],
          ["2026-02-02", "B", "1.234"],
        ]),
      );
      expect(rowOf(result, 2).entries[0]).toMatchObject({
        amountMinor: 1250,
        currency: "EUR",
      });
      expect(rowOf(result, 3).entries[0]).toMatchObject({
        amountMinor: 123400,
      });
      const unsure = run(
        csvBytes([
          ["Datum", "Titel", "Betrag"],
          ["2026-02-02", "B", "1.234"],
        ]),
      );
      expect(result.amounts).toEqual({ separator: ",", needsSeparator: false });
      expect(rowOf(unsure, 2).errors).toEqual([
        expect.objectContaining({
          field: "amount",
          code: "amount_ambiguous",
          value: "1.234",
        }),
      ]);
      expect(unsure.amounts).toEqual({ separator: null, needsSeparator: true });
      const sure = run(
        csvBytes([
          ["Datum", "Titel", "Betrag"],
          ["2026-02-02", "B", "1.234"],
        ]),
        {
          mapping: { decimalSeparator: "." },
        },
      );
      expect(rowOf(sure, 2).entries[0]!.amountMinor).toBe(123);
      expect(codes(rowOf(sure, 2)).warnings).toEqual(["amount_rounded"]);
      expect(sure.amounts).toEqual({ separator: ".", needsSeparator: false });
      // Anything else that is no amount keeps its own code.
      const garbled = run(
        csvBytes([
          ["Datum", "Titel", "Betrag"],
          ["2026-02-02", "B", "zwölf"],
          ["2026-02-03", "C", "50%"],
        ]),
      );
      expect(codes(rowOf(garbled, 2)).errors).toEqual(["invalid_amount"]);
      expect(codes(rowOf(garbled, 3)).errors).toEqual(["invalid_amount"]);
      expect(garbled.amounts.needsSeparator).toBe(false);
    });

    it("says when a person's column reads both ways, with the same code", async () => {
      const { anna, ben, run } = await world();
      const bytes = csvBytes([
        ["Datum", "Titel", "Betrag", "Anna", "Ben"],
        ["2026-02-02", "Sofa", "2000", "1.000", "1.000"],
      ]);
      const persons = {
        mode: "share",
        columns: [
          { column: 3, role: "share", userId: anna.id },
          { column: 4, role: "share", userId: ben.id },
        ],
      };
      const unsure = run(bytes, { mapping: { persons } });
      expect(
        rowOf(unsure, 2).errors.map((e) => [e.field, e.code, e.value]),
      ).toEqual([
        ["persons", "amount_ambiguous", "1.000"],
        ["persons", "amount_ambiguous", "1.000"],
      ]);
      expect(unsure.amounts).toEqual({ separator: null, needsSeparator: true });
      const sure = run(bytes, {
        mapping: { persons, decimalSeparator: "," },
      });
      expect(rowOf(sure, 2).entries[0]!.parts).toEqual(
        [
          { userId: anna.id, amountMinor: 100000 },
          { userId: ben.id, amountMinor: 100000 },
        ].sort((a, b) => (a.userId < b.userId ? -1 : 1)),
      );
      expect(sure.amounts).toEqual({ separator: ",", needsSeparator: false });
    });
  });

  describe("sheets, header rows and refusals", () => {
    it("reads the first visible sheet, a hidden one by name", async () => {
      const { run } = await world();
      const bytes = xlsxBytes([
        {
          name: "Alt",
          hidden: true,
          rows: [
            ["Datum", "Titel", "Betrag"],
            ["2026-01-01", "Versteckt", 1],
          ],
        },
        {
          name: "Neu",
          rows: [
            ["Datum", "Titel", "Betrag"],
            ["2026-01-02", "Sichtbar", 2],
          ],
        },
      ]);
      expect(run(bytes).sheet).toBe("Neu");
      const hidden = run(bytes, { sheet: "Alt" });
      expect(hidden.sheets).toEqual([
        { name: "Alt", hidden: true, rows: 2 },
        { name: "Neu", hidden: false, rows: 2 },
      ]);
      expect(rowOf(hidden, 2).entries[0]!.title).toBe("Versteckt");
    });

    it("refuses a sheet without a header row it can find, showing the first rows; the request can name it", async () => {
      const { run } = await world();
      const bytes = csvBytes([
        ["Wann", "Wofür", "Wieviel"],
        ["2026-01-02", "Brot", "4.50"],
      ]);
      expect(refusal(() => run(bytes))).toEqual({
        code: "no_header_row",
        details: {
          rows: [
            { row: 1, cells: ["Wann", "Wofür", "Wieviel"] },
            { row: 2, cells: ["2026-01-02", "Brot", "4.50"] },
          ],
          sheets: [{ name: "csv", hidden: false, rows: 2 }],
          sheet: "csv",
        },
      });
      const named = run(bytes, {
        headerRow: 1,
        mapping: { columns: { date: 0, title: 1, amount: 2 } },
      });
      expect(named.headerRow).toBe(1);
      expect(rowOf(named, 2).entries[0]).toMatchObject({
        title: "Brot",
        amountMinor: 450,
      });
      const without = run(csvBytes([["2026-01-02", "Brot", "4.50"]]), {
        headerRow: 0,
        mapping: { columns: { date: 0, title: 1, amount: 2 } },
      });
      expect(without.headerRow).toBe(0);
      expect(without.columns.map((c) => c.header)).toEqual(["", "", ""]);
      expect(rowOf(without, 1).entries).toHaveLength(1);
    });

    it("names the sheets with the refusal, so another sheet can be picked", async () => {
      const { run } = await world();
      const bytes = xlsxBytes([
        { name: "Deckblatt", rows: [["Ferien 2026"], ["von Anna und Ben"]] },
        { name: "Versteckt", hidden: true, rows: [["nichts"]] },
        {
          name: "Ausgaben",
          rows: [
            ["Datum", "Titel", "Betrag"],
            ["2026-01-02", "Brot", 4.5],
          ],
        },
      ]);
      expect(refusal(() => run(bytes))).toEqual({
        code: "no_header_row",
        details: {
          rows: [
            { row: 1, cells: ["Ferien 2026"] },
            { row: 2, cells: ["von Anna und Ben"] },
          ],
          sheets: [
            { name: "Deckblatt", hidden: false, rows: 2 },
            { name: "Versteckt", hidden: true, rows: 1 },
            { name: "Ausgaben", hidden: false, rows: 2 },
          ],
          sheet: "Deckblatt",
        },
      });
      expect(rowOf(run(bytes, { sheet: "Ausgaben" }), 2).entries).toHaveLength(
        1,
      );
    });

    it("refuses more than 5000 data rows, never cuts them", async () => {
      const { run } = await world();
      const rows = (n: number) => [
        ["Datum", "Titel", "Betrag"],
        ...Array.from({ length: n }, (_, i) => [
          "2026-01-02",
          `P${i}`,
          String(i + 1),
        ]),
      ];
      expect(run(csvBytes(rows(5_000))).counts.rows).toBe(5_000);
      expect(refusal(() => run(csvBytes(rows(5_001))))).toEqual({
        code: "too_many_rows",
        details: {
          limit: 5_000,
          rows: 5_001,
          sheets: [{ name: "csv", hidden: false, rows: 5_002 }],
          sheet: "csv",
        },
      });
    }, 60_000);

    it("names the workbook's sheets when the sheet read is over a cap, so another one can be picked", async () => {
      const { run } = await world();
      const wide: FixtureCell[] = Array.from({ length: 70 }, (_, i) => i);
      const bytes = xlsxBytes([
        { name: "Pivot", rows: [["Datum", "Titel", "Betrag"], wide] },
        {
          name: "Kosten",
          rows: [
            ["Datum", "Titel", "Betrag"],
            ["2026-01-02", "Brot", 4.5],
          ],
        },
      ]);
      expect(refusal(() => run(bytes))).toEqual({
        code: "too_many_columns",
        details: {
          limit: 64,
          row: 2,
          sheets: [
            { name: "Pivot", hidden: false, rows: 2 },
            { name: "Kosten", hidden: false, rows: 2 },
          ],
          sheet: "Pivot",
        },
      });
      expect(rowOf(run(bytes, { sheet: "Kosten" }), 2).entries).toHaveLength(1);
      expect(
        refusal(() =>
          run(csvBytes([["Datum", "Titel", "Betrag"], wide.map(String)])),
        ),
      ).toEqual({
        code: "too_many_columns",
        details: {
          limit: 64,
          row: 2,
          sheets: [{ name: "csv", hidden: false, rows: 2 }],
          sheet: "csv",
        },
      });
    });

    it("refuses mappings that do not fit", async () => {
      const { anna, book, run } = await world();
      const bytes = csvBytes([
        ["Datum", "Titel", "Betrag", "Anna"],
        ["2026-01-02", "Brot", "4.50", "4.50"],
      ]);
      const archived = createCostBook(ctx(), {
        name: "Alt",
        defaultSplitMode: "equal",
        taxRelevant: false,
      });
      updateCostBook(ctx(), archived.id, { archived: true });
      for (const [options, field] of [
        [{ defaults: { bookId: "nope" } }, "defaults.bookId"],
        [{ defaults: { bookId: archived.id } }, "defaults.bookId"],
        [{ defaults: { paidByUserId: "nobody" } }, "defaults.paidByUserId"],
        [{ bookMap: [{ text: "x", bookId: "nope" }] }, "bookMap.0.bookId"],
        [
          { personMap: [{ text: "x", userId: "nobody" }] },
          "personMap.0.userId",
        ],
        [
          {
            mapping: {
              persons: {
                mode: "net",
                columns: [{ column: 3, role: "share", userId: anna.id }],
              },
            },
          },
          "mapping.persons.columns",
        ],
        [
          {
            mapping: {
              persons: {
                mode: "share",
                columns: [{ column: 2, role: "share", userId: anna.id }],
              },
            },
          },
          "mapping.persons.columns",
        ],
        [
          { mapping: { persons: { mode: "share", columns: [] } } },
          "mapping.persons.columns",
        ],
        [
          {
            mapping: {
              persons: {
                mode: "share",
                columns: [{ column: 3, role: "share", userId: "nobody" }],
              },
            },
          },
          "mapping.persons.columns",
        ],
      ] as const) {
        expect([field, refusal(() => run(bytes, options))]).toEqual([
          field,
          { code: "mapping_invalid", details: { field } },
        ]);
      }
      expect(book("Wohnung")).toBeTruthy();
    });
  });

  describe("books, people and categories named in the sheet", () => {
    it("matches books by name or slug and people by name, lists what matched nothing, and maps it on request", async () => {
      const { anna, ben, book, run } = await world();
      const bytes = csvBytes([
        ["Datum", "Titel", "Betrag", "Buch", "Bezahlt von"],
        ["2026-01-02", "A", "1", "haushalt", "anna"],
        ["2026-01-03", "B", "2", "Auto", "BEN"],
        ["2026-01-04", "C", "3", "Ferien", "Mike"],
        ["2026-01-05", "D", "4", "Ferien", "Mike"],
      ]);
      const first = run(bytes);
      expect(rowOf(first, 2).entries[0]).toMatchObject({
        bookId: book("Haushalt").id,
        paidByUserId: anna.id,
        splitMode: "equal",
      });
      expect(rowOf(first, 3).entries[0]).toMatchObject({
        bookId: book("Auto").id,
        paidByUserId: ben.id,
      });
      expect(codes(rowOf(first, 4)).errors).toEqual([
        "unknown_book",
        "unknown_person",
      ]);
      expect(first.unmatched).toEqual({
        categories: [],
        books: [{ text: "Ferien", count: 2 }],
        people: [{ text: "Mike", count: 2 }],
      });
      expect(first.mapped).toEqual({ categories: [], books: [], people: [] });
      const mapped = run(bytes, {
        bookMap: [{ text: "ferien", bookId: book("Haushalt").id }],
        personMap: [
          { text: "Mike", userId: ben.id },
          { text: "Nirgends", userId: anna.id },
        ],
        categoryMap: [{ text: "Nirgends", category: "travel" }],
      });
      expect(rowOf(mapped, 4).entries[0]).toMatchObject({
        bookId: book("Haushalt").id,
        paidByUserId: ben.id,
      });
      expect(mapped.unmatched).toEqual({
        categories: [],
        books: [],
        people: [],
      });
      // What the maps resolved, for the texts the sheet has: names matched by themselves are not in it.
      expect(mapped.mapped).toEqual({
        categories: [],
        books: [{ text: "ferien", count: 2, bookId: book("Haushalt").id }],
        people: [{ text: "Mike", count: 2, userId: ben.id }],
      });
      const outside = run(bytes, {
        personMap: [{ text: "MIKE", userId: null }],
      });
      expect(
        rowOf(outside, 4).errors.map((e) => [e.code, e.message]),
      ).toContainEqual(["unknown_person", "Not a member of the household"]);
      // Mapped to nobody on purpose: resolved, not open.
      expect(outside.unmatched.people).toEqual([]);
      expect(outside.mapped.people).toEqual([
        { text: "MIKE", count: 2, userId: null },
      ]);
    });

    it("counts a text once per row, also when payer and recipient name it", async () => {
      const { ben, run } = await world();
      const bytes = csvBytes([
        ["Datum", "Titel", "Betrag", "Von", "An"],
        ["2026-01-02", "Zahlung", "10", "Mike", "Mike"],
        ["2026-01-03", "Zahlung", "10", "Lia", "mike"],
      ]);
      const open = run(bytes, {
        mapping: { columns: { payer: 3, recipient: 4 } },
      });
      expect(open.unmatched.people).toEqual([
        { text: "Mike", count: 2 },
        { text: "Lia", count: 1 },
      ]);
      const mapped = run(bytes, {
        mapping: { columns: { payer: 3, recipient: 4 } },
        personMap: [{ text: "mike", userId: ben.id }],
      });
      expect(mapped.mapped.people).toEqual([
        { text: "mike", count: 2, userId: ben.id },
      ]);
    });
  });

  describe("what grows with the household's data", () => {
    const sheetOfBooks = (rows: number) =>
      csvBytes([
        ["Datum", "Titel", "Betrag", "Buch"],
        ...Array.from({ length: rows }, (_, i) => [
          "2026-01-02",
          `P${i}`,
          "1",
          `Unbekannt ${i % 50}`,
        ]),
      ]);

    it("looks books up by name and slug in maps: 5000 rows against 3000 books cost what they cost against three", async () => {
      const { run } = await world();
      const bytes = sheetOfBooks(5_000);
      const few = msOf(() => run(bytes));
      const now = new Date();
      for (let i = 0; i < 3_000; i += 500) {
        test.db
          .insert(costBooks)
          .values(
            Array.from({ length: 500 }, (_, j) => ({
              name: `Buch ${i + j}`,
              slug: `buch-${i + j}`,
              createdAt: now,
              updatedAt: now,
            })),
          )
          .run();
      }
      let result: ReturnType<typeof run> | undefined;
      const many = msOf(() => (result = run(bytes)));
      expect(result!.counts.invalid).toBe(5_000);
      expect(result!.unmatched.books).toHaveLength(50);
      // With a scan of the books per row this was 40 times slower (11.9 s against 0.28 s).
      expect(many).toBeLessThan(few * 3 + 300);
      // A book named in the sheet is still found by name, by slug and through the map.
      const named = run(
        csvBytes([
          ["Datum", "Titel", "Betrag", "Buch"],
          ["2026-01-02", "A", "1", "BUCH 2999"],
          ["2026-01-02", "B", "1", "buch-17"],
          ["2026-01-02", "C", "1", "Ferien"],
        ]),
        {
          bookMap: [
            {
              text: "ferien",
              bookId: listCostBooks(ctx(), {}, { limit: 1 }).items[0]!.id,
            },
          ],
        },
      );
      expect(named.counts.invalid).toBe(0);
    }, 120_000);

    it("reads only the entries of the sheet's own days, and only the columns a duplicate needs", async () => {
      const { anna, book, run } = await world();
      const bytes = csvBytes([
        ["Datum", "Titel", "Betrag"],
        ...Array.from({ length: 1_000 }, (_, i) => [
          `2026-0${1 + (i % 2) * 4}-0${1 + (i % 9)}`,
          `P${i}`,
          "1",
        ]),
      ]);
      const empty = msOf(() => run(bytes));
      // A large ledger on other days of the sheet's span, with long notes, and one entry the sheet repeats.
      const now = new Date();
      const notes = "n".repeat(8_000);
      for (let i = 0; i < 10_000; i += 1_000) {
        test.db
          .insert(costEntries)
          .values(
            Array.from({ length: 1_000 }, (_, j) => ({
              bookId: book("Wohnung").id,
              date: `2026-03-${String(1 + ((i + j) % 28)).padStart(2, "0")}`,
              title: `Alt ${i + j}`,
              amountMinor: 100 as Minor,
              currency: "CHF",
              category: "other" as const,
              notes,
              splitMode: "none" as const,
              createdBy: anna.id,
              createdAt: now,
              updatedAt: now,
            })),
          )
          .run();
      }
      test.db
        .insert(costEntries)
        .values({
          bookId: book("Wohnung").id,
          date: "2026-01-01",
          title: "P0",
          amountMinor: 100 as Minor,
          currency: "CHF",
          category: "other",
          splitMode: "none",
          createdBy: anna.id,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      let result: ReturnType<typeof run> | undefined;
      const large = msOf(() => (result = run(bytes)));
      expect(result!.counts.duplicates).toBe(1);
      // Reading every column of every entry in the sheet's span added 110 ms here (and 360 MiB of heap at 90'000 entries).
      expect(large).toBeLessThan(empty * 1.3 + 50);
    }, 120_000);
  });

  it("goes through the parser process the same way", async () => {
    const { anna } = await world();
    const bytes = csvBytes([
      ["Datum", "Titel", "Betrag"],
      ["2026-01-02", "Brot", "4.50"],
    ]);
    const result = await importCosts(
      ctx(),
      { bytes, options: costImportOptionsSchema.parse({}), today: TODAY },
      { id: anna.id, role: "admin" },
    );
    expect(result.counts.entries).toBe(1);
    expect(result.file.sha256).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    expect(test.db.select().from(settlements).all()).toHaveLength(0);
  });
});
