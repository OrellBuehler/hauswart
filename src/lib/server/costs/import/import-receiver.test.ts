import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { UserRole } from "#lib/api/enums.ts";
import {
  costImportOptionsSchema,
  type CostImportResult,
  type CostImportRow,
} from "#lib/api/schemas/cost-import.ts";
import { costEntries, settlements } from "#lib/server/db.ts";
import { createTestUser, setUserRole } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import {
  xlsxBytes,
  type FixtureCell,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { buildImport } from "./import";
import { parseFile } from "./parse";

describe("importing payments: only the receiver, or an administrator", () => {
  const test = useTestDB();
  const ctx = () => ctxAt(test.db);

  async function world() {
    const anna = await createTestUser({ displayName: "Anna" });
    const ben = await createTestUser({ displayName: "Ben" });
    const boss = await createTestUser({ displayName: "Dora", role: "admin" });
    const run = (
      bytes: Uint8Array,
      who: { id: string; role: UserRole },
      options: object = {},
    ) =>
      buildImport(ctx(), parseFile({ bytes }), {
        fileSha: createHash("sha256").update(bytes).digest("hex"),
        bytes: bytes.length,
        options: costImportOptionsSchema.parse(options),
        today: "2026-06-15",
        caller: { id: who.id, role: who.role },
      });
    return { anna, ben, boss, run };
  }

  const head = [
    "Datum",
    "Titel",
    "Betrag",
    "Kategorie",
    "Anna bezahlt",
    "Anna Anteil",
    "Ben bezahlt",
    "Ben Anteil",
  ];
  const sheet = (...rows: FixtureCell[][]) =>
    xlsxBytes([{ name: "Ferien", rows: [head, ...rows] }]);
  const benPaysAnna: FixtureCell[] = [
    "2026-04-03",
    "Zahlung",
    50,
    null,
    0,
    50,
    50,
    0,
  ];
  const annaPaysBen: FixtureCell[] = [
    "2026-04-05",
    "Zahlung",
    20,
    null,
    20,
    0,
    0,
    20,
  ];
  const glace: FixtureCell[] = [
    "2026-04-04",
    "Glace",
    9,
    "Freizeit",
    0,
    4.5,
    9,
    4.5,
  ];
  const file = () => sheet(benPaysAnna, annaPaysBen, glace);

  const rowOf = (result: CostImportResult, n: number): CostImportRow =>
    [...result.rows, ...result.issues].find((r) => r.row === n)!;
  const kinds = (result: CostImportResult) =>
    result.rows.map((r) => [r.action, r.skipReason]);
  const stored = () =>
    test.db
      .select()
      .from(settlements)
      .all()
      .map((s) => `${s.amountMinor}`)
      .sort();

  it("leaves out the payment a member does not receive, and says why in the usual reason", async () => {
    const { ben, run } = await world();
    const result = run(file(), ben);
    expect(kinds(result)).toEqual([
      ["skip", "payments_skipped"],
      ["payment", null],
      ["entry", null],
    ]);
    expect(rowOf(result, 2).payment).toMatchObject({ amountMinor: 5000 });
    expect(result.counts).toMatchObject({
      rows: 3,
      entryRows: 1,
      payments: 1,
      skipped: 1,
      skippedBy: { payments_skipped: 1 },
    });
    expect(result.totals).toMatchObject([{ payments: 1, paymentsMinor: 2000 }]);
    expect(result.booked).toBeNull();
  });

  it("books the payments the member receives and none other", async () => {
    const { ben, run } = await world();
    const result = run(file(), ben, { dryRun: false });
    expect(result.booked).toMatchObject({ entries: 1, payments: 1 });
    expect(stored()).toEqual(["2000"]);
    expect(test.db.select().from(costEntries).all()).toHaveLength(1);
  });

  it("looks at the receiver of each row, so the other member gets the other payment", async () => {
    const { anna, run } = await world();
    const result = run(file(), anna, { dryRun: false });
    expect(kinds(result)).toEqual([
      ["payment", null],
      ["skip", "payments_skipped"],
      ["entry", null],
    ]);
    expect(stored()).toEqual(["5000"]);
  });

  it("books every payment for an administrator", async () => {
    const { boss, run } = await world();
    expect(kinds(run(file(), boss))).toEqual([
      ["payment", null],
      ["payment", null],
      ["entry", null],
    ]);
    expect(run(file(), boss, { dryRun: false }).booked).toMatchObject({
      payments: 2,
    });
    expect(stored()).toEqual(["2000", "5000"]);
  });

  it("goes by the role the person holds now", async () => {
    const { ben, run } = await world();
    expect(run(file(), ben).counts.payments).toBe(1);
    setUserRole(ben.id, "admin");
    expect(run(file(), { id: ben.id, role: "admin" }).counts.payments).toBe(2);
  });

  it("is the same reason as leaving payments out by request, and adds up the same", async () => {
    const { anna, run } = await world();
    const byRight = run(file(), anna);
    const byRequest = run(file(), anna, { payments: "skip" });
    expect(byRight.counts.skippedBy.payments_skipped).toBe(1);
    expect(byRequest.counts.skippedBy.payments_skipped).toBe(2);
    for (const c of [byRight.counts, byRequest.counts]) {
      expect(c.rows).toBe(c.entryRows + c.payments + c.skipped);
      expect(c.rows).toBe(c.valid + c.invalid);
    }
  });

  it("does not call a payment that is left out a duplicate of one that exists", async () => {
    const { anna, ben, run } = await world();
    run(file(), anna, { dryRun: false });
    const preview = run(file(), ben);
    expect(rowOf(preview, 2)).toMatchObject({
      duplicate: false,
      skipReason: "payments_skipped",
    });
    expect(rowOf(preview, 3)).toMatchObject({
      duplicate: false,
      skipReason: null,
    });
  });

  it("keeps the order of the reasons: override and invalid come first, then the rights", async () => {
    const { ben, run } = await world();
    const left = run(file(), ben, {
      rowOverrides: [{ row: 2, action: "skip" }],
    });
    expect(rowOf(left, 2).skipReason).toBe("override");
    const broken = run(
      sheet(["morgen", "Zahlung", 50, null, 0, 50, 50, 0]),
      ben,
    );
    expect(rowOf(broken, 2)).toMatchObject({ skipReason: "invalid" });
  });

  it("does not turn an already imported payment into a left out one when the role has changed", async () => {
    const { ben, run } = await world();
    run(file(), { id: ben.id, role: "admin" }, { dryRun: false });
    const again = run(file(), ben);
    expect(kinds(again)).toEqual([
      ["skip", "already_imported"],
      ["skip", "already_imported"],
      ["skip", "already_imported"],
    ]);
    expect(again.counts.skippedBy).toMatchObject({
      already_imported: 3,
      payments_skipped: 0,
    });
  });

  it("leaves a row booked as an entry alone: only payments are the receiver's", async () => {
    const { ben, run } = await world();
    const result = run(file(), ben, {
      dryRun: false,
      rowOverrides: [{ row: 2, action: "entry" }],
    });
    expect(result.booked).toMatchObject({ entries: 2, payments: 1 });
  });
});
