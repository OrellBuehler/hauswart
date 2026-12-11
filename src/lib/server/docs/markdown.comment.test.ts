import { afterAll, describe, expect, it } from "vitest";
import {
  renderMarkdown,
  renderMarkdownAsync,
  type RenderMarkdownOptions,
} from "./markdown";
import { shutdownMarkdownWorkers } from "./markdown-runner";

afterAll(() => shutdownMarkdownWorkers());

const comment: RenderMarkdownOptions = {
  audience: "member",
  profile: "comment",
};
const page: RenderMarkdownOptions = { audience: "member" };

const render = (md: string, options = comment) => renderMarkdown(md, options);

/** What a comment may contain, so a client can style it: no headings, images, details or divs. */
const COMMENT_TAGS = new Set([
  "p",
  "br",
  "ul",
  "ol",
  "li",
  "code",
  "pre",
  "blockquote",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "a",
  "hr",
  "strong",
  "em",
  "del",
  "input",
]);
const COMMENT_ATTRS = new Set([
  "href",
  "title",
  "rel",
  "target",
  "type",
  "disabled",
  "checked",
  "align",
  "start",
  "class",
]);

/** Structural check of the real tags in the output (escaped text such as &lt;script&gt; is fine). */
function assertCommentSubset(html: string): void {
  for (const match of html.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g)) {
    const tag = match[2]!.toLowerCase();
    expect(COMMENT_TAGS.has(tag), `tag <${tag}> in ${html}`).toBe(true);
    for (const attr of match[3]!.matchAll(
      /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:="([^"]*)")?/g,
    )) {
      const name = attr[1]!.toLowerCase();
      if (name === "/") continue;
      expect(COMMENT_ATTRS.has(name), `attribute ${name} in ${html}`).toBe(
        true,
      );
      if (name === "href") {
        expect(attr[2] ?? "", html).toMatch(
          /^(?:https?:|mailto:|tel:|[^:]*$)/i,
        );
      }
    }
  }
}

describe("comment profile: markdown people and assistants write", () => {
  it("renders emphasis, strikethrough and inline code", () => {
    const html = render("**fett**, *kursiv*, ~~weg~~ und `code`");
    expect(html).toContain("<strong>fett</strong>");
    expect(html).toContain("<em>kursiv</em>");
    expect(html).toContain("<del>weg</del>");
    expect(html).toContain("<code>code</code>");
    assertCommentSubset(html);
  });

  it("renders bullet, numbered and task lists", () => {
    const html = render(
      "- eins\n- zwei\n\n1. a\n2. b\n\n- [x] fertig\n- [ ] offen",
    );
    expect(html).toContain("<ul>");
    expect(html).toContain("<li>eins</li>");
    expect(html).toContain("<ol>");
    expect(html).toContain(
      '<input type="checkbox" disabled="disabled" checked="checked" />',
    );
    assertCommentSubset(html);
  });

  it("renders a quote, a code block and a table", () => {
    const html = render(
      "> zitat\n\n```\nzeile <b>\n```\n\n| a | b |\n|---|--:|\n| 1 | 2 |",
    );
    expect(html).toContain("<blockquote>");
    expect(html).toContain("<pre><code>zeile &lt;b&gt;\n</code></pre>");
    expect(html).toContain("<table>");
    assertCommentSubset(html);
  });

  it("returns an empty string for an empty body and reads CRLF like LF", () => {
    expect(render("")).toBe("");
    expect(render(" \n\n ")).toBe("");
    expect(render("a\r\nb\r\n\r\nc")).toBe(render("a\nb\n\nc"));
  });

  it("works the same through the worker", async () => {
    for (const md of [
      "**a**\nb\n\n- x\n- y",
      "# Titel\n\n![bild](https://example.org/p.png)",
      "<script>x</script> [[Heizung]] :::secret",
    ]) {
      expect(await renderMarkdownAsync(md, comment)).toBe(render(md));
    }
  });
});

describe("comment profile: line breaks", () => {
  it("keeps a single line break inside a paragraph as a visible break", () => {
    const html = render("erste Zeile\nzweite Zeile\n\nneuer Absatz");
    expect(html).toContain("erste Zeile<br />zweite Zeile");
    expect(html.match(/<p>/g)).toHaveLength(2);
  });

  it("keeps the breaks of a typed list item and of a quote", () => {
    expect(render("- a\n  b")).toContain("<li>a<br />b</li>");
    expect(render("> a\n> b")).toContain("a<br />b");
  });

  it("a page keeps its way: a single line break stays a space", () => {
    const html = render("a\nb", page);
    expect(html).not.toContain("<br");
    expect(html).toContain("<p>a\nb</p>");
  });
});

describe("comment profile: links", () => {
  it("renders a link with the safe attributes of the page renderer", () => {
    const html = render("[Anleitung](https://example.org/a?x=1&y=2)");
    expect(html).toContain(
      '<a href="https://example.org/a?x=1&amp;y=2" target="_blank" rel="noopener noreferrer nofollow">Anleitung</a>',
    );
  });

  it("turns bare urls into links, without the punctuation around them", () => {
    const html = render(
      "Siehe https://example.org/a?x=1&y=2. Oder (https://example.org/b) und http://example.org/c, dann https://example.org/d!",
    );
    expect(html).toContain('href="https://example.org/a?x=1&amp;y=2"');
    expect(html).toContain(">https://example.org/a?x=1&amp;y=2</a>. Oder");
    expect(html).toContain(">https://example.org/b</a>)");
    expect(html).toContain(">http://example.org/c</a>,");
    expect(html).toContain(">https://example.org/d</a>!");
    assertCommentSubset(html);
  });

  it("keeps underscores and asterisks inside a bare url", () => {
    const html = render("https://example.org/a_b_c/file_name.pdf?q=1");
    expect(html).toContain(
      'href="https://example.org/a_b_c/file_name.pdf?q=1"',
    );
    expect(html).not.toContain("<em>");
  });

  it("links www addresses and mail addresses", () => {
    const html = render("www.example.org oder me@example.org");
    expect(html).toContain('href="http://www.example.org"');
    expect(html).toContain('href="mailto:me@example.org"');
  });

  it("links mailto and tel, and relative paths, but not other schemes", () => {
    const html = render(
      "[a](mailto:me@example.org) [b](tel:+41000000000) [c](/docs/x) [d](ftp://example.org/f) [e](file:///etc/passwd)",
    );
    expect(html).toContain('href="mailto:me@example.org"');
    expect(html).toContain('href="tel:+41000000000"');
    expect(html).toContain('href="/docs/x"');
    expect(html).not.toContain("ftp:");
    expect(html).not.toContain("file:");
    expect(html).toContain("d");
  });

  it("neutralises javascript:, data: and vbscript: links however they are written", () => {
    const html = render(
      [
        "[a](javascript:alert(1))",
        "[b](JaVaScRiPt:alert(1))",
        "[c](java\tscript:alert(1))",
        "[d](data:text/html,<script>alert(1)</script>)",
        "[e](vbscript:msgbox(1))",
        "[f](//evil.example/x)",
        "[g][ref]",
        "<javascript:alert(1)>",
        "",
        "[ref]: javascript:alert(1)",
      ].join("\n"),
    );
    expect(html).not.toMatch(/href="\s*(?:java|vb|data)/i);
    expect(html).not.toContain('href="//');
    expect(html).not.toContain("<a");
    assertCommentSubset(html);
  });

  it("resolves [[page]] links to the documentation page and leaves them as text without a resolver", () => {
    const withPages: RenderMarkdownOptions = {
      ...comment,
      resolvePageUrl: (slug) => `/docs/${slug.toLowerCase()}`,
    };
    expect(
      render("siehe [[Heizung]] und [[Heizung|die Anlage]]", withPages),
    ).toContain(
      '<a href="/docs/heizung">Heizung</a> und <a href="/docs/heizung">die Anlage</a>',
    );
    const plain = render("siehe [[Heizung]]");
    expect(plain).not.toContain("<a");
    expect(plain).toContain("Heizung");
  });

  it("does not resolve attachments unless asked to: a comment has none", () => {
    const html = render(
      "[Datei](attachment:abc123) ![Bild](attachment:abc123)",
    );
    expect(html).not.toContain("<a");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("attachment:");
    expect(html).toContain("Datei");
  });
});

describe("comment profile: raw HTML never gets through", () => {
  it("shows tags as text instead of passing them on", () => {
    const html = render("a <b>fett</b> und <script>alert(1)</script> b");
    expect(html).toContain("&lt;b&gt;fett&lt;/b&gt;");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>");
    assertCommentSubset(html);
  });

  it("shows an angle-bracket word the way it was typed", () => {
    expect(render("Filter <G4> wechseln")).toContain(
      "Filter &lt;G4&gt; wechseln",
    );
  });

  it("neutralises an image with an event handler", () => {
    const html = render('<img src=x onerror="alert(1)"> text');
    expect(html).not.toContain("<img");
    expect(html).toContain('&lt;img src=x onerror="alert(1)"&gt;');
    assertCommentSubset(html);
  });

  it("shows block-level html as text, line by line, inside a paragraph", () => {
    const html = render('<div onclick="x()">\n*kursiv*\n</div>\n\nweiter');
    expect(html).not.toContain("<div");
    expect(html).toContain('&lt;div onclick="x()"&gt;<br />');
    expect(html.match(/<p>/g)).toHaveLength(2);
    assertCommentSubset(html);
  });

  it("neutralises iframes, svg, style, forms, details and comments", () => {
    const html = render(
      [
        '<iframe src="https://example.org"></iframe>',
        '<svg onload="alert(1)"><circle/></svg>',
        "<style>body{display:none}</style>",
        '<form action="/x"><input name="a"><button>go</button></form>',
        "<details open><summary>x</summary>y</details>",
        "<!-- versteckt -->",
      ].join("\n\n"),
    );
    expect(html).not.toMatch(/<(iframe|svg|style|form|button|details|summary)/);
    expect(html).toContain('&lt;svg onload="alert(1)"&gt;');
    assertCommentSubset(html);
  });

  it("escapes html inside code and attribute-looking text", () => {
    const html = render('`<img src=x onerror=alert(1)>` "><script>x</script>');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    assertCommentSubset(html);
  });
});

describe("comment profile: images", () => {
  it("shows an image as a link, so reading a comment loads nothing from outside", () => {
    const html = render("![Zähler](https://example.org/zaehler.png)");
    expect(html).not.toContain("<img");
    expect(html).toContain(
      '<a href="https://example.org/zaehler.png" target="_blank" rel="noopener noreferrer nofollow">Zähler</a>',
    );
    assertCommentSubset(html);
  });

  it("uses the address as text when the image has no description, and drops unsafe sources", () => {
    expect(render("![](https://example.org/a.png)")).toContain(
      ">https://example.org/a.png</a>",
    );
    const html = render(
      "![x](javascript:alert(1)) ![y](data:image/png;base64,AAAA)",
    );
    expect(html).not.toContain("<a");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:");
  });

  it("escapes a description that looks like html", () => {
    const html = render(
      "![<script>alert(1)</script>](https://example.org/a.png)",
    );
    expect(html).not.toContain("<script");
    assertCommentSubset(html);
  });
});

describe("comment profile: headings", () => {
  it("turns a heading into a bold line, without level and without an id", () => {
    const html = render("# Titel\n\n## Unterpunkt\n\nText");
    expect(html).not.toMatch(/<h[1-6]/);
    expect(html).not.toContain("id=");
    expect(html).toContain("<p><strong>Titel</strong></p>");
    expect(html).toContain("<p><strong>Unterpunkt</strong></p>");
    assertCommentSubset(html);
  });

  it("keeps inline formatting in a heading and reads underlined headings the same way", () => {
    const html = render(
      "### Mit *Stern* und [Link](https://example.org)\n\nUnten\n-----",
    );
    expect(html).not.toMatch(/<h[1-6]/);
    expect(html).toContain("<strong>Mit <em>Stern</em> und <a ");
    expect(html).toContain("<p><strong>Unten</strong></p>");
  });

  it("leaves the headings of a page alone", () => {
    const html = render("# Titel", page);
    expect(html).toMatch(/<h1 id="h-titel">Titel<\/h1>/);
  });

  it("does not take a hash tag or a number sign for a heading", () => {
    const html = render("#123 ist kaputt\n\n#tag");
    expect(html).not.toContain("<strong>");
    expect(html).toContain("#123 ist kaputt");
  });
});

describe("comment profile: no blocks, no secrets", () => {
  it("shows block markers as typed instead of building callouts or secret divs", () => {
    const html = render(":::secret\ngeheim\n:::\n\n:::warning\nAchtung\n:::");
    expect(html).not.toContain("<div");
    expect(html).not.toContain('class="secret"');
    expect(html).not.toContain("callout");
    expect(html).toContain(":::secret");
    expect(html).toContain("geheim");
    expect(html).toContain("Achtung");
  });

  it("a page still builds them", () => {
    const html = render(":::warning\nAchtung\n:::", page);
    expect(html).toContain("callout-warning");
  });
});

describe("comment profile: size", () => {
  it("renders a long list of items and deep nesting without trouble", async () => {
    const long = Array.from({ length: 300 }, (_, i) => `- Punkt ${i}`).join(
      "\n",
    );
    expect(await renderMarkdownAsync(long, comment)).toContain(
      "<li>Punkt 299</li>",
    );
    const nested = `${"> ".repeat(200)}tief`;
    expect(await renderMarkdownAsync(nested, comment)).toContain("tief");
  });
});
