import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCostBookRequestSchema } from "#lib/api/schemas/cost-books.ts";
import {
  costImportOptionsSchema,
  type CostImportResult,
  type CostImportRow,
} from "#lib/api/schemas/cost-import.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { csvBytes } from "#lib/testing/fixtures/spreadsheets.ts";
import { createCostBook, listCostBooks } from "../books";
import { CostImportError } from "./errors";
import { buildImport } from "./import";
import { parseFile } from "./parse";

describe("importing into a book with people outside the household", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  async function world() {
    const anna = await createTestUser({
      displayName: "Anna",
      username: "anna",
    });
    await createTestUser({ displayName: "Ben", username: "ben" });
    const group = createCostBook(
      ctx(),
      createCostBookRequestSchema.parse({
        name: "Skiweekend",
        participants: [{ userId: anna.id }, { name: "Carla" }],
      }),
    );
    const run = (bytes: Uint8Array, options: object = {}) =>
      buildImport(ctx(), parseFile({ bytes }), {
        fileSha: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
        options: costImportOptionsSchema.parse(options),
        today: "2026-06-15",
        caller: { id: anna.id, role: "admin" },
      });
    return { anna, group, run };
  }
  const codes = (row: CostImportRow) => row.errors.map((e) => e.code);
  const rowOf = (result: CostImportResult, n: number) =>
    [...result.rows, ...result.issues].find((r) => r.row === n)!;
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

  it("does not know the group book by name: its rows are unknown_book", async () => {
    const { run } = await world();
    const result = run(
      csvBytes([
        ["Datum", "Titel", "Betrag", "Buch"],
        ["2026-01-02", "Skipass", "100", "Skiweekend"],
      ]),
    );
    expect(codes(rowOf(result, 2))).toContain("unknown_book");
  });

  it("refuses it as the book rows without one go to", async () => {
    const { group, run } = await world();
    const bytes = csvBytes([
      ["Datum", "Titel", "Betrag"],
      ["2026-01-02", "Skipass", "100"],
    ]);
    expect(
      refusal(() => run(bytes, { defaults: { bookId: group.id } })),
    ).toMatchObject({
      code: "mapping_invalid",
      details: { field: "defaults.bookId" },
    });
  });

  it("never books into a group book that still carries the legacy default flag", async () => {
    const { group, run } = await world();
    // A book given people before the default was kept ordinary: the flag stays on it in the database.
    test.db.$client.run("update cost_books set is_default = 0");
    test.db.$client.run("update cost_books set is_default = 1 where id = ?", [
      group.id,
    ]);
    const bytes = csvBytes([
      ["Datum", "Titel", "Betrag"],
      ["2026-01-02", "Skipass", "100"],
    ]);
    const result = run(bytes);
    const standard = listCostBooks(ctx(), {}, { limit: 50 }).items.find(
      (b) => b.isDefault,
    )!;
    expect(standard.group).toBe(false);
    expect(result.defaults.bookId).toBe(standard.id);
    expect(result.defaults.bookId).not.toBe(group.id);
    expect(result.counts.invalid).toBe(0);
  });
});
