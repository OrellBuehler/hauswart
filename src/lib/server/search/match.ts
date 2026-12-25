/**
 * What counts as a match beside the word prefix the full-text index finds by itself: a word inside a compound ("reifen" in
 * "winterreifen") and, when nothing else fits, a word with a typo. The apps have the same rules for the copy on the device
 * (`SearchMatch.kt`), with the rows of `match.test.ts` as their common table.
 */

export const MAX_WORDS = 8;
export const MAX_WORD_LENGTH = 64;
/** Shorter words are found at the start of a word only: "öl" is inside of too much. */
const MIN_INSIDE_LENGTH = 3;
/** The same for a word with a digit, and for a number written in groups ("2 l", "3 5"). */
export const MIN_CODE_LENGTH = 4;

const UMLAUTS: Record<string, string> = { ae: "ä", oe: "ö", ue: "ü" };

export const hasDigit = (word: string): boolean => /\p{N}/u.test(word);

/** Letters without case and accents, as the tokenizer of the index leaves them. */
export const fold = (text: string): string =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}+/gu, "");

/** The words of a search text or a title, letters and digits only. */
export const wordsOf = (text: string): string[] =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * A word as typed and, when it was typed without umlauts ("kueche"), with them ("küche"). A pair after a vowel stays as it is:
 * "feuer" and "bauer" are no umlauts, so "kuechenfeuer" is "küchenfeuer".
 */
export function spellings(word: string): string[] {
  const text = word.slice(0, MAX_WORD_LENGTH);
  const umlauts = text.replace(
    /(?<![aeiouäöü])(?:ae|oe|ue)/g,
    (pair) => UMLAUTS[pair]!,
  );
  return umlauts === text ? [text] : [text, umlauts];
}

/** Whether `word` is long enough to be looked for in the middle of a word. */
export const searchableInside = (word: string): boolean =>
  word.length >= (hasDigit(word) ? MIN_CODE_LENGTH : MIN_INSIDE_LENGTH);

/** Typos a word may have: none in a number or a short word, one from 4 letters on, two from 9 on. */
export function allowedTypos(word: string): number {
  if (hasDigit(word) || word.length < 4) return 0;
  return word.length < 9 ? 1 : 2;
}

/**
 * How many typos (a letter missing, added, wrong or swapped with the next) `word` is away from `term`, or from the part of it
 * that fits best, so a typo is found inside a compound too. A word of 4 letters is compared with the whole term, because three
 * of its letters are inside of too many words. Both are folded. Null when that is more than `max`.
 */
export function typos(word: string, term: string, max: number): number | null {
  const inside = word.length > 4;
  const width = term.length;
  if (width < word.length - max) return null;
  if (!inside && width > word.length + max) return null;
  let before: number[] = [];
  let last = Array.from({ length: width + 1 }, (_, j) => (inside ? 0 : j));
  for (let i = 1; i <= word.length; i += 1) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= width; j += 1) {
      const same = word[i - 1] === term[j - 1];
      let cost = Math.min(
        last[j]! + 1,
        row[j - 1]! + 1,
        last[j - 1]! + (same ? 0 : 1),
      );
      if (
        i > 1 &&
        j > 1 &&
        word[i - 1] === term[j - 2] &&
        word[i - 2] === term[j - 1]
      ) {
        cost = Math.min(cost, before[j - 2]! + 1);
      }
      row.push(cost);
      if (cost < best) best = cost;
    }
    if (best > max) return null;
    before = last;
    last = row;
  }
  const found = inside ? Math.min(...last) : last[width]!;
  return found <= max ? found : null;
}

/**
 * The terms closest to `word` when it is taken for a typo: only those with the fewest typos. Terms are folded, `word` is as
 * typed.
 */
export function closestTerms(word: string, terms: Iterable<string>): string[] {
  let max = allowedTypos(word);
  if (max === 0) return [];
  const forms = spellings(word).map(fold);
  let closest: string[] = [];
  for (const term of terms) {
    if (hasDigit(term)) continue;
    for (const form of forms) {
      const found = typos(form, term, max);
      if (found === null) continue;
      if (found < max) {
        max = found;
        closest = [];
      }
      closest.push(term);
      break;
    }
  }
  return closest;
}

/** Whether every word of a search text is in `title`, wherever in it; with `similar` a word may also have a typo. */
export function titleMatches(
  words: string[],
  title: string,
  similar = false,
): boolean {
  const folded = fold(title);
  const terms = similar ? wordsOf(folded) : [];
  return words
    .slice(0, MAX_WORDS)
    .every(
      (word) =>
        spellings(word).some((form) => folded.includes(fold(form))) ||
        closestTerms(word, terms).length > 0,
    );
}
