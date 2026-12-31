// SPDX-License-Identifier: Apache-2.0
import {
  ganttCellAddress,
  ganttCellPosition,
  ganttRangeBounds,
  payloadDigest,
  styledGanttSelection,
  type GanttCellFill,
  type GanttCellValue,
  type StyledGanttEvidence,
  type StyledGanttLayout,
} from "@permitzip/bim-kernel/received-files";

const MAX_FILE = 16 * 1024 * 1024;
const MAX_PART = 12 * 1024 * 1024;
const MAX_EXPANDED = 24 * 1024 * 1024;
const MAX_EXCERPT_CELLS = 1_000;
const UTF8 = new TextDecoder("utf-8", { fatal: true });
const SPREADSHEET = new Set(["http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"]);
const OFFICE_REL = ["http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://purl.oclc.org/ooxml/officeDocument/relationships"];
const OPC_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const OPC_CONTENT_TYPES = "http://schemas.openxmlformats.org/package/2006/content-types";

// ---------------------------------------------------------------------------
// Portable POSIX path helpers for internal OPC archive paths (browser + Node).

function normalizePosix(input: string): string {
  const absolute = input.startsWith("/");
  const stack: string[] = [];
  for (const segment of input.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") stack.pop();
      else if (!absolute) stack.push("..");
    } else {
      stack.push(segment);
    }
  }
  const joined = stack.join("/");
  if (absolute) return `/${joined}`;
  return joined || ".";
}

function dirnamePosix(input: string): string {
  const slash = input.lastIndexOf("/");
  if (slash === -1) return ".";
  if (slash === 0) return "/";
  return input.slice(0, slash);
}

function basenamePosix(input: string): string {
  const slash = input.lastIndexOf("/");
  return slash === -1 ? input : input.slice(slash + 1);
}

function joinPosix(...parts: readonly string[]): string {
  return normalizePosix(parts.filter((p) => p.length > 0).join("/"));
}

// ---------------------------------------------------------------------------
// Portable IEEE 802.3 CRC32 and RFC 1951 bounded raw DEFLATE decoder.

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let state = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    state = (state >>> 8) ^ (CRC32_TABLE[(state ^ (bytes[i] ?? 0)) & 0xff] ?? 0);
  }
  return (state ^ 0xffffffff) >>> 0;
}

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Huffman {
  readonly counts: Uint16Array;
  readonly symbols: Uint16Array;
}

function buildHuffman(lengths: ArrayLike<number>, n: number): Huffman {
  const counts = new Uint16Array(16);
  for (let i = 0; i < n; i++) {
    const len = lengths[i] ?? 0;
    counts[len] = (counts[len] ?? 0) + 1;
  }
  counts[0] = 0;
  let left = 1;
  for (let len = 1; len < 16; len++) {
    left = left * 2 - (counts[len] ?? 0);
    if (left < 0) throw new Error("The compressed stream has an invalid Huffman table.");
  }
  const offsets = new Uint16Array(16);
  for (let len = 1; len < 15; len++) offsets[len + 1] = (offsets[len] ?? 0) + (counts[len] ?? 0);
  const symbols = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const len = lengths[i] ?? 0;
    if (len === 0) continue;
    const slot = offsets[len] ?? 0;
    symbols[slot] = i;
    offsets[len] = slot + 1;
  }
  return { counts, symbols };
}

/** Bounded RFC 1951 raw DEFLATE decoder. Refuses streams that would exceed `limit` bytes. */
export function inflateRawBounded(input: Uint8Array, limit: number): Uint8Array {
  const out = new Uint8Array(limit);
  let outAt = 0;
  let pos = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const bits = (need: number): number => {
    while (bitCount < need) {
      if (pos >= input.length) throw new Error("The compressed stream ended unexpectedly.");
      bitBuf |= (input[pos++] ?? 0) << bitCount;
      bitCount += 8;
    }
    const v = bitBuf & ((1 << need) - 1);
    bitBuf >>>= need;
    bitCount -= need;
    return v;
  };

  const decode = (h: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = h.counts[len] ?? 0;
      if (code - count < first) return h.symbols[index + (code - first)] ?? 0;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error("The compressed stream contains an invalid symbol.");
  };

  let fixedLit: Huffman | undefined;
  let fixedDist: Huffman | undefined;
  let last = 0;
  while (!last) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0;
      bitCount = 0;
      if (pos + 4 > input.length) throw new Error("The compressed stream ended unexpectedly.");
      const len = (input[pos] ?? 0) | ((input[pos + 1] ?? 0) << 8);
      const nlen = (input[pos + 2] ?? 0) | ((input[pos + 3] ?? 0) << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen) throw new Error("The compressed stream has a corrupt stored block.");
      if (pos + len > input.length) throw new Error("The compressed stream ended unexpectedly.");
      if (outAt + len > limit) throw new Error("The compressed stream exceeds its declared size limit.");
      out.set(input.subarray(pos, pos + len), outAt);
      outAt += len;
      pos += len;
      continue;
    }
    let lit: Huffman;
    let dist: Huffman;
    if (type === 1) {
      if (!fixedLit || !fixedDist) {
        const l = new Uint8Array(288);
        l.fill(8, 0, 144);
        l.fill(9, 144, 256);
        l.fill(7, 256, 280);
        l.fill(8, 280, 288);
        fixedLit = buildHuffman(l, 288);
        fixedDist = buildHuffman(new Uint8Array(30).fill(5), 30);
      }
      lit = fixedLit;
      dist = fixedDist;
    } else if (type === 2) {
      const nlen = bits(5) + 257;
      const ndist = bits(5) + 1;
      const ncode = bits(4) + 4;
      if (nlen > 286 || ndist > 30) throw new Error("The compressed stream has too many Huffman codes.");
      const codeLengths = new Uint8Array(19);
      for (let i = 0; i < ncode; i++) codeLengths[CODE_LENGTH_ORDER[i] ?? 0] = bits(3);
      const lencode = buildHuffman(codeLengths, 19);
      const lengths = new Uint8Array(nlen + ndist);
      for (let i = 0; i < nlen + ndist; ) {
        const sym = decode(lencode);
        if (sym < 16) lengths[i++] = sym;
        else {
          let repeat: number;
          let value = 0;
          if (sym === 16) {
            if (i === 0) throw new Error("The compressed stream has an invalid length repeat.");
            value = lengths[i - 1] ?? 0;
            repeat = 3 + bits(2);
          } else if (sym === 17) repeat = 3 + bits(3);
          else repeat = 11 + bits(7);
          if (i + repeat > nlen + ndist) throw new Error("The compressed stream has too many code lengths.");
          lengths.fill(value, i, i + repeat);
          i += repeat;
        }
      }
      if ((lengths[256] ?? 0) === 0) throw new Error("The compressed stream has no end-of-block symbol.");
      lit = buildHuffman(lengths.subarray(0, nlen), nlen);
      dist = buildHuffman(lengths.subarray(nlen), ndist);
    } else {
      throw new Error("The compressed stream has an unsupported block type.");
    }
    for (;;) {
      const sym = decode(lit);
      if (sym < 256) {
        if (outAt >= limit) throw new Error("The compressed stream exceeds its declared size limit.");
        out[outAt++] = sym;
      } else if (sym === 256) break;
      else {
        const li = sym - 257;
        if (li >= 29) throw new Error("The compressed stream has a length code out of range.");
        const length = (LENGTH_BASE[li] ?? 0) + bits(LENGTH_EXTRA[li] ?? 0);
        const di = decode(dist);
        if (di >= 30) throw new Error("The compressed stream has a distance code out of range.");
        const distance = (DIST_BASE[di] ?? 0) + bits(DIST_EXTRA[di] ?? 0);
        if (distance > outAt) throw new Error("The compressed stream refers before its start.");
        if (outAt + length > limit) throw new Error("The compressed stream exceeds its declared size limit.");
        for (let k = 0; k < length; k++, outAt++) out[outAt] = out[outAt - distance] ?? 0;
      }
    }
  }
  return outAt === limit ? out : out.subarray(0, outAt);
}

// ---------------------------------------------------------------------------
// Strict ZIP & OOXML XML reader.

interface ZipEntry {
  readonly offset: number;
  readonly flags: number;
  readonly method: number;
  readonly size: number;
  readonly compressed: number;
  readonly crc: number;
}

/** XLSX needs a small set of named XML parts. No extraction to disk and no XML-controlled system opens. */
function zipReader(bytes: Uint8Array): (path: string) => string {
  if (bytes.length > MAX_FILE || bytes.length < 22) throw new Error("Choose an unencrypted .xlsx workbook up to 16 MB.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (offset: number) => view.getUint16(offset, true);
  const long = (offset: number) => view.getUint32(offset, true);
  const entries = new Map<string, ZipEntry>();
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65_557) && !(long(end) === 0x06054b50 && end + 22 + word(end + 20) === bytes.length)) end--;
  if (end < Math.max(0, bytes.length - 65_557)) throw new Error("This is not a complete XLSX ZIP package.");
  const count = word(end + 10);
  const start = long(end + 16);
  if (word(end + 4) || word(end + 6) || word(end + 8) !== count || !count || count > 4096 || start + long(end + 12) !== end) {
    throw new Error("Multi-disk, ZIP64 or invalid XLSX packages are not supported.");
  }
  let offset = start;
  for (let i = 0; i < count; i++) {
    if (offset > end - 46 || long(offset) !== 0x02014b50) throw new Error("The XLSX directory is invalid.");
    const nameSize = word(offset + 28);
    const next = offset + 46 + nameSize + word(offset + 30) + word(offset + 32);
    if (!nameSize || next > end || word(offset + 34)) throw new Error("The XLSX part list is invalid.");
    const name = UTF8.decode(bytes.subarray(offset + 46, offset + 46 + nameSize));
    if (name.startsWith("/") || name.includes("\\") || name.includes("\0") || name.split("/").some((p) => p === ".." || p === ".") || entries.has(name)) {
      throw new Error("The XLSX part list contains an unsafe or duplicate part name.");
    }
    entries.set(name, { offset: long(offset + 42), flags: word(offset + 8), method: word(offset + 10), size: long(offset + 24), compressed: long(offset + 20), crc: long(offset + 16) });
    offset = next;
  }
  if (offset !== end) throw new Error("The XLSX directory has trailing records.");

  let inspected = 0;
  const read = new Map<string, string>();
  return (name) => {
    const earlier = read.get(name);
    if (earlier !== undefined) return earlier;
    const entry = entries.get(name);
    if (!entry) throw new Error(`Missing XLSX part ${name}.`);
    if ((entry.flags & (1 | 32 | 64 | 8192)) || (entry.method !== 0 && entry.method !== 8) || entry.size > MAX_PART || inspected + entry.size > MAX_EXPANDED) {
      throw new Error("An XLSX part is protected, unsupported or above the intake limit.");
    }
    const local = entry.offset;
    if (local > start - 30 || long(local) !== 0x04034b50 || word(local + 6) !== entry.flags || word(local + 8) !== entry.method) {
      throw new Error("The XLSX directory doesn't match its part header.");
    }
    const nameEnd = local + 30 + word(local + 26);
    const payload = nameEnd + word(local + 28);
    if (payload + entry.compressed > start || UTF8.decode(bytes.subarray(local + 30, nameEnd)) !== name) {
      throw new Error("The XLSX part has a different name or incomplete data.");
    }
    const compressed = bytes.subarray(payload, payload + entry.compressed);
    const expanded = entry.method === 0 ? compressed : inflateRawBounded(compressed, entry.size);
    if (expanded.length !== entry.size || crc32(expanded) !== entry.crc) {
      throw new Error("The XLSX part's size or checksum doesn't match its contents.");
    }
    inspected += expanded.length;
    const result = UTF8.decode(expanded);
    read.set(name, result);
    return result;
  };
}

interface XmlNode {
  readonly name: string;
  readonly ns: string;
  readonly attrs: readonly { readonly name: string; readonly ns: string; readonly value: string }[];
  readonly children: XmlNode[];
  text: string;
}

function decodeXmlEntities(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g, (_m, tok: string) => {
    if (tok === "lt") return "<";
    if (tok === "gt") return ">";
    if (tok === "amp") return "&";
    if (tok === "quot") return '"';
    if (tok === "apos") return "'";
    const cp = tok.startsWith("#x") ? Number.parseInt(tok.slice(2), 16) : Number.parseInt(tok.slice(1), 10);
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) throw new Error("Invalid XML character reference in XLSX part.");
    return String.fromCodePoint(cp);
  });
}

function splitQName(qname: string): { readonly prefix: string; readonly local: string } {
  const colon = qname.indexOf(":");
  return colon === -1 ? { prefix: "", local: qname } : { prefix: qname.slice(0, colon), local: qname.slice(colon + 1) };
}

const SPACE = /\s/, TAG_NAME = /[^\s/>]/, ATTRIBUTE_NAME = /[^\s=/>]/;

/** Strict, zero-dependency, namespace-aware XML 1.0 parser for OOXML SpreadsheetML parts (rejects DTDs). */
function xml(text: string): XmlNode {
  let root: XmlNode | undefined;
  let count = 0;
  let i = text.startsWith("\uFEFF") ? 1 : 0;
  const n = text.length;
  const stack: { readonly node: XmlNode; readonly rawName: string; readonly nsMap: ReadonlyMap<string, string> }[] = [];
  const baseNs = new Map<string, string>([["xml", "http://www.w3.org/XML/1998/namespace"]]);

  const appendText = (value: string) => {
    const top = stack.at(-1);
    if (top) top.node.text += value;
  };

  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt === -1) {
      const tail = text.slice(i);
      if (tail.trim()) appendText(decodeXmlEntities(tail));
      break;
    }
    if (lt > i) appendText(decodeXmlEntities(text.slice(i, lt)));

    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end === -1) throw new Error("Unterminated XML comment in XLSX part.");
      i = end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      if (end === -1) throw new Error("Unterminated CDATA section in XLSX part.");
      appendText(text.slice(lt + 9, end));
      i = end + 3;
      continue;
    }
    if (text.startsWith("<?", lt)) {
      const end = text.indexOf("?>", lt + 2);
      if (end === -1) throw new Error("Unterminated XML processing instruction in XLSX part.");
      i = end + 2;
      continue;
    }
    if (text.startsWith("<!DOCTYPE", lt) || text.startsWith("<!ENTITY", lt) || text.startsWith("<!", lt)) {
      throw new Error("DTD declarations are not allowed in XLSX parts.");
    }
    if (text.startsWith("</", lt)) {
      const gt = text.indexOf(">", lt + 2);
      if (gt === -1) throw new Error("Unterminated XML closing tag in XLSX part.");
      const closeName = text.slice(lt + 2, gt).trim();
      const top = stack.pop();
      if (!top || top.rawName !== closeName) throw new Error(`Mismatched XML closing tag </${closeName}> in XLSX part.`);
      i = gt + 1;
      continue;
    }

    let pos = lt + 1;
    for (let char = text[pos]; char !== undefined && TAG_NAME.test(char); char = text[++pos]);
    const rawName = text.slice(lt + 1, pos);
    if (!rawName) throw new Error("Empty XML tag name in XLSX part.");

    const rawAttrs: { readonly qname: string; readonly value: string }[] = [];
    let selfClosing = false;
    while (pos < n) {
      for (let char = text[pos]; char !== undefined && SPACE.test(char); char = text[++pos]);
      if (text[pos] === ">") { pos++; break; }
      if (text.startsWith("/>", pos)) { selfClosing = true; pos += 2; break; }
      const nameStart = pos;
      for (let char = text[pos]; char !== undefined && ATTRIBUTE_NAME.test(char); char = text[++pos]);
      const qname = text.slice(nameStart, pos);
      for (let char = text[pos]; char !== undefined && SPACE.test(char); char = text[++pos]);
      if (text[pos] !== "=") throw new Error(`Malformed XML attribute "${qname}" in XLSX part.`);
      pos++;
      for (let char = text[pos]; char !== undefined && SPACE.test(char); char = text[++pos]);
      const quote = text[pos];
      if (quote !== '"' && quote !== "'") throw new Error(`Unquoted XML attribute "${qname}" in XLSX part.`);
      const valStart = ++pos;
      const valEnd = text.indexOf(quote, valStart);
      if (valEnd === -1) throw new Error(`Unterminated XML attribute "${qname}" in XLSX part.`);
      rawAttrs.push({ qname, value: decodeXmlEntities(text.slice(valStart, valEnd)) });
      pos = valEnd + 1;
      if (rawAttrs.length > 128) throw new Error("XLSX XML structure is above the intake limit.");
    }
    if (++count > 300_000 || stack.length > 40) throw new Error("XLSX XML structure is above the intake limit.");

    const parentNs = stack.at(-1)?.nsMap ?? baseNs;
    let nsMap: Map<string, string> | null = null;
    for (const a of rawAttrs) {
      if (a.qname === "xmlns") {
        nsMap ??= new Map(parentNs);
        nsMap.set("", a.value);
      } else if (a.qname.startsWith("xmlns:")) {
        nsMap ??= new Map(parentNs);
        nsMap.set(a.qname.slice(6), a.value);
      }
    }
    const activeNs = nsMap ?? parentNs;
    const tagQ = splitQName(rawName);
    const tagNs = activeNs.get(tagQ.prefix) ?? "";
    const attrs = rawAttrs
      .filter((a) => a.qname !== "xmlns" && !a.qname.startsWith("xmlns:"))
      .map((a) => {
        const aq = splitQName(a.qname);
        return { name: aq.local, ns: aq.prefix ? (activeNs.get(aq.prefix) ?? "") : "", value: a.value };
      });

    const node: XmlNode = { name: tagQ.local, ns: tagNs, attrs, children: [], text: "" };
    const parent = stack.at(-1)?.node;
    if (parent) parent.children.push(node);
    else if (root) throw new Error("Multiple root elements in XLSX XML part.");
    else root = node;
    if (!selfClosing) stack.push({ node, rawName, nsMap: activeNs });
    i = pos;
  }

  if (stack.length > 0) throw new Error("Unclosed XML tag in XLSX part.");
  if (!root) throw new Error("An XLSX XML part is empty.");
  return root;
}

const attr = (node: XmlNode | undefined, name: string, ns = "") => node?.attrs.find((a) => a.name === name && a.ns === ns)?.value;
const kids = (node: XmlNode | undefined, name: string): XmlNode[] => node?.children.filter((c) => c.name === name && c.ns === node.ns) ?? [];
const child = (node: XmlNode | undefined, name: string): XmlNode | undefined => kids(node, name)[0];

function spreadsheet(root: XmlNode, name: string): XmlNode {
  if (root.name !== name || !SPREADSHEET.has(root.ns)) throw new Error(`Expected an XLSX ${name} part.`);
  return root;
}

interface Relationship {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
}

function relationships(source: string): Relationship[] {
  const doc = xml(source);
  if (doc.name !== "Relationships" || doc.ns !== OPC_REL) throw new Error("Expected XLSX package relationships.");
  const ids = new Set<string>();
  return kids(doc, "Relationship").map((row) => {
    const id = attr(row, "Id"), type = attr(row, "Type"), target = attr(row, "Target");
    if (!id || !type || !target || ids.has(id)) throw new Error("An XLSX package relationship is invalid or repeated.");
    ids.add(id);
    return { id, type, target, external: attr(row, "TargetMode") === "External" };
  });
}

function isOffice(rel: Relationship, type: string): boolean {
  return OFFICE_REL.some((ns) => rel.type === `${ns}/${type}`);
}

function uniqueOfficeRelationship(rels: readonly Relationship[], type: string): Relationship | undefined {
  const matches = rels.filter((rel) => isOffice(rel, type));
  if (matches.length > 1) throw new Error(`The XLSX contains more than one ${type} relationship.`);
  return matches[0];
}

function part(rel: Relationship, from: string): string {
  const target = decodeURIComponent(rel.target);
  if (rel.external || /[:?#\\\x00-\x1f]/.test(target) || target.startsWith("//")) {
    throw new Error("The requested workbook part isn't an internal XLSX part.");
  }
  const path = target.startsWith("/") ? normalizePosix(target.slice(1)) : joinPosix(dirnamePosix(from), target);
  if (path === ".." || path.startsWith("../") || !path.endsWith(".xml")) {
    throw new Error("An XLSX relationship leaves the package or doesn't name XML.");
  }
  return path;
}

const int = (text: string | undefined): number | undefined => (text !== undefined && /^\d{1,8}$/.test(text) ? Number(text) : undefined);

function stringOf(row: XmlNode): string {
  return [...kids(row, "t"), ...kids(row, "r").flatMap((run) => kids(run, "t"))].map(({ text }) => text).join("");
}

interface OpenedWorksheet {
  readonly get: (path: string) => string;
  readonly workbookPath: string;
  readonly workbook: XmlNode;
  readonly rels: readonly Relationship[];
  readonly sheetPart: string;
  readonly sheet: XmlNode;
  readonly shared: readonly string[];
  readonly dateSystem: "1900" | "1904";
}

function openXlsxWorksheet(bytes: Uint8Array, sheetName: string): OpenedWorksheet {
  const get = zipReader(bytes);
  const workbookRels = relationships(get("_rels/.rels"));
  const workbookRel = uniqueOfficeRelationship(workbookRels, "officeDocument");
  if (!workbookRel) throw new Error("The XLSX package has no workbook.");
  const workbookPath = part(workbookRel, "");
  const contentTypes = xml(get("[Content_Types].xml"));
  const workbookTypes = kids(contentTypes, "Override").filter((row) => attr(row, "PartName") === `/${workbookPath}`);
  if (
    contentTypes.name !== "Types" ||
    contentTypes.ns !== OPC_CONTENT_TYPES ||
    workbookTypes.length !== 1 ||
    attr(workbookTypes[0], "ContentType") !== "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
  ) {
    throw new Error("Choose a standard .xlsx workbook. Macro-enabled or binary spreadsheets are not supported.");
  }
  const workbook = spreadsheet(xml(get(workbookPath)), "workbook");
  const rels = relationships(get(joinPosix(dirnamePosix(workbookPath), "_rels", `${basenamePosix(workbookPath)}.rels`)));
  const matches = kids(child(workbook, "sheets"), "sheet").filter((s) => attr(s, "name") === sheetName);
  const relId = OFFICE_REL.map((ns) => attr(matches[0], "id", ns)).find(Boolean);
  const sheetRel = rels.find((rel) => rel.id === relId && isOffice(rel, "worksheet"));
  if (matches.length !== 1 || !sheetRel) throw new Error(`There is no unique worksheet named ${sheetName}.`);
  const sheetPart = part(sheetRel, workbookPath);
  const sheet = spreadsheet(xml(get(sheetPart)), "worksheet");
  const stringsRel = uniqueOfficeRelationship(rels, "sharedStrings");
  const shared = stringsRel ? kids(spreadsheet(xml(get(part(stringsRel, workbookPath))), "sst"), "si").map(stringOf) : [];
  const date1904 = attr(child(workbook, "workbookPr"), "date1904");
  if (date1904 !== undefined && !["0", "1", "true", "false"].includes(date1904)) throw new Error("The XLSX date system is invalid.");
  return { get, workbookPath, workbook, rels, sheetPart, sheet, shared, dateSystem: date1904 === "1" || date1904 === "true" ? "1904" : "1900" };
}

// ---------------------------------------------------------------------------
// Shared exact-range XLSX cell reader (for exact-source evidence opening).

export type XlsxCellValue =
  | { readonly kind: "text" | "date" | "number" | "boolean" | "error"; readonly raw: string }
  | { readonly kind: "formula" | "unknown" | "blank" };

export interface XlsxCitedCell {
  readonly cell: string;
  readonly row: number;
  readonly column: number;
  readonly value: XlsxCellValue;
  readonly display: string;
}

export interface XlsxRangeExcerpt {
  readonly sheet: string;
  readonly sheetPart: string;
  readonly dateSystem: "1900" | "1904";
  readonly range: string;
  readonly bounds: { readonly firstColumn: number; readonly lastColumn: number; readonly firstRow: number; readonly lastRow: number };
  readonly cells: readonly XlsxCitedCell[];
}

function readCellValue(cell: XmlNode, shared: readonly string[]): XlsxCellValue {
  if (child(cell, "f")) return { kind: "formula" };
  const type = attr(cell, "t");
  if (type === "inlineStr") {
    const text = child(cell, "is");
    return text ? { kind: "text", raw: stringOf(text) } : { kind: "blank" };
  }
  const value = child(cell, "v")?.text;
  if (value === undefined || value === "") return { kind: "blank" };
  if (type === "s") {
    const i = int(value);
    return i !== undefined && shared[i] !== undefined ? { kind: "text", raw: shared[i] } : { kind: "unknown" };
  }
  if (type === "d") return { kind: "date", raw: value };
  if (type === "str") return { kind: "text", raw: value };
  if (type === "b") return { kind: "boolean", raw: value === "1" || value.toLowerCase() === "true" ? "TRUE" : "FALSE" };
  if (type === "e") return { kind: "error", raw: value };
  if (type === "n" || !type) return { kind: "number", raw: value };
  return { kind: "unknown" };
}

export function formatXlsxCellValue(value: XlsxCellValue): string {
  switch (value.kind) {
    case "text":
    case "date":
    case "number":
    case "boolean":
    case "error":
      return value.raw;
    case "formula":
      return "(formula)";
    case "blank":
      return "";
    case "unknown":
      return "(unknown)";
  }
}

/**
 * Read ONLY the cited sheet and A1 cell/range from pinned XLSX bytes.
 * Returns nothing outside the cited rectangle, evaluates no formulas, and performs no external fetches.
 */
export function readXlsxCellRange(bytes: Uint8Array, sheetName: string, range: string): XlsxRangeExcerpt {
  const bounds = ganttRangeBounds(range.trim());
  if (!bounds) throw new Error(`Invalid worksheet range "${range}".`);
  const cellCount = (bounds.lastColumn - bounds.firstColumn + 1) * (bounds.lastRow - bounds.firstRow + 1);
  if (cellCount > MAX_EXCERPT_CELLS) throw new Error(`Cited range "${range}" exceeds the ${MAX_EXCERPT_CELLS}-cell excerpt limit.`);

  const opened = openXlsxWorksheet(bytes, sheetName);
  const { firstColumn, lastColumn, firstRow, lastRow } = bounds;
  const present = new Map<string, XmlNode>();
  const seenRows = new Set<number>();
  let lastSeenRow = 0;

  for (const row of kids(child(opened.sheet, "sheetData"), "row")) {
    const rawRow = attr(row, "r");
    const rowIndex = rawRow === undefined ? lastSeenRow + 1 : int(rawRow);
    if (!rowIndex || rowIndex > 1_048_576 || seenRows.has(rowIndex)) {
      throw new Error("An XLSX row has an invalid or repeated reference.");
    }
    seenRows.add(rowIndex);
    lastSeenRow = rowIndex;
    if (rowIndex < firstRow || rowIndex > lastRow) continue;

    let lastSeenCol = 0;
    for (const cell of kids(row, "c")) {
      const rawRef = attr(cell, "r");
      const p: { readonly column: number; readonly row: number } | null =
        rawRef === undefined ? { column: lastSeenCol + 1, row: rowIndex } : ganttCellPosition(rawRef);
      if (!p || p.row !== rowIndex || p.column > 16_384) {
        throw new Error("An XLSX cell in the cited rows has an invalid reference.");
      }
      lastSeenCol = p.column;
      if (p.column < firstColumn || p.column > lastColumn) continue;
      const name = ganttCellAddress(p.column, p.row);
      if (present.has(name)) throw new Error("A cited XLSX cell is repeated.");
      present.set(name, cell);
    }
  }

  const cells: XlsxCitedCell[] = [];
  for (let r = firstRow; r <= lastRow; r++) {
    for (let c = firstColumn; c <= lastColumn; c++) {
      const name = ganttCellAddress(c, r);
      const node = present.get(name);
      const value: XlsxCellValue = node ? readCellValue(node, opened.shared) : { kind: "blank" };
      cells.push({ cell: name, row: r, column: c, value, display: formatXlsxCellValue(value) });
    }
  }

  const startAddr = ganttCellAddress(firstColumn, firstRow);
  const endAddr = ganttCellAddress(lastColumn, lastRow);
  const normalizedRange = startAddr === endAddr ? startAddr : `${startAddr}:${endAddr}`;
  return { sheet: sheetName, sheetPart: opened.sheetPart, dateSystem: opened.dateSystem, range: normalizedRange, bounds, cells };
}

// ---------------------------------------------------------------------------
// Styled Gantt XLSX reader (shares the exact same ZIP/XML/worksheet reader).

function stylesOf(source: string | null): (style: number) => GanttCellFill {
  if (!source) return (style) => (style ? { kind: "unsupported", style } : { kind: "unfilled" });
  const root = spreadsheet(xml(source), "styleSheet");
  const fills = kids(child(root, "fills"), "fill");
  const masters = kids(child(root, "cellStyleXfs"), "xf");
  const formats = kids(child(root, "cellXfs"), "xf").map((xf, style): GanttCellFill => {
    const direct = int(attr(xf, "fillId"));
    const baseId = int(attr(xf, "xfId"));
    const base = baseId === undefined ? undefined : int(attr(masters[baseId], "fillId"));
    const applies = attr(xf, "applyFill");
    if ((applies === "0" || applies === "false") && (direct || base)) return { kind: "inherited", style };
    if ((direct === undefined || direct === 0) && base) return { kind: "inherited", style };
    const fill = fills[direct ?? 0];
    const pattern = child(fill, "patternFill");
    const patternType = attr(pattern, "patternType");
    if (patternType === "none" || (!patternType && !direct && !child(fill, "gradientFill"))) return { kind: "unfilled" };
    const color = child(pattern, "fgColor");
    const argb = attr(color, "rgb")?.toUpperCase();
    const tint = attr(color, "tint");
    // Both Excel's opaque colors and Openpyxl's default alpha for cell styles carry explicit RGB.
    if (
      patternType === "solid" &&
      argb &&
      /^(?:00|FF)[\dA-F]{6}$/.test(argb) &&
      (tint === undefined || /^[+-]?0(?:\.0+)?$/.test(tint)) &&
      ["theme", "indexed", "auto"].every((key) => attr(color, key) === undefined)
    ) {
      return { kind: "solid", rgb: argb.slice(2), argb, style };
    }
    return { kind: "unsupported", style };
  });
  return (style) => formats[style] ?? { kind: "unsupported", style };
}

function ganttValueOf(cell: XmlNode, shared: readonly string[]): GanttCellValue {
  const val = readCellValue(cell, shared);
  if (val.kind === "text" || val.kind === "date" || val.kind === "number") return { kind: val.kind, raw: val.raw };
  if (val.kind === "formula" || val.kind === "blank") return { kind: val.kind };
  return { kind: "unknown" };
}

type Bound = NonNullable<ReturnType<typeof ganttRangeBounds>>;
function includes(range: Bound, c: number, r: number): boolean {
  return c >= range.firstColumn && c <= range.lastColumn && r >= range.firstRow && r <= range.lastRow;
}

function conditionalRanges(root: XmlNode): readonly Bound[] | null {
  const result: Bound[] = [];
  const pending = [root];
  for (const node of pending) {
    for (const c of node.children) pending.push(c);
    if (node.name !== "conditionalFormatting") continue;
    const ref = attr(node, "sqref") ?? node.children.find((c) => c.name === "sqref")?.text;
    if (!ref?.trim()) return null;
    for (const range of ref.trim().split(/\s+/)) {
      const bounds = ganttRangeBounds(range);
      if (!bounds || result.length >= 1024) return null;
      result.push(bounds);
    }
  }
  return result;
}

/** Read the selected worksheet directly from pinned XLSX bytes. No formula evaluation, writes or link fetches. */
export function readXlsxGanttEvidence(bytes: Uint8Array, layout: StyledGanttLayout): StyledGanttEvidence {
  const selected = styledGanttSelection(layout);
  const opened = openXlsxWorksheet(bytes, layout.sheet);
  const stylesRel = uniqueOfficeRelationship(opened.rels, "styles");
  const fillOf = stylesOf(stylesRel ? opened.get(part(stylesRel, opened.workbookPath)) : null);
  const cf = conditionalRanges(opened.sheet);
  const mergeCells = kids(child(opened.sheet, "mergeCells"), "mergeCell");
  const merges = mergeCells.map((row) => ganttRangeBounds(attr(row, "ref") ?? "")).filter((range) => range !== null);
  if (merges.length !== mergeCells.length || merges.length > 1024) throw new Error("The XLSX merged-cell list is invalid or too large.");

  const { dateRow } = layout;
  const { firstColumn, lastColumn, firstRow, lastRow, labelColumn } = selected;
  const present = new Map<string, XmlNode>();
  const styledRows = new Set<number>();
  const styledColumns = new Set<number>();
  for (const row of kids(child(opened.sheet, "cols"), "col")) {
    if (!int(attr(row, "style"))) continue;
    const min = int(attr(row, "min")), max = int(attr(row, "max"));
    if (!min || !max || min > max || max > 16_384) throw new Error("The XLSX column styling range is invalid.");
    for (let i = Math.max(min, firstColumn); i <= Math.min(max, lastColumn); i++) styledColumns.add(i);
  }
  const seenRows = new Set<number>();
  for (const row of kids(child(opened.sheet, "sheetData"), "row")) {
    const rowIndex = int(attr(row, "r"));
    if (!rowIndex || rowIndex > 1_048_576 || seenRows.has(rowIndex)) {
      throw new Error("An XLSX row has an invalid, repeated or implicit reference.");
    }
    seenRows.add(rowIndex);
    if (rowIndex !== dateRow && (rowIndex < firstRow || rowIndex > lastRow)) continue;
    if (int(attr(row, "s"))) styledRows.add(rowIndex);
    for (const cell of kids(row, "c")) {
      const p = ganttCellPosition(attr(cell, "r") ?? "");
      if (!p || p.row !== rowIndex) throw new Error("An XLSX cell in the selected rows has an invalid or implicit reference.");
      if (p.column !== labelColumn && (p.column < firstColumn || p.column > lastColumn)) continue;
      const name = ganttCellAddress(p.column, p.row);
      if (present.has(name)) throw new Error("A selected XLSX cell is repeated.");
      present.set(name, cell);
    }
  }

  const cells: Record<string, { readonly value: GanttCellValue; readonly fill: GanttCellFill }> = {};
  function record(c: number, r: number) {
    const name = ganttCellAddress(c, r);
    const cell = present.get(name);
    const s = attr(cell, "s");
    const style = int(s);
    const value = cell ? ganttValueOf(cell, opened.shared) : { kind: "blank" as const };
    const fill: GanttCellFill = merges.some((range) => includes(range, c, r))
      ? { kind: "merged" }
      : cf === null || cf.some((range) => includes(range, c, r))
        ? { kind: "conditional" }
        : s !== undefined
          ? style === undefined
            ? { kind: "unsupported" }
            : fillOf(style)
          : styledRows.has(r) || styledColumns.has(c)
            ? { kind: "inherited" }
            : { kind: "unfilled" };
    cells[name] = { value, fill };
  }
  for (let c = firstColumn; c <= lastColumn; c++) record(c, dateRow);
  for (let r = firstRow; r <= lastRow; r++) {
    record(labelColumn, r);
    for (let c = firstColumn; c <= lastColumn; c++) record(c, r);
  }
  return {
    format: "mutiny-styled-gantt-cells-v1",
    workbookSha256: payloadDigest(bytes),
    byteLength: bytes.length,
    sheet: layout.sheet,
    sheetPart: opened.sheetPart,
    dateSystem: opened.dateSystem,
    scope: selected.scope,
    cells,
  };
}
