import type {
  CostImportLayout,
  CostImportPersonMode,
  CostImportPersonRole,
  CostImportShareUnit,
} from "#lib/api/enums.ts";
import {
  COST_IMPORT_HEADER_SCAN_ROWS,
  type CostImportColumnsInput,
} from "#lib/api/schemas/cost-import.ts";
import { CSV_COLUMNS } from "../csv";
import type { Cell, GridRow } from "./grid";

export type ColumnField = keyof CostImportColumnsInput;
export type ColumnMap = Record<ColumnField, number | null>;

export interface PersonColumn {
  column: number;
  role: CostImportPersonRole;
  userId: string | null;
}

export interface PersonsMapping {
  mode: CostImportPersonMode;
  shareUnit: CostImportShareUnit;
  columns: PersonColumn[];
}

export const COLUMN_FIELDS: readonly ColumnField[] = [
  "date",
  "title",
  "amount",
  "currency",
  "category",
  "payee",
  "notes",
  "payer",
  "recipient",
  "book",
  "tags",
  "kind",
  "split",
  "countsAsExpense",
  "deductible",
  "asset",
  "room",
  "defect",
];

export const emptyColumns = (): ColumnMap =>
  Object.fromEntries(COLUMN_FIELDS.map((f) => [f, null])) as ColumnMap;

/** Longest text that is ever compared with a header, a category, a name or a word; longer text matches nothing. */
export const MAX_MATCH_CHARS = 256;

const isSpace = (ch: string) => ch.trim() === "";

/**
 * Header text as it is compared: composed, lower case by German rules, single spaces, no trailing colon or asterisk.
 * Text longer than `MAX_MATCH_CHARS` is "" (it matches nothing): no pattern ever runs over a long cell. Linear by
 * construction (loops, no backtracking patterns).
 */
export function normalizeHeader(text: string): string {
  if (text.length > MAX_MATCH_CHARS) return "";
  const lower = text.normalize("NFC").toLocaleLowerCase("de");
  let out = "";
  let pendingSpace = false;
  for (const ch of lower) {
    if (isSpace(ch)) {
      pendingSpace = out !== "";
      continue;
    }
    if (pendingSpace) out += " ";
    pendingSpace = false;
    out += ch;
  }
  let end = out.length;
  while (
    end > 0 &&
    (out[end - 1] === ":" || out[end - 1] === "*" || out[end - 1] === " ")
  ) {
    end--;
  }
  return out.slice(0, end);
}

/** "Betrag (CHF)" -> "betrag": every parenthesized part dropped, spaces collapsed, by a single pass. */
function withoutParens(header: string): string {
  let out = "";
  let depth = 0;
  for (const ch of header) {
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (depth === 0) out += ch;
  }
  return normalizeHeader(out);
}

/**
 * Header texts (normalized) of each field, in German and English. The hauswart CSV's own names are recognised as a whole
 * (`CSV_COLUMNS`); these cover everybody else's sheets.
 */
const FIELD_ALIASES: Record<ColumnField, readonly string[]> = {
  date: [
    "datum",
    "date",
    "buchungsdatum",
    "belegdatum",
    "rechnungsdatum",
    "kaufdatum",
    "valuta",
    "valutadatum",
    "transaction date",
    "booking date",
    "wann",
    "when",
  ],
  title: [
    "titel",
    "title",
    "beschreibung",
    "description",
    "text",
    "bezeichnung",
    "verwendungszweck",
    "betreff",
    "buchungstext",
    "was",
    "what",
    "zweck",
    "posten",
    "artikel",
    "item",
    "expense",
    "ausgabe",
    "subject",
  ],
  amount: [
    "betrag",
    "amount",
    "cost",
    "costs",
    "kosten",
    "summe",
    "preis",
    "price",
    "wert",
    "value",
    "total",
    "betrag chf",
    "betrag eur",
  ],
  currency: ["währung", "waehrung", "currency", "curr", "ccy", "devise"],
  category: ["kategorie", "category", "rubrik", "kostenart", "art"],
  payee: [
    "payee",
    "händler",
    "haendler",
    "geschäft",
    "laden",
    "shop",
    "store",
    "merchant",
    "lieferant",
    "vendor",
    "firma",
    "zahlungsempfänger",
    "wo",
    "where",
  ],
  notes: [
    "notiz",
    "notizen",
    "bemerkung",
    "bemerkungen",
    "kommentar",
    "kommentare",
    "anmerkung",
    "notes",
    "note",
    "comment",
    "comments",
    "memo",
    "details",
  ],
  payer: [
    "bezahlt von",
    "von",
    "paid by",
    "paid_by",
    "payer",
    "zahler",
    "bezahlt durch",
    "wer hat bezahlt",
    "who paid",
    "wer",
    "by",
  ],
  recipient: ["an", "to", "paid to", "bezahlt an", "recipient", "receiver"],
  book: ["buch", "kostenbuch", "book", "ledger", "gruppe", "group"],
  tags: [
    "tags",
    "schlagwörter",
    "schlagworte",
    "labels",
    "label",
    "stichwörter",
  ],
  kind: ["typ", "type", "kind", "transaktionstyp", "buchungsart"],
  split: ["split", "aufteilung", "teilung"],
  countsAsExpense: ["counts_as_expense", "ist ausgabe"],
  deductible: ["deductible", "abzugsfähig", "steuerklasse"],
  asset: ["asset", "gerät", "geraet", "device"],
  room: ["room", "raum", "zimmer"],
  defect: ["defect", "mangel"],
};

const ALIAS_FIELD = new Map<string, ColumnField>();
for (const field of COLUMN_FIELDS) {
  for (const alias of FIELD_ALIASES[field]) ALIAS_FIELD.set(alias, field);
}

/** The field a header names by itself, if any. */
export function fieldOfHeader(header: string): ColumnField | null {
  const h = normalizeHeader(header);
  if (h === "") return null;
  return ALIAS_FIELD.get(h) ?? ALIAS_FIELD.get(withoutParens(h)) ?? null;
}

const PAID_PREFIX = /^(?:paid by|bezahlt von|gezahlt von)\s+(.+)$/;
const SHARE_PREFIX =
  /^(?:paid for|bezahlt für|gezahlt für|share of|anteil von|anteil)\s+(.+)$/;
const PAID_SUFFIX =
  /^(.+?)\s*[(:-]?\s*(?:paid|bezahlt|gezahlt|hat bezahlt)\)?$/;
const SHARE_SUFFIX = /^(.+?)\s*[(:-]?\s*(?:share|anteil|owed|schuldet)\)?$/;
const PAID_LABEL = /^(?:paid|bezahlt|gezahlt|hat bezahlt)$/;
const SHARE_LABEL = /^(?:share|anteil|owed|schuldet)$/;

/** What a header says about a person's column: the role, and the name when it carries one. */
export function personOfHeader(
  header: string,
): { role: "paid" | "share"; name: string | null } | null {
  const h = normalizeHeader(header);
  if (h === "") return null;
  if (PAID_LABEL.test(h)) return { role: "paid", name: null };
  if (SHARE_LABEL.test(h)) return { role: "share", name: null };
  let m = PAID_PREFIX.exec(h);
  if (m) return { role: "paid", name: m[1]!.trim() };
  m = SHARE_PREFIX.exec(h);
  if (m) return { role: "share", name: m[1]!.trim() };
  m = PAID_SUFFIX.exec(h);
  if (m) return { role: "paid", name: m[1]!.trim() };
  m = SHARE_SUFFIX.exec(h);
  if (m) return { role: "share", name: m[1]!.trim() };
  return null;
}

const OWN_CSV = CSV_COLUMNS.map((c) => c as string);
const SPLITWISE_BASE = [
  ["date", "description", "category", "cost", "currency"],
  ["datum", "beschreibung", "kategorie", "kosten", "währung"],
  ["datum", "beschreibung", "kategorie", "betrag", "währung"],
];
const SPLID_BASE = [
  ["titel", "betrag", "währung", "von", "datum"],
  ["title", "amount", "currency", "by", "date"],
  ["title", "amount", "currency", "paid by", "date"],
];
const SPLID_CREATED = new Set([
  "erstellt am",
  "created",
  "created at",
  "erstellt",
]);

/** The text of a header cell (anything that is not text reads as its value). */
function headerText(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "string") return cell.trim();
  if (typeof cell === "number" || typeof cell === "boolean")
    return String(cell);
  return "";
}

export function headersOf(row: GridRow | undefined, width: number): string[] {
  return Array.from({ length: width }, (_, c) => headerText(row?.cells[c]));
}

export interface Member {
  id: string;
  names: string[];
}

/** The members by their normalized names (null for a name two members share), built once per list of members. */
const memberIndexes = new WeakMap<
  readonly Member[],
  Map<string, string | null>
>();

function memberIndex(members: readonly Member[]): Map<string, string | null> {
  let index = memberIndexes.get(members);
  if (index) return index;
  index = new Map();
  for (const m of members) {
    for (const key of new Set(m.names.map(normalizeHeader))) {
      if (key === "") continue;
      index.set(key, index.has(key) ? null : m.id);
    }
  }
  memberIndexes.set(members, index);
  return index;
}

/** The member a name stands for: display name or user name, without regard to case; undefined when none or several. */
export function memberOfName(
  name: string,
  members: readonly Member[],
  personMap: ReadonlyMap<string, string | null>,
): string | null | undefined {
  const key = normalizeHeader(name);
  if (key === "") return undefined;
  if (personMap.has(key)) return personMap.get(key);
  return memberIndex(members).get(key) ?? undefined;
}

/** How well a row reads as a header: one point per field its texts name, more for a known export. */
function headerScore(headers: readonly string[]): number {
  const normalized = headers.map(normalizeHeader);
  if (OWN_CSV.slice(0, 16).every((c, i) => normalized[i] === c)) return 1000;
  if (
    SPLITWISE_BASE.some((base) => base.every((c, i) => normalized[i] === c))
  ) {
    return 500;
  }
  const fields = new Set<ColumnField>();
  let persons = 0;
  for (const h of headers) {
    const field = fieldOfHeader(h);
    if (field) fields.add(field);
    else if (personOfHeader(h)?.name) persons++;
  }
  if (!fields.has("amount") && persons === 0) return 0;
  return fields.size * 10 + persons;
}

/**
 * The header row among the first rows of the sheet (0-based index), the one whose texts name the most fields and that
 * names an amount (or per-person amounts); null when no row does.
 */
export function findHeaderRow(
  rows: readonly GridRow[],
  width: number,
): number | null {
  let best: number | null = null;
  let bestScore = 0;
  for (const row of rows) {
    if (row.r >= COST_IMPORT_HEADER_SCAN_ROWS) break;
    const score = headerScore(headersOf(row, width));
    if (score >= 20 && score > bestScore) {
      best = row.r;
      bestScore = score;
    }
  }
  return best;
}

/** Whether every value of a row is a bare "paid" / "share" label: the second line of a two-line header. */
export function isRoleLabelRow(row: GridRow | undefined): boolean {
  if (!row) return false;
  let labels = 0;
  for (const cell of row.cells) {
    const text = headerText(cell);
    if (text === "") continue;
    const h = normalizeHeader(text);
    if (!PAID_LABEL.test(h) && !SHARE_LABEL.test(h)) return false;
    labels++;
  }
  return labels > 0;
}

/** Names carried right across empty cells, as a merged cell spanning a person's two columns reads. */
function carried(headers: readonly string[]): string[] {
  let last = "";
  return headers.map((h) => (h === "" ? last : (last = h)));
}

export interface Proposal {
  layout: CostImportLayout;
  columns: ColumnMap;
  persons: PersonsMapping;
}

/**
 * What the server proposes for a sheet: the layout it recognises and the column of every field. `above` is the row over
 * the header (names over a two-line header), `below` the row under it when it is such a second line (bare "paid" /
 * "share" labels under names).
 */
export function proposeMapping(input: {
  headers: readonly string[];
  above: readonly string[] | null;
  below: readonly string[] | null;
  members: readonly Member[];
  personMap: ReadonlyMap<string, string | null>;
}): Proposal {
  const { headers, members, personMap } = input;
  const normalized = headers.map(normalizeHeader);
  const columns = emptyColumns();
  const userOf = (name: string) =>
    memberOfName(name, members, personMap) ?? null;

  if (OWN_CSV.slice(0, 16).every((c, i) => normalized[i] === c)) {
    const at = (name: string) => {
      const i = normalized.indexOf(name);
      return i < 0 ? null : i;
    };
    Object.assign(columns, {
      date: at("date"),
      title: at("title"),
      amount: at("amount"),
      currency: at("currency"),
      category: at("category"),
      payee: at("payee"),
      payer: at("paid_by"),
      split: at("split"),
      countsAsExpense: at("counts_as_expense"),
      deductible: at("deductible"),
      asset: at("asset"),
      room: at("room"),
      defect: at("defect"),
      notes: at("notes"),
      book: at("book"),
      tags: at("tags"),
    } satisfies Partial<ColumnMap>);
    return {
      layout: "hauswart_csv",
      columns,
      persons: { mode: "none", shareUnit: "amount", columns: [] },
    };
  }

  const splitwise = SPLITWISE_BASE.find((base) =>
    base.every((c, i) => normalized[i] === c),
  );
  if (splitwise) {
    Object.assign(columns, {
      date: 0,
      title: 1,
      category: 2,
      amount: 3,
      currency: 4,
    } satisfies Partial<ColumnMap>);
    const persons: PersonColumn[] = [];
    for (let c = 5; c < headers.length; c++) {
      if (headers[c] === "") continue;
      persons.push({ column: c, role: "net", userId: userOf(headers[c]!) });
    }
    return {
      layout: "splitwise",
      columns,
      persons: { mode: "net", shareUnit: "amount", columns: persons },
    };
  }

  // Every other sheet: fields by their aliases, the first column wins.
  const used = new Set<number>();
  headers.forEach((h, c) => {
    const field = fieldOfHeader(h);
    if (field && columns[field] === null) {
      columns[field] = c;
      used.add(c);
    }
  });
  const splid = SPLID_BASE.some((base) =>
    base.every((c) => normalized.includes(c)),
  );
  let lastBase = -1;
  if (splid) {
    normalized.forEach((h, c) => {
      if (SPLID_CREATED.has(h)) used.add(c);
      if (used.has(c)) lastBase = Math.max(lastBase, c);
    });
  }

  const namesAbove = input.above ? carried(input.above) : null;
  const namesHere = carried(headers);
  const persons: PersonColumn[] = [];
  let tricount = false;
  for (let c = 0; c < headers.length; c++) {
    if (used.has(c)) continue;
    // Names over bare "paid" / "share" labels in the row below; a merged name cell leaves the second column of a
    // person's pair without a header of its own, so the name is carried right.
    const labelBelow = input.below
      ? personOfHeader(input.below[c] ?? "")
      : null;
    if (labelBelow && labelBelow.name === null) {
      const name = namesHere[c] ?? "";
      if (name !== "") {
        persons.push({
          column: c,
          role: labelBelow.role,
          userId: userOf(name),
        });
      }
      continue;
    }
    if (headers[c] === "") continue;
    const person = personOfHeader(headers[c]!);
    if (!person) continue;
    if (person.name === null) {
      const name = namesAbove?.[c] ?? "";
      if (name !== "") {
        persons.push({ column: c, role: person.role, userId: userOf(name) });
      }
      continue;
    }
    const strong =
      PAID_PREFIX.test(normalized[c]!) || SHARE_PREFIX.test(normalized[c]!);
    const userId = memberOfName(person.name, members, personMap);
    // "Anna bezahlt" names a person only when Anna is somebody; "Paid by Anna" (Tricount) always does.
    if (!strong && !splid && userId === undefined) continue;
    if (strong) tricount = true;
    persons.push({ column: c, role: person.role, userId: userId ?? null });
  }

  if (persons.length === 0 && splid) {
    // Splid's own sheet (unconfirmed): two columns per member after its base columns, paid then share, the member's name
    // on the first of the two.
    for (let c = lastBase + 1; c + 1 < headers.length; c += 2) {
      const name = headers[c] ?? "";
      if (name === "") break;
      persons.push({ column: c, role: "paid", userId: userOf(name) });
      persons.push({ column: c + 1, role: "share", userId: userOf(name) });
    }
  }

  if (persons.some((p) => p.role === "paid")) {
    return {
      layout: tricount ? "tricount" : splid ? "splid" : "generic",
      columns,
      persons: {
        mode: "paid_and_share",
        shareUnit: "amount",
        columns: persons,
      },
    };
  }
  if (persons.length > 0) {
    return {
      layout: tricount ? "tricount" : splid ? "splid" : "generic",
      columns,
      persons: { mode: "share", shareUnit: "amount", columns: persons },
    };
  }

  // A plain sheet: columns named after household members hold their share.
  const shares: PersonColumn[] = [];
  headers.forEach((h, c) => {
    if (used.has(c) || h === "") return;
    const userId = memberOfName(h, members, personMap);
    if (userId) shares.push({ column: c, role: "share", userId });
  });
  return {
    layout: splid ? "splid" : "generic",
    columns,
    persons:
      shares.length > 0
        ? { mode: "share", shareUnit: "amount", columns: shares }
        : { mode: "none", shareUnit: "amount", columns: [] },
  };
}

/** `A`, `B`, ... `Z`, `AA`. */
export function columnLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rest = (n - 1) % 26;
    out = String.fromCharCode(65 + rest) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}
