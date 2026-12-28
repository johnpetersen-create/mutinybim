// SPDX-License-Identifier: Apache-2.0
import type { AudienceEvidence, AudienceFindingCode } from "@permitzip/bim-kernel";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { unzipSync } from "fflate";

const MAX_ENTRIES = 256;
const MAX_INFLATED = 30 * 1024 * 1024;
const MAX_CELLS = 20_000;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, processEntities: false,
  parseTagValue: false, parseAttributeValue: false, trimValues: false });
type Row = Record<string, unknown>;
const obj = (x: unknown): Row => typeof x === "object" && x !== null && !Array.isArray(x) ? x as Row : {};
const rows = (x: unknown): Row[] => (Array.isArray(x) ? x : x === undefined ? [] : [x]).map(obj);
const str = (x: unknown): string => typeof x === "string" ? x : "";

function body(value: unknown): string {
  if (typeof value === "string") return value;
  const entry = obj(value);
  return [str(entry["#text"]), str(entry.t), ...rows(entry.r).map((part) => str(part.t))].join("");
}

function parsePart(bytes: Uint8Array): Row {
  const xml = utf8.decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true) throw new Error("Workbook XML is not readable.");
  return obj(parser.parse(xml) as unknown);
}

const standardPart = /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:core|app)\.xml|xl\/(?:workbook|styles|sharedStrings)\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/theme\/theme\d+\.xml|xl\/worksheets\/sheet\d+\.xml)$/i;
const isEmbedded = /(?:\/embeddings\/|\/oleObjects\/|vbaProject\.bin$)/i;
const sheetTarget = /^(?:\/xl\/|xl\/)?(worksheets\/sheet\d+\.xml)$/i;

/** Scope: standard .xlsx workbooks, all inventoried parts, sheet state, cells and core/app metadata. */
export function inspectAudienceWorkbook(original: Uint8Array, artifactId: string): AudienceEvidence[] {
  let total = 0, count = 0;
  const names = new Set<string>();
  const entries = unzipSync(original, { filter: ({ name, originalSize }) => {
    if (++count > MAX_ENTRIES || names.has(name) || !Number.isSafeInteger(originalSize) ||
        (total += originalSize) > MAX_INFLATED) throw new Error("The workbook archive is too large or ambiguous.");
    names.add(name);
    return standardPart.test(name);
  } });
  const result: AudienceEvidence[] = [];
  const issue = (at: string, observation: AudienceFindingCode) => result.push({ artifactId, at, observation });
  const text = (at: string, value: string) => {
    if (value.length > 10_000) issue(at, "unsupported_surface");
    else if (value) result.push({ artifactId, at, text: value });
  };
  [...names].forEach((name, i) => {
    if (isEmbedded.test(name)) issue(`Workbook archive part ${i + 1} (embedded file)`, "embedded_file");
    else if (!standardPart.test(name) && !name.endsWith("/")) issue(`Workbook archive part ${i + 1}`, "unsupported_surface");
  });
  const read = (part: string): Row => {
    const bytes = entries[part];
    if (!bytes) { issue(part, "unreadable"); return {}; }
    try { return parsePart(bytes); } catch { issue(part, "unreadable"); return {}; }
  };
  let walked = 0;
  const walk = (data: unknown, path: string, depth: number): void => {
    if (++walked > 20_000 || depth > 12) { issue(path, "unsupported_surface"); return; }
    if (typeof data === "string") text(path, data);
    else if (Array.isArray(data)) data.forEach((value, i) => walk(value, `${path}.${i + 1}`.slice(0, 180), depth + 1));
    else for (const [i, value] of Object.values(obj(data)).entries()) walk(value, `${path}.${i + 1}`.slice(0, 180), depth + 1);
  };
  for (const part of Object.keys(entries)) {
    if (!/^(?:xl\/(?:workbook|sharedStrings)\.xml|xl\/worksheets\/|docProps\/)/i.test(part)) walk(read(part), part, 0);
  }
  const entry = obj(read("xl/workbook.xml").workbook);
  const links = rows(obj(read("xl/_rels/workbook.xml.rels").Relationships).Relationship);
  if (links.some((rel) => rel["@_TargetMode"] === "External")) issue("Workbook external relationships", "unsupported_surface");
  const sharedPart = "xl/sharedStrings.xml";
  const shared = entries[sharedPart] ? rows(obj(read(sharedPart).sst).si).map(body) : [];
  shared.forEach((value, i) => text(`Workbook shared string ${i + 1}`, value));
  const sheets = rows(obj(entry.sheets).sheet);
  if (!sheets.length) issue("Workbook sheet list", "unreadable");
  if (sheets.length > 100) return [{ artifactId, at: "Workbook sheet list", observation: "unsupported_surface" }];
  if (entry.definedNames !== undefined) issue("Workbook named ranges and print areas", "unsupported_surface");
  const readTargets = new Set<string>();
  let cells = 0;
  for (const [i, sheet] of sheets.entries()) {
    const where = `Worksheet ${i + 1}`;
    const state = sheet["@_state"];
    if (state === "hidden" || state === "veryHidden") issue(where, "hidden_sheet");
    else if (state !== undefined && state !== "visible") issue(where, "unreadable");
    text(`${where} name`, str(sheet["@_name"]));
    const hits = links.filter((rel) => rel["@_Id"] === sheet["@_id"]);
    const selected = hits[0];
    const target = selected && str(selected["@_Target"]).match(sheetTarget)?.[1];
    if (hits.length !== 1 || !target || selected?.["@_TargetMode"] === "External") {
      issue(`${where} source relationship`, "unreadable");
      continue;
    }
    const part = `xl/${target}`;
    if (readTargets.has(part)) { issue(`${where} source relationship`, "unreadable"); continue; }
    readTargets.add(part);
    const data = obj(read(part).worksheet);
    if (!Object.keys(data).length) issue(where, "unreadable");
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined && !["sheetData", "dimension", "sheetViews", "sheetFormatPr", "pageMargins", "cols", "mergeCells", "pageSetup", "printOptions"].includes(key)) {
        issue(`${where} feature ${Object.keys(data).indexOf(key) + 1}`, "unsupported_surface");
      }
    }
    for (const row of rows(obj(data.sheetData).row)) for (const cell of rows(row.c)) {
      if (++cells > MAX_CELLS) return [{ artifactId, at: where, observation: "unsupported_surface" }];
      const cellId = str(cell["@_r"]);
      if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(cellId)) { issue(`${where} cell record ${cells}`, "unreadable"); continue; }
      const at = `${where} cell ${cellId}`;
      const value = body(cell.v);
      if (cell["@_t"] === "s") {
        const words = /^\d+$/.test(value) ? shared[Number(value)] : undefined;
        if (words === undefined) issue(at, "unreadable");
        else text(at, words);
      } else {
        text(at, [value, body(cell.is)].filter(Boolean).join(" "));
      }
      if (cell.f !== undefined) text(`${at} formula`, body(cell.f));
    }
  }
  for (const part of Object.keys(entries)) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(part) && !readTargets.has(part)) issue(part, "unsupported_surface");
  }
  for (const [part, root] of [["docProps/core.xml", "coreProperties"], ["docProps/app.xml", "Properties"]]) {
    if (!part || !root || !entries[part]) continue;
    const metadata = obj(read(part)[root]);
    for (const [i, [key, value]] of Object.entries(metadata).entries()) {
      // The exact field ordinal works even if a private token was used as the name.
      const at = `${part} field ${i + 1}`;
      const decoded = body(value);
      if (decoded.trim() && ["creator", "lastModifiedBy", "subject", "keywords", "company", "manager"].includes(key)) issue(at, "unreviewed_metadata");
      if (!decoded && typeof value === "object" && value !== null) issue(at, "unsupported_surface");
      else text(at, `${key}: ${decoded}`);
    }
  }
  return result;
}
