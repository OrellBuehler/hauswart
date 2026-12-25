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
  costRecurrences,
  defects,
  docPages,
  insurancePolicies,
  parts,
  rooms,
  tasks,
} from "#lib/server/db.ts";
import type { ServiceContext } from "#lib/server/service.ts";
import {
  MAX_WORDS,
  MAX_WORD_LENGTH,
  MIN_CODE_LENGTH,
  closestTerms,
  fold,
  hasDigit,
  searchableInside,
  spellings,
  wordsOf,
} from "./match";

type Db = Pick<ServiceContext, "db">;

/** The kinds that are not in the full-text index: documents belong to the caller, budgets are named in the caller's language. */
type OwnSearch = "document" | "budget";
export type SearchKind = Exclude<(typeof SEARCH_HIT_TYPES)[number], OwnSearch>;
export type SearchHit = z.input<typeof searchHitSchema>;

/** The terms of the index that also stand for a word of the search text. */
type Expand = (word: string) => string[];

/** More of them would make the expression slow and say nothing about what was meant. */
const MAX_TERMS = 100;

const quoted = (term: string) => `"${term}"`;

/**
 * FTS5 expression for free text: every word (letters and digits only, so no operator or quote
 * can get through) becomes a quoted prefix term, all of them must match. A word with "ae", "oe"
 * or "ue" may stand for an umlaut and matches both spellings. Several words with a digit in them
 * may be one number typed with separators ("SN 12-345", "2 098765 432109"), so they also match
 * written together. `expand` adds terms a word may stand for as well. Null when the text has no searchable word.
 */
export function ftsExpression(
  text: string,
  expand: Expand = () => [],
): string | null {
  const words = wordsOf(text).slice(0, MAX_WORDS);
  if (words.length === 0) return null;
  const anyOf = (word: string, forms: string[]) => {
    const terms = [
      ...forms.map((form) => `${quoted(form)}*`),
      ...expand(word).map(quoted),
    ];
    return terms.length > 1 ? `(${terms.join(" OR ")})` : terms[0]!;
  };
  const all = words.map((word) => anyOf(word, spellings(word))).join(" AND ");
  const code = words.join("");
  return words.length > 1 && code.length >= MIN_CODE_LENGTH && hasDigit(code)
    ? `(${all}) OR ${anyOf(code, [code.slice(0, MAX_WORD_LENGTH)])}`
    : all;
}

/**
 * The searches for a text, strict to loose: words that begin with what was typed, then words that have it inside
 * (`reifen` in `Winterreifen`), then, for a word that is nowhere in the index, the words closest to it when it is taken for a
 * typo. The last one runs only while nothing was found, so a typo never adds to the hits of a word that exists.
 */
function* expressions(
  ctx: Db,
  text: string,
  found: () => number,
): Generator<string> {
  const strict = ftsExpression(text);
  if (!strict) return;
  yield strict;

  const vocabulary = ctx.db.$client
    .query("SELECT term FROM search_vocab")
    .values()
    .map(([term]) => String(term));
  const containing = (word: string) => {
    if (!searchableInside(word)) return [];
    const forms = spellings(word).map(fold);
    return vocabulary.filter((term) => forms.some((f) => term.includes(f)));
  };
  const shortest = (terms: string[]) =>
    terms.sort((a, b) => a.length - b.length).slice(0, MAX_TERMS);

  const inside = ftsExpression(text, (word) => shortest(containing(word)))!;
  if (inside !== strict) yield inside;

  if (found() > 0) return;
  const similar = ftsExpression(text, (word) => {
    const terms = containing(word);
    return shortest(terms.length > 0 ? terms : closestTerms(word, vocabulary));
  })!;
  if (similar !== inside) yield similar;
}

/** The rows of the searches for `text`, each once, the strict ones first. */
function collect<T extends { ref: string }>(
  ctx: Db,
  text: string,
  limit: number,
  run: (expression: string) => T[],
): T[] {
  const rows = new Map<string, T>();
  for (const expression of expressions(ctx, text, () => rows.size)) {
    for (const row of run(expression)) {
      if (!rows.has(row.ref)) rows.set(row.ref, row);
    }
    if (rows.size >= limit) break;
  }
  return [...rows.values()].slice(0, limit);
}

interface Row {
  kind: SearchKind;
  ref: string;
  title: string;
  snippet: string;
}

/**
 * Best matches first, without the cost entries unless they are the kind asked for, and without the recurring costs unless `costs`
 * is set or they are. The index (`search_fts`, maintained by
 * triggers, see the search migration) holds no secret text, so neither do the rows or snippets returned here.
 */
function query(
  ctx: Db,
  text: string,
  kind: SearchKind | undefined,
  limit: number,
  costs = false,
): Row[] {
  const kinds = costs
    ? "kind <> 'cost'"
    : "kind NOT IN ('cost', 'recurring_cost')";
  const statement = ctx.db.$client.query(
    `SELECT kind, ref, title, snippet(search_fts, 3, '', '', '…', 14) AS snippet
     FROM search_fts
     WHERE search_fts MATCH ? AND ${kind ? "kind = ?" : kinds}
     ORDER BY bm25(search_fts, 0.0, 0.0, 6.0, 1.0)
     LIMIT ?`,
  );
  return collect(
    ctx,
    text,
    limit,
    (expression) =>
      statement.all(expression, ...(kind ? [kind] : []), limit) as Row[],
  );
}

/** Ids of the entities of one kind that match, best match first. */
export function searchRefs(
  ctx: Db,
  kind: SearchKind,
  text: string,
  limit = 500,
): string[] {
  return query(ctx, text, kind, limit).map((row) => row.ref);
}

/**
 * Cost entries, the newest first: many carry the same title (a shop, a bill), so how well the text fits says little. They have
 * a limit of their own, because a household has far more of them than of anything else and they would push the rest out.
 */
function searchCosts(ctx: Db, text: string, limit: number): SearchHit[] {
  const statement = ctx.db.$client.query(
    `SELECT ref, search_fts.title, snippet(search_fts, 3, '', '', '…', 14) AS snippet,
       c.date, c.amount_minor AS amountMinor, c.currency
     FROM search_fts JOIN cost_entries c ON c.id = ref
     WHERE search_fts MATCH ? AND kind = 'cost'
     ORDER BY c.date DESC, c.created_at DESC, c.id
     LIMIT ?`,
  );
  type CostRow = Omit<Row, "kind"> & {
    date: string;
    amountMinor: number;
    currency: string;
  };
  return collect(
    ctx,
    text,
    limit,
    (expression) => statement.all(expression, limit) as CostRow[],
  ).map(({ ref, title, snippet, ...cost }) => ({
    type: "cost",
    id: ref,
    title,
    snippet,
    url: `/costs/${ref}`,
    cost,
  }));
}

type IndexKind = Exclude<SearchKind, "cost">;
type Urls = (ctx: Db, ids: string[]) => Map<string, string>;

const urlsOf = <T extends { id: string }>(
  rows: T[],
  url: (row: T) => string,
): Map<string, string> => new Map(rows.map((row) => [row.id, url(row)]));

/**
 * App path of a hit per kind (the routes of the UI). Hits whose entity is gone (an index row
 * should never outlive it) get no URL and are dropped.
 */
const URLS: Record<IndexKind, Urls> = {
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
  recurring_cost: (ctx, ids) =>
    urlsOf(
      ctx.db
        .select({ id: costRecurrences.id })
        .from(costRecurrences)
        .where(inArray(costRecurrences.id, ids))
        .all(),
      (row) => `/costs/recurring/${row.id}`,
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

/** What a recurring cost comes to, for the hits of that kind. */
function recurringAmounts(ctx: Db, ids: string[]) {
  const rows = ctx.db
    .select({
      id: costRecurrences.id,
      amountMinor: costRecurrences.amountMinor,
      currency: costRecurrences.currency,
    })
    .from(costRecurrences)
    .where(inArray(costRecurrences.id, ids))
    .all();
  return new Map(rows.map(({ id, ...amount }) => [id, amount]));
}

/** `costs`: with the cost entries and the recurring costs. A caller that does not ask for them may not know these kinds. */
export function search(
  ctx: Db,
  input: { q: string; type?: SearchKind; limit: number; costs?: boolean },
): SearchHit[] {
  const { q, type, limit, costs = false } = input;
  if (type === "cost") return searchCosts(ctx, q, limit);
  const rows = query(ctx, q, type, limit, costs) as (Row & {
    kind: IndexKind;
  })[];
  const refs = (kind: IndexKind) =>
    rows.filter((row) => row.kind === kind).map((row) => row.ref);
  const urls = new Map(
    [...new Set(rows.map((row) => row.kind))].map((kind) => [
      kind,
      URLS[kind](ctx, refs(kind)),
    ]),
  );
  const amounts = recurringAmounts(ctx, refs("recurring_cost"));

  const hits: SearchHit[] = [];
  for (const row of rows) {
    const url = urls.get(row.kind)?.get(row.ref);
    if (url === undefined) continue;
    const amount = amounts.get(row.ref);
    hits.push({
      type: row.kind,
      id: row.ref,
      title: row.title,
      snippet: row.snippet,
      url,
      ...(amount ? { cost: { ...amount, date: null } } : {}),
    });
  }
  return type || !costs ? hits : [...hits, ...searchCosts(ctx, q, limit)];
}
