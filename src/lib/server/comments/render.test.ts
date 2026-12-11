import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import * as markdown from "#lib/server/docs/markdown.ts";
import { shutdownMarkdownWorkers } from "#lib/server/docs/markdown-runner.ts";
import { plainCommentHtml, renderCommentBody } from "./render";

afterEach(() => vi.restoreAllMocks());
afterAll(() => shutdownMarkdownWorkers());

describe("plainCommentHtml", () => {
  it.each([
    ["", ""],
    ["  \n\n ", ""],
    ["eins", "<p>eins</p>\n"],
    ["eins\nzwei", "<p>eins<br />zwei</p>\n"],
    ["eins\r\nzwei\r\n\r\ndrei", "<p>eins<br />zwei</p>\n<p>drei</p>\n"],
    ["a\n\n\n\nb", "<p>a</p>\n<p>b</p>\n"],
    ["**fett** und *kursiv*", "<p>**fett** und *kursiv*</p>\n"],
    [
      `<script>alert("x")</script> & 'y'`,
      "<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;</p>\n",
    ],
    [
      '<img src=x onerror="alert(1)">\n[a](javascript:alert(1))',
      "<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;<br />[a](javascript:alert(1))</p>\n",
    ],
  ])("turns %j into escaped paragraphs", (md, html) => {
    expect(plainCommentHtml(md)).toBe(html);
  });

  it("never contains a tag other than p and br", () => {
    const html = plainCommentHtml(
      "<b onclick=x>a</b>\n\n<iframe src=y></iframe>\n<style>p{}</style>",
    );
    expect([...html.matchAll(/<\/?([a-z]+)/g)].map((m) => m[1])).toEqual([
      "p",
      "p",
      "p",
      "br",
      "p",
    ]);
  });
});

describe("renderCommentBody", () => {
  it("renders the comment profile as a member and says the result is final", async () => {
    expect(await renderCommentBody("**a**\nb")).toEqual({
      html: "<p><strong>a</strong><br />b</p>\n",
      final: true,
    });
  });

  it("asks the renderer for the comment profile, member audience and links pages to /docs", async () => {
    const spy = vi.spyOn(markdown, "renderMarkdownAsync");
    await renderCommentBody("siehe [[Küche & Bad]]");
    const options = spy.mock.calls[0]![1];
    expect(options).toMatchObject({ audience: "member", profile: "comment" });
    expect(options.resolvePageUrl?.("Küche & Bad")).toBe("/docs/kueche-bad");
    expect(options.resolveAttachmentUrl).toBeUndefined();
  });

  it.each([
    ["too_complex", true],
    ["too_large", true],
    ["unavailable", false],
  ] as const)(
    "answers plain text when the renderer says %s, final: %s",
    async (code, final) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(markdown, "renderMarkdownAsync").mockRejectedValue(
        new markdown.MarkdownError(code),
      );
      expect(await renderCommentBody("a <b>\nc")).toEqual({
        html: "<p>a &lt;b&gt;<br />c</p>\n",
        final,
      });
    },
  );

  it("answers plain text for any other failure too, not final, and logs the error name only", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(markdown, "renderMarkdownAsync").mockRejectedValue(
      new RangeError("text of the comment"),
    );
    expect(await renderCommentBody("geheim")).toEqual({
      html: "<p>geheim</p>\n",
      final: false,
    });
    expect(warn).toHaveBeenCalledWith(
      JSON.stringify({ event: "comments.render_fallback", code: "RangeError" }),
    );
  });
});
