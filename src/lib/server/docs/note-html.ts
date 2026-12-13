import { createHash } from "node:crypto";
import {
  escapeHtml,
  MarkdownError,
  renderMarkdownAsync,
} from "#lib/server/docs/markdown.ts";
import { memberPageUrl } from "#lib/server/docs/render.ts";
import { slugify } from "#lib/server/slug.ts";

export interface RenderedNote {
  html: string;
  /**
   * Whether `html` is the real answer and may be kept. It is not when the renderer could not
   * run at all (the stand-in is shown now, the next read tries again); a text that is too complex
   * is final, otherwise every read would spend the worker's time limit on it again.
   */
  final: boolean;
}

/**
 * The text as paragraphs of escaped plain text: blank lines separate them, single line breaks
 * stay visible. What a note or comment shows when it cannot be rendered; it never contains markup
 * of the author's.
 */
export function plainNoteHtml(md: string): string {
  return md
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n{2,}/)
    .filter((paragraph) => paragraph.length > 0)
    .map(
      (paragraph) =>
        `<p>${paragraph.split("\n").map(escapeHtml).join("<br />")}</p>\n`,
    )
    .join("");
}

/**
 * Sanitised HTML of a short Markdown text (the `comment` profile of the markdown renderer, member
 * audience: comments and notes are never shown to guests), through the worker like pages. A text
 * that cannot be rendered stays readable: any failure answers with `plainNoteHtml`, logged by its
 * code only.
 */
export async function renderNote(md: string): Promise<RenderedNote> {
  try {
    const html = await renderMarkdownAsync(md, {
      audience: "member",
      profile: "comment",
      resolvePageUrl: (slug) => memberPageUrl(slugify(slug)),
    });
    return { html, final: true };
  } catch (error) {
    const code =
      error instanceof MarkdownError
        ? error.code
        : error instanceof Error
          ? error.name
          : "error";
    console.warn(JSON.stringify({ event: "markdown.render_fallback", code }));
    return {
      html: plainNoteHtml(md),
      final: code === "too_complex" || code === "too_large",
    };
  }
}

export const NOTE_CACHE_MAX_ENTRIES = 2000;
export const NOTE_CACHE_MAX_BYTES = 8 * 1024 * 1024;

const cache = new Map<string, string>();
let cachedBytes = 0;

const keyOf = (md: string) => createHash("sha256").update(md).digest("base64");
const sizeOf = (key: string, html: string) => key.length + html.length * 2;

function remember(key: string, html: string): void {
  const size = sizeOf(key, html);
  if (size > NOTE_CACHE_MAX_BYTES) return;
  forget(key);
  cache.set(key, html);
  cachedBytes += size;
  for (const [oldest, value] of cache) {
    if (
      cache.size <= NOTE_CACHE_MAX_ENTRIES &&
      cachedBytes <= NOTE_CACHE_MAX_BYTES
    )
      break;
    cache.delete(oldest);
    cachedBytes -= sizeOf(oldest, value);
  }
}

function forget(key: string): void {
  const html = cache.get(key);
  if (html === undefined) return;
  cache.delete(key);
  cachedBytes -= sizeOf(key, html);
}

/** Test hook: how many renderings are kept. */
export function noteCacheSize(): number {
  return cache.size;
}

/** Test hook: drop every kept rendering. */
export function clearNoteCache(): void {
  cache.clear();
  cachedBytes = 0;
}

/**
 * The HTML a client shows for a note or description: `undefined` for no text (nothing to show),
 * else the rendering of `renderNote`. A rendering is a function of the text alone (no household
 * data goes into it), so it is kept in a bounded in-process cache keyed by a hash of the text:
 * the same note is rendered once per process and an edited text simply has a new key. Only a
 * final rendering is kept (never the stand-in of a renderer that was unavailable). Nothing is
 * stored in the database, so a change to the renderer or its sanitiser needs no migration.
 */
export async function noteHtml(
  md: string | null | undefined,
): Promise<string | undefined> {
  if (md == null || md.trim() === "") return undefined;
  const key = keyOf(md);
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const rendered = await renderNote(md);
  if (rendered.final) remember(key, rendered.html);
  return rendered.html;
}

/**
 * The record with the HTML of its Markdown fields added: `withNoteHtml(wireRoom(room), {
 * notesHtml: room.notes })` sets `notesHtml` to the rendering of `room.notes`, and leaves the key
 * out when there is no text. The wire functions stay synchronous, the handlers add the HTML.
 */
export async function withNoteHtml<
  T extends object,
  F extends Record<string, string | null | undefined>,
>(record: T, texts: F): Promise<T & { [K in keyof F]?: string }> {
  const out = { ...record } as Record<string, unknown>;
  for (const [key, text] of Object.entries(texts)) {
    const html = await noteHtml(text);
    if (html !== undefined) out[key] = html;
  }
  return out as T & { [K in keyof F]?: string };
}

/**
 * Runs `fn` for the items one after the other: a note needs a worker job on a cold cache, and a
 * long list started all at once would fill the markdown queue.
 */
export async function inTurn<T, R>(
  items: readonly T[],
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (const item of items) results.push(await fn(item));
  return results;
}
