import {
  escapeHtml,
  MarkdownError,
  renderMarkdownAsync,
} from "#lib/server/docs/markdown.ts";
import { memberPageUrl } from "#lib/server/docs/render.ts";
import { slugify } from "#lib/server/slug.ts";

export interface RenderedComment {
  html: string;
  /**
   * Whether `html` is the real answer and may be stored. It is not when the renderer could not
   * run at all (the stand-in is shown now, the next read tries again); a text that is too complex
   * is final, otherwise every read would spend the worker's time limit on it again.
   */
  final: boolean;
}

/**
 * The text as paragraphs of escaped plain text: blank lines separate them, single line breaks
 * stay visible. What a comment shows when it cannot be rendered; it never contains markup of the
 * author's.
 */
export function plainCommentHtml(md: string): string {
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
 * Sanitised HTML of a comment's Markdown (the `comment` profile of the markdown renderer, member
 * audience: comments are never shown to guests), through the worker like pages. A comment whose
 * text cannot be rendered stays readable: any failure answers with `plainCommentHtml`, logged by
 * its code only.
 */
export async function renderCommentBody(md: string): Promise<RenderedComment> {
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
    console.warn(JSON.stringify({ event: "comments.render_fallback", code }));
    return {
      html: plainCommentHtml(md),
      final: code === "too_complex" || code === "too_large",
    };
  }
}
