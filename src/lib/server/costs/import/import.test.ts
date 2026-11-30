import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  costImportOptionsSchema,
  type CostImportResult,
  type CostImportRow,
} from "#lib/api/schemas/cost-import.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import {
  csvBytes,
  dateCell,
  dateCell1904,
  formulaCell,
  xlsBytes,
  xlsxBytes,
  type FixtureCell,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { costEntries, settlements } from "#lib/server/db.ts";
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
          userId,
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
        skipped: 4,
        entries: 4,
        payments: 0,
        severalPayers: 0,
        otherCurrency: 0,
        warnings: 0,
      });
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
      expect(result.issues.map((r) => r.row)).toEqual([8, 9]);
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
      expect(rowOf(result, 9)).toMatchObject({ skipReason: "footer" });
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
      expect(codes(rowOf(unsure, 2)).errors).toEqual(["invalid_amount"]);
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
        details: { limit: 5_000, rows: 5_001 },
      });
    }, 60_000);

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
      const mapped = run(bytes, {
        bookMap: [{ text: "ferien", bookId: book("Haushalt").id }],
        personMap: [{ text: "Mike", userId: ben.id }],
      });
      expect(rowOf(mapped, 4).entries[0]).toMatchObject({
        bookId: book("Haushalt").id,
        paidByUserId: ben.id,
      });
      const outside = run(bytes, {
        personMap: [{ text: "Mike", userId: null }],
      });
      expect(
        rowOf(outside, 4).errors.map((e) => [e.code, e.message]),
      ).toContainEqual(["unknown_person", "Not a member of the household"]);
    });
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
      anna.id,
    );
    expect(result.counts.entries).toBe(1);
    expect(result.file.sha256).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    expect(test.db.select().from(settlements).all()).toHaveLength(0);
  });
});
