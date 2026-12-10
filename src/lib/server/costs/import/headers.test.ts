import { describe, expect, it } from "vitest";
import { budgetFrom, msOf } from "#lib/testing/timing.ts";
import { CSV_COLUMNS } from "../csv";
import type { GridRow } from "./grid";
import {
  columnLetter,
  fieldOfHeader,
  findHeaderRow,
  isRoleLabelRow,
  normalizeHeader,
  personOfHeader,
  proposeMapping,
  type Member,
} from "./headers";

const members: Member[] = [
  { id: "u-anna", names: ["Anna", "anna"] },
  { id: "u-ben", names: ["Ben Beispiel", "ben"] },
];
const noMap = new Map<string, string | null>();

const propose = (
  headers: string[],
  extra: {
    above?: string[];
    below?: string[];
    personMap?: Map<string, string | null>;
  } = {},
) =>
  proposeMapping({
    headers,
    above: extra.above ?? null,
    below: extra.below ?? null,
    members,
    personMap: extra.personMap ?? noMap,
  });

describe("header texts", () => {
  it("compares no text longer than 256 characters, and takes linear time for it", () => {
    // What text of 256 characters costs: the hostile ones, up to 8000, must cost about as much.
    const budget = budgetFrom(() => {
      normalizeHeader("ab ".repeat(85));
      fieldOfHeader("Betrag (" + "x".repeat(200));
    }, 20);
    const ms = msOf(() => {
      expect(normalizeHeader(":".repeat(7999) + "x")).toBe("");
      expect(normalizeHeader(" ".repeat(300))).toBe("");
      expect(fieldOfHeader("(".repeat(8000))).toBeNull();
      expect(fieldOfHeader("Betrag (" + "(".repeat(200))).toBe("amount");
    });
    expect(ms).toBeLessThan(budget);
  });

  it.each([
    ["  Betrag  ", "betrag"],
    ["Währung:", "währung"],
    ["BEZAHLT   VON", "bezahlt von"],
    ["Titel *", "titel"],
  ])("normalizeHeader(%j) is %j", (text, normalized) => {
    expect(normalizeHeader(text)).toBe(normalized);
  });

  it.each([
    ["Datum", "date"],
    ["Date", "date"],
    ["Buchungsdatum", "date"],
    ["Titel", "title"],
    ["Beschreibung", "title"],
    ["Description", "title"],
    ["Betrag", "amount"],
    ["Betrag (CHF)", "amount"],
    ["Amount", "amount"],
    ["Cost", "amount"],
    ["Währung", "currency"],
    ["Currency", "currency"],
    ["Kategorie", "category"],
    ["Category", "category"],
    ["Bezahlt von", "payer"],
    ["Von", "payer"],
    ["Paid by", "payer"],
    ["Notiz", "notes"],
    ["Notes", "notes"],
    ["Händler", "payee"],
    ["Tags", "tags"],
    ["Typ", "kind"],
    ["Buch", "book"],
    ["Erstellt am", "createdOn"],
    ["Created On", "createdOn"],
    ["Anna", null],
  ] as const)("%s names %s", (header, field) => {
    expect(fieldOfHeader(header)).toBe(field);
  });

  it.each([
    ["Paid by Anna", { role: "paid", name: "anna" }],
    ["Paid for Ben", { role: "share", name: "ben" }],
    ["Bezahlt von Anna", { role: "paid", name: "anna" }],
    ["Bezahlt für Anna", { role: "share", name: "anna" }],
    ["Anna bezahlt", { role: "paid", name: "anna" }],
    ["Anna (Anteil)", { role: "share", name: "anna" }],
    ["Ben: share", { role: "share", name: "ben" }],
    ["Bezahlt", { role: "paid", name: null }],
    ["Anteil", { role: "share", name: null }],
    ["Betrag", null],
  ] as const)("personOfHeader(%s)", (header, person) => {
    expect(personOfHeader(header)).toEqual(person);
  });

  it.each([
    [0, "A"],
    [25, "Z"],
    [26, "AA"],
    [63, "BL"],
  ])("column %i is %s", (index, letter) => {
    expect(columnLetter(index)).toBe(letter);
  });
});

describe("findHeaderRow", () => {
  const rows = (...lines: (string | number | null)[][]): GridRow[] =>
    lines.flatMap((cells, r) => (cells.length === 0 ? [] : [{ r, cells }]));

  it("finds the header under a preamble", () => {
    expect(
      findHeaderRow(
        rows(
          ["Gruppe Ferien 2024"],
          [],
          ["Exportiert", "2024-05-01"],
          ["Datum", "Titel", "Betrag"],
          ["2024-01-02", "Brot", 4.5],
        ),
        3,
      ),
    ).toBe(3);
  });

  it("recognises the hauswart CSV and Splitwise by their whole header", () => {
    expect(findHeaderRow(rows([...CSV_COLUMNS]), CSV_COLUMNS.length)).toBe(0);
    expect(
      findHeaderRow(
        rows([
          "Date",
          "Description",
          "Category",
          "Cost",
          "Currency",
          "Anna",
          "Ben",
        ]),
        7,
      ),
    ).toBe(0);
  });

  it("needs an amount (or per-person amounts) and a second field", () => {
    expect(
      findHeaderRow(rows(["Datum", "Titel"], ["2024-01-02", "Brot"]), 2),
    ).toBeNull();
    expect(findHeaderRow(rows(["Betrag"], [4.5]), 1)).toBeNull();
    expect(findHeaderRow(rows([1, 2, 3]), 3)).toBeNull();
  });

  it("only looks at the first 20 rows", () => {
    const lines: (string | number | null)[][] = Array.from(
      { length: 20 },
      () => ["Notiz"],
    );
    lines.push(["Datum", "Titel", "Betrag"]);
    expect(findHeaderRow(rows(...lines), 3)).toBeNull();
  });

  it("tells a second header line of bare role labels", () => {
    expect(
      isRoleLabelRow({ r: 1, cells: [null, null, "Bezahlt", "Anteil"] }),
    ).toBe(true);
    expect(
      isRoleLabelRow({ r: 1, cells: ["2024-01-01", null, "Bezahlt"] }),
    ).toBe(false);
    expect(isRoleLabelRow(undefined)).toBe(false);
  });
});

describe("proposeMapping", () => {
  it("maps the hauswart CSV column by column", () => {
    const proposal = propose([...CSV_COLUMNS]);
    expect(proposal.layout).toBe("hauswart_csv");
    expect(proposal.columns).toEqual({
      date: 0,
      createdOn: null,
      title: 1,
      amount: 2,
      currency: 3,
      category: 4,
      payee: 5,
      payer: 6,
      split: 7,
      countsAsExpense: 8,
      deductible: 9,
      asset: 10,
      room: 11,
      defect: 12,
      notes: 13,
      book: 16,
      tags: 17,
      recipient: null,
      kind: null,
    });
    expect(proposal.persons).toEqual({
      mode: "none",
      shareUnit: "amount",
      columns: [],
    });
  });

  it("maps an older hauswart CSV without book and tags", () => {
    const proposal = propose(CSV_COLUMNS.slice(0, 16));
    expect(proposal.layout).toBe("hauswart_csv");
    expect([proposal.columns.book, proposal.columns.tags]).toEqual([
      null,
      null,
    ]);
  });

  it("reads Splitwise's member columns as balance changes, a non-member's as nobody's", () => {
    for (const headers of [
      [
        "Date",
        "Description",
        "Category",
        "Cost",
        "Currency",
        "Anna",
        "Ben Beispiel",
        "Carla",
      ],
      [
        "Datum",
        "Beschreibung",
        "Kategorie",
        "Kosten",
        "Währung",
        "Anna",
        "Ben Beispiel",
        "Carla",
      ],
    ]) {
      const proposal = propose(headers);
      expect(proposal.layout).toBe("splitwise");
      expect(proposal.columns).toMatchObject({
        date: 0,
        title: 1,
        category: 2,
        amount: 3,
        currency: 4,
      });
      expect(proposal.persons).toEqual({
        mode: "net",
        shareUnit: "amount",
        columns: [
          { column: 5, role: "net", userId: "u-anna" },
          { column: 6, role: "net", userId: "u-ben" },
          { column: 7, role: "net", userId: null },
        ],
      });
    }
  });

  it("reads Tricount's paid by / paid for columns", () => {
    const proposal = propose([
      "Title",
      "Amount",
      "Currency",
      "Date",
      "Paid by Anna",
      "Paid by Ben",
      "Paid for Anna",
      "Paid for Ben",
    ]);
    expect(proposal.layout).toBe("tricount");
    expect(proposal.persons).toEqual({
      mode: "paid_and_share",
      shareUnit: "amount",
      columns: [
        { column: 4, role: "paid", userId: "u-anna" },
        { column: 5, role: "paid", userId: "u-ben" },
        { column: 6, role: "share", userId: "u-anna" },
        { column: 7, role: "share", userId: "u-ben" },
      ],
    });
  });

  it("reads Splid's sheet: base columns, then two per member (paid, share)", () => {
    const proposal = propose([
      "Titel",
      "Betrag",
      "Währung",
      "Von",
      "Datum",
      "Erstellt am",
      "Anna",
      "",
      "Ben",
      "",
    ]);
    expect(proposal.layout).toBe("splid");
    expect(proposal.columns).toMatchObject({
      title: 0,
      amount: 1,
      currency: 2,
      payer: 3,
      date: 4,
    });
    expect(proposal.persons.columns).toEqual([
      { column: 6, role: "paid", userId: "u-anna" },
      { column: 7, role: "share", userId: "u-anna" },
      { column: 8, role: "paid", userId: "u-ben" },
      { column: 9, role: "share", userId: "u-ben" },
    ]);
  });

  it("reads names over bare labels, above or below the header", () => {
    const labels = [
      "Titel",
      "Betrag",
      "Datum",
      "Bezahlt",
      "Anteil",
      "Bezahlt",
      "Anteil",
    ];
    const above = propose(labels, {
      above: ["", "", "", "Anna", "", "Ben", ""],
    });
    const below = propose(["Titel", "Betrag", "Datum", "Anna", "", "Ben", ""], {
      below: ["", "", "", "Bezahlt", "Anteil", "Bezahlt", "Anteil"],
    });
    for (const proposal of [above, below]) {
      expect(proposal.persons).toEqual({
        mode: "paid_and_share",
        shareUnit: "amount",
        columns: [
          { column: 3, role: "paid", userId: "u-anna" },
          { column: 4, role: "share", userId: "u-anna" },
          { column: 5, role: "paid", userId: "u-ben" },
          { column: 6, role: "share", userId: "u-ben" },
        ],
      });
    }
  });

  it("maps a plain sheet by its aliases and takes columns named after members as their shares", () => {
    const proposal = propose([
      "Datum",
      "Was",
      "Betrag (CHF)",
      "Notiz",
      "Anna",
      "ben",
      "Kommentar 2",
    ]);
    expect(proposal.layout).toBe("generic");
    expect(proposal.columns).toMatchObject({
      date: 0,
      title: 1,
      amount: 2,
      notes: 3,
    });
    expect(proposal.persons).toEqual({
      mode: "share",
      shareUnit: "amount",
      columns: [
        { column: 4, role: "share", userId: "u-anna" },
        { column: 5, role: "share", userId: "u-ben" },
      ],
    });
  });

  it("does not take 'X paid' for a person unless X is a member", () => {
    expect(
      propose(["Datum", "Titel", "Betrag", "Total bezahlt"]).persons.mode,
    ).toBe("none");
    expect(
      propose(["Datum", "Titel", "Betrag", "Anna bezahlt", "Anna Anteil"])
        .persons.mode,
    ).toBe("paid_and_share");
  });

  it("uses the person map for names that are no member's", () => {
    const proposal = propose(
      ["Date", "Description", "Category", "Cost", "Currency", "Mike", "Lou"],
      {
        personMap: new Map([
          ["mike", "u-ben"],
          ["lou", null],
        ]),
      },
    );
    expect(proposal.persons.columns.map((c) => c.userId)).toEqual([
      "u-ben",
      null,
    ]);
  });
});
