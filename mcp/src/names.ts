/**
 * The key two names are compared by: composed (NFC) and lower case by German rules, so "Ünal", "ÜNAL" and a name typed
 * with a combining diaeresis are one name. It mirrors `nameKey` of `src/lib/costs/names.ts`, which the app and the server
 * compare names of cost books, tags and people by (the boundary test keeps `src/lib/costs/` out of this package);
 * `names.test.ts` holds the two together.
 */
export const nameKey = (name: string): string =>
  name.trim().normalize("NFC").toLocaleLowerCase("de");

/** Whether `a` (when there is one) is the same name as `b`. */
export const sameName = (a: string | null | undefined, b: string): boolean =>
  a != null && nameKey(a) === nameKey(b);
