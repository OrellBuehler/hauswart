/**
 * The currencies a form offers. This is the one place they are defined: the web takes them from here, the apps from the
 * household (`currencies`), and nobody types a code. The API itself still takes every ISO 4217 code, so that entries of an
 * import or an older app stay as they are.
 */
export const CURRENCIES = [
  "CHF",
  "EUR",
  "USD",
  "GBP",
  "SEK",
  "NOK",
  "DKK",
  "ISK",
  "PLN",
  "CZK",
  "HUF",
  "RON",
  "TRY",
  "CAD",
  "AUD",
  "NZD",
  "JPY",
  "CNY",
  "HKD",
  "SGD",
  "THB",
  "IDR",
  "INR",
  "KRW",
  "ZAR",
  "AED",
  "MXN",
  "BRL",
] as const;

/** What a picker lists: the given codes (the household's currency, the entry's own) first, then the rest, each once. */
export function currencyChoices(...first: string[]): string[] {
  const own = first.filter((code) => /^[A-Z]{3}$/.test(code));
  return [...new Set<string>([...own, ...CURRENCIES])];
}

/** "CHF – Schweizer Franken"; the code alone when the language has no name for it. */
export function currencyLabel(code: string, locale: string): string {
  let name: string | undefined;
  try {
    name = new Intl.DisplayNames(locale, { type: "currency" }).of(code);
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
  }
  return name && name !== code ? `${code} – ${name}` : code;
}
