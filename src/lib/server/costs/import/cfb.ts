import { CostImportError } from "./errors";

const ENDOFCHAIN = -2;
const FREESECT = -1;
/** Streams at least this large live in the FAT; smaller ones in the mini stream. */
const MINI_CUTOFF = 4096;

/** A little-endian int32 the way SheetJS reads one: bytes past the end of a short sector count as 0. */
const i32 = (b: Uint8Array | undefined, at: number) =>
  b
    ? (b[at] ?? 0) |
      ((b[at + 1] ?? 0) << 8) |
      ((b[at + 2] ?? 0) << 16) |
      ((b[at + 3] ?? 0) << 24)
    : 0;
const u16 = (b: Uint8Array, at: number) =>
  (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);

const broken = (reason: string) =>
  new CostImportError("unreadable", {}, `The workbook is damaged: ${reason}`);

/** A directory entry as SheetJS reads it. */
export interface DirectoryEntry {
  /** UTF-16 of the first `name length` bytes (at most 64) of the entry with every NUL removed (SheetJS's `__utf16le`). */
  name: string;
  /** 0 unknown (also an entry whose size and start are both negative), 1 storage, 2 stream, 5 root. */
  type: number;
  start: number;
  size: number;
  L: number;
  R: number;
  C: number;
}

/**
 * The full paths SheetJS (0.20.3) gives the directory's entries: its `build_full_paths`, step for step, with a budget.
 * SheetJS walks parent links without a cycle check and treats every link of 0 as entry 0, so links that loop make it
 * concatenate path strings without end (3.5 KB of file, 543 MB in under a second; 4.5 GB with other links), and a deep
 * chain of entries makes its paths quadratic. A directory that needs more than `8 x entries + 64` steps, or paths longer
 * than `256 x entries + 4096` characters together, is refused.
 */
export function fullPaths(entries: readonly DirectoryEntry[]): string[] {
  const pl = entries.length;
  for (const e of entries) {
    for (const link of [e.L, e.R, e.C]) {
      if (link !== -1 && (link < 0 || link >= pl)) {
        throw broken("a directory link out of range");
      }
    }
  }
  let budget = 8 * pl + 64;
  const spend = () => {
    if (--budget < 0) throw broken("directory links loop");
  };
  // Paths of a deep chain are quadratic even without a loop (40'000 entries fit in 5 MiB): a writer's are a few levels.
  let chars = 256 * pl + 4096;
  // Plain arrays on purpose: SheetJS reads `dad[-1]` and such as undefined, and so must this.
  const dad: number[] = [];
  const q: number[] = [];
  const FP: string[] = [];
  /** The last place of each entry in `q` (SheetJS's `q.lastIndexOf`, without its quadratic cost). */
  const last = new Map<number, number>();
  for (let i = 0; i < pl; ++i) {
    dad[i] = q[i] = i;
    FP[i] = entries[i]!.name;
    last.set(i, i);
  }
  let i: number;
  let L = 0;
  let R = 0;
  let C: number;
  for (let j = 0; j < q.length; ++j) {
    spend();
    i = q[j]!;
    L = entries[i]!.L;
    R = entries[i]!.R;
    C = entries[i]!.C;
    if (dad[i] === i) {
      if (L !== -1 && dad[L] !== L) dad[i] = dad[L]!;
      if (R !== -1 && dad[R] !== R) dad[i] = dad[R]!;
    }
    if (C !== -1) dad[C] = i;
    if (L !== -1 && i != dad[i]) {
      dad[L] = dad[i]!;
      if ((last.get(L) ?? -1) < j) {
        q.push(L);
        last.set(L, q.length - 1);
      }
    }
    if (R !== -1 && i != dad[i]) {
      dad[R] = dad[i]!;
      if ((last.get(R) ?? -1) < j) {
        q.push(R);
        last.set(R, q.length - 1);
      }
    }
  }
  // SheetJS reads L and R of the last entry the loop above saw here, not of `i`: so does this.
  for (i = 1; i < pl; ++i) {
    if (dad[i] === i) {
      if (R !== -1 && dad[R] !== R) dad[i] = dad[R]!;
      else if (L !== -1 && dad[L] !== L) dad[i] = dad[L]!;
    }
  }
  for (i = 1; i < pl; ++i) {
    if (entries[i]!.type === 0) continue;
    let j = i;
    if (j != dad[j]) {
      do {
        spend();
        j = dad[j]!;
        FP[i] = FP[j] + "/" + FP[i];
        chars -= (FP[j]?.length ?? 9) + 1;
        if (chars < 0) throw broken("directory paths are too long");
      } while (j !== 0 && -1 !== dad[j] && j != dad[j]);
    }
    dad[i] = -1;
  }
  FP[0] += "/";
  for (i = 1; i < pl; ++i) {
    if (entries[i]!.type !== 2) FP[i] += "/";
  }
  return FP;
}

/**
 * The directory must also be a tree hanging from the root entry: every left, right and child link (`-1` or `0` for
 * none) names another entry in range, no entry is named twice, and every entry that links somewhere is reached from the
 * root. A second layer behind `fullPaths`, which decides.
 */
function checkTree(links: readonly [number, number, number][]): void {
  const n = links.length;
  if (n === 0) throw broken("no directory");
  const incoming = new Uint8Array(n);
  const none = (link: number) => link === -1 || link === 0;
  links.forEach((own, i) => {
    for (const link of own) {
      if (none(link)) continue;
      if (link < 0 || link >= n || link === i || incoming[link]! > 0) {
        throw broken("directory is not a tree");
      }
      incoming[link] = 1;
    }
  });
  const reached = new Uint8Array(n);
  const queue = [0];
  reached[0] = 1;
  while (queue.length > 0) {
    for (const link of links[queue.pop()!]!) {
      if (none(link)) continue;
      if (reached[link]) throw broken("directory is not a tree");
      reached[link] = 1;
      queue.push(link);
    }
  }
  links.forEach((own, i) => {
    if (!reached[i] && own.some((link) => !none(link))) {
      throw broken("directory is not a tree");
    }
  });
}

/**
 * The links of a directory SheetJS can follow: one root entry, the first, without siblings (every loop that exhaustive
 * search over small directories found needs one), paths within `fullPaths`'s budget, and a tree. Answers the paths.
 */
export function checkLinks(entries: readonly DirectoryEntry[]): string[] {
  if (entries.length === 0) throw broken("no directory");
  const root = entries[0]!;
  if (root.type !== 5 || entries.some((e, i) => i > 0 && e.type === 5)) {
    throw broken("one root entry, first");
  }
  if (root.L !== -1 || root.R !== -1) throw broken("the root has siblings");
  const paths = fullPaths(entries);
  checkTree(entries.map((e) => [e.L, e.R, e.C]));
  return paths;
}

/**
 * Checks a legacy workbook's compound file the way SheetJS (0.20.3) will walk it, so that `XLSX.CFB.read` can be run on it
 * safely (`xls.ts` then hands SheetJS's workbook reader a new compound file holding the one stream it reads), and answers
 * the full paths SheetJS will give its entries.
 *
 * SheetJS trusts the file's sector tables: it builds a buffer for the chain that starts at every sector not yet seen
 * (`make_sector_list`), so chains that run into each other are copied again and again (quadratic in the sectors, with no
 * loop needed); it follows the chain of every large stream that starts in the middle of another without noticing a loop
 * (`get_sector_list`), which grows its arrays until memory runs out; and it recurses along the DIFAT chain as often as the
 * header says. A legitimate file walks each sector once. So the same walks run here with a budget of a few times the
 * sector count, and a file that needs more, or loops, is refused as unreadable. While it reads the directory SheetJS
 * also reads every entry's name as long as the entry says and copies every entry's content: a name length past the 64
 * bytes of the name field, and entries whose contents together read more than the file holds, are refused too.
 */
export function checkCfb(bytes: Uint8Array): { paths: string[] } {
  if (bytes.length < 512) throw broken("too short");
  const major = u16(bytes, 0x1a);
  const ssz = major === 3 ? 512 : major === 4 ? 4096 : 0;
  if (ssz === 0 || u16(bytes, 0x1e) !== (major === 3 ? 9 : 12)) {
    throw broken("unknown version");
  }
  // Sectors as SheetJS cuts them: the header takes the first `ssz` bytes.
  const count = Math.ceil(bytes.length / ssz) - 1;
  const sectors: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    sectors.push(bytes.subarray((i + 1) * ssz, (i + 2) * ssz));
  }

  const fatAddrs: number[] = [];
  for (let j = 0; j < 109; j++) {
    const q = i32(bytes, 0x4c + j * 4);
    if (q < 0) break;
    fatAddrs.push(q);
  }
  let difat = i32(bytes, 0x44);
  let difatLeft = i32(bytes, 0x48);
  const seenDifat = new Set<number>();
  const perSector = ssz / 4 - 1;
  while (difat !== ENDOFCHAIN && difat !== FREESECT) {
    const sector = sectors[difat];
    if (!sector) break;
    if (seenDifat.has(difat)) throw broken("DIFAT chain loops");
    seenDifat.add(difat);
    for (let k = 0; k < perSector; k++) {
      const q = i32(sector, k * 4);
      if (q === ENDOFCHAIN) break;
      fatAddrs.push(q);
    }
    if (difatLeft < 1) break;
    difatLeft--;
    difat = i32(sector, ssz - 4);
  }

  /** The next sector of a chain as SheetJS reads it; null where it stops. */
  const next = (j: number): number | null => {
    const addr = fatAddrs[Math.floor((j * 4) / ssz)];
    if (addr === undefined) return null;
    const sector = sectors[addr];
    if (!sector) return null;
    return i32(sector, (j * 4) & (ssz - 1));
  };

  let budget = 4 * count + 64;
  const spend = () => {
    if (--budget < 0) throw broken("sector chains overlap or are too long");
  };

  // `make_sector_list`: a chain from every sector not yet part of one, each stopping at a sector it saw itself.
  const dirStart = i32(bytes, 0x30);
  const inChain = new Set<number>();
  const heads = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    let k = i + dirStart;
    if (k >= count) k -= count;
    if (inChain.has(k)) continue;
    const nodes: number[] = [];
    const seen = new Set<number>();
    for (let j: number | null = k; j !== null && j >= 0;) {
      spend();
      seen.add(j);
      inChain.add(j);
      nodes.push(j);
      j = next(j);
      if (j !== null && seen.has(j)) break;
    }
    heads.set(k, nodes);
  }

  // `get_sector_list`: the chain of a large stream that does not start a chain above, which SheetJS walks without a check.
  const streamChain = (start: number) => {
    if (heads.has(start)) return;
    const seen = new Set<number>();
    for (let j: number | null = start; j !== null && j >= 0; j = next(j)) {
      if (seen.has(j)) throw broken("sector chain loops");
      spend();
      seen.add(j);
    }
    heads.set(start, [...seen]);
  };

  // What the entries' contents read, from the mini stream and from the sectors: SheetJS copies each entry's content as it
  // reads the directory, so entries that read the same bytes again (40'000 entries of the same 4 KB: 450 MiB; of the same
  // 8 KB chain: 3.4 GB) cost far more than the file. A legitimate file's streams do not overlap, so they read at most the
  // file's size together.
  let contentLeft = bytes.length;
  const entries: DirectoryEntry[] = [];
  for (const s of heads.get(dirStart) ?? []) {
    const sector = sectors[s];
    if (!sector) continue;
    for (let at = 0; at + 128 <= sector.length; at += 128) {
      // The name field holds 64 bytes; SheetJS reads as many bytes as the length says, one character at a time, for every
      // entry, used or not (65'535 for each of 40'000 entries: past the time limit).
      const nameLength = u16(sector, at + 64);
      if (nameLength > 64) throw broken("a directory entry name is too long");
      // SheetJS: `__utf16le(blob, 0, namelen)` on the 128-byte entry: whole UTF-16 units up to the byte count rounded
      // up (a length of 17 reads 9), every NUL removed. The path builder uses this name even for an entry it empties.
      const units = Math.ceil(nameLength / 2);
      let name = "";
      for (let c = 0; c < units; c++) {
        const code = u16(sector, at + c * 2);
        if (code !== 0) name += String.fromCharCode(code);
      }
      const start = i32(sector, at + 116);
      const size = i32(sector, at + 120);
      const empty = size < 0 && start < 0;
      const type = empty ? 0 : sector[at + 66]!;
      if (type !== 5 && size >= MINI_CUTOFF) {
        streamChain(start);
        // SheetJS slices the chain to the size: a stream reads its size, at most its chain.
        contentLeft -= Math.min(size, (heads.get(start)?.length ?? 0) * ssz);
      } else if (type !== 5 && size > 0) {
        // `get_mfat_entry`: a 64-byte mini sector per step while size is left, at most ceil(size / 64) of them.
        contentLeft -= Math.ceil(size / 64) * 64;
      }
      if (contentLeft < 0) {
        throw broken("streams read more than the file holds");
      }
      entries.push({
        name,
        type,
        start,
        size: empty ? 0 : size,
        L: i32(sector, at + 68),
        R: i32(sector, at + 72),
        C: i32(sector, at + 76),
      });
    }
  }
  return { paths: checkLinks(entries) };
}
