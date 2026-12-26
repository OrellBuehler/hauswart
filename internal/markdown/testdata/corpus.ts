// What the TypeScript renderer answers for a set of awkward texts, for TestCorpus:
//
//   bun internal/markdown/testdata/corpus.ts
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import {
  extractHeadingsAsync,
  extractPlainTextAsync,
  renderMarkdownAsync,
} from "#lib/server/docs/markdown.ts";

const texts = [
  "# Titel\n\n## Titel\n\n### Ärger & Öl\n\n## ##\n\nSetext\n===\n\nzwei\nZeilen\n---",
  "# a [b](https://example.org) `c` **d** *e* ~~f~~ ![g](x.png) <b>h</b> [[i|j]] &amp; &copy; \\*k\\*",
  "Text mit **fett**, *kursiv*, ~~weg~~, ~auch~, ~~~nicht~~~, ~~halb~ und `Code <b> &amp;`.",
  "eins  \nzwei\\\ndrei\n   vier \nfünf",
  "- a\n- b\n\n  Absatz\n- c\n\n1. x\n2. y\n\n3) z\n\n10. ten",
  "- [ ] offen\n- [x] fertig\n- [X] auch\n- [ ]\n- [x]nicht\n-   [ ]   weit\n\n- [ ] lose\n\n- [x] lose",
  "> Zitat\n> # Kopf\n> - Liste\nfaul",
  "```js\nconst a = '<b>' && \"c\";\n```\n\n~~~ a&amp;b extra\n&lt;\n~~~\n\n    eingerückt <x>\n\n```\n```",
  "| a | b | c |\n|:--|:-:|--:|\n| 1 | `a\\|b` | \\| |\n| 2 |\n\nx | y\n--|--\n**z** | [[q|r]]",
  "Vorher\n| h |\n|---|\n| c |\nnachher",
  '[a](https://example.org "Titel &quot; \\" x") [b](<a b>) [c](a%20b?x=1&y=2#z) [d](java&#10;script:alert(1)) [e](JAVASCRIPT:alert(1)) [f](//evil) [g](\\\\evil) [h](mailto:a@example.org) [i](tel:+41000) [j](ftp://example.org) [k]() [l](data:text/html,x)',
  '![a *b* `c` &amp; <d> \\& [[e]]](https://example.org/x.png "t") ![](y.png) ![n](attachment:a1) ![m](attachment:zz) ![o](javascript:x) ![p](mailto:q@example.org)',
  "[Datei](attachment:a1) [fehlt](attachment:zz) [ungültig](attachment:../x) ATTACHMENT [x](Attachment:b2) [[Seite]] [[ Ärger im Keller | Label ]] [[missing]] [[]] [[ ]] [[a|]] [[a|b|c]] ![[z]] \\[[no]] `[[code]]` [w](wiki:%E2%9C%93) [v](wiki:%)",
  "<https://example.org/a?b=1&amp;c> <a@example.org> <foo:bar> <not a link>",
  'Siehe https://example.org/a_b_(c). Und www.example.org, oder HTTP://EXAMPLE.ORG/X! (http://example.org) *http://example.org* **www.example.org** "https://example.org" x-http://example.org xhttp://example.org xwww.example.org http://localhost:3000/a?b=c&amp; http://- ftp://example.org/~u~',
  "a.b+c@example.org, mail@example.co.uk. _x_y@example.org foo@bar foo@bar.c_ @example.org mailto:a@example.org xmpp:a@example.org/r (b@example.org)",
  '[see http://example.org] [http://example.org](https://example.org/y) [a www.example.org b](z) <a href="x">http://example.org</a> http://example.org',
  '<div class="x" onclick="y">\n<p>Absatz<p>zwei</div>\n\n<script>alert(1)</script>\n\n<style>a{}</style>\n\n<iframe src=x><img src=y onerror=z></iframe>\n\nText <span>span <b>b</b></span> <br> <br/> </br> </p> <p data-hw-drop="1">weg</p> <em data-hw-drop=1>auch</em>',
  '<details open=""><summary>S</summary>\n\nInhalt\n\n</details>\n\n<input type=checkbox checked> <input type=text> <input> <ol start="5x"><li>a</ol> <ol start=3><li>b</li></ol>',
  '<table><tr><td align=center>a<td align=top>b<th align>c</table>\n\n<h1 id="x">h</h1>\n\n<code class="language-go evil">c</code> <code class=evil>d</code>',
  '<a href="https://example.org" title="a&quot;b" onclick=x target=_self rel=me>l</a> <a>ohne</a> <a href="">leer</a> <a href="javascript:x">js <b>fett</b></a> <img src="a.png" alt="" width=3> <img> <img src="data:x">',
  '<a href="a"><a href="b">verschachtelt</a></a> <p><ul><li>a<li>b</ul> <svg><style><img src=x></style></svg> <math><mi xlink:href=x>y</mi></math>',
  "<!-- Kommentar --> <![CDATA[ <b>x</b> ]]> <?php x ?> <!DOCTYPE html> a < b > c & d <1 <= >= &lt;b&gt; &nbsp; &#x41; &#65; &#0; &notit; &amp &unknown;",
  "<textarea></textarea><b>nach</b> <select><option>a<option>b</select> <xmp><b></xmp> <noscript><p>ns</p></noscript> <plaintext>rest",
  "<pre>a &amp; < b **c**\n</pre>\n\nx <code>a<b **d** &copy</code> y",
  "a <div\n\n<div\nunclosed",
  "text <span",
  ":::warning\nAchtung **hier**\n:::\n\n:::info\n# Info\n:::\n\n:::unknown\nsichtbar\n:::\n\n:::secret\ngeheim # nicht\n## Geheimer Kopf\n:::\n\nnach",
  "```\n:::secret\ncode\n:::\n```\n\n> :::secret\n> x\n\n- :::Secretive\n  y\n\n:::\n\nz",
  ":::warning\n:::info\n:::warning\n:::info\n:::warning\n:::info\n:::warning\n:::info\n:::warning\ntief\n:::\n:::\n:::\n:::\n:::\n:::\n:::\n:::\n:::\nende",
  "[ref][a] [a] [b][] ![img][a]\n\n[a]: https://example.org/r \"R\"\n[b]: <x y> 'B'",
  "*a **b** c* __d__ _e_f_ g*h*i ***j*** **k* *l** foo_bar_baz 5*6*7",
  "Titel\n\nText mit **fett**, *kursiv*, ~~weg~~ und [Link](https://example.org) und `Code`.\n\n- eins\n- zwei\n\n> Zitat\n\n| h1 | h2 |\n|---|---|\n| c1 | c2 |\n\n<b>x</b><i>y</i> A<br>b",
  "# Überschrift <span>mit</span> <!-- k --> `x\ny`\nzweite",
  "Liste:\n- a\n    - b\n        - c\n> > > d\n\n1. eins\n\n   ```\n   code\n   ```\n2. zwei",
  "---\n***\n___\n\n- - -\n\n+ plus\n\n* stern",
  "http://example.org/" +
    "a".repeat(20) +
    "?q=(x) www.example.org/(a)(b)) http://example.org/a.)",
  "line\r\nwindows\r\n\r\nalt\rmac",
  "\tTab\n\n  \n\nende\n",
  "",
  "   ",
  "a\u00a0b\u2003c 😀 ﬁ ½ Ⅻ",
  "# 😀 Ωmega ½\n## ½",
];

const fragments = [
  "a",
  "Wort",
  " ",
  " ",
  "\n",
  "\n",
  "\n\n",
  "*",
  "**",
  "_",
  "~~",
  "~",
  "`",
  "```\n",
  "[",
  "]",
  "(",
  ")",
  "![",
  "[[",
  "]]",
  "|",
  "# ",
  "- ",
  "1. ",
  "> ",
  "<",
  ">",
  "<b>",
  "</b>",
  "<div>",
  "</div>",
  '<a href="u">',
  "</a>",
  "&amp;",
  "&",
  "\\",
  '"',
  "'",
  "http://example.org",
  "www.example.org",
  "a@example.org",
  ":::",
  "secret",
  "warning",
  "attachment:a1",
  "https:",
  "://",
  ".",
  ",",
  "!",
  "?",
  ":",
  ";",
  "=",
  "-",
  "+",
  "#",
  "   ",
  "    ",
  "|---|",
  "[x]",
  "<!--",
  "-->",
  "<code>",
  "</code>",
  "<p>",
  "<img src=x>",
  "<br>",
  "javascript:",
  "{",
  "}",
];
let seed = 1;
const random = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const fuzz: string[] = [];
for (let i = 0; i < Number(process.env.FUZZ ?? 600); i++) {
  let text = "";
  for (let j = 2 + random(30); j > 0; j--)
    text += fragments[random(fragments.length)];
  fuzz.push(text);
}

const options = {
  resolveAttachmentUrl: (id: string) =>
    id === "a1" || id === "b2" ? `/files/${id}` : null,
  resolvePageUrl: (slug: string) =>
    slug === "missing" ? null : `/docs/${encodeURIComponent(slug)}`,
};

const out = [];
for (const text of [...texts, ...fuzz]) {
  out.push({
    text,
    member: await renderMarkdownAsync(text, {
      audience: "member",
      ...options,
    }),
    guest: await renderMarkdownAsync(text, { audience: "guest", ...options }),
    comment: await renderMarkdownAsync(text, {
      audience: "member",
      profile: "comment",
      ...options,
    }),
    plain: await extractPlainTextAsync(text),
    headings: await extractHeadingsAsync(text, { includeSecrets: true }),
  });
}
const file = process.argv[2] ?? new URL("corpus.json.gz", import.meta.url);
writeFileSync(file, gzipSync(JSON.stringify(out), { level: 9 }));
console.log(`${out.length} texts`);
process.exit(0);
