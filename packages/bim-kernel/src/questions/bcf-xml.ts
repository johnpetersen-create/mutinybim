// SPDX-License-Identifier: Apache-2.0

/**
 * A small strict XML reader for BCF's markup and viewpoint files (#2273) and
 * for add-ons that read a trade's own XML, written for untrusted input:
 *
 * - no document type declaration is read at all: `<!DOCTYPE` (and so any
 *   entity declaration, external entity or entity expansion) is refused;
 * - only XML's five named entities and numeric character references are
 *   decoded, and a reference to a character XML can't hold is refused;
 * - nesting depth, element count and text length are capped;
 * - names are compared without their namespace prefix (files are written with
 *   and without one);
 * - each element keeps the line it starts on, so a reader can say where.
 *
 * It throws an `Error` in words on anything that isn't well formed; a caller
 * names the entry and goes on with the rest of the file.
 */

export interface XmlElement {
  /** Local name (prefix dropped). */
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  /** The element's own text, joined (character data and CDATA, not its children's). */
  readonly text: string;
  /** The line of the source its start tag begins on, from 1. */
  readonly line: number;
}

export interface XmlLimits { readonly maxDepth: number; readonly maxElements: number; readonly maxTextChars: number }
export const XML_LIMITS: XmlLimits = Object.freeze({ maxDepth: 64, maxElements: 50_000, maxTextChars: 1_000_000 });

const NAMED: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const NAME = /^[A-Za-z_:][A-Za-z0-9_.:-]*/;

const localName = (qname: string): string => qname.slice(qname.indexOf(":") + 1);

function decodeText(raw: string, fail: (offset: number, why: string) => never): string {
  return raw.replace(/&([^;\s&<]{0,12});?/g, (whole: string, ref: string, offset: number) => {
    if (!whole.endsWith(";")) fail(offset, `"&${ref}" isn't a complete reference (write & as &amp;)`);
    if (Object.hasOwn(NAMED, ref)) return NAMED[ref] ?? "";
    const m = /^#(?:x([0-9A-Fa-f]{1,6})|([0-9]{1,7}))$/.exec(ref);
    if (!m) return fail(offset, `"&${ref};" isn't one of XML's own entities, and entity declarations aren't read`);
    const code = m[1] !== undefined ? Number.parseInt(m[1], 16) : Number(m[2]);
    const ok = code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
    if (!ok) fail(offset, `"&${ref};" names a character XML can't hold`);
    return String.fromCodePoint(code);
  });
}

interface Building {
  readonly name: string;
  readonly qname: string;
  readonly attributes: Record<string, string>;
  readonly children: XmlElement[];
  readonly line: number;
  text: string;
}

/** Parses one XML document to its root element. */
export function parseXml(source: string, limits: XmlLimits = XML_LIMITS): XmlElement {
  if (!limits) throw new Error("XML limits must be positive safe integers");
  const { maxDepth, maxElements, maxTextChars } = limits;
  if (![maxDepth, maxElements, maxTextChars].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error("XML limits must be positive safe integers");
  }
  let s = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  s = s.replace(/\r\n?/g, "\n");
  let at = 0;
  const stack: Building[] = [];
  let root: XmlElement | null = null;
  let elements = 0;
  // Counted on from the last tag, so a long file is walked once.
  let counted = 0;
  let line = 1;
  const lineHere = (): number => {
    // A search for the next newline would rescan the entire tail of minified files.
    while (counted < at) {
      if (s.charCodeAt(counted) === 10) line += 1;
      counted += 1;
    }
    return line;
  };
  function fail(why: string): never {
    throw new Error(`${why} (line ${lineHere()})`);
  }
  const declaration = s.search(/<!(?:DOCTYPE|ENTITY)/i);
  if (declaration >= 0) {
    at = declaration;
    fail("it has a document type declaration, which isn't read (no DTDs or entity declarations)");
  }
  /** `from`: where `raw` begins, so a failure gives its own line. */
  const decode = (raw: string, from: number): string =>
    decodeText(raw, (offset, why) => {
      at = from + offset;
      return fail(why);
    });
  const addText = (text: string) => {
    const top = stack[stack.length - 1];
    if (!top) {
      if (text.trim() !== "") fail("it has text outside its root element");
      return;
    }
    if (top.text.length + text.length > maxTextChars) fail(`an element holds more than ${maxTextChars} characters of text`);
    top.text += text;
  };
  while (at < s.length) {
    const lt = s.indexOf("<", at);
    if (lt < 0) {
      addText(decode(s.slice(at), at));
      at = s.length;
      break;
    }
    if (lt > at) addText(decode(s.slice(at, lt), at));
    at = lt;
    if (s.startsWith("<?", at)) {
      const close = s.indexOf("?>", at + 2);
      if (close < 0) fail("a processing instruction isn't closed");
      at = close + 2;
      continue;
    }
    if (s.startsWith("<!--", at)) {
      const close = s.indexOf("-->", at + 4);
      if (close < 0) fail("a comment isn't closed");
      at = close + 3;
      continue;
    }
    if (s.startsWith("<![CDATA[", at)) {
      const close = s.indexOf("]]>", at + 9);
      if (close < 0) fail("a CDATA section isn't closed");
      addText(s.slice(at + 9, close));
      at = close + 3;
      continue;
    }
    if (s.startsWith("<!", at)) fail("it has a declaration that isn't read");
    if (s.startsWith("</", at)) {
      const m = NAME.exec(s.slice(at + 2, at + 2 + 300));
      if (!m) fail("a closing tag has no name");
      const qname = m[0];
      const gt = s.indexOf(">", at);
      if (gt < 0 || s.slice(at + 2 + qname.length, gt).trim() !== "") fail(`the closing tag </${qname}> isn't well formed`);
      const top = stack.pop();
      if (!top || top.qname !== qname) fail(`</${qname}> closes ${top ? `<${top.qname}>` : "nothing"}`);
      const done: XmlElement = { name: top.name, attributes: top.attributes, children: top.children, text: top.text, line: top.line };
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(done);
      else root = done;
      at = gt + 1;
      continue;
    }
    // A start tag.
    const m = NAME.exec(s.slice(at + 1, at + 1 + 300));
    if (!m) fail("a tag has no name");
    const qname = m[0];
    if (root) fail("it has a second root element");
    let p = at + 1 + qname.length;
    const attributes: Record<string, string> = {};
    let selfClosing = false;
    for (;;) {
      const ws = /^\s*/.exec(s.slice(p, p + 1000))?.[0].length ?? 0;
      p += ws;
      if (s.startsWith("/>", p)) {
        selfClosing = true;
        p += 2;
        break;
      }
      if (s[p] === ">") {
        p += 1;
        break;
      }
      if (ws === 0) fail(`the tag <${qname}> isn't well formed`);
      const an = NAME.exec(s.slice(p, p + 300));
      if (!an) fail(`the tag <${qname}> isn't well formed`);
      const aq = an[0];
      p += aq.length;
      const eq = /^\s*=\s*(["'])/.exec(s.slice(p, p + 100));
      if (!eq) fail(`the attribute ${aq} on <${qname}> has no quoted value`);
      p += eq[0].length;
      const quote = eq[1] === "'" ? "'" : '"';
      const close = s.indexOf(quote, p);
      if (close < 0) fail(`the attribute ${aq} on <${qname}> isn't closed`);
      const raw = s.slice(p, close);
      if (raw.includes("<")) fail(`the attribute ${aq} on <${qname}> holds a "<"`);
      const local = localName(aq);
      if (aq.startsWith("xmlns")) {
        p = close + 1;
        continue;
      }
      if (Object.hasOwn(attributes, local)) fail(`<${qname}> has the attribute ${local} twice`);
      attributes[local] = decode(raw, p).replace(/[\t\n]/g, " ");
      p = close + 1;
    }
    elements += 1;
    if (elements > maxElements) fail(`it has more than ${maxElements} elements`);
    if (stack.length >= maxDepth) fail(`its elements nest more than ${maxDepth} deep`);
    const building: Building = { name: localName(qname), qname, attributes, children: [], text: "", line: lineHere() };
    if (selfClosing) {
      const done: XmlElement = { name: building.name, attributes, children: [], text: "", line: building.line };
      const parent = stack[stack.length - 1];
      if (parent) parent.children.push(done);
      else root = done;
    } else stack.push(building);
    at = p;
  }
  if (stack.length > 0) fail(`<${stack[stack.length - 1]?.qname}> isn't closed`);
  if (!root) fail("it has no root element");
  return root;
}

/** The first child with this local name, or undefined. */
export const child = (el: XmlElement | undefined, name: string): XmlElement | undefined => el?.children.find((c) => c.name === name);
/** Every child with this local name. */
export const childrenNamed = (el: XmlElement | undefined, name: string): readonly XmlElement[] => el?.children.filter((c) => c.name === name) ?? [];
/** A child's trimmed text, or null when the child is absent or empty. */
export const childText = (el: XmlElement | undefined, name: string): string | null => {
  const t = child(el, name)?.text.trim();
  return t ? t : null;
};
