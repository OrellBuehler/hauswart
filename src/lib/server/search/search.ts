import { inArray } from "drizzle-orm";
import type { z } from "zod";
import type {
  SEARCH_HIT_TYPES,
  searchHitSchema,
} from "#lib/api/schemas/search.ts";
import {
  appointments,
  assetHints,
  assets,
  contacts,
  defects,
  docPages,
  insurancePolicies,
  parts,
  rooms,
  tasks,
} from "#lib/server/db.ts";
import type { ServiceContext } from "#lib/server/service.ts";

type Db = Pick<ServiceContext, "db">;

/** The kinds of the full-text index; documents are searched separately, per caller (`documents/search.ts`). */
export type SearchKind = Exclude<(typeof SEARCH_HIT_TYPES)[number], "document">;
export type SearchHit = z.input<typeof searchHitSchema>;

const MAX_WORDS = 8;
const MAX_WORD_LENGTH = 64;
/** Shorter numbers ("2 l", "3 5") are not looked up as one word. */
const MIN_CODE_LENGTH = 4;

const UMLAUTS: Record<string, string> = { ae: "ä", oe: "ö", ue: "ü" };

/**
 * A word typed without umlauts ("kueche") also matches the umlaut spelling ("küche"). A pair after a vowel stays
 * as it is: "feuer" and "bauer" are no umlauts, so "kuechenfeuer" finds "küchenfeuer".
 */
function term(word: string): string {
  const text = word.slice(0, MAX_WORD_LENGTH);
  const umlauts = text.replace(
    /(?<![aeiouäöü])(?:ae|oe|ue)/g,
    (pair) => UMLAUTS[pair]!,
  );
  return umlauts === text ? `"${text}"*` : `("${text}"* OR "${umlauts}"*)`;
}

/**
 * FTS5 expression for free text: every word (letters and digits only, so no operator or quote
 * can get through) becomes a quoted prefix term, all of them must match. A word with "ae", "oe"
 * or "ue" may stand for an umlaut and matches both spellings. Several words with a digit in them
 * may be one number typed with separators ("SN 12-345", "2 098765 432109"), so they also match
 * written together. Null when the text has no searchable word.
 */
export function ftsExpression(text: string): string | null {
  const words = text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu);
  if (!words) return null;
  const used = words.slice(0, MAX_WORDS);
  const all = used.map(term).join(" AND ");
  const code = used.join("");
  return used.length > 1 &&
    code.length >= MIN_CODE_LENGTH &&
    /\p{N}/u.test(code)
    ? `(${all}) OR "${code.slice(0, MAX_WORD_LENGTH)}"*`
    : all;
}

interface Row {
  kind: SearchKind;
  ref: string;
  title: string;
  snippet: string;
}

/**
 * Best matches first. The index (`search_fts`, maintained by triggers, see the search migration)
 * holds no secret text, so neither do the rows or snippets returned here.
 */
function query(
  ctx: Db,
  text: string,
  kinds: readonly SearchKind[] | undefined,
  limit: number,
): Row[] {
  const expression = ftsExpression(text);
  if (!expression) return [];
  const filter = kinds
    ? ` AND kind IN (${kinds.map(() => "?").join(", ")})`
    : "";
  return ctx.db.$client
    .query(
      `SELECT kind, ref, title, snippet(search_fts, 3, '', '', '…', 14) AS snippet
       FROM search_fts
       WHERE search_fts MATCH ?${filter}
       ORDER BY bm25(search_fts, 0.0, 0.0, 6.0, 1.0)
       LIMIT ?`,
    )
    .all(expression, ...(kinds ?? []), limit) as Row[];
}

/** Ids of the entities of one kind that match, best match first. */
export function searchRefs(
  ctx: Db,
  kind: SearchKind,
  text: string,
  limit = 500,
): string[] {
  return query(ctx, text, [kind], limit).map((row) => row.ref);
}

type Urls = (ctx: Db, ids: string[]) => Map<string, string>;

const urlsOf = <T extends { id: string }>(
  rows: T[],
  url: (row: T) => string,
): Map<string, string> => new Map(rows.map((row) => [row.id, url(row)]));

/**
 * App path of a hit per kind (the routes of the UI). Hits whose entity is gone (an index row
 * should never outlive it) get no URL and are dropped.
 */
const URLS: Record<SearchKind, Urls> = {
  page: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: docPages.id, slug: docPages.slug })
        .from(docPages)
        .where(inArray(docPages.id, ids))
        .all(),
      (row) => `/docs/${row.slug}`,
    ),
  asset: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: assets.id })
        .from(assets)
        .where(inArray(assets.id, ids))
        .all(),
      (row) => `/assets/${row.id}`,
    ),
  room: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: rooms.id })
        .from(rooms)
        .where(inArray(rooms.id, ids))
        .all(),
      (row) => `/rooms/${row.id}`,
    ),
  task: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: tasks.id })
        .from(tasks)
        .where(inArray(tasks.id, ids))
        .all(),
      (row) => `/tasks/${row.id}`,
    ),
  defect: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: defects.id })
        .from(defects)
        .where(inArray(defects.id, ids))
        .all(),
      (row) => `/defects/${row.id}`,
    ),
  part: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: parts.id })
        .from(parts)
        .where(inArray(parts.id, ids))
        .all(),
      (row) => `/parts/${row.id}`,
    ),
  contact: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: contacts.id })
        .from(contacts)
        .where(inArray(contacts.id, ids))
        .all(),
      (row) => `/contacts/${row.id}`,
    ),
  asset_hint: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: assetHints.id, assetId: assetHints.assetId })
        .from(assetHints)
        .where(inArray(assetHints.id, ids))
        .all(),
      (row) => `/assets/${row.assetId}`,
    ),
  insurance_policy: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: insurancePolicies.id })
        .from(insurancePolicies)
        .where(inArray(insurancePolicies.id, ids))
        .all(),
      (row) => `/insurance/${row.id}`,
    ),
  appointment: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: appointments.id })
        .from(appointments)
        .where(inArray(appointments.id, ids))
        .all(),
      (row) => `/appointments/${row.id}`,
    ),
};

export function search(
  ctx: Db,
  input: { q: string; type?: SearchKind; limit: number },
): SearchHit[] {
  const rows = query(
    ctx,
    input.q,
    input.type ? [input.type] : undefined,
    input.limit,
  );
  const urls = new Map<SearchKind, Map<string, string>>();
  for (const kind of new Set(rows.map((row) => row.kind))) {
    urls.set(
      kind,
      URLS[kind](
        ctx,
        rows.filter((row) => row.kind === kind).map((row) => row.ref),
      ),
    );
  }

  const hits: SearchHit[] = [];
  for (const row of rows) {
    const url = urls.get(row.kind)?.get(row.ref);
    if (url === undefined) continue;
    hits.push({
      type: row.kind,
      id: row.ref,
      title: row.title,
      snippet: row.snippet,
      url,
    });
  }
  return hits;
}
