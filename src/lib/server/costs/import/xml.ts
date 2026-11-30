import { CostImportError } from "./errors";

/*
 * A strict, linear XML reader for the few parts of an xlsx that are read (workbook, relationships, worksheets, shared
 * strings, styles). It walks the text once from left to right: every token starts where the last one ended and every
 * search (`indexOf`) starts there too, so a hostile part costs time in proportion to its size. It skips comments and
 * processing instructions, reads CDATA sections as text, refuses a DOCTYPE, a `<` inside an attribute value, a name over
 * `MAX_NAME` characters, more than `MAX_ATTRIBUTES` attributes, elements nested deeper than `MAX_DEPTH` and a close tag that
 * does not match its open tag (the reader keeps the stack): what it reads is a tree, and the importer writes new parts
 * from it instead of copying any of its text.
 */

/** The longest element or attribute name read; anything longer is not an xlsx part. */
const MAX_NAME = 256;
/** How deep elements nest and how many attributes one has at most (an xlsx part needs about 10 and 10). */
const MAX_DEPTH = 256;
const MAX_ATTRIBUTES = 64;

export const OPEN = 1;
export const CLOSE = 2;
export const TEXT = 3;
export const END = 0;
export type Token = typeof OPEN | typeof CLOSE | typeof TEXT | typeof END;

const malformed = (reason: string) =>
  new CostImportError("unreadable", {}, `The file is damaged: ${reason}`);

/** Name characters: letters, digits, `_ - . :` and everything outside ASCII. */
function isNameChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 58) ||
    code === 95 ||
    code === 45 ||
    code === 46 ||
    code >= 0x80
  );
}

const isSpace = (code: number) =>
  code === 32 || code === 9 || code === 10 || code === 13;

export const localName = (name: string) => {
  const colon = name.indexOf(":");
  return colon < 0 ? name : name.slice(colon + 1);
};

/**
 * Reads one part token by token: `next()` answers `OPEN` (an element starts; `name`, `selfClosing` and the attributes are
 * set; a self-closing element is followed by its `CLOSE`), `CLOSE`, `TEXT` (`text()` unescaped) or `END`. `depth` is the
 * number of open elements. Throws `unreadable` for anything that is not well-formed.
 */
export class XmlReader {
  private pos = 0;
  private readonly stack: string[] = [];
  /** The namespace declarations of each open element (null where it declares none), in step with `stack`. */
  private readonly scopes: (Map<string, string> | null)[] = [];
  private pendingClose = false;
  private textStart = 0;
  private textEnd = 0;
  private cdata = false;
  private sawRoot = false;
  name = "";
  selfClosing = false;
  readonly attrNames: string[] = [];
  readonly attrValues: string[] = [];

  constructor(private readonly xml: string) {}

  get depth(): number {
    return this.stack.length;
  }

  /** The local name of the element just opened or closed (`x:c` is `c`). */
  get local(): string {
    return localName(this.name);
  }

  /** The namespace a prefix stands for where the element just opened is ("" for none). */
  private resolve(prefix: string): string {
    if (prefix === "xml") return "http://www.w3.org/XML/1998/namespace";
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const uri = this.scopes[i]?.get(prefix);
      if (uri !== undefined) return uri;
    }
    return "";
  }

  /** The namespace of the element just opened. */
  get namespace(): string {
    const colon = this.name.indexOf(":");
    return this.resolve(colon < 0 ? "" : this.name.slice(0, colon));
  }

  /** An attribute without a prefix of the element just opened, unescaped; undefined when it has none. */
  attribute(name: string): string | undefined {
    for (let i = 0; i < this.attrNames.length; i++) {
      if (this.attrNames[i] === name) return unescapeXml(this.attrValues[i]!);
    }
    return undefined;
  }

  /** An attribute in one of these namespaces (a prefixed one, as `r:id`), by its local name, unescaped. */
  attributeIn(
    local: string,
    namespaces: readonly string[],
  ): string | undefined {
    for (let i = 0; i < this.attrNames.length; i++) {
      const name = this.attrNames[i]!;
      const colon = name.indexOf(":");
      if (colon < 0 || name.slice(colon + 1) !== local) continue;
      if (namespaces.includes(this.resolve(name.slice(0, colon)))) {
        return unescapeXml(this.attrValues[i]!);
      }
    }
    return undefined;
  }

  /** The text just read, entities resolved (a CDATA section as it is). */
  text(): string {
    const raw = this.xml.slice(this.textStart, this.textEnd);
    return this.cdata ? raw : unescapeXml(raw);
  }

  /** Whether the text just read is nothing but white space. */
  blank(): boolean {
    for (let i = this.textStart; i < this.textEnd; i++) {
      if (!isSpace(this.xml.charCodeAt(i))) return false;
    }
    return true;
  }

  private readName(from: number): number {
    let i = from;
    const xml = this.xml;
    while (i < xml.length && isNameChar(xml.charCodeAt(i))) {
      if (i - from >= MAX_NAME) throw malformed("a name is too long");
      i++;
    }
    if (i === from) throw malformed("a tag without a name");
    return i;
  }

  private skipSpace(from: number): number {
    let i = from;
    while (i < this.xml.length && isSpace(this.xml.charCodeAt(i))) i++;
    return i;
  }

  next(): Token {
    if (this.pendingClose) {
      this.pendingClose = false;
      this.name = this.stack.pop()!;
      this.scopes.pop();
      return CLOSE;
    }
    const xml = this.xml;
    for (;;) {
      if (this.pos >= xml.length) {
        if (this.stack.length > 0) throw malformed("an element is not closed");
        return END;
      }
      if (xml.charCodeAt(this.pos) !== 60) {
        const end = xml.indexOf("<", this.pos);
        this.textStart = this.pos;
        this.textEnd = end < 0 ? xml.length : end;
        this.cdata = false;
        this.pos = this.textEnd;
        return TEXT;
      }
      const c1 = xml.charCodeAt(this.pos + 1);
      if (c1 === 33) {
        if (xml.startsWith("<!--", this.pos)) {
          const end = xml.indexOf("-->", this.pos + 4);
          if (end < 0) throw malformed("a comment is not closed");
          this.pos = end + 3;
          continue;
        }
        if (xml.startsWith("<![CDATA[", this.pos)) {
          const end = xml.indexOf("]]>", this.pos + 9);
          if (end < 0) throw malformed("a CDATA section is not closed");
          this.textStart = this.pos + 9;
          this.textEnd = end;
          this.cdata = true;
          this.pos = end + 3;
          return TEXT;
        }
        throw malformed("a declaration (DOCTYPE)");
      }
      if (c1 === 63) {
        const end = xml.indexOf("?>", this.pos + 2);
        if (end < 0) throw malformed("a processing instruction is not closed");
        this.pos = end + 2;
        continue;
      }
      if (c1 === 47) {
        const nameEnd = this.readName(this.pos + 2);
        const name = xml.slice(this.pos + 2, nameEnd);
        const close = this.skipSpace(nameEnd);
        if (xml.charCodeAt(close) !== 62) throw malformed("a close tag");
        if (this.stack.pop() !== name) {
          throw malformed("a close tag does not match its element");
        }
        this.scopes.pop();
        this.pos = close + 1;
        this.name = name;
        return CLOSE;
      }
      return this.openTag();
    }
  }

  private openTag(): Token {
    const xml = this.xml;
    const nameEnd = this.readName(this.pos + 1);
    this.name = xml.slice(this.pos + 1, nameEnd);
    this.attrNames.length = 0;
    this.attrValues.length = 0;
    let i = nameEnd;
    for (;;) {
      const before = i;
      i = this.skipSpace(i);
      const code = xml.charCodeAt(i);
      if (code === 62 || (code === 47 && xml.charCodeAt(i + 1) === 62)) {
        this.selfClosing = code === 47;
        this.pos = i + (code === 47 ? 2 : 1);
        break;
      }
      if (i === before) throw malformed("attributes without space");
      const attrEnd = this.readName(i);
      const attrName = xml.slice(i, attrEnd);
      i = this.skipSpace(attrEnd);
      if (xml.charCodeAt(i) !== 61) throw malformed("an attribute without =");
      i = this.skipSpace(i + 1);
      const quote = xml[i];
      if (quote !== '"' && quote !== "'") {
        throw malformed("an attribute without quotes");
      }
      const valueEnd = xml.indexOf(quote, i + 1);
      if (valueEnd < 0) throw malformed("an attribute value is not closed");
      const value = xml.slice(i + 1, valueEnd);
      if (value.includes("<")) throw malformed("a < inside an attribute");
      if (this.attrNames.length >= MAX_ATTRIBUTES) {
        throw malformed("too many attributes");
      }
      this.attrNames.push(attrName);
      this.attrValues.push(value);
      i = valueEnd + 1;
    }
    if (this.stack.length === 0) {
      if (this.sawRoot) throw malformed("a second document element");
      this.sawRoot = true;
    }
    if (this.stack.length >= MAX_DEPTH)
      throw malformed("elements nest too deep");
    let declared: Map<string, string> | null = null;
    for (let k = 0; k < this.attrNames.length; k++) {
      const attr = this.attrNames[k]!;
      if (attr === "xmlns" || attr.startsWith("xmlns:")) {
        declared ??= new Map();
        declared.set(
          attr === "xmlns" ? "" : attr.slice(6),
          unescapeXml(this.attrValues[k]!),
        );
      }
    }
    this.scopes.push(declared);
    this.stack.push(this.name);
    this.pendingClose = this.selfClosing;
    return OPEN;
  }

  /** Skips the rest of the element just opened (its content and its close tag). */
  skipElement(): void {
    const depth = this.stack.length;
    while (this.stack.length >= depth) {
      if (this.next() === END) throw malformed("an element is not closed");
    }
  }
}

const ENTITIES = new Map([
  ["lt", "<"],
  ["gt", ">"],
  ["amp", "&"],
  ["quot", '"'],
  ["apos", "'"],
]);

export function unescapeXml(text: string): string {
  if (!text.includes("&")) return text;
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
