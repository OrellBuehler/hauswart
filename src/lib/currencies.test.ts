import { describe, expect, it } from "vitest";
import { currencySchema } from "#lib/api/schemas/household.ts";
import { CURRENCIES, currencyChoices, currencyLabel } from "./currencies";

describe("currencies", () => {
  it("lists real ISO 4217 codes, each once", () => {
    const known = new Set(Intl.supportedValuesOf("currency"));
    for (const code of CURRENCIES) {
      expect(currencySchema.safeParse(code).success, code).toBe(true);
      expect(known.has(code), code).toBe(true);
    }
    expect(new Set(CURRENCIES).size).toBe(CURRENCIES.length);
  });

  it("puts the household's and the entry's own currency first", () => {
    expect(currencyChoices("EUR", "KWD").slice(0, 3)).toEqual([
      "EUR",
      "KWD",
      "CHF",
    ]);
    expect(currencyChoices("CHF", "CHF")).toEqual([...CURRENCIES]);
  });

  it("leaves out what is no code", () => {
    expect(currencyChoices("", "chf")).toEqual([...CURRENCIES]);
  });

  it("names a currency in the reader's language", () => {
    expect(currencyLabel("CHF", "de")).toBe("CHF – Schweizer Franken");
    expect(currencyLabel("EUR", "en")).toBe("EUR – Euro");
    expect(currencyLabel("XQX", "de")).toBe("XQX");
    expect(currencyLabel("", "de")).toBe("");
  });
});
