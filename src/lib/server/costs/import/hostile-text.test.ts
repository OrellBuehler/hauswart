import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { costImportOptionsSchema } from "#lib/api/schemas/cost-import.ts";
import { createTestUser } from "#lib/testing/auth.ts";
import { useTestDB } from "#lib/testing/db.ts";
import { ctxAt } from "#lib/testing/domain.ts";
import { csvBytes, xlsxBytes } from "#lib/testing/fixtures/spreadsheets.ts";
import { buildImport } from "./import";
import { parseIsolated } from "./runner";

/*
 * Text built to make backtracking patterns take quadratic time, in every cell a sheet can have. The preview runs on the
 * server's main thread, so it must stay within a few seconds whatever the cells say: cells are cut to 4000 characters
 * where the grid is built, and nothing matches a pattern against text longer than a value or a header can be.
 */

const HOSTILE = [
  ":".repeat(7999) + "x",
  "1" + " ".repeat(7998) + "!",
  "(".repeat(8000),
  " ".repeat(7999) + "x",
  "a,".repeat(4000),
  "1.".repeat(4000) + "x",
  "15/".repeat(2666) + "x",
];

describe("hostile text in every cell", () => {
  const test = useTestDB();

  let anna: { id: string } | null = null;
  async function preview(bytes: Uint8Array) {
    anna ??= await createTestUser({ displayName: "Anna" });
    const parsed = await parseIsolated({ bytes }, { timeoutMs: 60_000 });
    const started = performance.now();
    const result = buildImport(ctxAt(test.db), parsed.file, {
      fileSha: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
      options: costImportOptionsSchema.parse({}),
      today: "2026-06-15",
      caller: { id: anna.id, role: "admin" },
    });
    return { result, ms: performance.now() - started };
  }

  const header = [
    "Datum",
    "Titel",
    "Betrag",
    "Kategorie",
    "Notiz",
    "Bezahlt von",
    "Währung",
    "Tags",
    "Händler",
    "Buch",
  ];

  it("5000 rows of 64 columns, every cell 8000 characters of hostile text, previews in a few seconds", async () => {
    const rows: string[][] = [
      [...header, ...Array.from({ length: 54 }, (_, i) => `S${i}`)],
    ];
    for (let r = 0; r < 5_000; r++) {
      rows.push(
        Array.from(
          { length: 64 },
          (_, c) => HOSTILE[(r + c) % HOSTILE.length]!,
        ),
      );
    }
    const bytes = xlsxBytes([{ name: "Böse", rows }], { sharedStrings: true });
    const { result, ms } = await preview(bytes);
    expect(result.counts.rows).toBe(5_000);
    expect(result.counts.invalid).toBe(5_000);
    // The same sheet of ordinary text: hostile text may cost a few times as much, not hundreds (it cost 173 s).
    const plain = await preview(
      xlsxBytes(
        [
          {
            name: "Gut",
            rows: rows.map((r, i) =>
              i === 0 ? r : r.map((_, c) => `Text ${(c + i) % HOSTILE.length}`),
            ),
          },
        ],
        { sharedStrings: true },
      ),
    );
    expect(ms).toBeLessThan(plain.ms * 6 + 500);
  }, 120_000);

  it("a 5 MiB CSV of 8000-character fields previews in a few seconds", async () => {
    const lines: string[][] = [header];
    for (let r = 0; r < 19; r++) {
      lines.push(
        Array.from(
          { length: 32 },
          (_, c) => HOSTILE[(r + c) % HOSTILE.length]!,
        ),
      );
    }
    // `sep=;` pins the separator: the commas of one pattern would otherwise win the detection (and be too many columns).
    const bytes = new Uint8Array([
      ...new TextEncoder().encode("sep=;\r\n"),
      ...csvBytes(lines, { bom: false }),
    ]);
    expect(bytes.length).toBeGreaterThan(4 * 1024 * 1024);
    const { result, ms } = await preview(bytes);
    expect(result.counts.rows).toBe(19);
    const plain = await preview(
      csvBytes(
        lines.map((l, i) =>
          i === 0 ? l : l.map((_, c) => `Text ${(c + i) % HOSTILE.length}`),
        ),
      ),
    );
    expect(ms).toBeLessThan(plain.ms * 20 + 500);
  }, 60_000);

  it("a category of hostile text on 200 rows, and unmapped columns of hostile text, preview at once", async () => {
    const rows: (string | number)[][] = [
      [...header.slice(0, 4), ...Array.from({ length: 10 }, (_, i) => `U${i}`)],
    ];
    for (let r = 0; r < 200; r++) {
      rows.push([
        "2026-01-02",
        `Posten ${r}`,
        12.5,
        ":".repeat(7999) + "x",
        ...Array.from({ length: 10 }, () => "1" + " ".repeat(7998) + "!"),
      ]);
    }
    const bytes = xlsxBytes([{ name: "Kosten", rows }], {
      sharedStrings: true,
    });
    const { result, ms } = await preview(bytes);
    expect(result.counts).toMatchObject({ rows: 200, invalid: 0 });
    const plain = await preview(
      xlsxBytes(
        [
          {
            name: "Kosten",
            rows: rows.map((r, i) =>
              i === 0 ? r : r.map((c, j) => (j < 3 ? c : `Text ${j}`)),
            ),
          },
        ],
        { sharedStrings: true },
      ),
    );
    expect(result.unmatched.categories).toHaveLength(1);
    expect(result.unmatched.categories[0]!.text.length).toBeLessThanOrEqual(
      4000,
    );
    expect(ms).toBeLessThan(plain.ms * 20 + 300);
  }, 60_000);
});
