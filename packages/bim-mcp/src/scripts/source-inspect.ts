/**
 * Pure, host-independent script source inspection primitives (Apache-2.0).
 *
 * Supports bounded numbered-line slicing, ReDoS-guarded grep with merged
 * context hunks, error line extraction, and compact ±5-line error /
 * replacement-failure excerpts so agents can inspect and patch large scripts
 * by `script_id` without resending full source.
 */

export const MAX_SLICE_LINES = 120;
export const DEFAULT_GREP_CONTEXT = 2;
export const MAX_GREP_CONTEXT = 5;
export const MAX_GREP_MATCHES = 30;
export const MAX_GREP_PATTERN_CHARS = 200;
export const DEFAULT_EXCERPT_RADIUS = 5;

const MAX_EXCERPT_LINE_CHARS = 500;
const MAX_AMBIGUOUS_EXCERPT_OCCURRENCES = 3;
const MAX_SAFE_REGEX_LINE_CHARS = 20_000;
const MAX_REGEX_QUANTIFIERS = 8;
const MAX_REGEX_NESTING = 4;
const MAX_REGEX_BOUNDED_REPEAT = 99;

export interface ScriptSourceRange {
  readonly start: number;
  readonly end?: number | undefined;
}

export interface ScriptSourceSlice {
  readonly total_lines: number;
  readonly start: number;
  readonly end: number;
  readonly truncated: boolean;
  readonly content: string;
}

export interface ScriptGrepHunk {
  readonly start: number;
  readonly end: number;
  readonly match_lines: readonly number[];
  readonly content: string;
}

export interface ScriptGrepResult {
  readonly pattern: string;
  readonly mode: "regex" | "literal";
  readonly total_lines: number;
  readonly match_count: number;
  readonly shown_matches: number;
  readonly truncated: boolean;
  readonly hunks: readonly ScriptGrepHunk[];
  readonly content: string;
}

function splitSourceLines(source: string): string[] {
  if (typeof source !== "string" || source.length === 0) return [];
  return source.split(/\r?\n/);
}

function clipExcerptLine(line: string): string {
  if (typeof line !== "string") return "";
  if (line.length <= MAX_EXCERPT_LINE_CHARS) return line;
  return `${line.slice(0, MAX_EXCERPT_LINE_CHARS)}… (${line.length - MAX_EXCERPT_LINE_CHARS} chars cut)`;
}

/** Formats lines with 1-indexed `12| ...` prefixes starting at `startLine`. */
export function formatNumberedLines(lines: readonly string[], startLine = 1): string {
  const base = Math.max(1, Math.floor(startLine));
  return lines.map((line, i) => `${base + i}| ${line}`).join("\n");
}

/**
 * Slices a 1-indexed line range from `source`, capped at `MAX_SLICE_LINES` (120)
 * lines per read so large scripts never dump unbounded text into context.
 */
export function sliceScriptSource(source: string, range: ScriptSourceRange): ScriptSourceSlice {
  const all = splitSourceLines(source);
  const total = all.length;
  const start = Math.max(1, Math.floor(range.start));
  if (total === 0) {
    return { total_lines: 0, start: 1, end: 0, truncated: false, content: "" };
  }
  if (start > total) {
    return { total_lines: total, start, end: total, truncated: false, content: "" };
  }
  const requestedEnd =
    range.end !== undefined ? Math.min(total, Math.max(start, Math.floor(range.end))) : total;
  const maxEnd = Math.min(total, start + MAX_SLICE_LINES - 1);
  const end = Math.min(requestedEnd, maxEnd);
  const truncated = requestedEnd > maxEnd;
  const content = formatNumberedLines(all.slice(start - 1, end), start);
  return { total_lines: total, start, end, truncated, content };
}

/**
 * Conservative static ReDoS guard for user/agent-supplied grep patterns.
 * Rejects overlong patterns, backreferences, lookarounds, large bounded
 * repetitions, nested quantifiers, quantified alternations, and excessive
 * wildcard chaining so grep never stalls on pathological regexes.
 */
export function isSafeRegexPattern(pattern: string): boolean {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > MAX_GREP_PATTERN_CHARS) return false;
  if (/\\[1-9]|\\k</.test(pattern)) return false;
  if (/\(\?[=!<]/.test(pattern)) return false;

  interface GroupState {
    hasQuantifier: boolean;
    hasAlternation: boolean;
  }

  const stack: GroupState[] = [];
  let inCharClass = false;
  let quantifiers = 0;
  let unboundedWildcards = 0;

  const isQuantifierChar = (ch: string | undefined): boolean =>
    ch === "*" || ch === "+" || ch === "?" || ch === "{";

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern.charAt(i);
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (inCharClass) {
      if (ch === "]") inCharClass = false;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      continue;
    }
    if (ch === "(") {
      if (stack.length >= MAX_REGEX_NESTING) return false;
      stack.push({ hasQuantifier: false, hasAlternation: false });
      continue;
    }
    if (ch === "|") {
      const top = stack[stack.length - 1];
      if (top) top.hasAlternation = true;
      continue;
    }
    if (ch === ")") {
      const closed = stack.pop();
      if (!closed) return false;
      const next = pattern[i + 1];
      const groupQuantified = isQuantifierChar(next);
      if (groupQuantified && (closed.hasQuantifier || closed.hasAlternation)) {
        return false;
      }
      const parent = stack[stack.length - 1];
      if (parent) {
        if (closed.hasQuantifier || groupQuantified) parent.hasQuantifier = true;
        if (closed.hasAlternation) parent.hasAlternation = true;
      }
      continue;
    }
    if (ch === "*" || ch === "+" || ch === "{") {
      // Reject adjacent stacking like `++`, `*+`, `+*`, `**` (lazy `?` is allowed).
      const prev = i > 0 ? pattern[i - 1] : undefined;
      if (prev === "*" || prev === "+" || prev === "?") return false;

      if (ch === "{") {
        const tail = pattern.slice(i);
        const match = /^\{(\d+)(?:,(\d*))?\}/.exec(tail);
        if (match) {
          const min = Number(match[1]);
          const max = match[2] !== undefined && match[2].length > 0 ? Number(match[2]) : undefined;
          if (min > MAX_REGEX_BOUNDED_REPEAT || (max !== undefined && max > MAX_REGEX_BOUNDED_REPEAT)) {
            return false;
          }
          i += match[0].length - 1;
        }
      }

      if (prev === "." && (ch === "*" || ch === "+")) {
        unboundedWildcards += 1;
        if (unboundedWildcards >= 3) return false;
      }

      quantifiers += 1;
      if (quantifiers > MAX_REGEX_QUANTIFIERS) return false;
      const top = stack[stack.length - 1];
      if (top) top.hasQuantifier = true;
    }
  }

  return stack.length === 0 && !inCharClass;
}

function compileGrepMatcher(pattern: string): { readonly mode: "regex" | "literal"; readonly test: (line: string) => boolean } {
  const needleLower = pattern.toLowerCase();
  const literalTest = (line: string): boolean => line.toLowerCase().includes(needleLower);

  if (!isSafeRegexPattern(pattern)) {
    return { mode: "literal", test: literalTest };
  }
  try {
    const regex = new RegExp(pattern, "i");
    return {
      mode: "regex",
      test: (line: string): boolean =>
        line.length > MAX_SAFE_REGEX_LINE_CHARS ? literalTest(line) : regex.test(line),
    };
  } catch {
    return { mode: "literal", test: literalTest };
  }
}

interface LineInterval {
  start: number;
  end: number;
  matches: number[];
}

function mergeMatchHunks(
  allLines: readonly string[],
  matchLines: readonly number[],
  context: number,
  clipLines: boolean,
): ScriptGrepHunk[] {
  const total = allLines.length;
  const intervals: LineInterval[] = [];
  for (const lineNum of matchLines) {
    const start = Math.max(1, lineNum - context);
    const end = Math.min(total, lineNum + context);
    const prev = intervals[intervals.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
      prev.matches.push(lineNum);
    } else {
      intervals.push({ start, end, matches: [lineNum] });
    }
  }
  return intervals.map((iv) => {
    const matchSet = new Set(iv.matches);
    const rows: string[] = [];
    for (let n = iv.start; n <= iv.end; n++) {
      const raw = allLines[n - 1] ?? "";
      const shown = clipLines ? clipExcerptLine(raw) : raw;
      rows.push(`${matchSet.has(n) ? "> " : "  "}${n}| ${shown}`);
    }
    return {
      start: iv.start,
      end: iv.end,
      match_lines: iv.matches,
      content: rows.join("\n"),
    };
  });
}

/**
 * Searches `source` line-by-line with a ReDoS-guarded regex (falling back
 * cleanly to case-insensitive literal substring search on invalid or complex
 * patterns), returning up to `MAX_GREP_MATCHES` (30) matching lines grouped
 * into merged context hunks (`context` defaults to 2, capped at 5).
 */
export function grepScriptSource(
  source: string,
  pattern: string,
  context = DEFAULT_GREP_CONTEXT,
): ScriptGrepResult {
  const all = splitSourceLines(source);
  const total = all.length;
  const ctx = Math.max(0, Math.min(MAX_GREP_CONTEXT, Math.floor(context)));
  if (typeof pattern !== "string" || pattern.length === 0 || total === 0) {
    return {
      pattern: typeof pattern === "string" ? pattern : "",
      mode: "literal",
      total_lines: total,
      match_count: 0,
      shown_matches: 0,
      truncated: false,
      hunks: [],
      content: "",
    };
  }
  const matcher = compileGrepMatcher(pattern);
  const matched: number[] = [];
  for (const [i, line] of all.entries()) {
    if (matcher.test(line)) matched.push(i + 1);
  }
  const kept = matched.slice(0, MAX_GREP_MATCHES);
  const hunks = mergeMatchHunks(all, kept, ctx, false);
  return {
    pattern,
    mode: matcher.mode,
    total_lines: total,
    match_count: matched.length,
    shown_matches: kept.length,
    truncated: matched.length > MAX_GREP_MATCHES,
    hunks,
    content: hunks.map((h) => h.content).join("\n--\n"),
  };
}

/**
 * Extracts a 1-indexed line number from JS/TS/esbuild/runner error messages
 * (`Line 23:`, `line 23`, `script.ts:23:5`, `<anonymous>:23:5`, `:23:5`).
 * Avoids false matches on ISO timestamps such as `12:34:56`.
 */
export function extractErrorLineNumber(message: string): number | null {
  if (typeof message !== "string" || !message) return null;
  const lineWord = /\bline\s+(\d+)\b/i.exec(message);
  if (lineWord?.[1]) {
    const n = Number(lineWord[1]);
    if (Number.isSafeInteger(n) && n >= 1) return n;
  }
  const fileLineCol = /(?:(?:\.[cm]?[jt]sx?|<anonymous>|eval|script|stdin|vm)\s*:\s*(\d+)(?::\d+)?|(?<!\d):(\d+):\d+(?!\d))/i.exec(message);
  const raw = fileLineCol?.[1] ?? fileLineCol?.[2];
  if (raw) {
    const n = Number(raw);
    if (Number.isSafeInteger(n) && n >= 1) return n;
  }
  return null;
}

/**
 * Builds a compact ±`radius`-line numbered excerpt around 1-indexed `line`,
 * marking the target line with `> 23| ...`. Returns `null` when the line is
 * out of range or `source` is empty.
 */
export function buildLineExcerpt(
  source: string,
  line: number,
  radius = DEFAULT_EXCERPT_RADIUS,
): string | null {
  if (!Number.isInteger(line) || line < 1) return null;
  const all = splitSourceLines(source);
  if (all.length === 0) return null;
  if (line > all.length + 1) return null;
  const target = Math.min(line, all.length);
  const r = Math.max(0, Math.min(20, Math.floor(radius)));
  const start = Math.max(1, target - r);
  const end = Math.min(all.length, target + r);
  const rows: string[] = [];
  for (let n = start; n <= end; n++) {
    rows.push(`${n === target ? "> " : "  "}${n}| ${clipExcerptLine(all[n - 1] ?? "")}`);
  }
  return rows.join("\n");
}

function bestCandidateLine(allLines: readonly string[], failedOld: string): number | null {
  if (typeof failedOld !== "string" || failedOld.length === 0) return null;
  const firstNonEmpty = failedOld
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstNonEmpty) return null;

  // Pass 1: collapsed-whitespace case-insensitive match on the first non-empty line.
  const normalizedTarget = firstNonEmpty.replace(/\s+/g, " ").toLowerCase();
  if (normalizedTarget.length >= 3) {
    for (let i = 0; i < allLines.length; i++) {
      const line = allLines[i];
      if (typeof line !== "string") continue;
      const normalizedLine = line.replace(/\s+/g, " ").trim().toLowerCase();
      if (normalizedLine.includes(normalizedTarget)) return i + 1;
    }
  }

  // Pass 2: token-overlap scoring so small typos / spacing mismatches land near the right line.
  const idTokens = failedOld.match(/[A-Za-z_]\w{2,}/g) ?? [];
  const rawTokens = idTokens.length > 0 ? idTokens : (failedOld.match(/\d+/g) ?? []);
  const tokens = Array.from(new Set(rawTokens.map((t) => t.toLowerCase()))).slice(0, 12);
  if (tokens.length === 0) return null;

  let bestLine: number | null = null;
  let bestScore = 0;
  for (const [i, line] of allLines.entries()) {
    const lower = line.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (lower.includes(tok)) score += tok.length;
    }
    if (score > bestScore) {
      bestScore = score;
      bestLine = i + 1;
    }
  }
  return bestLine;
}

/**
 * Builds a focused ±`radius`-line excerpt for a failed `replace: [{ old, new }]`:
 * - When `matchedLines` is non-empty (ambiguous match), shows merged hunks around
 *   the first occurrences so the caller can add surrounding context.
 * - Otherwise locates the best candidate line matching `failedOld` (or falls
 *   back to the top of the script).
 */
export function buildReplaceFailedExcerpt(
  source: string,
  failedOld: string,
  matchedLines?: readonly number[],
  radius = DEFAULT_EXCERPT_RADIUS,
): string {
  const all = splitSourceLines(source);
  if (all.length === 0) return "";
  const r = Math.max(0, Math.min(20, Math.floor(radius)));

  const validMatches = (matchedLines ?? [])
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= all.length)
    .slice(0, MAX_AMBIGUOUS_EXCERPT_OCCURRENCES);
  if (validMatches.length > 0) {
    const hunks = mergeMatchHunks(all, validMatches, r, true);
    return hunks.map((h) => h.content).join("\n--\n");
  }

  const candidate = bestCandidateLine(all, failedOld);
  if (candidate !== null) {
    return buildLineExcerpt(source, candidate, r) ?? "";
  }

  const topCount = Math.min(all.length, r * 2 + 1);
  return formatNumberedLines(all.slice(0, topCount).map(clipExcerptLine), 1);
}
