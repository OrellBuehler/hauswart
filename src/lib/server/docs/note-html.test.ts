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
  NOTE_RENDER_MAX_CHARS,
  clearNoteCache,
  inTurn,
  noteCacheSize,
  noteHtml,
  plainNoteHtml,
  renderNote,
  withNoteHtml,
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
        code,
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
      code: "RangeError",
    });
    expect(warn).toHaveBeenCalledWith(
      JSON.stringify({ event: "markdown.render_fallback", code: "RangeError" }),
    );
  });
});

describe("a text over the length limit", () => {
  it("is not given to the renderer at all", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const spy = vi.spyOn(markdown, "renderMarkdownAsync");
    const md = `**a**\n${"_a".repeat(NOTE_RENDER_MAX_CHARS / 2)}`;
    expect(md.length).toBeGreaterThan(NOTE_RENDER_MAX_CHARS);
    const rendered = await renderNote(md);
    expect(spy).not.toHaveBeenCalled();
    expect(rendered).toEqual({
      html: plainNoteHtml(md),
      final: true,
      code: "too_long",
    });
    expect(rendered.html).toContain("**a**<br />");
    expect(warn).toHaveBeenCalledWith(
      JSON.stringify({ event: "markdown.render_fallback", code: "too_long" }),
    );
  });

  it("is rendered up to the limit", async () => {
    const spy = vi.spyOn(markdown, "renderMarkdownAsync");
    const md = `**a** ${"b".repeat(NOTE_RENDER_MAX_CHARS - 6)}`;
    expect(md.length).toBe(NOTE_RENDER_MAX_CHARS);
    expect((await renderNote(md)).html).toContain("<strong>a</strong>");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("is kept like any final answer, so the log line and the work are not repeated", async () => {
    clearNoteCache();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const md = "x".repeat(NOTE_RENDER_MAX_CHARS + 1);
    const first = await noteHtml(md);
    expect(first).toBe(plainNoteHtml(md));
    expect(noteCacheSize()).toBe(1);
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(await noteHtml(md)).toBe(first);
    expect(console.warn).toHaveBeenCalledTimes(1);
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

  describe("when one note of a request is too complex", () => {
    const complexFirst = () =>
      vi
        .spyOn(markdown, "renderMarkdownAsync")
        .mockImplementation(async (md) => {
          if (md === "slow") throw new markdown.MarkdownError("too_complex");
          return `<p>${md}</p>`;
        });

    it("answers the rest of a list as plain text without asking the renderer and without keeping it", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const spy = complexFirst();
      const out = await inTurn(["a", "slow", "**b**", "c <i>"], (md) =>
        noteHtml(md),
      );
      expect(out).toEqual([
        "<p>a</p>",
        "<p>slow</p>\n",
        "<p>**b**</p>\n",
        "<p>c &lt;i&gt;</p>\n",
      ]);
      expect(spy.mock.calls.map((call) => call[0])).toEqual(["a", "slow"]);
      expect(noteCacheSize()).toBe(2);
    });

    it("still answers a text that is in the cache with its rendering", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const spy = complexFirst();
      await noteHtml("**b**");
      const out = await inTurn(["slow", "**b**"], (md) => noteHtml(md));
      expect(out[1]).toBe("<p>**b**</p>");
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("tries again in the next request", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const spy = complexFirst();
      await inTurn(["slow", "b"], (md) => noteHtml(md));
      expect(spy).toHaveBeenCalledTimes(1);
      expect(await noteHtml("b")).toBe("<p>b</p>");
      expect(spy).toHaveBeenCalledTimes(2);
      expect(noteCacheSize()).toBe(2);
    });

    it("also ends the record's other texts", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const spy = complexFirst();
      const record = await withNoteHtml(
        { id: 1 },
        { descriptionHtml: "slow", resolutionHtml: "done" },
      );
      expect(record).toEqual({
        id: 1,
        descriptionHtml: "<p>slow</p>\n",
        resolutionHtml: "<p>done</p>\n",
      });
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it("is shared by the records of a list, each with its own withNoteHtml", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const spy = complexFirst();
      const rows = await inTurn(["slow", "x", "y"], (md) =>
        withNoteHtml({ md }, { notesHtml: md }),
      );
      expect(rows.map((row) => row.notesHtml)).toEqual([
        "<p>slow</p>\n",
        "<p>x</p>\n",
        "<p>y</p>\n",
      ]);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it("does not stop for a renderer that is only unavailable", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const spy = vi
        .spyOn(markdown, "renderMarkdownAsync")
        .mockRejectedValueOnce(new markdown.MarkdownError("unavailable"))
        .mockResolvedValue("<p>ok</p>");
      expect(await inTurn(["a", "b"], (md) => noteHtml(md))).toEqual([
        "<p>a</p>\n",
        "<p>ok</p>",
      ]);
      expect(spy).toHaveBeenCalledTimes(2);
    });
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

  it("is bounded in bytes too: a third rendering of about 3 MiB pushes out the oldest", async () => {
    const spy = vi
      .spyOn(markdown, "renderMarkdownAsync")
      .mockImplementation(async (md) => `${md}${"x".repeat(1_500_000)}`);
    await noteHtml("one");
    expect(noteCacheSize()).toBe(1);
    await noteHtml("two");
    expect(noteCacheSize()).toBe(2);
    await noteHtml("three");
    expect(noteCacheSize()).toBe(2);
    spy.mockClear();
    await noteHtml("three");
    await noteHtml("two");
    expect(spy).not.toHaveBeenCalled();
    await noteHtml("one");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("makes room by dropping the oldest renderings for one large one", async () => {
    const spy = vi
      .spyOn(markdown, "renderMarkdownAsync")
      .mockImplementation(async (md) =>
        md === "large" ? "x".repeat(3_900_000) : `${md}${"y".repeat(10_000)}`,
      );
    for (let i = 0; i < 40; i += 1) await noteHtml(`small ${i}`);
    expect(noteCacheSize()).toBe(40);
    await noteHtml("large");
    expect(noteCacheSize()).toBeGreaterThan(1);
    expect(noteCacheSize()).toBeLessThan(40);
    spy.mockClear();
    await noteHtml("large");
    await noteHtml("small 39");
    expect(spy).not.toHaveBeenCalled();
    await noteHtml("small 0");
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
