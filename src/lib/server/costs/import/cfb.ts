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

/**
 * The directory must be a tree hanging from the root entry: every left, right and child link (`-1` or `0` for none) names
 * another entry in range, no entry is named twice, and every entry that links somewhere is reached from the root. SheetJS builds the entries' paths by following their parents without a check for cycles: a directory
 * whose links loop makes it concatenate path strings forever (6 KB of file, 4.5 GB in under three seconds).
 */
function checkTree(links: readonly [number, number, number][]): void {
  const n = links.length;
  if (n === 0) throw broken("no directory");
  const incoming = new Uint8Array(n);
  // A link to the root counts as none: SheetJS stops every walk at entry 0 (unused entries are often zero-filled).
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
 * Checks a legacy workbook's compound file the way SheetJS (0.20.3) will walk it, before SheetJS sees it, and answers the
 * names of its streams so the caller can refuse encrypted packages and anything that is not a workbook.
 *
 * SheetJS trusts the file's sector tables: it builds a buffer for the chain that starts at every sector not yet seen
 * (`make_sector_list`), so chains that run into each other are copied again and again (quadratic in the sectors, with no
 * loop needed); it follows the chain of every large stream that starts in the middle of another without noticing a loop
 * (`get_sector_list`), which grows its arrays until memory runs out; and it recurses along the DIFAT chain as often as the
 * header says. A legitimate file walks each sector once. So the same walks run here with a budget of a few times the
 * sector count, and a file that needs more, or loops, is refused as unreadable.
 */
export function checkCfb(bytes: Uint8Array): { streams: Set<string> } {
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

  const streams = new Set<string>();
  const links: [number, number, number][] = [];
  for (const s of heads.get(dirStart) ?? []) {
    const sector = sectors[s];
    if (!sector) continue;
    for (let at = 0; at + 128 <= sector.length; at += 128) {
      const nameBytes = Math.min(64, u16(sector, at + 64));
      let name = "";
      for (let c = 0; c + 1 < nameBytes; c += 2) {
        const code = u16(sector, at + c);
        if (code === 0) break;
        name += String.fromCharCode(code);
      }
      const type = sector[at + 66];
      const size = i32(sector, at + 120);
      if (name) streams.add(name);
      if (type !== 5 && size >= MINI_CUTOFF) streamChain(i32(sector, at + 116));
      links.push([
        i32(sector, at + 68),
        i32(sector, at + 72),
        i32(sector, at + 76),
      ]);
    }
  }
  checkTree(links);
  return { streams };
}
