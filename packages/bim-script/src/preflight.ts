import { scriptCodeAtSourceOffsets, scriptDefaultExport, type ScriptValue } from "@permitzip/bim-library";
import type { Measure } from "@permitzip/bim-units";
import { GRAPH_ONLY_COMMAND_TYPES, STRICT_PROVENANCE_NOTE_WORDS } from "./context";
import { ScriptDefinitionError, checkScriptManifest, resolveValues, units } from "./define";
import { NEXT_STEP, parameterValueNext, runValuesNext } from "./next-step";

/**
 * What a run refuses before (or regardless of) what its code does, said
 * from the source before one is spent (bim_check_output). Each check calls
 * the same function as the run and so says the same words:
 *
 * - the manifest `defineScript` declares (`checkScriptManifest`): a
 *   parameter's type, label, choices and bounds;
 * - the values a run with no `values` would use (`resolveValues`): a
 *   default outside its choices or range is a finding, a parameter with no
 *   default is a warning (bim_run_script's `values` can give it);
 * - on a strict-provenance model, a script that edits the model and writes
 *   no Storybook note (`STRICT_PROVENANCE_NOTE_WORDS`): a finding when it
 *   sends an edit command itself, a warning when it only calls kit
 *   functions (some of which only read);
 * - `ctx.params` / `ctx.parameters`, which don't exist: values arrive as
 *   `run(ctx, values)`'s second argument (a warning).
 *
 * The manifest is read from the source only where it is written as plain
 * values (strings, numbers, booleans, arrays, objects, `units.ft(12)`); a
 * part written any other way (a variable, a spread, a computed value) is
 * left for the run to check. Runs no script code.
 */

export interface ScriptPreflightFinding {
  readonly line: number;
  readonly rule: "parameters" | "provenance";
  readonly message: string;
  /** The fix, when one call or argument makes it (the `next` convention). */
  readonly next?: string;
}

export interface ScriptPreflightWarning {
  readonly line: number;
  readonly rule: "parameters" | "provenance";
  readonly message: string;
  /** The fix, when one call or argument makes it (the `next` convention). */
  readonly next?: string;
}

export interface ScriptPreflightOptions {
  /** The model's `settings.strictProvenance`; leave it out when no model is named. */
  readonly strictProvenance?: boolean;
}

export interface ScriptPreflight {
  readonly findings: readonly ScriptPreflightFinding[];
  readonly warnings: readonly ScriptPreflightWarning[];
}

/** A value the reader can't know without running the script. */
const UNKNOWN: unique symbol = Symbol("unknown");
type Literal = ScriptValue | null | undefined | Measure | readonly Literal[] | LiteralObject | typeof UNKNOWN;
interface LiteralObject {
  readonly [key: string]: Literal;
}

/** Where each property of the `defineScript({ ... })` object, and of its `parameters`, starts. */
interface Declared {
  readonly spec: LiteralObject | typeof UNKNOWN;
  readonly at: ReadonlyMap<string, number>;
  readonly parameterAt: ReadonlyMap<string, number>;
  readonly specStart: number;
}

const IDENT = /[A-Za-z_$][\w$]*/y;
const NUMBER = /-?(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)/y;
const UNIT_MAKERS = ["mm", "m", "in", "ft", "ftUS", "acFt"] as const;
const MAX_EVAL_STRING_LEN = 200_000;

/** Reads plain-value literals from a script's source; `code` is the source with comments and string bodies blanked at the same offsets. */
class LiteralReader {
  private readonly source: string;
  private readonly code: string;
  private readonly stringConsts: ReadonlyMap<string, string>;
  constructor(source: string, code: string, stringConsts: ReadonlyMap<string, string> = new Map()) {
    this.source = source;
    this.code = code;
    this.stringConsts = stringConsts;
  }

  ws(i: number): number {
    while (i < this.code.length && /\s/.test(this.code.charAt(i))) i++;
    return i;
  }

  /** The end of a string literal that opens at `i` (`"`, `'` or a template with no `${`). */
  private stringAt(i: number): { value: string | typeof UNKNOWN; end: number } {
    const quote = this.source.charAt(i);
    let out = "";
    let j = i + 1;
    let interpolated = false;
    while (j < this.source.length && this.source[j] !== quote) {
      const c = this.source.charAt(j);
      if (c === "\\") {
        const n = this.source[j + 1] ?? "";
        out += n === "n" ? "\n" : n === "t" ? "\t" : n === "r" ? "\r" : n;
        j += 2;
        continue;
      }
      if (quote === "`" && c === "$" && this.source[j + 1] === "{") interpolated = true;
      out += c;
      j++;
    }
    return { value: interpolated ? UNKNOWN : out, end: j + 1 };
  }

  /** Skips one expression: to the next `,`, `;` or closing bracket at this depth. */
  skip(i: number, stopAtSemicolon = false): number {
    let depth = 0;
    for (; i < this.code.length; i++) {
      const c = this.code[i];
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") {
        if (depth === 0) return i;
        depth--;
      } else if ((c === "," || (stopAtSemicolon && c === ";")) && depth === 0) return i;
      else if ((c === '"' || c === "'" || c === "`") && this.source[i] === c) i = this.stringAt(i).end - 1;
    }
    return i;
  }

  /** Evaluates postfix `.repeat(n)` on a string literal or `.join(sep)` on a string-literal array. */
  private stringPostfix(value: Literal, i: number): { value: Literal; end: number } {
    let cur = value;
    let j = i;
    while (true) {
      const next = this.ws(j);
      if (this.code[next] !== ".") break;
      const propAt = this.ws(next + 1);
      IDENT.lastIndex = propAt;
      const method = IDENT.exec(this.code)?.[0];
      if (!method) break;
      const open = this.ws(propAt + method.length);
      if (this.code[open] !== "(") break;
      const argAt = this.ws(open + 1);
      if (method === "join" && Array.isArray(cur) && cur.every((item): item is string => typeof item === "string")) {
        let sep = ",";
        let closeAt = argAt;
        if (this.code[argAt] !== ")") {
          const arg = this.primary(argAt);
          if (typeof arg.value !== "string") break;
          sep = arg.value;
          closeAt = this.ws(arg.end);
        }
        if (this.code[closeAt] !== ")") break;
        const joined = cur.join(sep);
        if (joined.length > MAX_EVAL_STRING_LEN) return { value: UNKNOWN, end: closeAt + 1 };
        cur = joined;
        j = closeAt + 1;
        continue;
      }
      if (method === "repeat" && typeof cur === "string") {
        NUMBER.lastIndex = argAt;
        const num = NUMBER.exec(this.code);
        if (!num || num[0] === "-") break;
        const count = Number(num[0].replace(/_/g, ""));
        const closeAt = this.ws(argAt + num[0].length);
        if (!Number.isInteger(count) || count < 0 || this.code[closeAt] !== ")") break;
        if (cur.length === 0 || count === 0) cur = "";
        else {
          const bounded = Math.min(count, Math.ceil(1000 / cur.length));
          cur = cur.length * count <= MAX_EVAL_STRING_LEN ? cur.repeat(count) : cur.repeat(bounded);
        }
        j = closeAt + 1;
        continue;
      }
      break;
    }
    return { value: cur, end: j };
  }

  /** A primary value (literal, string const, array, object, `units.*`), plus string `.join`/`.repeat` postfix. */
  private primary(i: number, keys?: Map<string, number>): { value: Literal; end: number } {
    i = this.ws(i);
    const c = this.code[i];
    if (c === "{") return this.object(i, keys);
    if (c === "[") {
      const arr = this.arrayRaw(i);
      return this.stringPostfix(arr.value, arr.end);
    }
    if (c === '"' || c === "'" || c === "`") {
      const s = this.stringAt(i);
      return this.stringPostfix(s.value, s.end);
    }
    NUMBER.lastIndex = i;
    const num = NUMBER.exec(this.code);
    if (num && num[0] !== "-") {
      const n = Number(num[0].replace(/_/g, ""));
      if (Number.isFinite(n)) return { value: n, end: i + num[0].length };
    }
    IDENT.lastIndex = i;
    const id = IDENT.exec(this.code);
    if (id) {
      const word = id[0];
      const end = i + word.length;
      if (word === "true" || word === "false") return { value: word === "true", end };
      if (word === "null") return { value: null, end };
      if (word === "undefined") return { value: undefined, end };
      // units.ft(12): a measure, made by the kit's own `units`.
      const call = /^\s*\.\s*([A-Za-z_$][\w$]*)\s*\(\s*(-?[\d.eE_+-]+)\s*\)/.exec(this.code.slice(end, end + 80));
      const maker = UNIT_MAKERS.find((name) => name === call?.[1]);
      const given = call?.[2];
      if (word === "units" && call && given !== undefined && maker) {
        const n = Number(given.replace(/_/g, ""));
        if (Number.isFinite(n)) return { value: units[maker](n), end: end + call[0].length };
      }
      const resolved = this.stringConsts.get(word);
      if (resolved !== undefined) {
        return this.stringPostfix(resolved, end);
      }
      return { value: UNKNOWN, end };
    }
    return { value: UNKNOWN, end: i };
  }

  /** A value ends at `,`, `;` (when allowed) or a closing bracket; anything else after it (`* 2`, `?.x`) makes it an expression the reader doesn't evaluate. */
  private finish(value: Literal, i: number, allowSemicolon = false): { value: Literal; end: number } {
    let cur = value;
    let j = this.ws(i);
    while (typeof cur === "string" && this.code[j] === "+" && this.code[j + 1] !== "+") {
      const rhs = this.primary(j + 1);
      if (typeof rhs.value !== "string" || cur.length + rhs.value.length > MAX_EVAL_STRING_LEN) {
        return { value: UNKNOWN, end: this.skip(j, allowSemicolon) };
      }
      cur += rhs.value;
      j = this.ws(rhs.end);
    }
    const asConst = /^as\s+const\b/.exec(this.code.slice(j, j + 12));
    if (asConst) j = this.ws(j + asConst[0].length);
    const c = this.code[j];
    if (c === "," || c === "}" || c === "]" || c === ")" || (allowSemicolon && c === ";") || c === undefined) return { value: cur, end: j };
    return { value: UNKNOWN, end: this.skip(j, allowSemicolon) };
  }

  value(i: number, keys?: Map<string, number>, allowSemicolon = false): { value: Literal; end: number } {
    const first = this.primary(i, keys);
    if (first.value === UNKNOWN) return { value: UNKNOWN, end: this.skip(first.end, allowSemicolon) };
    return this.finish(first.value, first.end, allowSemicolon);
  }

  private arrayRaw(i: number): { value: Literal; end: number } {
    const out: Literal[] = [];
    let known = true;
    let j = this.ws(i + 1);
    while (j < this.code.length && this.code[j] !== "]") {
      if (this.code.startsWith("...", j)) {
        known = false;
        j = this.skip(j + 3);
      } else {
        const v = this.value(j);
        out.push(v.value);
        j = v.end;
      }
      j = this.ws(j);
      if (this.code[j] === ",") j = this.ws(j + 1);
      else if (this.code[j] !== "]") return { value: UNKNOWN, end: this.skip(j) };
    }
    return { value: known ? out : UNKNOWN, end: j + 1 };
  }

  private object(i: number, keys?: Map<string, number>): { value: Literal; end: number } {
    const out: Record<string, Literal> = {};
    let known = true;
    let j = this.ws(i + 1);
    while (j < this.code.length && this.code[j] !== "}") {
      const keyAt = j;
      let key: string | null = null;
      if (this.code.startsWith("...", j)) {
        known = false;
        j = this.skip(j + 3);
      } else {
        const c = this.code[j];
        if (c === '"' || c === "'") {
          const s = this.stringAt(j);
          key = typeof s.value === "string" ? s.value : null;
          j = s.end;
        } else {
          IDENT.lastIndex = j;
          const id = IDENT.exec(this.code);
          NUMBER.lastIndex = j;
          const num = id ? null : NUMBER.exec(this.code);
          if (id) key = id[0];
          else if (num) key = String(Number(num[0]));
          j += id ? id[0].length : num ? num[0].length : 0;
        }
        j = this.ws(j);
        if (key !== null && this.code[j] === ":") {
          const v = this.value(j + 1);
          out[key] = v.value;
          keys?.set(key, keyAt);
          j = v.end;
        } else {
          // A method (`run(ctx) { ... }`), a shorthand (`{ kind }`), a getter or a computed key: not a plain value.
          if (key !== null) {
            out[key] = UNKNOWN;
            keys?.set(key, keyAt);
          } else known = false;
          j = this.skip(j);
        }
      }
      j = this.ws(j);
      if (this.code[j] === ",") j = this.ws(j + 1);
      else if (this.code[j] !== "}") return { value: UNKNOWN, end: this.skip(j) };
    }
    return { value: known ? out : UNKNOWN, end: j + 1 };
  }
}

/** Top-level `const NAME = <string literal / join / concat>` bindings before `export default defineScript`. */
function topLevelStringConsts(source: string, code: string, limit: number): Map<string, string> {
  const consts = new Map<string, string>();
  let depth = 0;
  for (let i = 0; i < limit; i++) {
    const c = code[i];
    if (c === "{" || c === "[" || c === "(") { depth++; continue; }
    if (c === "}" || c === "]" || c === ")") { depth = Math.max(0, depth - 1); continue; }
    if (depth !== 0) continue;
    if (code.startsWith("const", i) && (i === 0 || !/[\w$]/.test(code[i - 1] ?? "")) && /\s/.test(code[i + 5] ?? "")) {
      const reader = new LiteralReader(source, code, consts);
      const nameAt = reader.ws(i + 5);
      IDENT.lastIndex = nameAt;
      const nameMatch = IDENT.exec(code);
      if (!nameMatch) continue;
      let eqAt = reader.ws(nameAt + nameMatch[0].length);
      // Optional type annotation: `const TABLE: string = ...`
      if (code[eqAt] === ":") {
        while (eqAt < limit && code[eqAt] !== "=" && code[eqAt] !== ";" && code[eqAt] !== "\n") eqAt++;
      }
      if (code[eqAt] !== "=" || code[eqAt + 1] === "=") continue;
      const val = reader.value(eqAt + 1, undefined, true);
      if (typeof val.value === "string") consts.set(nameMatch[0], val.value);
      i = Math.max(i, val.end - 1);
    }
  }
  return consts;
}

function isObject(v: Literal): v is LiteralObject {
  return v !== null && typeof v === "object" && !Array.isArray(v) && !("kind" in v && "value" in v && Object.keys(v).length === 2 && typeof v.value === "number");
}

/** Every value inside is known (no variable, spread or call). */
function known(v: Literal): boolean {
  if (v === UNKNOWN) return false;
  if (Array.isArray(v)) return v.every(known);
  if (v !== null && typeof v === "object") return Object.values(v as LiteralObject).every(known);
  return true;
}

/** The object `export default defineScript({ ... })` is given, read as plain values where it is written as them. */
function declaredSpec(source: string, code: string): Declared | null {
  const binding = scriptDefaultExport(source);
  if (!binding?.definesScript) return null;
  const open = code.indexOf("(", binding.defaultAt);
  if (open < 0) return null;
  const stringConsts = topLevelStringConsts(source, code, binding.exportAt);
  const reader = new LiteralReader(source, code, stringConsts);
  const specStart = reader.ws(open + 1);
  if (code[specStart] !== "{") return null;
  const at = new Map<string, number>();
  const spec = reader.value(specStart, at).value;
  const parameterAt = new Map<string, number>();
  const paramsAt = at.get("parameters");
  if (paramsAt !== undefined) {
    // Read the parameters again, now noting where each one starts.
    const j = reader.ws(code.indexOf(":", paramsAt) + 1);
    if (code[j] === "{") reader.value(j, parameterAt);
  }
  return { spec: isObject(spec) ? spec : UNKNOWN, at, parameterAt, specStart };
}

/**
 * The manifest a run would check, from the plain values the source declares:
 * parameters with unreadable fields still have their known fields checked (so
 * e.g. maxLength > 400 isn't hidden by a computed default), while skipping
 * default resolution for those parameters.
 */
function manifestSpec(spec: LiteralObject): { kind: unknown; parameters: unknown; presets: unknown; reads: unknown; skipped: readonly string[] } | null {
  const params = spec.parameters;
  if (params === UNKNOWN) return null;
  // A kind the script doesn't write as a word is lint's to say ("doesn't say its kind"), not said twice.
  const kind = typeof spec.kind === "string" ? spec.kind : "layout";
  const presets = spec.presets !== undefined && known(spec.presets) ? spec.presets : [];
  const reads = spec.reads !== undefined && known(spec.reads) ? spec.reads : {};
  if (params !== undefined && !isObject(params)) return { kind, parameters: params, presets, reads, skipped: [] };
  const parameters: Record<string, unknown> = {};
  const skipped: string[] = [];
  for (const [name, decl] of Object.entries(params ?? {})) {
    if (known(decl)) {
      parameters[name] = decl;
    } else if (isObject(decl) && known(decl.type) && known(decl.label) && (decl.choices === undefined || known(decl.choices)) && (decl.kind === undefined || known(decl.kind)) && (decl.unit === undefined || known(decl.unit))) {
      // Keep every statically-known field (such as maxLength or default) so manifest limits are still checked;
      // mark skipped so resolveValues does not falsely warn that an unreadable default is missing.
      const partial: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(decl)) if (known(v)) partial[k] = v;
      parameters[name] = partial;
      skipped.push(name);
    } else {
      skipped.push(name);
    }
  }
  return { kind, parameters, presets, reads, skipped };
}

function lineAt(source: string, index: number): number {
  return source.slice(0, Math.max(0, index)).split("\n").length;
}

/** The line a manifest issue is about: its parameter's, else its property's, else the defineScript line. */
function issueLine(source: string, declared: Declared, path: readonly PropertyKey[]): number {
  if (path[0] === "parameters" && typeof path[1] === "string") {
    const p = declared.parameterAt.get(path[1]);
    if (p !== undefined) return lineAt(source, p);
  }
  const top = typeof path[0] === "string" ? declared.at.get(path[0]) : undefined;
  return lineAt(source, top ?? declared.specStart);
}

const CTX_PARAMS = /\b([A-Za-z_$][\w$]*)\s*\.\s*(params|parameters)\b/g;

/** The name `run` gives its first argument (`ctx` unless the script calls it something else). */
function contextName(code: string): string {
  return /\brun\s*(?::\s*(?:async\s*)?(?:function\s*)?)?\(\s*([A-Za-z_$][\w$]*)/.exec(code)?.[1] ?? "ctx";
}

function valuesName(code: string): string {
  return /\brun\s*(?::\s*(?:async\s*)?(?:function\s*)?)?\(\s*[A-Za-z_$][\w$]*\s*(?::[^,)]*)?,\s*([A-Za-z_$][\w$]*)/.exec(code)?.[1] ?? "values";
}

function contextParamWarnings(source: string, code: string): ScriptPreflightWarning[] {
  const ctx = contextName(code);
  const values = valuesName(code);
  const out: ScriptPreflightWarning[] = [];
  const seen = new Set<string>();
  for (const m of code.matchAll(CTX_PARAMS)) {
    if (m[1] !== ctx || (m.index > 0 && code[m.index - 1] === ".")) continue;
    const line = lineAt(source, m.index);
    const key = `${line}:${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      line,
      rule: "parameters",
      message: `Line ${line} reads ${ctx}.${m[2]}, which is undefined: the script context has no parameters. A script's parameter values arrive as run's second argument: run(${ctx}, ${values}) { ... ${values}.width ... }.`,
      next: runValuesNext(ctx, values),
    });
  }
  return out;
}

/** A Storybook note the run counts: a publicNote anywhere (ctx.note or defineScript's notes), a decision recorded or superseded, or a note whose words the source doesn't show. */
function writesStorybook(code: string, ctx: string): boolean {
  if (/\bpublicNote\b/.test(code)) return true;
  if (/\bdecisions\s*\.\s*(record|supersede)\s*\(/.test(code)) return true;
  const note = new RegExp(String.raw`(?<![\w$.])${ctx.replace(/\$/g, "\\$")}\s*\.\s*note\s*\(\s*([^\s{)])`).exec(code);
  return note !== null;
}

/** A call that may edit: the run's words, and that they apply only if it does. */
function mayEditWarning(line: number): ScriptPreflightWarning {
  return { line, rule: "provenance", message: `${STRICT_PROVENANCE_NOTE_WORDS} (This model has strict provenance on: if line ${line} edits the model, the run stops with these words.)`, next: NEXT_STEP.storybookNote };
}

function provenanceChecks(source: string, code: string, kind: unknown): { findings: ScriptPreflightFinding[]; warnings: ScriptPreflightWarning[] } {
  const none = { findings: [], warnings: [] };
  if (kind === "part") return none;
  const ctx = contextName(code);
  if (writesStorybook(code, ctx)) return none;
  // An edit command the script sends itself: a run that reaches it is refused.
  const escaped = ctx.replace(/\$/g, "\\$");
  for (const m of source.matchAll(new RegExp(String.raw`(?<![\w$.])${escaped}\s*\.\s*edit\s*\(\s*\{\s*type\s*:\s*["']([A-Za-z_]+)["']`, "g"))) {
    const type = m[1];
    if (code[m.index] !== source[m.index] || (type !== undefined && GRAPH_ONLY_COMMAND_TYPES.has(type))) continue;
    const line = lineAt(source, m.index);
    return { findings: [{ line, rule: "provenance", message: STRICT_PROVENANCE_NOTE_WORDS, next: NEXT_STEP.storybookNote }], warnings: [] };
  }
  // A kit call may edit the model or only read it; which one isn't known until it runs.
  const kitCall = /(?<![\w$.])(?!units\b|branches\b)([a-z][A-Za-z]*)\s*\.\s*[A-Za-z_$][\w$]*\s*\(\s*([A-Za-z_$][\w$]*)/g;
  for (const m of code.matchAll(kitCall)) {
    if (m[2] !== ctx || m[1] === ctx) continue;
    const line = lineAt(source, m.index);
    return { findings: [], warnings: [mayEditWarning(line)] };
  }
  const anyEdit = new RegExp(String.raw`(?<![\w$.])${escaped}\s*\.\s*edit\s*\(`).exec(code);
  if (anyEdit) {
    return { findings: [], warnings: [mayEditWarning(lineAt(source, anyEdit.index))] };
  }
  return none;
}

/**
 * What a run would refuse, said from the source before one is spent: the
 * declared manifest, the values a run without `values` uses and, on a model
 * with strict provenance, a Storybook note for a script that edits.
 */
export function scriptPreflight(source: string, options: ScriptPreflightOptions = {}): ScriptPreflight {
  const findings: ScriptPreflightFinding[] = [];
  const warnings: ScriptPreflightWarning[] = [];
  if (typeof source !== "string" || source.length === 0) return { findings, warnings };
  const code = scriptCodeAtSourceOffsets(source);
  let kind: unknown;
  let declared: Declared | null = null;
  try {
    declared = declaredSpec(source, code);
  } catch {
    declared = null;
  }
  if (declared && declared.spec !== UNKNOWN) {
    kind = declared.spec.kind;
    const spec = manifestSpec(declared.spec);
    if (spec) {
      const checked = checkScriptManifest(spec);
      if (!checked.ok) {
        const first = checked.issues[0];
        findings.push({ line: issueLine(source, declared, first?.path ?? []), rule: "parameters", message: checked.message });
      } else {
        const skippedSet = new Set(spec.skipped);
        const checkableParams = Object.fromEntries(Object.entries(checked.manifest.parameters).filter(([name]) => !skippedSet.has(name)));
        const manifestForValues = skippedSet.size === 0 ? checked.manifest : { ...checked.manifest, parameters: checkableParams };
        try {
          resolveValues(manifestForValues, {});
        } catch (err) {
          if (!(err instanceof ScriptDefinitionError)) throw err;
          const name = Object.keys(manifestForValues.parameters).find((n) => err.message.includes(`(${n})`));
          const line = name !== undefined ? issueLine(source, declared, ["parameters", name]) : lineAt(source, declared.specStart);
          if (/needs a value: it has no default\.?$/.test(err.message)) {
            warnings.push({ line, rule: "parameters", message: `${err.message} Give it in bim_run_script's values, or give it a default.`, ...(name !== undefined ? { next: parameterValueNext(name) } : {}) });
          } else findings.push({ line, rule: "parameters", message: err.message });
        }
      }
    }
  }
  warnings.push(...contextParamWarnings(source, code));
  if (options.strictProvenance === true) {
    const p = provenanceChecks(source, code, kind);
    findings.push(...p.findings);
    warnings.push(...p.warnings);
  }
  return { findings: findings.sort((a, b) => a.line - b.line), warnings: warnings.sort((a, b) => a.line - b.line) };
}
