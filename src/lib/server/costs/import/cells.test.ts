import { describe, expect, it } from "vitest";
import { budgetFrom } from "#lib/testing/timing.ts";
import {
  FINE,
  amountOfCell,
  booleanOfCell,
  columnDateOrder,
  columnDecimalSeparator,
  currencyOfText,
  dateOfCell,
  fineOfDecimal,
  minorOfFine,
  plainDecimal,
  readAmountText,
  readTextDate,
  serialToDate,
  textOfCell,
} from "./cells";
import type { Cell } from "./grid";

describe("plainDecimal", () => {
  it.each([
    [19.989999999999998, "19.99"],
    [0.1 + 0.2, "0.3"],
    [-12.5, "-12.5"],
    [1e-7, "0.0000001"],
    [1.5e21, "1500000000000000000000"],
    [33.333333333333336, "33.3333333333333"],
    [45000, "45000"],
  ])("%s -> %s", (value, text) => {
    expect(plainDecimal(value)).toBe(text);
  });
});

describe("fineOfDecimal and minorOfFine", () => {
  it.each([
    ["19.99", 2, 1999 * FINE, 1999],
    ["-12.5", 2, -1250 * FINE, -1250],
    ["33.333333", 2, 33333333, 3333],
    ["0.005", 2, 5000, 1],
    ["-0.005", 2, -5000, -1],
    ["0.0049999", 2, 5000, 1],
    ["1500", 0, 1500 * FINE, 1500],
    ["1.2345", 3, 12345 * 1000, 1235],
    [".5", 2, 50 * FINE, 50],
  ])("%s with %i decimals", (text, exponent, fine, minor) => {
    expect(fineOfDecimal(text, exponent)).toBe(fine);
    expect(minorOfFine(fineOfDecimal(text, exponent)!)).toBe(minor);
  });

  it("refuses numbers too large to count exactly", () => {
    expect(fineOfDecimal("12345678901234567", 2)).toBeNull();
    expect(fineOfDecimal("abc", 2)).toBeNull();
    expect(fineOfDecimal("", 2)).toBeNull();
  });
});

describe("readAmountText", () => {
  it.each([
    ["1'234.50", null, "1234.50", null],
    ["1’234.50", null, "1234.50", null],
    ["1 234,50", null, "1234.50", null],
    ["1.234,50", null, "1234.50", null],
    ["1,234.50", null, "1234.50", null],
    ["-12.50", null, "-12.50", null],
    ["−12,50", null, "-12.50", null],
    ["(12.50)", null, "-12.50", null],
    ["12.50-", null, "-12.50", null],
    ["+3", null, "3", null],
    ["CHF 12.50", null, "12.50", "CHF"],
    ["Fr. 12.50", null, "12.50", "CHF"],
    ["12,50 €", null, "12.50", "EUR"],
    ["€12", null, "12", "EUR"],
    ["$ -4.20", null, "-4.20", "USD"],
    ["EUR12.50", null, "12.50", "EUR"],
    ["1.234.567", null, "1234567", null],
    ["0.123", null, "0.123", null],
    ["1.234", ",", "1234", null],
    ["1.234", ".", "1.234", null],
    ["1,234", ",", "1.234", null],
  ] as const)("%s (decimal separator %s)", (input, sep, decimal, currency) => {
    expect(readAmountText(input, sep)).toEqual({
      ok: true,
      decimal,
      currency,
      percent: false,
    });
  });

  it.each(["1.234", "12,345", "999.999"])(
    "%s reads both ways without a decimal separator",
    (input) => {
      expect(readAmountText(input, null)).toEqual({
        ok: false,
        ambiguous: true,
      });
    },
  );

  it.each(["", "abc", "12.5.3", "1,23,4", "Total 12", "1e5", "--"])(
    "%s is not an amount",
    (input) => {
      expect(readAmountText(input, null)).toEqual({
        ok: false,
        ambiguous: false,
      });
    },
  );

  it("reads a percentage", () => {
    expect(readAmountText("50 %", null)).toEqual({
      ok: true,
      decimal: "50",
      currency: null,
      percent: true,
    });
  });
});

describe("columnDecimalSeparator", () => {
  it.each([
    [["12,50", "1.234"], ","],
    [["12.5", "1,234"], "."],
    [["1.234,5", "999"], ","],
    [["1,234.50"], "."],
    [["1.234", "5.678"], null],
    [["12,50", "3.5"], null],
  ] as const)("%j -> %s", (texts, sep) => {
    expect(columnDecimalSeparator(texts)).toBe(sep);
  });
});

describe("amountOfCell", () => {
  it.each<[Cell, number, number | null]>([
    [19.989999999999998, 2, 1999 * FINE],
    [-12.5, 2, -1250 * FINE],
    ["1'234.50", 2, 123450 * FINE],
    [{ percent: 0.5 }, 2, 5000 * FINE],
    [1500, 0, 1500 * FINE],
  ])("%j with %i decimals", (cell, exponent, fine) => {
    const read = amountOfCell(cell, exponent, null);
    expect(read).toMatchObject({ ok: true, fine });
  });

  it("is null for an empty cell and not ok for an error or a date", () => {
    expect(amountOfCell(null, 2, null)).toBeNull();
    expect(amountOfCell({ error: true }, 2, null)).toEqual({
      ok: false,
      ambiguous: false,
    });
    expect(amountOfCell({ serial: 45000 }, 2, null)).toEqual({
      ok: false,
      ambiguous: false,
    });
  });
});

describe("serialToDate", () => {
  it.each([
    [45000, false, "2023-03-15"],
    [45000.75, false, "2023-03-15"],
    [39448, false, "2008-01-01"],
    [61, false, "1900-03-01"],
    [60, false, null],
    [1, false, null],
    [43538, true, "2023-03-15"],
    [0, true, "1904-01-01"],
    [-1, true, null],
  ] as const)("%d (1904: %s) -> %s", (serial, date1904, date) => {
    expect(serialToDate(serial, date1904)).toBe(date);
  });
});

describe("readTextDate", () => {
  it.each([
    ["2024-03-15", null, "2024-03-15"],
    ["2024-03-15T10:30:00Z", null, "2024-03-15"],
    ["2024-03-15 10:30", null, "2024-03-15"],
    ["2024/3/5", null, "2024-03-05"],
    ["15.03.2024", null, "2024-03-15"],
    ["15.3.24", null, "2024-03-15"],
    ["5.3.69", null, "2069-03-05"],
    ["5.3.70", null, "1970-03-05"],
    ["15/03/2024", null, "2024-03-15"],
    ["03/15/2024", null, "2024-03-15"],
    ["3/15/24", null, "2024-03-15"],
    ["15-03-2024", null, "2024-03-15"],
    ["05/03/2024", "dmy", "2024-03-05"],
    ["05/03/2024", "mdy", "2024-05-03"],
    ["04/04/2024", null, "2024-04-04"],
    ["15. März 2024", null, "2024-03-15"],
    ["15 Mar 2024", null, "2024-03-15"],
    ["March 15, 2024", null, "2024-03-15"],
    ["1. Dez. 2023", null, "2023-12-01"],
    ["20240315", null, "2024-03-15"],
  ] as const)("%s (order %s) -> %s", (text, order, date) => {
    expect(readTextDate(text, order)).toEqual({ kind: "date", date });
  });

  it("leaves a date that reads both ways to the order", () => {
    expect(readTextDate("05/03/2024", null)).toEqual({
      kind: "ambiguous",
      dmy: "2024-03-05",
      mdy: "2024-05-03",
    });
    expect(readTextDate("05/03/2024", "ymd").kind).toBe("ambiguous");
  });

  it.each([
    "31.02.2024",
    "2024-13-01",
    "morgen",
    "15.03",
    "32/01/2024",
    "Foo 15, 2024",
  ])("%s is not a date", (text) => {
    expect(readTextDate(text, null)).toEqual({ kind: "invalid" });
  });
});

describe("columnDateOrder", () => {
  it.each([
    [["15/03/2024", "01/02/2024"], "dmy"],
    [["03/15/2024", "01/02/2024"], "mdy"],
    [["01/02/2024", "03/04/2024"], null],
    [["15/03/2024", "03/15/2024"], null],
    [["15.03.2024"], null],
  ] as const)("%j -> %s", (texts, order) => {
    expect(columnDateOrder(texts)).toBe(order);
  });
});

describe("dateOfCell", () => {
  const ctx = { date1904: false, order: null, today: "2026-11-30" };
  it.each<[Cell, string | null]>([
    [{ serial: 45000 }, "2023-03-15"],
    [45000, "2023-03-15"],
    [20230315, "2023-03-15"],
    ["15.03.2023", "2023-03-15"],
  ])("%j -> %s", (cell, date) => {
    expect(dateOfCell(cell, ctx)).toEqual({ ok: true, date });
  });

  it.each<[Cell, string]>([
    ["01/02/2024", "date_ambiguous"],
    ["15.03.1989", "date_out_of_range"],
    ["02.12.2027", "date_out_of_range"],
    [{ serial: 12 }, "invalid_date"],
    [12.5, "invalid_date"],
    [true, "invalid_date"],
    ["Brot", "invalid_date"],
  ])("%j -> %s", (cell, code) => {
    expect(dateOfCell(cell, ctx)).toEqual({ ok: false, code });
  });

  it("allows a year ahead of today and nothing past it", () => {
    expect(dateOfCell("2027-11-30", ctx)).toMatchObject({ ok: true });
    expect(dateOfCell("2027-12-02", ctx)).toMatchObject({ ok: false });
    expect(dateOfCell(null, ctx)).toBeNull();
  });
});

describe("text, booleans and currencies", () => {
  it.each<[Cell, string | null]>([
    ["  Brot  ", "Brot"],
    ["   ", null],
    [12.5, "12.5"],
    [{ serial: 45000 }, "2023-03-15"],
    [{ percent: 0.25 }, "25%"],
    [true, "true"],
    [{ error: true }, null],
    [null, null],
  ])("textOfCell(%j) is %j", (cell, text) => {
    expect(textOfCell(cell)).toBe(text);
  });

  it.each<[Cell, boolean | null | undefined]>([
    ["true", true],
    ["Ja", true],
    ["false", false],
    ["nein", false],
    [1, true],
    [0, false],
    [true, true],
    [null, null],
    ["vielleicht", undefined],
  ])("booleanOfCell(%j) is %j", (cell, value) => {
    expect(booleanOfCell(cell)).toBe(value);
  });

  it.each([
    ["chf", "CHF"],
    ["€", "EUR"],
    ["Fr.", "CHF"],
    ["SFr", "CHF"],
    ["sfr.", "CHF"],
    [" usd ", "USD"],
    ["Franken", null],
    ["Stk", null],
    ["ABC", null],
    ["constructor", null],
  ])("currencyOfText(%j) is %j", (text, code) => {
    expect(currencyOfText(text)).toBe(code);
  });

  it("takes a symbol before a code and only real ISO 4217 codes as currencies of an amount", () => {
    expect(readAmountText("SFr 12.50", null)).toMatchObject({
      ok: true,
      currency: "CHF",
    });
    expect(readAmountText("12 Stk", null)).toEqual({
      ok: false,
      ambiguous: false,
    });
    expect(readAmountText("12.50 XYZ", null)).toEqual({
      ok: false,
      ambiguous: false,
    });
  });

  it("refuses long text before any pattern looks at it", () => {
    // What reading short amounts and dates costs: the long text must cost about as much.
    const budget = budgetFrom(() => {
      for (let i = 0; i < 3; i++) {
        readAmountText("1'234.50 CHF", null);
        readTextDate("15.03.2024", null);
      }
      columnDecimalSeparator(["1'234,50"]);
      columnDateOrder(["15/03/2024"]);
    }, 50);
    const started = performance.now();
    for (const text of [
      "1" + " ".repeat(7998) + "!",
      "(".repeat(8000),
      "12" + "-".repeat(8000),
    ]) {
      expect(readAmountText(text, null)).toEqual({
        ok: false,
        ambiguous: false,
      });
      expect(readTextDate(text, null)).toEqual({ kind: "invalid" });
    }
    expect(
      columnDecimalSeparator(["1" + "a".repeat(10_000) + "1,5"]),
    ).toBeNull();
    expect(columnDateOrder(["15/" + "1".repeat(10_000)])).toBeNull();
    expect(performance.now() - started).toBeLessThan(budget);
  });
});
