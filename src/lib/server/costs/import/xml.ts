/*
 * Just enough XML for taking an xlsx apart and building a smaller one: finding elements by their local name, counting
 * them and reading the attributes of one tag. Every function walks the text once from left to right (indexOf and
 * loops, no patterns that backtrack), so a hostile part costs time in proportion to its size and no more. Not a parser:
 * it trusts nothing it finds and only ever copies whole elements it located.
 */

const isNameEnd = (ch: string | undefined) =>
  ch === undefined ||
  ch === ">" ||
  ch === "/" ||
  ch === " " ||
  ch === "\t" ||
  ch === "\n" ||
  ch === "\r";

export interface Element {
  /** Where the element starts (its `<`) and ends (after its close tag or `/>`). */
  start: number;
  end: number;
  /** The open tag, `<x:sheet name="a">` or `<sheet/>`, as written. */
  openTag: string;
  /** The tag name as written, prefix included (`x:sheetData`). */
  name: string;
  selfClosing: boolean;
}

/** The end of the tag that starts at `from` (after its `>`), quotes respected; -1 when it never ends. */
function tagEnd(xml: string, from: number): number {
  let quote = "";
  for (let i = from + 1; i < xml.length; i++) {
    const ch = xml[i]!;
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return i + 1;
  }
  return -1;
}

/** The name of the tag that starts at `at` (`<name ...`); "" for anything that is not an element (`<?`, `<!`, `</`). */
function tagName(xml: string, at: number): string {
  const first = xml[at + 1];
  if (first === undefined || first === "?" || first === "!" || first === "/") {
    return "";
  }
  let i = at + 1;
  while (i < xml.length && !isNameEnd(xml[i])) i++;
  return xml.slice(at + 1, i);
}

const localOf = (name: string) => {
  const colon = name.indexOf(":");
  return colon < 0 ? name : name.slice(colon + 1);
};

/**
 * The first element with this local name (any prefix) at or after `from`, or null. An element that is opened but never
 * closed is null as well.
 */
export function findElement(
  xml: string,
  local: string,
  from = 0,
): Element | null {
  for (
    let at = xml.indexOf("<", from);
    at >= 0;
    at = xml.indexOf("<", at + 1)
  ) {
    const name = tagName(xml, at);
    if (name === "" || localOf(name) !== local) continue;
    const end = tagEnd(xml, at);
    if (end < 0) return null;
    const openTag = xml.slice(at, end);
    const selfClosing = openTag.endsWith("/>");
    if (selfClosing) return { start: at, end, openTag, name, selfClosing };
    const close = `</${name}>`;
    const closeAt = xml.indexOf(close, end);
    if (closeAt < 0) return null;
    return {
      start: at,
      end: closeAt + close.length,
      openTag,
      name,
      selfClosing: false,
    };
  }
  return null;
}

/** The first element of the document (after the declaration and comments): its open tag and name. */
export function rootElement(xml: string): Element | null {
  for (let at = xml.indexOf("<"); at >= 0; at = xml.indexOf("<", at + 1)) {
    const name = tagName(xml, at);
    if (name === "") continue;
    const end = tagEnd(xml, at);
    if (end < 0) return null;
    const openTag = xml.slice(at, end);
    return {
      start: at,
      end,
      openTag,
      name,
      selfClosing: openTag.endsWith("/>"),
    };
  }
  return null;
}

/** Every open tag with this local name between `from` and `to`, as written. */
export function openTags(
  xml: string,
  local: string,
  from = 0,
  to = xml.length,
): string[] {
  const out: string[] = [];
  for (
    let at = xml.indexOf("<", from);
    at >= 0 && at < to;
    at = xml.indexOf("<", at + 1)
  ) {
    const name = tagName(xml, at);
    if (name === "" || localOf(name) !== local) continue;
    const end = tagEnd(xml, at);
    if (end < 0) break;
    out.push(xml.slice(at, end));
    at = end - 1;
  }
  return out;
}

/** How many elements with this local name start between `from` and `to`. */
export function countElements(
  xml: string,
  local: string,
  from = 0,
  to = xml.length,
): number {
  let n = 0;
  for (
    let at = xml.indexOf("<", from);
    at >= 0 && at < to;
    at = xml.indexOf("<", at + 1)
  ) {
    const name = tagName(xml, at);
    if (name !== "" && localOf(name) === local) n++;
  }
  return n;
}

/** The attributes of one open tag, values as written (still escaped), keyed by their name as written. */
export function attributesOf(openTag: string): Map<string, string> {
  const out = new Map<string, string>();
  let i = 1;
  while (i < openTag.length && !isNameEnd(openTag[i])) i++;
  while (i < openTag.length) {
    while (i < openTag.length && isNameEnd(openTag[i]) && openTag[i] !== ">") {
      i++;
    }
    if (i >= openTag.length || openTag[i] === ">") break;
    const nameStart = i;
    while (i < openTag.length && openTag[i] !== "=" && !isNameEnd(openTag[i])) {
      i++;
    }
    const name = openTag.slice(nameStart, i);
    while (i < openTag.length && (openTag[i] === " " || openTag[i] === "="))
      i++;
    const quote = openTag[i];
    if (quote !== '"' && quote !== "'") break;
    const valueEnd = openTag.indexOf(quote, i + 1);
    if (valueEnd < 0) break;
    out.set(name, openTag.slice(i + 1, valueEnd));
    i = valueEnd + 1;
  }
  return out;
}

/** The value of an attribute by its local name (any prefix), as written. */
export function attribute(
  attributes: ReadonlyMap<string, string>,
  local: string,
): string | undefined {
  for (const [name, value] of attributes) {
    if (localOf(name) === local) return value;
  }
  return undefined;
}

const ENTITIES = new Map([
  ["lt", "<"],
  ["gt", ">"],
  ["amp", "&"],
  ["quot", '"'],
  ["apos", "'"],
]);

export function unescapeXml(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g,
    (whole, entity: string) => {
      if (entity.startsWith("#x")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      if (entity.startsWith("#")) {
        const code = Number(entity.slice(1));
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES.get(entity) ?? whole;
    },
  );
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
