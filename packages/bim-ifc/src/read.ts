/**
 * A small STEP Part 21 reader: enough to check a written file without wasm
 * (entity counts, GlobalIds, names, references). Not a general IFC reader;
 * linked models are read with web-ifc.
 */

import { isRootedEntity } from "./schema-ifc4x3-rooted";

export type StepToken =
  | { readonly kind: "ref"; readonly id: number }
  | { readonly kind: "string"; readonly value: string }
  /** A binary literal (`"0FF00"`): the hex digits as written, the first giving how many leading bits are unused. */
  | { readonly kind: "binary"; readonly value: string }
  | { readonly kind: "enum"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "null" }
  | { readonly kind: "derived" }
  | { readonly kind: "typed"; readonly type: string; readonly value: StepToken }
  | { readonly kind: "list"; readonly items: readonly StepToken[] };

export interface ReadEntity {
  readonly id: number;
  readonly type: string;
  readonly args: readonly StepToken[];
}

export interface StepFile {
  readonly schemas: readonly string[];
  readonly entities: ReadonlyMap<number, ReadEntity>;
}

/**
 * Decode a STEP string body (between the apostrophes): `''`, `\\`, `\X2\…\X0\`, `\X4\…\X0\`, and the
 * ISO 8859 escapes `\X\hh` (one byte) and `\S\c` (the character plus 128). A code page switch `\P?\` is dropped:
 * the escapes are read as Latin-1, which is what IFC writers use them for.
 */
export function decodeStepString(body: string): string {
  return decodeString(body, false);
}

function decodeString(body: string, strict: boolean): string {
  // Most property names, IDs and values are already plain strings.
  if (!body.includes("\\") && !body.includes("'") && (!strict || !/[\uD800-\uDFFF]/u.test(body))) return body;
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body.charAt(i);
    if (ch === "'" && body.charAt(i + 1) === "'") {
      out += "'";
      i++;
    } else if (ch === "\\" && (body.startsWith("\\X2\\", i) || body.startsWith("\\X4\\", i))) {
      const width = body.charAt(i + 2) === "2" ? 4 : 8;
      const end = body.indexOf("\\X0\\", i + 4);
      if (end < 0) throw new Error("STEP string: " + body.slice(i, i + 4) + " without \\X0\\");
      const hex = body.slice(i + 4, end);
      if (strict && (hex.length % width !== 0 || !/^[0-9A-Fa-f]+$/.test(hex))) throw new Error("STEP string: invalid hex escape");
      for (let k = 0; k < hex.length; k += width) {
        const value = Number.parseInt(hex.slice(k, k + width), 16);
        if (strict && width === 8 && value >= 0xd800 && value <= 0xdfff) throw new Error("STEP string: invalid code point");
        out += width === 4 ? String.fromCharCode(value) : String.fromCodePoint(value);
      }
      i = end + 3;
    } else if (ch === "\\" && body.startsWith("\\X\\", i) && /^[0-9A-Fa-f]{2}$/.test(body.slice(i + 3, i + 5))) {
      out += String.fromCharCode(Number.parseInt(body.slice(i + 3, i + 5), 16));
      i += 4;
    } else if (ch === "\\" && body.startsWith("\\S\\", i) && i + 3 < body.length) {
      // The character may itself be written doubled (`''` or `\\`): it is still one character.
      const c = body.charAt(i + 3);
      out += String.fromCharCode(c.charCodeAt(0) + 128);
      i += (c === "'" || c === "\\") && body.charAt(i + 4) === c ? 4 : 3;
    } else if (ch === "\\" && body.charAt(i + 1) === "P" && body.charAt(i + 3) === "\\" && /[A-I]/.test(body.charAt(i + 2))) {
      i += 3;
    } else if (ch === "\\" && body.charAt(i + 1) === "\\") {
      out += "\\";
      i++;
    } else {
      if (strict && ch === "\\") throw new Error("STEP string: unsupported escape");
      out += ch;
    }
  }
  // X2 encodes UTF-16 code units. In Unicode mode this matches only unpaired surrogates.
  if (strict && /[\uD800-\uDFFF]/u.test(out)) throw new Error("STEP string: unpaired surrogate");
  return out;
}

/** Return the offset after a quoted string, including any doubled apostrophes. */
function afterString(text: string, opening: number): number {
  let i = opening + 1;
  for (;;) {
    const quote = text.indexOf("'", i);
    if (quote < 0) throw new Error("STEP: unterminated string");
    if (text.charAt(quote + 1) !== "'") return quote + 1;
    i = quote + 2;
  }
}

/** Split records at semicolons outside strings and replace comments with a token separator. */
function* statements(text: string, strictData: boolean): Generator<string> {
  const delimiter = /[;']|\/(?=\*)/g;
  let start = 0;
  let prefix = "";
  while (delimiter.test(text)) {
    const at = delimiter.lastIndex - 1;
    const ch = text.charAt(at);
    if (ch === "'") {
      delimiter.lastIndex = afterString(text, at);
    } else if (ch === "/") {
      const end = text.indexOf("*/", at + 2);
      if (end < 0) throw new Error("STEP: unterminated comment");
      prefix += text.slice(start, at) + " ";
      start = end + 2;
      delimiter.lastIndex = start;
    } else {
      yield prefix + text.slice(start, at);
      start = delimiter.lastIndex;
      prefix = "";
    }
  }
  if (strictData && (prefix + text.slice(start)).trim()) throw new Error("STEP: unterminated statement");
}

class Cursor {
  i = 0;
  constructor(readonly s: string, private readonly strictData = false, private readonly retain = true) {}

  ws(): void {
    while (this.i < this.s.length && /\s/.test(this.s.charAt(this.i))) this.i++;
  }

  value(): StepToken {
    this.ws();
    const c = this.s.charAt(this.i);
    if (c === "$") {
      this.i++;
      return { kind: "null" };
    }
    if (c === "*") {
      this.i++;
      return { kind: "derived" };
    }
    if (c === "#") {
      const m = /^#(\d+)/.exec(this.s.slice(this.i));
      if (!m?.[1]) throw new Error(`STEP: bad reference at ${this.i}`);
      this.i += m[0].length;
      return { kind: "ref", id: Number(m[1]) };
    }
    if (c === "'") {
      const start = this.i + 1;
      this.i = afterString(this.s, this.i);
      return { kind: "string", value: decodeString(this.s.slice(start, this.i - 1), this.strictData) };
    }
    if (c === ".") {
      const k = this.s.indexOf(".", this.i + 1);
      if (k < 0) throw new Error("STEP: unterminated enum");
      const value = this.s.slice(this.i + 1, k);
      this.i = k + 1;
      return { kind: "enum", value };
    }
    if (c === '"') {
      const end = this.s.indexOf('"', this.i + 1);
      if (end < 0) throw new Error(`STEP: unterminated binary at ${this.i}`);
      const value = this.s.slice(this.i + 1, end).replace(/\s+/g, "");
      if (!/^[0-3][0-9A-Fa-f]*$/.test(value)) throw new Error(`STEP: bad binary at ${this.i}`);
      this.i = end + 1;
      return { kind: "binary", value };
    }
    if (c === "(") return { kind: "list", items: this.items() };
    const num = /^[+-]?(\d+\.?\d*(?:E[+-]?\d+)?)/i.exec(this.s.slice(this.i));
    if (num) {
      this.i += num[0].length;
      return { kind: "number", value: Number(num[0]) };
    }
    const type = /^[A-Z][A-Z0-9_]*/i.exec(this.s.slice(this.i));
    if (type) {
      this.i += type[0].length;
      this.ws();
      if (this.s.charAt(this.i) !== "(") throw new Error(`STEP: ${type[0]} without a value`);
      this.i++;
      const inner = this.value();
      this.ws();
      if (this.strictData && this.s.charAt(this.i) !== ")") throw new Error(`STEP: ${type[0]} has no closing parenthesis`);
      this.i++;
      return { kind: "typed", type: type[0].toUpperCase(), value: inner };
    }
    throw new Error(`STEP: unexpected "${c}" at ${this.i}`);
  }

  items(): StepToken[] {
    this.i++;
    const out: StepToken[] = [];
    this.ws();
    if (this.s.charAt(this.i) === ")") {
      this.i++;
      return out;
    }
    for (;;) {
      const value = this.value();
      if (this.retain) out.push(value);
      this.ws();
      const c = this.s.charAt(this.i++);
      if (c === ")") return out;
      if (c !== ",") throw new Error(`STEP: expected , or ) at ${this.i - 1}`);
    }
  }
}

const requiredHeader = ["ISO-10303-21", "HEADER", "FILE_DESCRIPTION", "FILE_NAME", "FILE_SCHEMA", "ENDSEC", "DATA"];

/** Only header declarations may intervene before the single bare DATA marker. */
function advanceHeader(statement: string, index: number): number {
  const record = /^(FILE_DESCRIPTION|FILE_NAME|FILE_SCHEMA|FILE_POPULATION|SECTION_LANGUAGE|SECTION_CONTEXT)\s*(?=\()/.exec(statement);
  if (record) {
    const cursor = new Cursor(statement, true);
    cursor.i = record[0].length;
    cursor.items();
    if (cursor.i !== statement.length) throw new Error("STEP: unexpected data after header declaration");
  }
  const keyword = record?.[1] ?? statement;
  const expected = requiredHeader[index];
  if (keyword === expected && (record || !keyword.startsWith("FILE_"))) return index + 1;
  if (expected === "ENDSEC" && record && ["FILE_POPULATION", "SECTION_LANGUAGE", "SECTION_CONTEXT"].includes(keyword)) return index;
  throw new Error("STEP: unexpected statement before DATA");
}

/** Strict mode requires one exchange and refuses duplicate schema declarations or skipped data statements. */
export function readStep(text: string, strictData = false): StepFile {
  return parseStep(text, strictData);
}

/**
 * A strict projection for readers that don't need geometry. Validate every statement and every STEP id,
 * even when discarding its values. References outside the projection have no target in the returned map.
 */
export function readStepSubset(text: string, retain: (type: string) => boolean): StepFile {
  return parseStep(text, true, retain);
}

function parseStep(text: string, strictData: boolean, retain?: (type: string) => boolean): StepFile {
  const discarded = retain ? new Set<number>() : undefined;
  let schemas: string[] = [];
  const entities = new Map<number, ReadEntity>();
  const head = /^\s*#(\d+)\s*=\s*([A-Z][A-Z0-9_]*)\s*/i;
  let headerIndex = 0;
  let inData = false;
  let endedData = false;
  let endedFile = false;
  for (const statement of statements(text, strictData)) {
    if (endedFile) throw new Error("STEP: extra statement after END-ISO-10303-21");
    if (endedData) {
      if (statement.trim() !== "END-ISO-10303-21") throw new Error("STEP: extra sections after DATA");
      endedFile = true;
      continue;
    }
    if (!inData) {
      if (strictData) headerIndex = advanceHeader(statement.trim(), headerIndex);
      if (statement.trim() === "DATA") inData = true;
      const schema = strictData
        ? /^\s*FILE_SCHEMA\s*\(\s*\(\s*('[^']+'(?:\s*,\s*'[^']+')*)\s*\)\s*\)\s*$/.exec(statement)
        : /^\s*FILE_SCHEMA\s*\(\s*\(([^)]*)\)\s*\)/.exec(statement);
      if (strictData && /^\s*FILE_SCHEMA\b/i.test(statement)) {
        if (!schema) throw new Error("STEP: invalid FILE_SCHEMA");
        if (schemas.length) throw new Error("STEP: repeated FILE_SCHEMA");
      }
      if (schema?.[1]) schemas = [...schema[1].matchAll(/'([^']*)'/g)].map((m) => m[1] ?? "");
      continue;
    }
    const match = head.exec(statement);
    if (!match) {
      if (statement.trim() === "ENDSEC") {
        if (!strictData) return { schemas, entities };
        endedData = true;
      } else if (strictData && statement.trim()) throw new Error("STEP: unreadable statement in DATA");
      continue;
    }
    const type = (match[2] ?? "").toUpperCase();
    const keep = !retain || retain(type);
    const cursor = new Cursor(statement, strictData, keep);
    cursor.i = match[0].length;
    const id = Number(match[1]);
    if (strictData && (statement.charAt(cursor.i) !== "(" || !Number.isSafeInteger(id) || id < 1 || entities.has(id) || discarded?.has(id))) {
      throw new Error(`STEP: invalid or repeated record #${id}`);
    }
    const args = cursor.items();
    cursor.ws();
    if (statement.charAt(cursor.i) === "#") throw new Error(`STEP: expected ; after #${id}`);
    if (strictData && cursor.i !== statement.length) throw new Error(`STEP: unexpected data after #${id}`);
    if (keep) entities.set(id, { id, type, args });
    else discarded?.add(id);
  }
  if (endedFile) return { schemas, entities };
  throw new Error(endedData ? "STEP: missing END-ISO-10303-21;" : inData ? "STEP: DATA section is missing its closing ENDSEC;" : "STEP: no DATA section");
}

/** Rooted entities (they carry a GlobalId first): their GlobalId and Name. */
export function rootedEntities(file: StepFile): ReadonlyArray<{ readonly id: number; readonly type: string; readonly globalId: string; readonly name: string | null }> {
  const out: Array<{ id: number; type: string; globalId: string; name: string | null }> = [];
  const knownSchema = file.schemas.length === 1 && file.schemas[0] === "IFC4X3_ADD2";
  for (const e of file.entities.values()) {
    if (knownSchema && !isRootedEntity(e.type)) continue;
    const first = e.args[0];
    const name = e.args[2];
    if (first?.kind === "string" && /^[0-3][0-9A-Za-z_$]{21}$/.test(first.value)) out.push({ id: e.id, type: e.type, globalId: first.value, name: name?.kind === "string" ? name.value : null });
  }
  return out;
}

/** How many entities of each type. */
export function entityCounts(file: StepFile): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const e of file.entities.values()) out[e.type] = (out[e.type] ?? 0) + 1;
  return out;
}

/** Every `#n` that points at no entity: a broken file. */
export function danglingReferences(file: StepFile): number[] {
  const missing = new Set<number>();
  const walk = (t: StepToken) => {
    if (t.kind === "ref" && !file.entities.has(t.id)) missing.add(t.id);
    else if (t.kind === "list") t.items.forEach(walk);
    else if (t.kind === "typed") walk(t.value);
  };
  for (const e of file.entities.values()) e.args.forEach(walk);
  return [...missing].sort((a, b) => a - b);
}
