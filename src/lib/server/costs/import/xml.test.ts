import { describe, expect, it } from "vitest";
import { CostImportError } from "./errors";
import { budgetFrom, msOf } from "#lib/testing/timing.ts";
import { CLOSE, END, OPEN, TEXT, XmlReader } from "./xml";

/** Every token of a part as `open:name[attrs]`, `close:name`, `text:...` (white space left out). */
function tokens(xml: string): string[] {
  const reader = new XmlReader(xml);
  const out: string[] = [];
  for (;;) {
    const token = reader.next();
    if (token === END) return out;
    if (token === OPEN) {
      const attrs = reader.attrNames
        .map((name, i) => `${name}=${reader.attrValues[i]}`)
        .join(",");
      out.push(`open:${reader.name}${attrs ? `[${attrs}]` : ""}`);
    } else if (token === CLOSE) out.push(`close:${reader.name}`);
    else if (token === TEXT && !reader.blank())
      out.push(`text:${reader.text()}`);
  }
}

function refusal(xml: string): string {
  try {
    tokens(xml);
  } catch (err) {
    if (err instanceof CostImportError) return err.code;
    throw err;
  }
  return "read";
}

describe("XmlReader", () => {
  it("reads elements, attributes in either quotes, text with entities, CDATA as text", () => {
    expect(
      tokens(
        `<?xml version="1.0"?>\n<x:a b="1" c='2 > 1'><b>&lt;&#65;&#x42;&amp;</b><![CDATA[<c>&amp;]]><d/></x:a >`,
      ),
    ).toEqual([
      "open:x:a[b=1,c=2 > 1]",
      "open:b",
      "text:<AB&",
      "close:b",
      "text:<c>&amp;",
      "open:d",
      "close:d",
      "close:x:a",
    ]);
  });

  it("skips comments and processing instructions, markup inside them included", () => {
    expect(
      tokens(
        "<a><!-- <sheetData><hyperlink ref='A1:XFD1048576'/></sheetData> --><?pi <sheetData> ?><b/></a>",
      ),
    ).toEqual(["open:a", "open:b", "close:b", "close:a"]);
  });

  it.each([
    ["a close tag with another prefix", "<sheetData><row/></x:sheetData>"],
    ["a < inside an attribute", `<worksheet a="<sheetData></sheetData>"/>`],
    [
      "a close tag inside an attribute",
      `<sheetData a="</sheetData><hyperlink ref='A1:XFD1048576'>"/>`,
    ],
    ["a DOCTYPE", "<!DOCTYPE x [<!ENTITY a 'b'>]><x/>"],
    ["an element that is never closed", "<a><b></b>"],
    ["an unclosed comment", "<a><!-- never"],
    ["an unclosed CDATA section", "<a><![CDATA[never</a>"],
    ["an attribute without quotes", "<a b=c/>"],
    ["a second document element", "<a/><b/>"],
    ["a name longer than 256 characters", `<${"a".repeat(257)}/>`],
    [
      "more than 64 attributes",
      `<a ${Array.from({ length: 65 }, (_, i) => `a${i}="1"`).join(" ")}/>`,
    ],
    ["elements nested 257 deep", `${"<a>".repeat(257)}${"</a>".repeat(257)}`],
    ["a bare <", "<a>1 < 2</a>"],
  ])("refuses %s", (_name, xml) => {
    expect(refusal(xml)).toBe("unreadable");
  });

  it("takes time in proportion to the text, whatever it holds", () => {
    const size = 4 * 1024 * 1024;
    const inputs = [
      "<".repeat(size),
      `<a>${"<".repeat(size)}`,
      `<a>${"<b".repeat(size / 2)}`,
      `<a>${"<!".repeat(size / 2)}`,
      `<a>${"<?".repeat(size / 2)}`,
      `<a>${"</".repeat(size / 2)}`,
      `<a b="${"x".repeat(size)}`,
      `<a>${"<b c='1'/>".repeat(size / 10)}</a>`,
      `<a>${"&amp;".repeat(size / 5)}</a>`,
      `<a>${"<!---->".repeat(size / 7)}</a>`,
      `<a>${"<![CDATA[x]]>".repeat(size / 13)}</a>`,
      `<a>${"<b>".repeat(250)}${"x".repeat(size)}${"</b>".repeat(250)}</a>`,
    ];
    // A well-formed part of the same size, read to its end: the work every hostile input must stay near.
    const plain = `<a>${"<b c='1'>text</b>".repeat(size / 17)}</a>`;
    const budget = budgetFrom(() => tokens(plain), 4);
    for (const xml of inputs) {
      expect(
        msOf(() => refusal(xml)),
        xml.slice(0, 16),
      ).toBeLessThan(budget);
    }
  });
});
