/**
 * Batch 15: the part-number grammar. A hardware model string says what the part is in a few short segments: series,
 * function, suffix, trim, finish. This reader splits a string into those segments and says what each one means, in a
 * plain sentence, then writes the paragraph a hardware person would.
 *
 * Roles come from where a segment sits. Meanings come only from the owner's Batch 41 hardware workbook: its office
 * hardware standard, its office function matrix, its hardware sets' lock-function and finish columns, its register
 * of manufacturer models and its product-coverage notes. A segment the workbook doesn't explain is left unread and
 * named, never guessed. Manufacturer and model strings are kept exactly as written.
 */
import { COMPONENTS, FUNCTION_MATRIX, HARDWARE_SETS, MODEL_REGISTER, PRODUCTS } from "./data";
import type { ModelRegisterRow } from "./types";
import { isUnresolved } from "./words";

export type SegmentRole = "manufacturer" | "series" | "function" | "suffix" | "trim" | "finish" | "model" | "size" | "material" | "note";

export interface Segment {
  readonly text: string;
  readonly role: SegmentRole;
  /** What the workbook says it means; null when the workbook doesn't say. */
  readonly meaning: string | null;
  /** What the workbook leaves open about it, where it says so. */
  readonly gap?: string;
  /** Set when the meaning is the workbook's register entry for the model. */
  readonly register?: true;
}

export interface PartReading {
  readonly manufacturer: string;
  readonly model: string;
  /** "part": a part number, read by segment. "basis": a description or basis, not a part number. "none": blank. */
  readonly kind: "part" | "basis" | "none";
  readonly segments: readonly Segment[];
  /** Each segment the workbook doesn't explain, as written. */
  readonly unread: readonly string[];
  /** What the workbook's register says about a model it names (current, legacy, conflict; procurement). */
  readonly flags: readonly string[];
  readonly paragraph: string;
}

interface Fact {
  readonly meaning: string;
  readonly gap?: string;
}

/** Finish codes, as the office standard and the hardware sets' finish columns state them. */
const FINISHES: Readonly<Record<string, Fact>> = {
  "626": { meaning: "satin chrome" },
  "689": { meaning: "aluminum, the office standard's closer finish" },
  "652": { meaning: "the office standard's finish for steel hinges", gap: "the workbook doesn't name the finish" },
  "630": { meaning: "the office standard's finish for stainless plates", gap: "the workbook doesn't name the finish" },
};

/** Lock series, as the office standard's lock platform states them. */
const SERIES = {
  ND: "the Schlage ND series, the office standard's Grade 1 cylindrical lock",
  L9: "the Schlage L Series, the office standard's Grade 1 mortise lock",
} as const;

/** Trim, as the office standard's trim line states it. */
const TRIMS: Readonly<Record<string, Fact>> = {
  RHO: { meaning: "the office standard's trim for cylindrical locks", gap: "the workbook doesn't name the design" },
  "06N": { meaning: "the office standard's trim for mortise locks", gap: "the workbook doesn't name the design" },
  "06B": { meaning: "a mortise trim, as the workbook's F15 lockset component names it", gap: "the workbook doesn't name the design" },
};

/** L Series suffix letters the workbook explains. */
const L_SUFFIXES = {
  P: { meaning: "a cylinder suffix", gap: "the workbook leaves its exact meaning open, as an ordering decision; its F07 storeroom set reads it as a conventional cylinder" },
  EU: { meaning: "electrically unlocked, fail secure", gap: "the exact function and egress need review" },
  EL: { meaning: "electrically locked, fail safe", gap: "the exact function and egress need review" },
} as const satisfies Readonly<Record<string, Fact>>;

/** L Series functions the product-coverage notes describe, beyond the office function matrix. */
const L_FUNCTIONS_NOTED: Readonly<Record<string, Fact>> = {
  "492": { meaning: "an electrified mortise function: outside lever controlled, outside cylinder, inside thumbturn and deadbolt", gap: "no ANSI/BHMA number is stated; EL or EU must be specified when ordering" },
  "485": { meaning: "a faculty or hotel restroom lock with deadbolt", gap: "the workbook flags a conflict with any use of it as an F15 basis" },
};

/** Models outside the register that the office standard names. */
const STANDARD_MODELS: Readonly<Record<string, string>> = {
  TA2714: "a McKinney standard-weight ball-bearing hinge, the office standard's hinge",
  "8400": "an Ives protection plate, the office standard's plate",
};

const MAKERS = ["Von Duprin", "Schlage", "LCN", "McKinney", "Ives", "Allegion"];

export interface FunctionOf {
  readonly use: string;
  readonly ansi: string;
  /** The workbook marks the ANSI/BHMA number as a basis. */
  readonly basis: boolean;
}

/** A hardware set's lock function, read as use and ANSI/BHMA number ("Passage / F75 basis"); null when it names none. */
export function functionOf(lockFunction: string): FunctionOf | null {
  const [, use, ansi, basis] = /^(.+?)\s*\/\s*(F\d+[A-Z]?)(?:\s+(basis))?$/.exec(lockFunction.trim()) ?? [];
  return use !== undefined && ansi !== undefined ? { use, ansi, basis: basis !== undefined } : null;
}

interface FunctionFact {
  readonly use: string;
  readonly defaultUse: string;
  readonly fn: FunctionOf | null;
}

/** ND function codes ("10S") and L function digits ("010"), from the office function matrix and the sets that use them. */
function functionTables(): { nd: Map<string, FunctionFact>; l: Map<string, FunctionFact> } {
  const nd = new Map<string, FunctionFact>();
  const l = new Map<string, FunctionFact>();
  // The first set with this lock model whose function reads as "use / Fnn" (a project set may word it otherwise).
  const ansiOf = (model: string) => HARDWARE_SETS.filter((s) => s.lockModel === model).map((s) => functionOf(s.lockFunction)).find((fn) => fn !== null) ?? null;
  for (const row of FUNCTION_MATRIX) {
    const code = /^ND(\d{2}[A-Z]*)\s/.exec(row.cylindrical)?.[1];
    if (code !== undefined) nd.set(code, { use: row.use, defaultUse: row.defaultUse, fn: ansiOf(row.cylindrical) });
    const digits = /^L9(\d{3})/.exec(row.mortise)?.[1];
    if (digits !== undefined) l.set(digits, { use: row.use, defaultUse: row.defaultUse, fn: ansiOf(row.mortise) });
  }
  return { nd, l };
}

const TABLES = functionTables();

function functionSegment(text: string, fact: FunctionFact | undefined): Segment {
  if (!fact) return { text, role: "function", meaning: null };
  const number = fact.fn ? `, ANSI/BHMA ${fact.fn.ansi}${fact.fn.basis ? " basis" : ""}` : "";
  return { text, role: "function", meaning: `the ${fact.use.toLowerCase()} function${number} (${fact.defaultUse.toLowerCase()})` };
}

/** A table entry by its own key only: text like "constructor" or "toString" never reaches an inherited member. */
function own<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

/** The finish codes in `token` ("626/630"), or null when the workbook doesn't state one of them. */
function knownFinishes(token: string): Segment[] | null {
  const out: Segment[] = [];
  for (const text of token.split("/")) {
    const fact = own(FINISHES, text);
    if (!fact) return null;
    out.push({ text, role: "finish", ...fact });
  }
  return out;
}

function registerRow(token: string): ModelRegisterRow | undefined {
  return MODEL_REGISTER.find((r) => r.model === token);
}

/** "ND10S": the series, then the function code. */
function readNd(token: string): Segment[] {
  const code = token.slice(2);
  return [{ text: "ND", role: "series", meaning: SERIES.ND }, functionSegment(code, TABLES.nd.get(code))];
}

/** "L9050P", "L9492EU": the series, the function digits, then suffix letters. */
function readL(token: string): Segment[] {
  const [, digits, suffixes] = /^L9(\d{3})([A-Z]*)$/.exec(token) ?? [];
  if (digits === undefined || suffixes === undefined) throw new Error(`${token} isn't an L Series lock number.`);
  const out: Segment[] = [{ text: "L9", role: "series", meaning: SERIES.L9 }];
  const noted = own(L_FUNCTIONS_NOTED, digits);
  const listed = TABLES.l.get(digits);
  out.push(listed ? functionSegment(digits, listed) : noted ? { text: digits, role: "function", ...noted } : { text: digits, role: "function", meaning: null });
  let rest = suffixes;
  while (rest !== "") {
    const key = (["EU", "EL", "P"] as const).find((k) => rest.startsWith(k));
    if (!key) {
      out.push({ text: rest, role: "suffix", meaning: null });
      break;
    }
    out.push({ text: key, role: "suffix", ...L_SUFFIXES[key] });
    rest = rest.slice(key.length);
  }
  return out;
}

const CODE_LIKE = /[0-9]|^[A-Z]{2,5}$/;
const PROSE = new Set(["TBD"]);

type Piece = { readonly fixed: Segment } | { readonly raw: string };

/** Cut the known multi-word pieces out first: makers, register models with spaces, sizes, plate material. */
function carve(model: string): Piece[] {
  const spans: { at: number; end: number; seg: Segment }[] = [];
  const take = (re: RegExp, seg: (m: RegExpExecArray) => Segment) => {
    for (let m = re.exec(model); m; m = re.exec(model)) {
      const at = m.index;
      const end = at + m[0].length;
      if (!spans.some((s) => at < s.end && end > s.at)) spans.push({ at, end, seg: seg(m) });
    }
  };
  for (const row of MODEL_REGISTER.filter((r) => /[\s/]/.test(r.model))) {
    const esc = row.model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    take(new RegExp(`(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])`, "g"), () => ({ text: row.model, role: "model", meaning: row.family, register: true }));
  }
  take(/\bVon Duprin\b/g, (m) => ({ text: m[0], role: "manufacturer", meaning: "the manufacturer" }));
  take(/\b\d+(?:\.\d+)?\s?in\.(?:\s+high)?\s+x\s+\d+(?:\.\d+)?\s?in\./g, (m) => ({ text: m[0], role: "size", meaning: "the size" }));
  take(/(?<![\d.])0?\.\d+\s?in\.\s+stainless\b/g, (m) => ({ text: m[0], role: "material", meaning: "the plate's thickness and material" }));
  // A cable's length, written with its unit after the part (CON-192P 192 in.).
  take(/(?<![\w./-])\d+\s?in\.(?!\s*(?:x|high))/g, (m) => ({ text: m[0], role: "size", meaning: "the length" }));
  spans.sort((a, b) => a.at - b.at);
  const out: Piece[] = [];
  let i = 0;
  for (const s of spans) {
    if (s.at > i) out.push({ raw: model.slice(i, s.at) });
    out.push({ fixed: s.seg });
    i = s.end;
  }
  if (i < model.length) out.push({ raw: model.slice(i) });
  return out;
}

function readToken(token: string, after: Segment | undefined): Segment[] {
  if (/^ND\d{2}[A-Z]*$/.test(token)) return readNd(token);
  if (/^L9\d{3}[A-Z]*$/.test(token)) return readL(token);
  if (/^(?:ND|L9)\d.*-/.test(token)) {
    const out: Segment[] = [];
    for (const part of token.split("-").filter(Boolean)) out.push(...readToken(part, out.at(-1) ?? after));
    return out;
  }
  if (MAKERS.includes(token)) return [{ text: token, role: "manufacturer", meaning: "the manufacturer" }];
  const reg = registerRow(token);
  if (reg) return [{ text: token, role: "model", meaning: reg.family, register: true }];
  const std = own(STANDARD_MODELS, token);
  if (std) return [{ text: token, role: "model", meaning: std }];
  const trim = own(TRIMS, token);
  if (trim) return [{ text: token, role: "trim", ...trim }];
  const lockBefore = after && (after.role === "function" || after.role === "suffix");
  if (lockBefore && /^(?:\d{2}[A-Z]?|[A-Z]{2,5})$/.test(token)) return [{ text: token, role: "trim", meaning: null }];
  const finishes = token.includes("/") ? knownFinishes(token) : null;
  if (finishes) return finishes;
  const fin = own(FINISHES, token);
  if (fin) return [{ text: token, role: "finish", ...fin }];
  if (/^\d{3}$/.test(token) && after && (after.role === "trim" || after.role === "function")) return [{ text: token, role: "finish", meaning: null }];
  if (CODE_LIKE.test(token) && !PROSE.has(token)) return [{ text: token, role: "model", meaning: null }];
  return [{ text: token, role: "note", meaning: token }];
}

/** Merge each run of plain words into one note: the workbook's own words about the part. */
function mergeNotes(segs: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segs) {
    const last = out.at(-1);
    if (s.role === "note" && last?.role === "note") out[out.length - 1] = { text: `${last.text} ${s.text}`, role: "note", meaning: `${last.text} ${s.text}` };
    else out.push(s);
  }
  return out;
}

function segmentsOf(model: string): Segment[] {
  const segs: Segment[] = [];
  for (const p of carve(model)) {
    if ("fixed" in p) {
      segs.push(p.fixed);
      continue;
    }
    const tokens = p.raw.split(/[\s,;]+/).filter(Boolean);
    tokens.forEach((token, i) => {
      // "or" before a part number joins two alternatives; it isn't part of a note.
      const next = tokens[i + 1];
      if (token === "or" && next !== undefined && CODE_LIKE.test(next)) return;
      segs.push(...readToken(token, segs.at(-1)));
    });
  }
  return mergeNotes(segs);
}

const isPartSegment = (s: Segment) => s.role !== "note" && s.role !== "manufacturer" && s.meaning !== null && s.role !== "size" && s.role !== "material";

function genericMaker(m: string): boolean {
  return isUnresolved(m) || /\bapproved\b|^none\b|\bmanufacturer\b/i.test(m);
}

function sentence(s: Segment): string {
  if (s.meaning === null) {
    const where = s.role === "trim" || s.role === "finish" || s.role === "function" || s.role === "suffix" ? ` (it sits where the ${s.role} goes)` : "";
    return `The workbook doesn't say what ${s.text} means${where}.`;
  }
  const gap = s.gap ? `; ${s.gap}` : "";
  switch (s.role) {
    case "manufacturer":
      return `${s.text} is the manufacturer.`;
    case "note":
      return `The workbook adds "${s.text}".`;
    case "size":
      return `${s.text} is ${s.meaning ?? "the size"}.`;
    case "material":
      return `${s.text} is the thickness and material.`;
    case "finish":
      return `${s.text} is the finish: ${s.meaning}${gap}.`;
    case "model":
      return s.register ? `${s.text} is in the workbook's register as "${s.meaning}".` : `${s.text} is ${s.meaning}${gap}.`;
    default:
      return `${s.text} is ${s.meaning}${gap}.`;
  }
}

/** A finish field ("689 aluminum basis", "626/630"): its codes, then the workbook's words about them. */
function finishSegments(finish: string): Segment[] {
  const out: Segment[] = [];
  for (const token of finish.split(/[\s,;]+/).filter(Boolean)) {
    const finishes = knownFinishes(token);
    if (finishes) out.push(...finishes);
    else if (/\d/.test(token)) out.push({ text: token, role: "finish", meaning: null });
    else out.push({ text: token, role: "note", meaning: token });
  }
  return mergeNotes(out);
}

export interface ReadOptions {
  /** The part's finish field, read as finish codes. */
  readonly finish?: string;
  /** The workbook's mark on the product claim (e.g. "workbook-reference-unverified"). */
  readonly evidence?: string;
}

const EVIDENCE: Readonly<Record<string, string>> = {
  "workbook-reference-unverified": "The workbook marks this product reference unverified.",
  "not-an-exact-product-reference": "The workbook marks this as not an exact product reference.",
  "generic-basis-not-a-named-product": "The workbook marks this as a generic basis, not a named product.",
};

/**
 * Read a model string. Every segment the workbook explains gets its meaning; every other one is named in `unread` and
 * in the paragraph. A description or basis with no part number in it reads as "basis", and blank reads as "none".
 */
export function readPart(model: string, manufacturer = "", opts: ReadOptions = {}): PartReading {
  const text = model.trim();
  const maker = manufacturer.trim();
  const head = maker && !text.startsWith(maker) ? `${maker} ${text}` : text;
  const tail = opts.evidence && own(EVIDENCE, opts.evidence) ? ` ${own(EVIDENCE, opts.evidence)}` : "";
  if (text === "") return { manufacturer: maker, model, kind: "none", segments: [], unread: [], flags: [], paragraph: `${maker ? `${maker}: ` : ""}no model given.${tail}` };
  let segments = segmentsOf(text);
  const named = segments.some(isPartSegment);
  if (!named && (genericMaker(maker) || isUnresolved(text) || !/\d/.test(text))) {
    const who = maker === "" ? ", and names no manufacturer" : genericMaker(maker) ? `; the manufacturer is given as "${maker}"` : "";
    return { manufacturer: maker, model, kind: "basis", segments: [], unread: [], flags: [], paragraph: `No part number: the workbook gives "${text}" as a basis or description, not a model${who}.${tail}` };
  }
  const finish = opts.finish?.trim() ?? "";
  if (finish !== "" && !segments.some((s) => s.role === "finish")) {
    segments = [...segments, ...finishSegments(finish)];
  }
  // A register model counts whether it read as one model segment or was split into series, function and suffix
  // (an L9080P reads as L9 · 080 · P): match it as a whole token of the text.
  const tokens = new Set(text.toUpperCase().split(/[^A-Z0-9.]+/).filter(Boolean));
  const flags: string[] = [];
  for (const reg of MODEL_REGISTER) {
    if (tokens.has(reg.model.toUpperCase()) || segments.some((s) => s.role === "model" && s.text === reg.model)) flags.push(`${reg.model}: ${reg.standing}; ${reg.procurement}`);
  }
  const models = segments.filter((s) => s.role === "model" || s.role === "series").length;
  const alternatives = models >= 2 && /\bor\b/.test(text) ? " It names alternatives, not one model." : "";
  const unread = segments.filter((s) => s.meaning === null).map((s) => s.text);
  const registerText = flags.length ? ` The workbook's register says ${flags.map((f) => `"${f}"`).join(", ")}.` : "";
  const paragraph = `${head}: ${segments.map(sentence).join(" ")}${alternatives}${registerText}${tail}`;
  return { manufacturer: maker, model, kind: "part", segments, unread, flags, paragraph };
}

export interface LibraryModelString {
  readonly where: string;
  readonly manufacturer: string;
  readonly model: string;
  readonly finish?: string;
  readonly evidence?: string;
}

/** Every manufacturer and model string the library holds, where it sits, for reading one by one. */
export function libraryModelStrings(): LibraryModelString[] {
  const all: LibraryModelString[] = [...modelStringsOfSets(), ...modelStringsOfComponents(), ...MODEL_REGISTER.map((r) => ({ where: `register ${r.model}`, manufacturer: r.manufacturer, model: r.model })), ...PRODUCTS.map((p) => ({ where: `product ${p.code}`, manufacturer: p.manufacturer, model: p.model, finish: p.finish, evidence: p.evidence })), ...FUNCTION_MATRIX.flatMap((r) => [r.cylindrical, r.mortise].map((model) => ({ where: `function matrix ${r.use}`, manufacturer: "Schlage", model })))];
  return all.filter((s) => s.model.trim() !== "");
}

function modelStringsOfSets(): LibraryModelString[] {
  return HARDWARE_SETS.flatMap((s) => [
    { where: `${s.code} lock`, manufacturer: s.lockManufacturer, model: s.lockModel, finish: s.lockFinish },
    { where: `${s.code} hinge`, manufacturer: s.hingeManufacturer, model: s.hingeModel },
    { where: `${s.code} closer`, manufacturer: s.closerManufacturer, model: s.closerModel, finish: s.closerFinish },
    { where: `${s.code} exit device`, manufacturer: "", model: s.exitDevice },
    { where: `${s.code} protection plate`, manufacturer: "", model: s.protectionPlate },
    { where: `${s.code} other hardware`, manufacturer: "", model: s.otherHardware },
  ]);
}

function modelStringsOfComponents(): LibraryModelString[] {
  return COMPONENTS.map((c) => ({ where: `component ${c.code}`, manufacturer: c.manufacturer, model: c.model, finish: c.finish, evidence: c.evidence }));
}

export interface FunctionGroup {
  readonly ansi: string;
  readonly use: string;
  readonly basis: boolean;
  readonly sets: readonly string[];
}

/** The library's hardware sets grouped by ANSI/BHMA function, as their lock-function column states it. */
export function setsByFunction(): FunctionGroup[] {
  const groups = new Map<string, { ansi: string; use: string; basis: boolean; sets: string[] }>();
  for (const s of HARDWARE_SETS) {
    const fn = functionOf(s.lockFunction);
    if (!fn) continue;
    const g = groups.get(fn.ansi) ?? { ansi: fn.ansi, use: fn.use, basis: fn.basis, sets: [] };
    g.sets.push(s.code);
    groups.set(fn.ansi, g);
  }
  return [...groups.values()];
}
