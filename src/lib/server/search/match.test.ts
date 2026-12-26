import { describe, expect, it } from "vitest";
import {
  allowedTypos,
  closestTerms,
  fold,
  searchableInside,
  spellings,
  titleMatches,
  typos,
  wordsOf,
} from "./match";

describe("words", () => {
  it("folds case and accents", () => {
    expect(fold("KÜCHE Élan Straße")).toBe("kuche elan straße");
  });

  it("are letters and digits, whatever stands between them", () => {
    expect(wordsOf('Winter-Reifen "2026" (vorne)')).toEqual([
      "winter",
      "reifen",
      "2026",
      "vorne",
    ]);
    expect(wordsOf('"*()-:^')).toEqual([]);
  });

  it("typed without umlauts are also read with them", () => {
    expect(spellings("kueche")).toEqual(["kueche", "küche"]);
    expect(spellings("feuer")).toEqual(["feuer"]);
    expect(spellings("kuechenfeuer")).toEqual(["kuechenfeuer", "küchenfeuer"]);
  });

  it("are looked for inside others from three letters or four characters with a digit on", () => {
    for (const [word, inside] of [
      ["öl", false],
      ["tür", true],
      ["r12", false],
      ["1234", true],
    ] as const) {
      expect(searchableInside(word), word).toBe(inside);
    }
  });
});

describe("typos", () => {
  // The table of SearchMatchTest.kt.
  it.each([
    ["reiffen", "winterreifen", 1],
    ["riefen", "winterreifen", 1],
    ["haftplicht", "privathaftpflicht", 1],
    ["geschirspuhler", "geschirrspuler", 2],
    ["wachmaschine", "waschmaschine", 1],
    ["boilr", "boiler", 1],
    ["golv", "golf", 1],
    ["golv", "golfschlager", null],
    ["boiler", "kuhlschrank", null],
    ["reifen", "reifen", 0],
    ["heizung", "luftung", null],
  ])("%s is %s with %s", (word, term, expected) => {
    expect(typos(word, term, allowedTypos(word))).toBe(expected);
  });

  it("are allowed by length, never in a number", () => {
    expect(
      ["tür", "golf", "heizkess", "heizkesse", "sn12345678"].map(allowedTypos),
    ).toEqual([0, 1, 1, 2, 0]);
  });

  it("keep only the closest terms", () => {
    const terms = ["geschirrspuler", "geschirrspulmittel", "winterreifen"];
    expect(closestTerms("geschirspüler", terms)).toEqual(["geschirrspuler"]);
    expect(closestTerms("tür", ["tor"])).toEqual([]);
    expect(closestTerms("kuechne", ["kuche", "keller"])).toEqual(["kuche"]);
  });
});

describe("titleMatches", () => {
  it("wants every word somewhere in the title", () => {
    const title = "Privathaftpflicht Police 2026";
    expect(titleMatches(["haftpflicht", "2026"], title)).toBe(true);
    expect(titleMatches(["haftpflicht", "2025"], title)).toBe(false);
    expect(titleMatches(["haftplicht"], title)).toBe(false);
    expect(titleMatches(["haftplicht"], title, true)).toBe(true);
    expect(titleMatches(["kueche"], "Küchengerät", false)).toBe(true);
  });
});
