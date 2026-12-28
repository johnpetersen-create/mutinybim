// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { z } from "zod";
import type { CheckItem } from "./check";

const MAX_FILE = 48 * 1024 * 1024;
const leaf = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,100}$/u;
const artifact = z.object({
  from: z.enum(["workspace", "mutinybim-files"]),
  path: z.string().min(1).max(280).refine((value) => value.split("/").every((s) => leaf.test(s) && !s.endsWith(" ") && !s.endsWith(".") &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(s)), "Use explicit relative file segments, not links, traversal or absolute paths."),
  format: z.enum(["ifc", "pdf", "dxf", "xlsx"]),
  proof: z.object({
    schema: z.enum(["IFC4", "IFC4X3_ADD2"]).optional(),
    pages: z.number().int().positive().max(2000).optional(),
    entities: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,80}$/u), z.number().int().nonnegative().max(100_000)).optional(),
    sheets: z.number().int().positive().max(2000).optional(),
  }).strict().optional(),
}).strict();
export type ArtifactExpectation = z.infer<typeof artifact>;

export function artifactExpectations(raw: unknown): ArtifactExpectation[] {
  if (raw === undefined) return [];
  const rows = z.array(artifact).max(16).parse(raw);
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${row.from}/${row.path}`.toLowerCase();
    if (seen.has(key) || !row.path.toLowerCase().endsWith(`.${row.format}`)) throw new Error("Name each requested artifact once with the extension matching its format.");
    if ((row.proof?.pages !== undefined && row.format !== "pdf") || (row.proof?.sheets !== undefined && row.format !== "xlsx") ||
      (row.proof?.schema !== undefined && row.format !== "ifc") || (row.proof?.entities !== undefined && row.format !== "ifc" && row.format !== "dxf")) {
      throw new Error("Use checks supported by the requested artifact format.");
    }
    seen.add(key);
  }
  return rows;
}

interface ArtifactFacts { readonly reader: string; readonly schema?: string; readonly pages?: number; readonly entities?: Readonly<Record<string, number>>; readonly sheets?: number }
export interface ArtifactEvidence {
  readonly from: ArtifactExpectation["from"]; readonly path: string; readonly format: ArtifactExpectation["format"];
  readonly bytes: number | null; readonly sha256: string | null; readonly facts: ArtifactFacts | null; readonly problem: string | null;
}

function demandedFile(run: string, selection: ArtifactExpectation): Buffer {
  let current = run;
  const parts = [selection.from, ...selection.path.split("/")];
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = lstatSync(current);
    if (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
      throw new Error("The requested path must use ordinary directories and end in an ordinary run artifact.");
    }
  }
  const fd = openSync(current, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > MAX_FILE) throw new Error("The output is empty, exceeds the byte limit, or is not one ordinary artifact.");
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const read = readSync(fd, bytes, offset, stat.size - offset, offset);
      if (!read) throw new Error("The output was removed or shortened while being read.");
      offset += read;
    }
    if (fstatSync(fd).size !== stat.size) throw new Error("The output changed while being read.");
    return bytes;
  } finally { closeSync(fd); }
}
const digest = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** Read exact named workbook entries without extracting archive paths or trusting advertised sizes. */
function workbook(bytes: Buffer): number {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const invalid = () => new Error("The workbook is not a supported, complete Office ZIP package.");
  if (end < 0 || bytes.length < end + 22 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length ||
    bytes.readUInt16LE(end + 4) !== 0 || bytes.readUInt16LE(end + 6) !== 0 || bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10)) throw invalid();
  const count = bytes.readUInt16LE(end + 10), start = bytes.readUInt32LE(end + 16);
  if (count < 1 || count > 4000 || start + bytes.readUInt32LE(end + 12) !== end) throw invalid();
  const contents = new Map<string, () => Buffer>();
  let cursor = start;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) throw invalid();
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10), crc = bytes.readUInt32LE(cursor + 16);
    const size = bytes.readUInt32LE(cursor + 20), expanded = bytes.readUInt32LE(cursor + 24), offset = bytes.readUInt32LE(cursor + 42);
    const n = bytes.readUInt16LE(cursor + 28), nameStart = cursor + 46;
    cursor += 46 + n + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
    if (cursor > end || flags & 1 || offset + 30 > start || bytes.readUInt32LE(offset) !== 0x04034b50) throw invalid();
    const name = bytes.toString("utf8", nameStart, nameStart + n);
    if (name.startsWith("/") || name.includes("\\") || name.split("/").includes("..") || contents.has(name)) throw invalid();
    const headerNameSize = bytes.readUInt16LE(offset + 26), startData = offset + 30 + headerNameSize + bytes.readUInt16LE(offset + 28);
    if (startData + size > start || bytes.toString("utf8", offset + 30, offset + 30 + headerNameSize) !== name || bytes.readUInt16LE(offset + 8) !== method) throw invalid();
    contents.set(name, () => {
      if (expanded > 4 * 1024 * 1024 || ![0, 8].includes(method)) throw invalid();
      const packed = bytes.subarray(startData, startData + size);
      const data = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: 4 * 1024 * 1024 });
      if (data.length !== expanded || crc32(data) !== crc) throw invalid();
      return data;
    });
  }
  if (cursor !== end || !contents.has("[Content_Types].xml") || !contents.has("xl/workbook.xml") || !contents.has("xl/_rels/workbook.xml.rels")) throw invalid();
  const xmlOf = (name: string) => {
    const data = contents.get(name)?.().toString("utf8");
    if (!data || /<!DOCTYPE|<!ENTITY/u.test(data)) throw invalid();
    return data;
  };
  if (!xmlOf("[Content_Types].xml").includes("spreadsheetml.sheet")) throw invalid();
  const book = xmlOf("xl/workbook.xml"), rels = xmlOf("xl/_rels/workbook.xml.rels");
  if (!/<(?:[\w]+:)?workbook(?:\s|>)/u.test(book) || !/worksheet/u.test(rels)) throw invalid();
  const sheets = [...book.matchAll(/<(?:[\w]+:)?sheet\s[^>]*\b(?:[\w]+:)?id=["']([^"']+)["'][^>]*>/gu)];
  const mapping = [...rels.matchAll(/<(?:[\w]+:)?Relationship\s[^>]*>/gu)].map((m) => ({
    id: m[0].match(/\bId=["']([^"']+)["']/u)?.[1], type: m[0].match(/\bType=["']([^"']+)["']/u)?.[1], target: m[0].match(/\bTarget=["']([^"']+)["']/u)?.[1],
  }));
  if (!sheets.length || new Set(sheets.map((sheet) => sheet[1])).size !== sheets.length) throw invalid();
  for (const [, id] of sheets) {
    const found = mapping.filter((r) => r.id === id && r.type?.endsWith("/worksheet"));
    const target = found[0]?.target;
    if (found.length !== 1 || !target || !/^\/?(?:xl\/)?worksheets\/[A-Za-z0-9._-]+\.xml$/u.test(target)) throw invalid();
    const full = target.replace(/^\//u, "");
    if (!/<(?:[\w]+:)?worksheet(?:\s|>)/u.test(xmlOf(full.startsWith("xl/") ? full : `xl/${full}`))) throw invalid();
  }
  return sheets.length;
}

function dxf(bytes: Buffer): Record<string, number> {
  const lines = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trimEnd().split(/\r?\n/u);
  if (lines.length < 8 || lines.length % 2 !== 0) throw new Error("Expected a complete text DXF with marker/value pairs.");
  let section = false, inEntities = false, eof = false;
  const entities = new Map<string, number>();
  for (let i = 0; i < lines.length; i += 2) {
    const code = lines[i], text = lines[i + 1];
    if (code === undefined || !/^\s*\d{1,4}\s*$/u.test(code)) throw new Error("A DXF group marker is invalid.");
    if (text === undefined) throw new Error("A DXF group is missing its value.");
    const marker = Number(code), value = text.trim();
    if (marker === 0 && value === "SECTION") {
      if (section || Number(lines[i + 2]) !== 2) throw new Error("A DXF section is missing its end or name.");
      section = true;
      inEntities = lines[i + 3]?.trim() === "ENTITIES";
    } else if (marker === 0 && value === "ENDSEC") {
      if (!section) throw new Error("A DXF section ended without a matching start.");
      section = false;
      inEntities = false;
    } else if (marker === 0 && value === "EOF") {
      if (section || i !== lines.length - 2) throw new Error("The DXF end marker is misplaced.");
      eof = true;
    } else if (inEntities && marker === 0 && /^[A-Z][A-Z0-9_]*$/u.test(value)) entities.set(value, (entities.get(value) ?? 0) + 1);
  }
  if (!eof || !entities.size) throw new Error("The DXF has no supported entity records or complete file end.");
  return Object.fromEntries(entities);
}

async function readFacts(expectation: ArtifactExpectation, bytes: Buffer): Promise<ArtifactFacts> {
  switch (expectation.format) {
    case "pdf": {
      const { PDFDocument } = await import("pdf-lib");
      const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false });
      if (pdf.getPageCount() < 1) throw new Error("The PDF has no pages.");
      return { reader: "pdf-lib page tree", pages: pdf.getPageCount() };
    }
    case "xlsx": return { reader: "Office ZIP workbook and worksheet parts", sheets: workbook(bytes) };
    case "dxf": return { reader: "DXF text entity groups", entities: dxf(bytes) };
    case "ifc": {
      const header = bytes.subarray(0, 32768).toString("ascii"), tail = bytes.subarray(-512).toString("ascii");
      const schema = header.match(/FILE_SCHEMA\s*\(\(\s*'([^']+)'\s*\)\s*\)/u)?.[1];
      if (!schema || !header.startsWith("ISO-10303-21;") || !tail.trimEnd().endsWith("END-ISO-10303-21;")) throw new Error("The output has no complete IFC STEP envelope.");
      const { IfcAPI } = await import("web-ifc");
      const api = new IfcAPI();
      await api.Init();
      const id = api.OpenModel(bytes);
      if (id < 0) throw new Error("The independent IFC reader could not open the model.");
      try {
        if (!api.GetAllLines(id).size()) throw new Error("The independent IFC reader found no model records.");
        const entities = new Map<string, number>();
        for (const kind of Object.keys(expectation.proof?.entities ?? {})) {
          const type = api.GetTypeCodeFromName(kind);
          if (!type) throw new Error("The independent IFC reader does not know one requested entity type.");
          entities.set(kind, api.GetLineIDsWithType(id, type).size());
        }
        return { reader: "web-ifc entities and STEP schema header", schema, entities: Object.fromEntries(entities) };
      } finally { api.CloseModel(id); }
    }
  }
}

export async function collectArtifacts(run: string, requested: readonly ArtifactExpectation[]): Promise<ArtifactEvidence[]> {
  const result: ArtifactEvidence[] = [];
  for (const expected of requested) {
    let bytes: Buffer | undefined;
    let problem: string | null = null, facts: ArtifactFacts | null = null;
    try { bytes = demandedFile(run, expected); facts = await readFacts(expected, bytes); }
    catch (error) {
      problem = (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "The requested artifact is missing."
        : bytes ? "The selected reader could not validate the artifact's format." : "The output could not be captured as an ordinary in-run artifact.";
    }
    result.push({ from: expected.from, path: expected.path, format: expected.format, bytes: bytes?.length ?? null, sha256: bytes ? digest(bytes) : null, facts, problem });
  }
  return result;
}

/** Use the originally observed bytes, not a file overwritten after an agent finished. */
export function checkArtifacts(run: string, requested: readonly ArtifactExpectation[], observed?: readonly ArtifactEvidence[]): CheckItem[] {
  return requested.map((expected, i) => {
    const evidence = observed?.find((row) => row.from === expected.from && row.path === expected.path && row.format === expected.format);
    const item = { id: `artifacts[${i}]`, group: "positive" as const, on: "output_artifact", text: `${expected.from}/${expected.path}` };
    if (!evidence) return { ...item, status: "unchecked", reason: "This artifact was not captured during the original run." };
    if (evidence.problem || !evidence.facts || !evidence.sha256) return { ...item, status: "fail", reason: evidence.problem ?? "No readable artifact was captured." };
    try {
      if (digest(demandedFile(run, expected)) !== evidence.sha256) return { ...item, status: "fail", reason: "The artifact bytes differ from those captured at run completion." };
    } catch { return { ...item, status: "fail", reason: "The originally captured artifact cannot be reopened." }; }
    const { facts } = evidence, p = expected.proof;
    if (p?.schema !== undefined && p.schema !== facts.schema) return { ...item, status: "fail", reason: `Expected schema ${p.schema}; read ${facts.schema ?? "none"}.` };
    if (p?.pages !== undefined && p.pages !== facts.pages) return { ...item, status: "fail", reason: `Expected ${p.pages} pages; read ${facts.pages ?? "none"}.` };
    if (p?.sheets !== undefined && p.sheets !== facts.sheets) return { ...item, status: "fail", reason: `Expected ${p.sheets} sheets; read ${facts.sheets ?? "none"}.` };
    for (const [kind, count] of Object.entries(p?.entities ?? {})) {
      if (facts.entities?.[kind] === undefined && expected.format === "ifc") return { ...item, status: "unchecked", reason: `${kind} was not measured at run completion.` };
      if (count !== (facts.entities?.[kind] ?? 0)) return { ...item, status: "fail", reason: `Expected ${count} ${kind}; read ${facts.entities?.[kind] ?? 0}.` };
    }
    return { ...item, status: "pass", reason: `Exact captured bytes reopened by ${facts.reader}; check scope is declared structure only.` };
  });
}
