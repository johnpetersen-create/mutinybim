import { utf8Bytes, type ContentDigest } from "@permitzip/bim-authorship";
import { findUnit, fromSI, isBareMeasure, parseMeasure, UnitError, type Kind } from "@permitzip/bim-units";
import type { Command } from "../../commands";
import { isReadonlyArray } from "../../is-readonly-array";
import { cellAt } from "./column-values";
import { csvNumber, csvRunsAsFormula, scheduleCsvHashOfBytes, verifyExpectedCsvHash } from "./csv-cell";
import type { CellValue, RowSetColumn } from "./types";
import type { ScheduleSession } from "./session";

/**
 * Schedule cells filled from pasted CSV text (#2320).
 *
 * The CSV is supplied data, not code. It is read strictly (RFC 4180 quoting,
 * size caps, no control characters), every value stays the text it was until a
 * column reads it, and nothing is ever evaluated: a text value that a
 * spreadsheet would run as a formula (`=`, `+`, `-`, `@`) is refused. Each data
 * line gets a status. Only lines the caller chose, whose key matches exactly
 * one row, write, through the schedule's own column writers. A blank cell is
 * left alone, never zero, and a key on two lines writes on neither.
 */

/** UTF-8 bytes of CSV text, at most. */
export const SCHEDULE_CSV_MAX_BYTES = 256 * 1024;
/** Data lines (after the heading line), at most. */
export const SCHEDULE_CSV_MAX_LINES = 2000;
/** Values on one line, at most. */
export const SCHEDULE_CSV_MAX_COLUMNS = 200;
/** Characters in one value, at most. */
export const SCHEDULE_CSV_MAX_VALUE_CHARS = 4000;

/** The CSV or its mapping can't be read at all. Nothing is staged. */
export class ScheduleCsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleCsvError";
  }
}

export interface ScheduleCsvRow {
  /** Line number in the file where this row starts (the heading line is 1). */
  readonly line: number;
  readonly fields: readonly string[];
}

const fail = (message: string): never => {
  throw new ScheduleCsvError(message);
};

/**
 * Strict RFC 4180 reading: comma separated, a value may be quoted (a doubled
 * quote inside is one quote), CRLF or LF line ends. A quote inside an unquoted
 * value, text after a closing quote, a quote left open, a control character
 * other than tab, or any size cap refuses the whole text. Blank lines are
 * skipped. Throws `ScheduleCsvError`.
 */
export function parseScheduleCsv(text: string): readonly ScheduleCsvRow[] {
  if (typeof text !== "string") fail("Give the CSV as text.");
  if (text.length > SCHEDULE_CSV_MAX_BYTES || utf8Bytes(text).length > SCHEDULE_CSV_MAX_BYTES) fail(`The CSV is larger than ${SCHEDULE_CSV_MAX_BYTES / 1024} KB. Split it and fill the schedule in parts.`);
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: ScheduleCsvRow[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  let line = 1;
  let rowLine = 1;
  const pushField = (): void => {
    if (field.length > SCHEDULE_CSV_MAX_VALUE_CHARS) fail(`A value on line ${rowLine} is longer than ${SCHEDULE_CSV_MAX_VALUE_CHARS} characters.`);
    fields.push(field);
    if (fields.length > SCHEDULE_CSV_MAX_COLUMNS) fail(`Line ${rowLine} has more than ${SCHEDULE_CSV_MAX_COLUMNS} values.`);
    field = "";
    closed = false;
  };
  const endRow = (): void => {
    const quotedLast = closed;
    pushField();
    if (quotedLast || !(fields.length === 1 && fields[0] === "")) {
      rows.push({ line: rowLine, fields });
      if (rows.length > SCHEDULE_CSV_MAX_LINES + 1) fail(`The CSV has more than ${SCHEDULE_CSV_MAX_LINES} data lines. Fill the schedule in parts.`);
    }
    fields = [];
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source.charAt(i);
    const code = ch.charCodeAt(0);
    if ((code < 0x20 && ch !== "\t" && ch !== "\n" && ch !== "\r") || (code >= 0x7f && code <= 0x9f)) fail(`Line ${line} has a control character (code ${code}). The CSV must be plain text.`);
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') { field += '"'; i++; continue; }
        quoted = false;
        closed = true;
        continue;
      }
      if (ch === "\n" || (ch === "\r" && source[i + 1] !== "\n")) line++;
      field += ch;
      continue;
    }
    if (ch === ",") { pushField(); continue; }
    if (ch === "\r" || ch === "\n") {
      endRow();
      if (ch === "\r" && source[i + 1] === "\n") i++;
      line++;
      rowLine = line;
      continue;
    }
    if (closed) fail(`Line ${line} has text after a closing quote. Quote the whole value or none of it.`);
    if (ch === '"') {
      if (field !== "") fail(`Line ${line} has a quote inside an unquoted value. Quote the whole value and double the quote inside it.`);
      quoted = true;
      continue;
    }
    field += ch;
  }
  if (quoted) fail(`A quoted value that starts on line ${rowLine} never closes.`);
  if (field !== "" || fields.length > 0 || closed) endRow();
  return rows;
}

export interface ScheduleCsvColumnMap {
  /** The CSV heading the values are under. */
  readonly csv: string;
  /** The schedule column (id or heading) they go to. */
  readonly column: string;
  /** For a quantity column: the unit every value in this CSV column is in ("m", "in", "kW"). */
  readonly unit?: string;
  /** For a quantity column: the CSV heading that names each line's unit instead. */
  readonly unitFrom?: string;
}

export interface ScheduleCsvFillSpec {
  /** The CSV text: the first line is headings. */
  readonly csv: string;
  /** Optional content digest (`sha384:<96 hex>` or `sha512:<128 hex>`, e.g. `csvHash` from a dry run or CSV export). Refuses the CSV if its exact UTF-8 bytes differ. */
  readonly expectedCsvHash?: string;
  /** The CSV heading that holds each line's key, and the schedule column it must equal exactly. */
  readonly match: { readonly csv: string; readonly column: string };
  /** CSV heading → schedule column. Headings not named here are ignored. */
  readonly columns: readonly ScheduleCsvColumnMap[];
  /** The lines to write, by line number in the file (the heading is line 1). No other line writes. */
  readonly apply: readonly number[];
}

export type ScheduleCsvLineStatus = "applied" | "not_selected" | "blank_key" | "duplicate_key" | "no_row" | "several_rows" | "invalid" | "nothing_to_apply";

export const SCHEDULE_CSV_LINE_STATUSES: readonly ScheduleCsvLineStatus[] = ["applied", "not_selected", "blank_key", "duplicate_key", "no_row", "several_rows", "invalid", "nothing_to_apply"];

export interface ScheduleCsvCell {
  /** Schedule column id. */
  readonly column: string;
  /** The text exactly as the CSV had it. */
  readonly supplied: string;
  /** The unit it was read in, for a quantity. */
  readonly unit: string | null;
  /** The row's value before the fill (quantities in SI), for a matched row. */
  readonly priorValue?: CellValue;
  /** The value it writes (quantities in SI), when it reads. */
  readonly value?: number | string | boolean;
  readonly status: "applies" | "blank" | "invalid";
  readonly reason?: string;
}

export interface ScheduleCsvLine {
  readonly line: number;
  readonly key: string;
  readonly status: ScheduleCsvLineStatus;
  /** The schedule row it matched, when exactly one did. */
  readonly row?: string;
  readonly cells: readonly ScheduleCsvCell[];
  readonly reason?: string;
}

export interface ScheduleCsvReceipt {
  readonly basis: "supplied";
  /** Exact UTF-8 content digest (`sha384:<96 lowercase hex>`) of the CSV text. Pass as `expectedCsvHash` to pin this reviewed copy. */
  readonly csvHash: ContentDigest;
  readonly mapping: {
    readonly match: { readonly csv: string; readonly column: string };
    readonly columns: readonly ScheduleCsvColumnMap[];
    readonly selectedLines: readonly number[];
  };
  readonly counts: Readonly<Record<ScheduleCsvLineStatus, number>>;
  /** Every data line, in file order. */
  readonly lines: readonly ScheduleCsvLine[];
}

export interface ScheduleCsvFill {
  readonly receipt: ScheduleCsvReceipt;
  /** The writes for the applied lines, in line order. Commit as one step. */
  readonly commands: readonly Command[];
  readonly affectedElementIds: readonly string[];
}

/** Kinds a bare number is complete for. Every other quantity needs a unit. */
const UNITLESS: ReadonlySet<Kind> = new Set<Kind>(["dimensionless", "count"]);

/** One supplied value for one column, or why not. Never evaluates anything. */
function readValue(text: string, unit: string | null, column: RowSetColumn, prior: CellValue): number | string | boolean | { readonly reason: string } {
  if (column.valueType === "quantity") {
    const kind = column.quantityKind ?? "dimensionless";
    // A supplied unit must be a unit by itself. Appending "1/2 in" to "2"
    // would otherwise silently change the number to two and a half inches.
    const code = unit && findUnit(unit, kind);
    if (unit && !code) return { reason: `${unit} isn't a unit for ${column.heading}.` };
    const bare = isBareMeasure(text, kind);
    if (!bare && unit) return { reason: `${text} names its own unit and the line gives ${unit} too. Give the unit once.` };
    if (bare && !unit && !UNITLESS.has(kind)) return { reason: `Say which unit ${column.heading} is in (unit or unitFrom). A bare number is not assumed.` };
    try {
      const value = parseMeasure(bare && unit ? `${text} ${unit}` : text, kind).value;
      // Converting back can cost one last bit even at full precision. Only the exact
      // decimal this cell exports keeps its original value. Edits still face strict bounds.
      return bare && code && typeof prior === "number" && text === csvNumber(fromSI(prior, code)) ? prior : value;
    } catch (error) {
      if (error instanceof UnitError) return { reason: error.message };
      throw error;
    }
  }
  if (column.valueType === "boolean") {
    const t = text.toLowerCase();
    if (["yes", "true", "y", "1"].includes(t)) return true;
    if (["no", "false", "n", "0"].includes(t)) return false;
    return { reason: `${text} is not yes or no.` };
  }
  if (csvRunsAsFormula(text)) {
    return { reason: `${text.slice(0, 40)} starts with ${JSON.stringify(text[0])}, which a spreadsheet runs as a formula. CSV values are never run or stored as formulas.` };
  }
  if (column.valueType === "choice" && column.choices && column.choices.length > 0) {
    const choice = column.choices.find((c) => c.toLowerCase() === text.toLowerCase());
    return choice ?? { reason: `${text} is not one of ${column.heading}'s choices: ${column.choices.join(", ")}.` };
  }
  return text;
}

/**
 * Stages pasted CSV text against an open schedule: every data line's status,
 * and the writes for the chosen lines that match one row and read cleanly.
 * Columns that are calculated, or whose writer changes a whole type, are
 * refused for CSV filling; so is a cell whose write would change more than the
 * row's one element. Throws `ScheduleCsvError` only for a CSV or mapping it
 * can't read at all.
 */
export function stageScheduleCsvFill(session: ScheduleSession, spec: ScheduleCsvFillSpec, lockedIds?: readonly string[]): ScheduleCsvFill {
  return evaluateScheduleCsv(session, spec, "stage", lockedIds);
}

// The dry run and the writer share one parse, match and cell validation path.
// Keep each line's write plan just long enough to validate atomicity.
function evaluateScheduleCsv(session: ScheduleSession, spec: ScheduleCsvFillSpec, mode: "stage" | "check", lockedIds?: readonly string[]): ScheduleCsvFill {
  const held = new Set(lockedIds);
  if (!spec || typeof spec !== "object") fail("Give the CSV fill as { csv, match, columns, apply }.");
  if (!spec.match || typeof spec.match.csv !== "string" || typeof spec.match.column !== "string") fail("Say which CSV heading holds the key and which schedule column it must equal: match: { csv, column }.");
  if (!isReadonlyArray(spec.columns) || spec.columns.length === 0) fail("Map at least one CSV heading to a schedule column (columns).");
  if (spec.columns.length > SCHEDULE_CSV_MAX_COLUMNS) fail(`Map at most ${SCHEDULE_CSV_MAX_COLUMNS} columns.`);
  if (!isReadonlyArray(spec.apply) || spec.apply.length > SCHEDULE_CSV_MAX_LINES || spec.apply.some((n) => !Number.isInteger(n))) fail("List the lines to write by their line number in the file (apply: [2, 3]). The heading is line 1.");
  if (typeof spec.csv !== "string") fail("Give the CSV as text.");
  if (spec.csv.length > SCHEDULE_CSV_MAX_BYTES) fail(`The CSV is larger than ${SCHEDULE_CSV_MAX_BYTES / 1024} KB. Split it and fill the schedule in parts.`);
  const csvBytes = utf8Bytes(spec.csv);
  if (csvBytes.length > SCHEDULE_CSV_MAX_BYTES) fail(`The CSV is larger than ${SCHEDULE_CSV_MAX_BYTES / 1024} KB. Split it and fill the schedule in parts.`);
  const csvHash = scheduleCsvHashOfBytes(csvBytes);
  if (spec.expectedCsvHash !== undefined) {
    const hashError = verifyExpectedCsvHash(csvBytes, csvHash, spec.expectedCsvHash);
    if (hashError) fail(hashError);
  }
  const parsed = parseScheduleCsv(spec.csv);
  const [head, ...data] = parsed;
  const headings = (head ?? fail("The CSV is empty. Its first line should be its headings.")).fields.map((h) => h.trim());
  const at = (heading: string): number => {
    const n = typeof heading === "string" && heading.trim() !== "" ? headings.indexOf(heading.trim()) : -1;
    if (n < 0) fail(`The CSV has no heading "${String(heading)}". Its headings are: ${headings.join(", ")}.`);
    if (headings.indexOf(heading.trim(), n + 1) !== -1) fail(`More than one CSV column is headed "${heading}". Give them distinct headings first.`);
    return n;
  };
  const set = session.rows();
  const columnOf = (ref: string): RowSetColumn => {
    if (typeof ref !== "string") return fail("Name each schedule column by its id or heading.");
    const byId = set.columns.find((c) => c.id === ref);
    if (byId) return byId;
    const matches = set.columns.filter((c) => c.heading.toLowerCase() === ref.trim().toLowerCase());
    if (matches.length > 1) fail(`Several schedule columns are headed "${ref}". Use the column id.`);
    return matches[0] ?? fail(`The schedule has no column "${ref}".`);
  };
  const keyAt = at(spec.match.csv);
  const keyColumn = columnOf(spec.match.column);
  if (keyColumn.valueType !== "text" && keyColumn.valueType !== "choice") fail(`Match lines on a text column such as a mark; "${keyColumn.heading}" holds ${keyColumn.valueType} values.`);
  const keysOf = (column: RowSetColumn) => [`column:${column.id}`, ...(session.writeKeys?.(column.id) ?? [])];
  const protectedKeys = new Set(keysOf(keyColumn));
  const mapped = new Set<string>();
  const maps = Array.from(spec.columns, (m) => {
    if (!m || typeof m !== "object") return fail("Each column map is { csv, column }.");
    const column = columnOf(m.column);
    const keys = keysOf(column);
    if (keys.some((key) => protectedKeys.has(key))) fail(`"${m.column}" is the column lines are matched by. It is not written.`);
    if (keys.some((key) => mapped.has(key))) fail(`"${m.column}" is mapped twice. Choose one CSV heading for it.`);
    for (const key of keys) mapped.add(key);
    if (!column.writer || column.kind === "expand") fail(`"${column.heading}" can't be typed in${column.lockedReason ? `: ${column.lockedReason}` : ""}, so a CSV can't fill it.`);
    if (column.writer?.scope === "type") fail(`"${column.heading}" is a type value: one edit changes every element of the type. Edit it with typed cell edits instead.`);
    if (m.unit !== undefined && m.unitFrom !== undefined) fail(`Give "${m.column}" a unit or a unit heading (unitFrom), not both.`);
    if (column.valueType !== "quantity" && (m.unit !== undefined || m.unitFrom !== undefined)) fail(`"${column.heading}" is not a quantity column. It takes no unit.`);
    if (m.unit !== undefined && (typeof m.unit !== "string" || m.unit.trim() === "")) fail(`Give "${m.column}"'s unit as text, like "m" or "in".`);
    return { map: m, column, valueAt: at(m.csv), unitAt: m.unitFrom !== undefined ? at(m.unitFrom) : null };
  });
  const dataLines = new Set(data.map((r) => r.line));
  const chosen = mode === "check" ? dataLines : new Set(spec.apply);
  for (const n of chosen) if (!dataLines.has(n)) fail(`Line ${n} is not a data line of the CSV (the heading is line 1).`);

  const keyCount = new Map<string, number>();
  for (const r of data) {
    const key = r.fields[keyAt] ?? "";
    if (key.trim()) keyCount.set(key, (keyCount.get(key) ?? 0) + 1);
  }
  // Only retain requested keys. Count duplicates in place so a repeated
  // schedule value never copies a growing array once per row.
  const rowsByKey = new Map<string, { index: number; count: number }>();
  const keyValues = set.values.get(keyColumn.id);
  set.rowKeys.forEach((_, i) => {
    const v = cellAt(keyValues, i);
    if (typeof v !== "string" || !keyCount.has(v)) return;
    const found = rowsByKey.get(v);
    if (found) found.count++;
    else rowsByKey.set(v, { index: i, count: 1 });
  });

  const lines: ScheduleCsvLine[] = [];
  const commands: Command[] = [];
  const affected = new Set<string>();
  for (const r of data) {
    const key = r.fields[keyAt] ?? "";
    const supplied = maps.map(({ map, column, valueAt, unitAt }) => {
      const text = r.fields[valueAt] ?? "";
      const unit = unitAt === null ? (map.unit?.trim() ?? null) : ((r.fields[unitAt] ?? "").trim() || null);
      return { column: column.id, supplied: text, unit: column.valueType === "quantity" ? unit : null };
    });
    if (r.fields.length !== headings.length) {
      lines.push({ line: r.line, key, status: "invalid", cells: supplied.map((c) => ({ ...c, status: "invalid" as const })), reason: `This line has ${r.fields.length} values and the headings have ${headings.length}. Nothing on it is read.` });
      continue;
    }
    const match = ((): { status: ScheduleCsvLineStatus; index?: number; reason?: string } => {
      if (!key.trim()) return { status: "blank_key", reason: `No ${spec.match.csv} on this line.` };
      if ((keyCount.get(key) ?? 0) > 1) return { status: "duplicate_key", reason: `${key} is on more than one line of the CSV, so neither line writes.` };
      const found = rowsByKey.get(key);
      if (!found) return { status: "no_row", reason: `No schedule row has ${keyColumn.heading} ${key}.` };
      if (found.count > 1) return { status: "several_rows", reason: `${found.count} schedule rows have ${keyColumn.heading} ${key}. A CSV line goes to exactly one.` };
      return { status: chosen.has(r.line) ? "applied" : "not_selected", index: found.index };
    })();
    const rowKey = match.index === undefined ? undefined : set.rowKeys[match.index];
    const lineCommands: Command[] = [];
    const lineAffected: string[] = [];
    // Matched lines are read whether chosen or not, so a person sees a bad value before choosing it.
    const cells = supplied.map((cell, n): ScheduleCsvCell => {
      const text = cell.supplied.trim();
      if (rowKey === undefined || match.index === undefined) return { ...cell, status: text ? "applies" : "blank" };
      const column = maps[n]?.column;
      if (!column) return { ...cell, status: "invalid" };
      const reviewed = { ...cell, priorValue: cellAt(set.values.get(column.id), match.index) };
      if (!text) return { ...reviewed, status: "blank" };
      const value = readValue(text, cell.unit, column, reviewed.priorValue);
      if (typeof value === "object") return { ...reviewed, status: "invalid", reason: value.reason };
      const elementId = set.elementIds[match.index];
      if (elementId !== undefined && held.has(elementId)) {
        const reason = "This item is locked. Unlock it first.";
        if (mode === "stage" && chosen.has(r.line)) fail(reason);
        return { ...reviewed, value, status: "invalid", reason };
      }
      const plan = session.planEdit({ rowKey, columnId: column.id, value });
      if (!plan.ok) {
        // A refused parameter in an explicit write still aborts the batch.
        // During review, isolate the bad line so other lines can be selected.
        if (mode === "stage" && chosen.has(r.line) && plan.writeRefusal) fail(plan.reason);
        return { ...reviewed, value, status: "invalid", reason: plan.reason };
      }
      if (plan.scope !== "instance" || plan.confirm || plan.affectedElementIds.length !== 1 || plan.affectedElementIds[0] !== set.elementIds[match.index]) {
        return { ...reviewed, value, status: "invalid", reason: "This write changes more than this row's one element (a type or a grouped row). Edit it with typed cell edits instead." };
      }
      lineCommands.push(...plan.commands);
      lineAffected.push(...plan.affectedElementIds);
      return { ...reviewed, value, status: "applies" };
    });
    let out: ScheduleCsvLine = { line: r.line, key, status: match.status, ...(rowKey !== undefined ? { row: rowKey } : {}), cells, ...(match.reason ? { reason: match.reason } : {}) };
    if (match.status === "applied") {
      if (cells.some((c) => c.status === "invalid")) out = { ...out, status: "invalid", reason: "A value on this line can't be written, so nothing on it is." };
      else if (lineCommands.length === 0) out = { ...out, status: "nothing_to_apply", reason: "Every mapped value on this line is blank." };
      else if (mode === "stage") {
        commands.push(...lineCommands);
        for (const id of lineAffected) affected.add(id);
      }
    }
    lines.push(out);
  }
  const counts = Object.fromEntries(SCHEDULE_CSV_LINE_STATUSES.map((s) => [s, lines.filter((l) => l.status === s).length])) as Record<ScheduleCsvLineStatus, number>;
  return {
    receipt: {
      basis: "supplied",
      csvHash,
      mapping: {
        match: { csv: spec.match.csv, column: keyColumn.id },
        columns: maps.map(({ map, column }) => ({ csv: map.csv, column: column.id, ...(map.unit !== undefined ? { unit: map.unit } : {}), ...(map.unitFrom !== undefined ? { unitFrom: map.unitFrom } : {}) })),
        selectedLines: mode === "check" ? [] : [...chosen].sort((a, b) => a - b),
      },
      counts,
      lines,
    },
    commands,
    affectedElementIds: [...affected],
  };
}

/** The CSV fill without `apply`: what a dry run reads. */
export type ScheduleCsvCheckSpec = Omit<ScheduleCsvFillSpec, "apply">;

/**
 * What a line would do if chosen. `ready` matches one row and reads cleanly, so
 * listing it in `apply` writes it. Every other status writes nothing either way.
 */
export type ScheduleCsvCheckStatus = "ready" | "blank_key" | "duplicate_key" | "no_row" | "several_rows" | "invalid" | "nothing_to_apply";

export const SCHEDULE_CSV_CHECK_STATUSES: readonly ScheduleCsvCheckStatus[] = ["ready", "blank_key", "duplicate_key", "no_row", "several_rows", "invalid", "nothing_to_apply"];

export interface ScheduleCsvCheckLine extends Omit<ScheduleCsvLine, "status"> {
  readonly status: ScheduleCsvCheckStatus;
}

export interface ScheduleCsvCheck {
  readonly basis: "supplied";
  /** Exact UTF-8 content digest (`sha384:<96 lowercase hex>`) of the CSV text. Pass as `expectedCsvHash` when applying this reviewed copy. */
  readonly csvHash: ContentDigest;
  readonly mapping: Omit<ScheduleCsvReceipt["mapping"], "selectedLines">;
  readonly counts: Readonly<Record<ScheduleCsvCheckStatus, number>>;
  /** Every data line, in file order. */
  readonly lines: readonly ScheduleCsvCheckLine[];
  /** The lines that would write, in file order: pass these, or some of them, as `apply`. */
  readonly ready: readonly number[];
}

/**
 * A dry run of `stageScheduleCsvFill` with no `apply` list: every data line is
 * read and matched exactly as a fill would, and nothing is staged. Lines that
 * would write are `ready`, so a person can pick from them before the real fill.
 */
export function checkScheduleCsv(session: ScheduleSession, spec: ScheduleCsvCheckSpec, lockedIds?: readonly string[]): ScheduleCsvCheck {
  if (!spec || typeof spec !== "object") fail("Give the CSV check as { csv, match, columns }.");
  if ("apply" in spec) fail("A dry run writes nothing, so it takes no apply list. Pass its ready lines, or some of them, as apply to the fill.");
  const staged = evaluateScheduleCsv(session, { ...spec, apply: [] }, "check", lockedIds);
  const lines = staged.receipt.lines.map((line): ScheduleCsvCheckLine => {
    if (line.status === "applied") return { ...line, status: "ready" };
    if (line.status === "not_selected") throw new Error(`Line ${line.line} was chosen for the dry run and still reads as not selected.`);
    return { ...line, status: line.status };
  });
  const mapping = { match: staged.receipt.mapping.match, columns: staged.receipt.mapping.columns };
  const counts = Object.fromEntries(SCHEDULE_CSV_CHECK_STATUSES.map((s) => [s, lines.filter((l) => l.status === s).length])) as Record<ScheduleCsvCheckStatus, number>;
  return { basis: "supplied", csvHash: staged.receipt.csvHash, mapping, counts, lines, ready: lines.filter((l) => l.status === "ready").map((l) => l.line) };
}
