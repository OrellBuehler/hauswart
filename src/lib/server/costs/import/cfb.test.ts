import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import {
  compoundFile,
  compoundFileOfStreams,
} from "#lib/testing/fixtures/spreadsheets.ts";
import { checkCfb, checkLinks, type DirectoryEntry } from "./cfb";
import { CostImportError } from "./errors";

/**
 * SheetJS 0.20.3's `build_full_paths` (xlsx.mjs, the CFB part), copied as it is, with one change: a step counter that
 * stops it, so the test can tell a directory it would loop on from one it finishes. Not the importer's code: the
 * importer runs its own replica (`fullPaths`) with a budget; this is the reference that replica is checked against.
 */
function sheetjsBuildFullPaths(
  FI: { L: number; R: number; C: number; type: number }[],
  Paths: string[],
): { paths: string[] } | "loops" {
  const FP: string[] = [];
  let steps = 0;
  const LIMIT = 5_000;
  let i = 0,
    L = 0,
    R = 0,
    j = 0;
  let C: number;
  const pl = Paths.length;
  const dad: number[] = [],
    q: number[] = [];
  for (; i < pl; ++i) {
    dad[i] = q[i] = i;
    FP[i] = Paths[i]!;
  }
  for (; j < q.length; ++j) {
    if (++steps > LIMIT) return "loops";
    i = q[j]!;
    L = FI[i]!.L;
    R = FI[i]!.R;
    C = FI[i]!.C;
    if (dad[i] === i) {
      if (L !== -1 && dad[L] !== L) dad[i] = dad[L]!;
      if (R !== -1 && dad[R] !== R) dad[i] = dad[R]!;
    }
    if (C !== -1) dad[C] = i;
    if (L !== -1 && i != dad[i]) {
      dad[L] = dad[i]!;
      if (q.lastIndexOf(L) < j) q.push(L);
    }
    if (R !== -1 && i != dad[i]) {
      dad[R] = dad[i]!;
      if (q.lastIndexOf(R) < j) q.push(R);
    }
  }
  for (i = 1; i < pl; ++i)
    if (dad[i] === i) {
      if (R !== -1 && dad[R] !== R) dad[i] = dad[R]!;
      else if (L !== -1 && dad[L] !== L) dad[i] = dad[L]!;
    }
  for (i = 1; i < pl; ++i) {
    if (FI[i]!.type === 0) continue;
    j = i;
    if (j != dad[j])
      do {
        if (++steps > LIMIT) return "loops";
        j = dad[j]!;
        FP[i] = FP[j] + "/" + FP[i];
        if (FP[i]!.length > 100_000) return "loops";
      } while (j !== 0 && -1 !== dad[j] && j != dad[j]);
    dad[i] = -1;
  }
  FP[0] += "/";
  for (i = 1; i < pl; ++i) {
    if (FI[i]!.type !== 2) FP[i] += "/";
  }
  return { paths: FP };
}

const directory = (
  links: readonly (readonly [number, number, number])[],
  types: readonly number[],
): DirectoryEntry[] =>
  links.map(([L, R, C], i) => ({
    name: i === 0 ? "Root Entry" : `E${i}`,
    type: types[i]!,
    start: 0,
    size: 0,
    L,
    R,
    C,
  }));

/** The paths `checkLinks` accepts the directory with, or null when it refuses it. */
function accepted(entries: DirectoryEntry[]): string[] | null {
  try {
    return checkLinks(entries);
  } catch (err) {
    if (err instanceof CostImportError && err.code === "unreadable")
      return null;
    throw err;
  }
}

function random(seed: number) {
  let a = seed >>> 0;
  return (n: number) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

describe("compound file directories", () => {
  it("accepts only directories SheetJS's path builder finishes, with the same paths: every directory of three entries", () => {
    const values = [-1, 0, 1, 2];
    let accepts = 0;
    let loops = 0;
    for (const types of [
      [5, 2, 2],
      [5, 1, 2],
      [5, 0, 2],
    ]) {
      for (let code = 0; code < 4 ** 9; code++) {
        const link = (k: number) => values[Math.floor(code / 4 ** k) % 4]!;
        const links = [0, 1, 2].map(
          (e) => [link(e * 3), link(e * 3 + 1), link(e * 3 + 2)] as const,
        );
        const entries = directory(links, types);
        const ours = accepted(entries);
        if (ours === null) {
          // That the space holds loops at all, from a sample of what is refused.
          if (code % 97 === 0) {
            const reference = sheetjsBuildFullPaths(
              entries,
              entries.map((e) => e.name),
            );
            if (reference === "loops") loops++;
          }
          continue;
        }
        accepts++;
        const reference = sheetjsBuildFullPaths(
          entries,
          entries.map((e) => e.name),
        );
        expect([links, reference]).toEqual([links, { paths: ours }]);
      }
    }
    // The space has loops to refuse and trees to accept.
    expect(loops).toBeGreaterThan(0);
    expect(accepts).toBeGreaterThan(0);
  });

  it("the same for 300'000 random directories of four to nine entries: trees, trees with a link changed, zero-filled slots", () => {
    const next = random(20261130);
    let accepts = 0;
    let refusals = 0;
    for (let run = 0; run < 300_000; run++) {
      const used = 3 + next(5);
      const unused = next(3);
      const n = used + unused;
      const links: [number, number, number][] = Array.from(
        { length: n },
        (_, i) => (i < used ? [-1, -1, -1] : [0, 0, 0]),
      );
      const types = Array.from({ length: n }, (_, i) =>
        i === 0 ? 5 : i < used ? [1, 2, 2][next(3)]! : 0,
      );
      // A tree as a writer makes one: every entry hangs from a storage, siblings in a binary tree under its child link.
      for (let k = 1; k < used; k++) {
        const storages = Array.from({ length: k }, (_, i) => i).filter(
          (i) => types[i] === 5 || types[i] === 1,
        );
        const parent = storages[next(storages.length)]!;
        if (links[parent]![2] === -1) {
          links[parent]![2] = k;
          continue;
        }
        let at = links[parent]![2];
        for (;;) {
          const side = next(2);
          if (links[at]![side] === -1) {
            links[at]![side] = k;
            break;
          }
          at = links[at]![side]!;
        }
      }
      // Then, often, a link or two changed to anything, out of range included.
      for (let m = next(3); m > 0; m--) {
        const roll = next(10);
        links[next(n)]![next(3)] =
          roll === 0 ? n + next(3) : roll < 3 ? -1 : next(n);
      }
      const entries = directory(links, types);
      const ours = accepted(entries);
      if (ours === null) {
        refusals++;
        continue;
      }
      accepts++;
      const reference = sheetjsBuildFullPaths(
        entries,
        entries.map((e) => e.name),
      );
      expect([links, types, reference]).toEqual([
        links,
        types,
        { paths: ours },
      ]);
    }
    expect(accepts).toBeGreaterThan(50_000);
    expect(refusals).toBeGreaterThan(50_000);
  });

  it("reads every entry's name as SheetJS does: odd lengths, slashes, NULs, emptied entries; refuses lengths past the name field", () => {
    const next = random(424242);
    const END = 0xfffffffe;
    const ALPHABET = [
      "W",
      "o",
      "r",
      "k",
      "b",
      "/",
      "R",
      "\u0000",
      "\u0001",
      "ä",
      "x",
    ];
    let compared = 0;
    for (let run = 0; run < 3_000; run++) {
      const n = 2 + next(3);
      const entries = Array.from({ length: n }, (_, i) => {
        const name = Array.from(
          { length: next(12) + (i === 0 ? 1 : 0) },
          () => ALPHABET[next(ALPHABET.length)]!,
        ).join("");
        const emptied = i > 0 && next(5) === 0;
        return {
          name,
          // Any length up to past the 128 bytes of an entry, odd ones included.
          nameLength: next(3) === 0 ? next(140) : (name.length + 1) * 2,
          type: i === 0 ? 5 : [1, 2, 2][next(3)]!,
          start: emptied ? -2 : END,
          size: emptied ? -1 : 0,
          links: (i === 0
            ? [-1, -1, n > 1 ? 1 : -1]
            : [-1, i + 1 < n && next(2) === 0 ? i + 1 : -1, -1]) as [
            number,
            number,
            number,
          ],
        };
      });
      const bytes = compoundFile({
        count: 11,
        fat: { 1: END },
        dirStart: 1,
        entries,
      });
      let ours: string[];
      try {
        ours = checkCfb(bytes).paths;
      } catch (err) {
        if (!(err instanceof CostImportError)) throw err;
        continue;
      }
      // A name length past the 64 bytes of the name field is refused, whatever else the directory holds.
      expect(entries.every((e) => e.nameLength <= 64)).toBe(true);
      const theirs = (
        XLSX.CFB.read(bytes, { type: "array" } as never) as {
          FullPaths: string[];
        }
      ).FullPaths;
      // SheetJS reads all four slots of the directory sector; the slots past ours are zero-filled entries.
      expect([run, ours]).toEqual([run, theirs]);
      compared++;
    }
    expect(compared).toBeGreaterThan(1_000);
  });

  it("refuses the reported loops and the root's siblings, accepts the layouts writers use", () => {
    // Found by exhaustive search: a root with a left sibling.
    expect(
      accepted(
        directory(
          [
            [2, -1, -1],
            [-1, -1, 0],
            [0, -1, -1],
          ],
          [5, 2, 2],
        ),
      ),
    ).toBeNull();
    // The reviewer's 3.5 KB workbook: the root's left link at Workbook, Workbook's left link at the root.
    expect(
      accepted(
        directory(
          [
            [1, -1, 2],
            [0, -1, -1],
            [-1, -1, 0],
          ],
          [5, 2, 2],
        ),
      ),
    ).toBeNull();
    // A writer's tree: the root's child, its siblings, and unused entries filled with zeros.
    expect(
      accepted(
        directory(
          [
            [-1, -1, 2],
            [-1, -1, -1],
            [1, 3, -1],
            [-1, -1, -1],
            [0, 0, 0],
            [0, 0, 0],
          ],
          [5, 2, 2, 2, 0, 0],
        ),
      ),
    ).toEqual([
      "Root Entry/",
      "Root Entry/E1",
      "Root Entry/E2",
      "Root Entry/E3",
      "E4/",
      "E5/",
    ]);
  });

  it("refuses a name length past the 64 bytes of the name field: SheetJS reads that many bytes of every entry", () => {
    const refused = (bytes: Uint8Array) => {
      try {
        checkCfb(bytes);
        return false;
      } catch (err) {
        if (err instanceof CostImportError && err.code === "unreadable")
          return true;
        throw err;
      }
    };
    expect(
      refused(compoundFileOfStreams({ streams: 1, size: 0, nameLength: 64 })),
    ).toBe(false);
    expect(
      refused(compoundFileOfStreams({ streams: 1, size: 0, nameLength: 66 })),
    ).toBe(true);
    // An entry that is not used must say 0 too: SheetJS reads the name of every slot, used or not.
    const unused = compoundFileOfStreams({ streams: 1, size: 0 });
    unused[512 * (1 + 1) + 2 * 128 + 64] = 0xff;
    expect(refused(unused)).toBe(true);
    // The review's 5 MiB file: SheetJS read 32'767 characters for each of 40'599 entries (past 25 s).
    const long = compoundFileOfStreams({
      streams: 40_599,
      size: 0,
      nameLength: 0xffff,
    });
    expect(long.length).toBeLessThanOrEqual(5 * 1024 * 1024);
    expect(refused(long)).toBe(true);
  });

  it("refuses entries whose contents add up to more than the file: streams that read the same bytes again", () => {
    const refused = (bytes: Uint8Array) => {
      try {
        checkCfb(bytes);
        return false;
      } catch (err) {
        if (err instanceof CostImportError && err.code === "unreadable")
          return true;
        throw err;
      }
    };
    // One stream in the mini stream, one in a chain of its own: what writers write, and SheetJS reads them.
    for (const size of [4095, 8192]) {
      const one = compoundFileOfStreams({ streams: 1, size });
      expect(refused(one)).toBe(false);
      const read = XLSX.CFB.read(one, { type: "array" } as never) as {
        FileIndex: { content?: ArrayLike<number> }[];
      };
      expect(read.FileIndex[1]!.content?.length).toBe(size);
    }
    // 40'000 entries reading the same 4 KB of the mini stream (SheetJS: 450 MiB), the same 8 KB chain (3.4 GB).
    for (const size of [4095, 8192]) {
      const many = compoundFileOfStreams({ streams: 40_000, size });
      expect(many.length).toBeLessThanOrEqual(5 * 1024 * 1024);
      expect([size, refused(many)]).toEqual([size, true]);
    }
    // Two streams reading the same 4 KB of a 6 KB file: more than the file holds.
    expect(refused(compoundFileOfStreams({ streams: 2, size: 4095 }))).toBe(
      true,
    );
  });

  it("refuses a deep chain of entries, whose paths SheetJS would build in quadratic time and memory", () => {
    const n = 5_000;
    const links = Array.from(
      { length: n },
      (_, i) => [-1, -1, i + 1 < n ? i + 1 : -1] as const,
    );
    const types = Array.from({ length: n }, (_, i) => (i === 0 ? 5 : 1));
    expect(accepted(directory(links, types))).toBeNull();
  });
});
