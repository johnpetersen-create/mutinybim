import { createHash } from "node:crypto";
import { posix } from "node:path";
import { inflateRawSync } from "node:zlib";
import { ganttCellAddress, ganttCellPosition, ganttRangeBounds, styledGanttSelection, type GanttCellFill, type GanttCellValue, type StyledGanttEvidence, type StyledGanttLayout } from "@permitzip/bim-kernel/received-files";

const MAX_FILE = 16 * 1024 * 1024;
const MAX_PART = 12 * 1024 * 1024;
const MAX_EXPANDED = 24 * 1024 * 1024;
const UTF8 = new TextDecoder("utf-8", { fatal: true });
const SPREADSHEET = new Set(["http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"]);
const OFFICE_REL = ["http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://purl.oclc.org/ooxml/officeDocument/relationships"];
const OPC_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const OPC_CONTENT_TYPES = "http://schemas.openxmlformats.org/package/2006/content-types";

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry { readonly offset: number; readonly flags: number; readonly method: number; readonly size: number; readonly compressed: number; readonly crc: number }

/** XLSX needs a small set of named XML parts. No extraction to disk and no XML-controlled system opens. */
function zipReader(bytes: Uint8Array): (path: string, optional?: boolean) => string | null {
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
  if (word(end + 4) || word(end + 6) || word(end + 8) !== count || !count || count > 4096 || start + long(end + 12) !== end) throw new Error("Multi-disk, ZIP64 or invalid XLSX packages are not supported.");
  let offset = start;
  for (let i = 0; i < count; i++) {
    if (offset > end - 46 || long(offset) !== 0x02014b50) throw new Error("The XLSX directory is invalid.");
    const nameSize = word(offset + 28);
    const next = offset + 46 + nameSize + word(offset + 30) + word(offset + 32);
    if (!nameSize || next > end || word(offset + 34)) throw new Error("The XLSX part list is invalid.");
    const name = UTF8.decode(bytes.subarray(offset + 46, offset + 46 + nameSize));
    if (name.startsWith("/") || name.includes("\\") || name.includes("\0") || name.split("/").some((part) => part === ".." || part === ".") || entries.has(name)) throw new Error("The XLSX part list contains an unsafe or duplicate part name.");
    entries.set(name, { offset: long(offset + 42), flags: word(offset + 8), method: word(offset + 10), size: long(offset + 24), compressed: long(offset + 20), crc: long(offset + 16) });
    offset = next;
  }
  if (offset !== end) throw new Error("The XLSX directory has trailing records.");

  let inspected = 0;
  const read = new Map<string, string>();
  return (name, optional = false) => {
    if (read.has(name)) return read.get(name)!;
    const entry = entries.get(name);
    if (!entry && optional) return null;
    if (!entry) throw new Error(`Missing XLSX part ${name}.`);
    if ((entry.flags & (1 | 32 | 64 | 8192)) || (entry.method !== 0 && entry.method !== 8) || entry.size > MAX_PART || inspected + entry.size > MAX_EXPANDED) throw new Error("An XLSX part is protected, unsupported or above the intake limit.");
    const local = entry.offset;
    if (local > start - 30 || long(local) !== 0x04034b50 || word(local + 6) !== entry.flags || word(local + 8) !== entry.method) throw new Error("The XLSX directory doesn't match its part header.");
    const nameEnd = local + 30 + word(local + 26);
    const payload = nameEnd + word(local + 28);
    if (payload + entry.compressed > start || UTF8.decode(bytes.subarray(local + 30, nameEnd)) !== name) throw new Error("The XLSX part has a different name or incomplete data.");
    const compressed = bytes.subarray(payload, payload + entry.compressed);
    const expanded = entry.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.size) });
    if (expanded.length !== entry.size || crc32(expanded) !== entry.crc) throw new Error("The XLSX part's size or checksum doesn't match its contents.");
    inspected += expanded.length;
    const result = UTF8.decode(expanded);
    read.set(name, result);
    return result;
  };
}

interface XmlNode { readonly name: string; readonly ns: string; readonly attrs: readonly { readonly name: string; readonly ns: string; readonly value: string }[]; readonly children: XmlNode[]; text: string }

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

    // Parse opening tag: <qname attr="val" ... [/]>
    let pos = lt + 1;
    while (pos < n && !/[\s/>]/.test(text[pos]!)) pos++;
    const rawName = text.slice(lt + 1, pos);
    if (!rawName) throw new Error("Empty XML tag name in XLSX part.");

    const rawAttrs: { readonly qname: string; readonly value: string }[] = [];
    let selfClosing = false;
    while (pos < n) {
      while (pos < n && /\s/.test(text[pos]!)) pos++;
      if (text[pos] === ">") { pos++; break; }
      if (text.startsWith("/>", pos)) { selfClosing = true; pos += 2; break; }
      const nameStart = pos;
      while (pos < n && !/[\s=/>]/.test(text[pos]!)) pos++;
      const qname = text.slice(nameStart, pos);
      while (pos < n && /\s/.test(text[pos]!)) pos++;
      if (text[pos] !== "=") throw new Error(`Malformed XML attribute "${qname}" in XLSX part.`);
      pos++;
      while (pos < n && /\s/.test(text[pos]!)) pos++;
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
const kids = (node: XmlNode | undefined, name: string): XmlNode[] => node?.children.filter((child) => child.name === name && child.ns === node.ns) ?? [];
const child = (node: XmlNode | undefined, name: string): XmlNode | undefined => kids(node, name)[0];

function spreadsheet(root: XmlNode, name: string): XmlNode {
  if (root.name !== name || !SPREADSHEET.has(root.ns)) throw new Error(`Expected an XLSX ${name} part.`);
  return root;
}

interface Relationship { readonly id: string; readonly type: string; readonly target: string; readonly external: boolean }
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
  if (rel.external || /[:?#\\\x00-\x1f]/.test(target) || target.startsWith("//")) throw new Error("The requested workbook part isn't an internal XLSX part.");
  const path = target.startsWith("/") ? posix.normalize(target.slice(1)) : posix.normalize(posix.join(posix.dirname(from), target));
  if (path === ".." || path.startsWith("../") || !path.endsWith(".xml")) throw new Error("An XLSX relationship leaves the package or doesn't name XML.");
  return path;
}

const int = (text: string | undefined): number | undefined => text !== undefined && /^\d{1,8}$/.test(text) ? Number(text) : undefined;

function stylesOf(source: string | null): (style: number) => GanttCellFill {
  if (!source) return (style) => style ? { kind: "unsupported", style } : { kind: "unfilled" };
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
    if (patternType === "solid" && argb && /^(?:00|FF)[\dA-F]{6}$/.test(argb) && (tint === undefined || /^[+-]?0(?:\.0+)?$/.test(tint))
      && ["theme", "indexed", "auto"].every((key) => attr(color, key) === undefined)) return { kind: "solid", rgb: argb.slice(2), argb, style };
    return { kind: "unsupported", style };
  });
  return (style) => formats[style] ?? { kind: "unsupported", style };
}

function stringOf(row: XmlNode): string {
  return [...kids(row, "t"), ...kids(row, "r").flatMap((run) => kids(run, "t"))].map(({ text }) => text).join("");
}

function valueOf(cell: XmlNode, shared: readonly string[]): GanttCellValue {
  if (child(cell, "f")) return { kind: "formula" };
  const type = attr(cell, "t");
  const value = child(cell, "v")?.text;
  if (type === "inlineStr") {
    const text = child(cell, "is");
    return text ? { kind: "text", raw: stringOf(text) } : { kind: "blank" };
  }
  if (value === undefined || value === "") return { kind: "blank" };
  if (type === "s") {
    const i = int(value);
    return i !== undefined && shared[i] !== undefined ? { kind: "text", raw: shared[i] } : { kind: "unknown" };
  }
  if (type === "d") return { kind: "date", raw: value };
  if (type === "str") return { kind: "text", raw: value };
  if (type === "n" || !type) return { kind: "number", raw: value };
  return { kind: "unknown" };
}

type Bound = NonNullable<ReturnType<typeof ganttRangeBounds>>;
function includes(range: Bound, c: number, r: number): boolean {
  return c >= range.firstColumn && c <= range.lastColumn && r >= range.firstRow && r <= range.lastRow;
}

function conditionalRanges(root: XmlNode): readonly Bound[] | null {
  const result: Bound[] = [];
  const pending = [root];
  for (let i = 0; i < pending.length; i++) {
    const node = pending[i]!;
    for (const child of node.children) pending.push(child);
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
  const get = zipReader(bytes);
  const workbookRels = relationships(get("_rels/.rels")!);
  const workbookRel = uniqueOfficeRelationship(workbookRels, "officeDocument");
  if (!workbookRel) throw new Error("The XLSX package has no workbook.");
  const workbookPath = part(workbookRel, "");
  const contentTypes = xml(get("[Content_Types].xml")!);
  const workbookTypes = kids(contentTypes, "Override").filter((row) => attr(row, "PartName") === `/${workbookPath}`);
  if (contentTypes.name !== "Types" || contentTypes.ns !== OPC_CONTENT_TYPES || workbookTypes.length !== 1
    || attr(workbookTypes[0], "ContentType") !== "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml") throw new Error("Choose a standard .xlsx workbook. Macro-enabled or binary spreadsheets are not supported.");
  const workbook = spreadsheet(xml(get(workbookPath)!), "workbook");
  const rels = relationships(get(posix.join(posix.dirname(workbookPath), "_rels", `${posix.basename(workbookPath)}.rels`))!);
  const matches = kids(child(workbook, "sheets"), "sheet").filter((sheet) => attr(sheet, "name") === layout.sheet);
  const relId = OFFICE_REL.map((ns) => attr(matches[0], "id", ns)).find(Boolean);
  const sheetRel = rels.find((rel) => rel.id === relId && isOffice(rel, "worksheet"));
  if (matches.length !== 1 || !sheetRel) throw new Error(`There is no unique worksheet named ${layout.sheet}.`);
  const sheetPart = part(sheetRel, workbookPath);
  const sheet = spreadsheet(xml(get(sheetPart)!), "worksheet");
  const stylesRel = uniqueOfficeRelationship(rels, "styles");
  const fillOf = stylesOf(stylesRel ? get(part(stylesRel, workbookPath)) : null);
  const stringsRel = uniqueOfficeRelationship(rels, "sharedStrings");
  const shared = stringsRel ? kids(spreadsheet(xml(get(part(stringsRel, workbookPath))!), "sst"), "si").map(stringOf) : [];
  const cf = conditionalRanges(sheet);
  const merges = kids(child(sheet, "mergeCells"), "mergeCell").map((row) => ganttRangeBounds(attr(row, "ref") ?? ""));
  if (merges.some((m) => !m) || merges.length > 1024) throw new Error("The XLSX merged-cell list is invalid or too large.");

  const { dateRow } = layout;
  const { firstColumn, lastColumn, firstRow, lastRow, labelColumn } = selected;
  const present = new Map<string, XmlNode>();
  const styledRows = new Set<number>();
  const styledColumns = new Set<number>();
  for (const row of kids(child(sheet, "cols"), "col")) {
    if (!int(attr(row, "style"))) continue;
    const min = int(attr(row, "min")), max = int(attr(row, "max"));
    if (!min || !max || min > max || max > 16_384) throw new Error("The XLSX column styling range is invalid.");
    for (let i = Math.max(min, firstColumn); i <= Math.min(max, lastColumn); i++) styledColumns.add(i);
  }
  const seenRows = new Set<number>();
  for (const row of kids(child(sheet, "sheetData"), "row")) {
    const rowIndex = int(attr(row, "r"));
    if (!rowIndex || rowIndex > 1_048_576 || seenRows.has(rowIndex)) throw new Error("An XLSX row has an invalid, repeated or implicit reference.");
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
    const value = cell ? valueOf(cell, shared) : { kind: "blank" as const };
    const fill: GanttCellFill = merges.some((range) => includes(range!, c, r)) ? { kind: "merged" }
      : cf === null || cf.some((range) => includes(range, c, r)) ? { kind: "conditional" }
      : s !== undefined ? style === undefined ? { kind: "unsupported" } : fillOf(style)
      : styledRows.has(r) || styledColumns.has(c) ? { kind: "inherited" } : { kind: "unfilled" };
    cells[name] = { value, fill };
  }
  for (let c = firstColumn; c <= lastColumn; c++) record(c, dateRow);
  for (let r = firstRow; r <= lastRow; r++) {
    record(labelColumn, r);
    for (let c = firstColumn; c <= lastColumn; c++) record(c, r);
  }
  const date1904 = attr(child(workbook, "workbookPr"), "date1904");
  if (date1904 !== undefined && !["0", "1", "true", "false"].includes(date1904)) throw new Error("The XLSX date system is invalid.");
  return { format: "mutiny-styled-gantt-cells-v1", workbookSha256: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, byteLength: bytes.length,
    sheet: layout.sheet, sheetPart, dateSystem: date1904 === "1" || date1904 === "true" ? "1904" : "1900", scope: selected.scope, cells };
}
