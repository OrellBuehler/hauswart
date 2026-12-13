import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as markdown from "#lib/server/docs/markdown.ts";
import { shutdownMarkdownWorkers } from "#lib/server/docs/markdown-runner.ts";
import {
  NOTE_CACHE_MAX_ENTRIES,
  clearNoteCache,
  inTurn,
  noteCacheSize,
  noteHtml,
  plainNoteHtml,
  renderNote,
} from "./note-html";

afterEach(() => vi.restoreAllMocks());
afterAll(() => shutdownMarkdownWorkers());

describe("plainNoteHtml", () => {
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
    expect(plainNoteHtml(md)).toBe(html);
  });

  it("never contains a tag other than p and br", () => {
    const html = plainNoteHtml(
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

describe("renderNote", () => {
  it("renders the comment profile as a member and says the result is final", async () => {
    expect(await renderNote("**a**\nb")).toEqual({
      html: "<p><strong>a</strong><br />b</p>\n",
      final: true,
    });
  });

  it("asks the renderer for the comment profile, member audience and links pages to /docs", async () => {
    const spy = vi.spyOn(markdown, "renderMarkdownAsync");
    await renderNote("siehe [[Küche & Bad]]");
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
      expect(await renderNote("a <b>\nc")).toEqual({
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
    expect(await renderNote("geheim")).toEqual({
      html: "<p>geheim</p>\n",
      final: false,
    });
    expect(warn).toHaveBeenCalledWith(
      JSON.stringify({ event: "markdown.render_fallback", code: "RangeError" }),
    );
  });
});

describe("noteHtml", () => {
  beforeEach(() => clearNoteCache());

  it.each([[undefined], [null], [""], ["  \n\t "]])(
    "has nothing to show for %j",
    async (text) => {
      const spy = vi.spyOn(markdown, "renderMarkdownAsync");
      expect(await noteHtml(text)).toBeUndefined();
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it("renders the comment profile, so a note reads like a comment", async () => {
    expect(await noteHtml("**a**\nb\n\n- c")).toBe(
      "<p><strong>a</strong><br />b</p>\n<ul>\n<li>c</li>\n</ul>\n",
    );
  });

  it("never lets raw html or a script through", async () => {
    const html = await noteHtml(
      '<script>alert(1)</script>\n<img src=x onerror="alert(2)">\n[a](javascript:alert(3))',
    );
    expect(html).not.toMatch(/<(script|img|a)[\s>]/i);
    expect(html).toContain("&lt;script&gt;");
  });

  it("renders a text once and answers the same text from the cache", async () => {
    const spy = vi.spyOn(markdown, "renderMarkdownAsync");
    const first = await noteHtml("**a**");
    const second = await noteHtml("**a**");
    expect(second).toBe(first);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(noteCacheSize()).toBe(1);
    await noteHtml("**a** ");
    expect(spy).toHaveBeenCalledTimes(2);
    expect(noteCacheSize()).toBe(2);
  });

  it("does not keep the stand-in of a renderer that was unavailable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const spy = vi
      .spyOn(markdown, "renderMarkdownAsync")
      .mockRejectedValueOnce(new markdown.MarkdownError("unavailable"));
    expect(await noteHtml("a <b>\nc")).toBe("<p>a &lt;b&gt;<br />c</p>\n");
    expect(noteCacheSize()).toBe(0);
    spy.mockRestore();
    expect(await noteHtml("a <b>\nc")).toBe("<p>a &lt;b&gt;<br />c</p>\n");
    expect(noteCacheSize()).toBe(1);
  });

  it("keeps the answer for a text that is too complex, so it is not tried again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const spy = vi
      .spyOn(markdown, "renderMarkdownAsync")
      .mockRejectedValue(new markdown.MarkdownError("too_complex"));
    expect(await noteHtml("x\ny")).toBe("<p>x<br />y</p>\n");
    expect(await noteHtml("x\ny")).toBe("<p>x<br />y</p>\n");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("never throws, whatever the renderer does", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(markdown, "renderMarkdownAsync").mockRejectedValue(
      new TypeError("boom"),
    );
    expect(await noteHtml("text")).toBe("<p>text</p>\n");
  });

  it("is bounded: the oldest rendering goes first, a read keeps one alive", async () => {
    const spy = vi
      .spyOn(markdown, "renderMarkdownAsync")
      .mockImplementation(async (md) => `<p>${md}</p>`);
    await noteHtml("keep");
    for (let i = 0; i < NOTE_CACHE_MAX_ENTRIES; i += 1) {
      await noteHtml(`note ${i}`);
      if (i % 500 === 0) await noteHtml("keep");
    }
    expect(noteCacheSize()).toBe(NOTE_CACHE_MAX_ENTRIES);
    spy.mockClear();
    await noteHtml("keep");
    expect(spy).not.toHaveBeenCalled();
    await noteHtml("note 0");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("does not keep a rendering larger than the whole cache", async () => {
    vi.spyOn(markdown, "renderMarkdownAsync").mockResolvedValue(
      "x".repeat(5 * 1024 * 1024),
    );
    await noteHtml("huge");
    expect(noteCacheSize()).toBe(0);
  });
});

describe("inTurn", () => {
  it("runs one after the other and keeps the order", async () => {
    const log: string[] = [];
    const out = await inTurn([1, 2, 3], async (n) => {
      log.push(`start ${n}`);
      await Promise.resolve();
      log.push(`end ${n}`);
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6]);
    expect(log).toEqual([
      "start 1",
      "end 1",
      "start 2",
      "end 2",
      "start 3",
      "end 3",
    ]);
  });
});
