// SPDX-License-Identifier: Apache-2.0
import { contentDigestOfSync, parseContentDigest, utf8Bytes } from "@permitzip/bim-authorship";
import { UnitError, money, currencyMinorDigits, decimalRatio, isCurrencyCode, isUnitCode, roundMinorRatio, unitAllowed, type Kind } from "@permitzip/bim-units";
import { z } from "zod";
import { csvCells } from "../csv-cells";
import { takeoffTotals, type TakeoffTotal } from "../qto/takeoff";
import type { CostBasis, CostBasisLevel, CostParty, CostRate, CostRateBreakdown, CostSourceDef, CostVisibility, LaborRateComponent, MeasureDef } from "../qto/types";
import type { ModelState } from "../types";
import { phaseWorkScope } from "./phase-work";
import { classificationRateMatches, isSpaceLine, selectorRateMatches } from "./price";
import { rateBreakdownGaps, type RateBreakdownGap } from "./rate-breakdown";

/**
 * A price list from a table of unit rates the caller pastes (#2305): CSV or tab-separated text with a
 * header row, one rate per row. Every unit is checked against the measure it prices, every row it can't
 * use is listed with its row number and why, and the result is pinned to the table's digest. Optional
 * breakdown columns build `CostRateBreakdown` (checked by `rateBreakdownGaps`) and optional `coverage`
 * summarizes unmatched model keys and unused table rows without storing money in the model. Nothing is
 * stored in the model: the source lives in the reader's process, like any other `ReaderCostSources`.
 */

/** Optional unit cost build-up column names (`CostRateBreakdown`): material, labor, equipment, subcontract, indirects % and markup %. */
export interface CostRateTableBreakdownColumns {
  readonly material?: string;
  readonly laborHours?: string;
  readonly laborRate?: string;
  readonly crew?: string;
  readonly equipment?: string;
  readonly subcontract?: string;
  readonly indirectPct?: string;
  readonly markupPct?: string;
}

/** The table's column names for each field. `description`, `currency` and `breakdown` are optional. */
export interface CostRateTableColumns {
  readonly code: string;
  readonly measure: string;
  readonly per: string;
  readonly rate: string;
  readonly description?: string;
  /** A row whose currency differs from the source's is rejected; a blank cell means the source's. */
  readonly currency?: string;
  /** Optional columns for `CostRateBreakdown` (material, labor hours/rate/crew, equipment, subcontract, indirects %, markup %). */
  readonly breakdown?: CostRateTableBreakdownColumns;
}

/** What the code column holds: codes in one classification system, or one native selector's values. */
export type CostRateTableTarget =
  | { readonly system: string }
  | { readonly selector: "classId" | "groupKey" | "typeId" | "sizeGroup" | "systemKind" };

/** Scope for checking table coverage against the model. */
export interface CostRateTableCoverageSpec {
  /** Check coverage against this phase's work alone. Absent: every phase after Existing. */
  readonly phaseId?: string;
}

export interface CostRateTableSpec {
  readonly id: string;
  readonly party: CostParty;
  readonly basis: CostBasis;
  readonly basisLevel?: CostBasisLevel;
  /** ISO 4217, like USD. Rates are read to this currency's minor units. */
  readonly currency: string;
  /** ISO 8601 date, like 2027-03-01. */
  readonly effectiveDate: string;
  readonly visibility: CostVisibility;
  readonly columns: CostRateTableColumns;
  /** What the code column holds. */
  readonly target: CostRateTableTarget;
  /** The caller's own spellings for units, mapped to bim-units codes (`{ LF: "ft", SF: "ft2" }`). Nothing else is guessed. */
  readonly unitSpellings?: Readonly<Record<string, string>>;
  /** "comma" or "tab". Left out: tab when the header row has a tab, else comma. */
  readonly delimiter?: "comma" | "tab";
  /** A digest recorded earlier (`sha384:` or `sha512:` and lowercase hex). A table that doesn't match is refused. */
  readonly digest?: string;
  /**
   * Check how accepted rows cover the model's measured work: `true` for every phase after Existing, or `{ phaseId }`
   * for one phase alone. Reports `report.coverage` (`unmatchedModelKeys`, `unusedTableRows`).
   */
  readonly coverage?: boolean | CostRateTableCoverageSpec;
}

/** A row the import left out, by its row number in the table (the header is row 1). */
export interface CostRateTableRejection {
  readonly row: number;
  readonly code: string;
  readonly why: string;
}

/** A code or selector key the model measures that no accepted row in the table covers. */
export interface CostRateTableUnmatchedKey {
  readonly key: string;
  readonly groupLabel: string;
  /** Sorted `qto.*` measures the model takes for this key. */
  readonly measures: readonly string[];
  readonly elementCount: number;
  /** Present when the table has accepted row(s) for this key, but only for different measure(s) than the model takes. */
  readonly tableMeasures?: readonly string[];
}

/** An accepted table row that matched no measured work in the model. */
export interface CostRateTableUnusedRow {
  readonly row: number;
  readonly code: string;
  readonly measure: string;
  readonly per: string;
  readonly description?: string;
}

/** Summary of how accepted table rows cover the model's measured work (no money). */
export interface CostRateTableCoverage {
  readonly phaseId?: string;
  /** Distinct keys the model measures in the table's target. */
  readonly modelKeys: number;
  /** Keys matched by at least one accepted table row. */
  readonly matchedModelKeys: number;
  /** Model keys measured in the table's target that no accepted row covers (sorted by key). */
  readonly unmatchedModelKeys: readonly CostRateTableUnmatchedKey[];
  /** Accepted table rows that matched no measured work in the model (sorted by row). */
  readonly unusedTableRows: readonly CostRateTableUnusedRow[];
  /** Measured non-space elements with no key in the table's target (e.g. uncoded when targeting a classification system). */
  readonly untargetedElementCount: number;
}

export interface CostRateTableReport {
  /** Data rows read (blank rows aside). */
  readonly rows: number;
  readonly accepted: number;
  /** Accepted rates whose unit rate or breakdown money had more decimals than the currency's minor unit, rounded half away from zero. */
  readonly rounded: number;
  readonly delimiter: "comma" | "tab";
  /** `sha384:` of the table text with line endings made `\n`, a leading byte-order mark and trailing newlines removed. */
  readonly digest: string;
  readonly rejected: readonly CostRateTableRejection[];
  /** Rows that repeat an earlier row's code, measure, rate and breakdown exactly: left out, the earlier row prices. */
  readonly repeated: readonly { readonly row: number; readonly sameAs: number }[];
  /** Each caller spelling the table used, and the rows it was read on. */
  readonly spellings: readonly { readonly from: string; readonly to: string; readonly rows: readonly number[] }[];
  /** Present when accepted rows carry breakdowns that disagree with their unit rate (beyond 1 minor unit rounding). */
  readonly breakdownGaps?: readonly RateBreakdownGap[];
  /** Present when `coverage` is requested: model keys without a matching row and accepted rows unused by the model. */
  readonly coverage?: CostRateTableCoverage;
}

export interface CostRateTableImport {
  /** `rates()` returns the accepted rows. Pass it in `{ sources: [source] }` to price. */
  readonly source: CostSourceDef;
  readonly report: CostRateTableReport;
}

/** The table or the spec can't be read at all (as opposed to a row, which is listed and left out). */
export class CostRateTableError extends Error {
  override readonly name = "CostRateTableError";
}

export const COST_RATE_TABLE_MAX_CHARS = 1_048_576;
export const COST_RATE_TABLE_MAX_ROWS = 10_000;

const RATE_TEXT = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const ISO_DATE = z.union([z.iso.date(), z.iso.datetime({ offset: true, local: true })]);

type DecimalRatio = ReturnType<typeof decimalRatio>;

/** The table text the digest covers. */
export function costRateTableCanonicalText(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
}

function cellsOf(text: string, delimiter: "comma" | "tab"): string[][] {
  const cells = csvCells(text, delimiter === "tab" ? "\t" : ",");
  if (!Array.isArray(cells)) throw new CostRateTableError(`The table's row ${cells.row} ${cells.why}.`);
  return cells;
}

function requireText(value: unknown, what: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new CostRateTableError(`Give ${what} as text.`);
  return value;
}

function parsePlainRatio(cell: string): DecimalRatio | null {
  if (!RATE_TEXT.test(cell)) return null;
  try {
    return decimalRatio(cell.replace(/,/g, ""));
  } catch (err) {
    if (err instanceof UnitError && err.code === "parse") return null;
    throw err;
  }
}

/** A rate cell in major units ("42.5", "1,250.00") to whole minor units, and whether it was rounded. Null: not a rate. */
function minorOf(cell: string, digits: number): { readonly minor: number; readonly ratio: DecimalRatio; readonly rounded: boolean } | null {
  const ratio = parsePlainRatio(cell);
  if (!ratio) return null;
  const { numerator, denominator } = ratio;
  const scaled = numerator * 10n ** BigInt(digits);
  const minor = roundMinorRatio(scaled, denominator, "half-away-from-zero");
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { ratio, minor: Number(minor), rounded: scaled % denominator !== 0n };
}

/** A non-negative finite plain decimal (labor hours, etc.). Null when malformed or non-finite. */
function nonNegativeNumberOf(cell: string): { readonly value: number; readonly ratio: DecimalRatio } | null {
  const ratio = parsePlainRatio(cell);
  if (!ratio) return null;
  const value = Number(cell.replace(/,/g, ""));
  if (!Number.isFinite(value) || value < 0) return null;
  return { value, ratio };
}

/** A plain percentage from 0 to 100 inclusive (no `%` sign). Null when malformed or out of range. */
function percentageOf(cell: string): { readonly value: number; readonly ratio: DecimalRatio } | null {
  const parsed = nonNegativeNumberOf(cell);
  if (!parsed) return null;
  if (parsed.ratio.numerator > 100n * parsed.ratio.denominator) return null;
  return parsed;
}

function ratiosEqual(a: DecimalRatio | undefined, b: DecimalRatio | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return a.numerator * b.denominator === b.numerator * a.denominator;
}

interface ParsedBreakdown {
  readonly breakdown: CostRateBreakdown;
  readonly rounded: boolean;
  readonly ratios: {
    readonly material?: DecimalRatio;
    readonly laborHours?: DecimalRatio;
    readonly laborRate?: DecimalRatio;
    readonly crew?: string;
    readonly equipment?: DecimalRatio;
    readonly subcontract?: DecimalRatio;
    readonly indirectPct?: DecimalRatio;
    readonly markupPct?: DecimalRatio;
  };
}

function breakdownsEqual(a: ParsedBreakdown | undefined, b: ParsedBreakdown | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return (
    ratiosEqual(a.ratios.material, b.ratios.material) &&
    ratiosEqual(a.ratios.laborHours, b.ratios.laborHours) &&
    ratiosEqual(a.ratios.laborRate, b.ratios.laborRate) &&
    a.ratios.crew === b.ratios.crew &&
    ratiosEqual(a.ratios.equipment, b.ratios.equipment) &&
    ratiosEqual(a.ratios.subcontract, b.ratios.subcontract) &&
    ratiosEqual(a.ratios.indirectPct, b.ratios.indirectPct) &&
    ratiosEqual(a.ratios.markupPct, b.ratios.markupPct)
  );
}

type SelectorKey = "classId" | "groupKey" | "typeId" | "sizeGroup" | "systemKind";

function modelKeyForLine(line: TakeoffTotal, system: string | null, selector: SelectorKey | null): string | null {
  if (system !== null) return line.group.classification?.system === system ? line.group.classification.code : null;
  switch (selector) {
    case "classId":
      return line.classId ?? (line.group.key.startsWith("class:") ? line.group.key.slice("class:".length) : null);
    case "groupKey":
      return line.group.key;
    case "typeId":
      return line.typeId;
    case "sizeGroup":
      return line.sizeGroup;
    case "systemKind":
      return line.systemKind;
    default:
      return null;
  }
}

interface AcceptedEntry {
  readonly row: number;
  readonly code: string;
  readonly measure: string;
  readonly per: string;
  readonly description?: string;
  readonly rate: CostRate;
}

function computeTableCoverage(
  model: Pick<ModelState, "elements">,
  entries: readonly AcceptedEntry[],
  system: string | null,
  selector: SelectorKey | null,
  phaseId?: string,
): CostRateTableCoverage {
  const scope = phaseWorkScope(model, phaseId);
  const only = scope ? scope.built : undefined;
  const totals = takeoffTotals(model.elements, { ...(system !== null ? { system } : {}), ...(only ? { only } : {}) });

  const entriesByMeasure = new Map<string, AcceptedEntry[]>();
  const tableMeasuresByCode = new Map<string, Set<string>>();
  for (const entry of entries) {
    const byMeasure = entriesByMeasure.get(entry.measure);
    if (byMeasure) byMeasure.push(entry);
    else entriesByMeasure.set(entry.measure, [entry]);
    const measuresForCode = tableMeasuresByCode.get(entry.code) ?? new Set<string>();
    measuresForCode.add(entry.measure);
    tableMeasuresByCode.set(entry.code, measuresForCode);
  }

  const usedRows = new Set<number>();
  const modelKeyStats = new Map<string, { matched: boolean; groupLabel: string; measures: Set<string>; perMeasure: Map<string, number> }>();
  const untargetedByGroup = new Map<string, Map<string, number>>();

  for (const line of totals) {
    const candidates = entriesByMeasure.get(line.measure.key) ?? [];
    let lineMatched = false;
    for (const entry of candidates) {
      const hit = system !== null ? classificationRateMatches(entry.rate, line) : selectorRateMatches(entry.rate, line);
      if (hit) {
        usedRows.add(entry.row);
        lineMatched = true;
      }
    }

    const key = modelKeyForLine(line, system, selector);
    if (key === null) {
      if (!isSpaceLine(line)) {
        const perMeasure = untargetedByGroup.get(line.group.key) ?? new Map<string, number>();
        perMeasure.set(line.measure.key, (perMeasure.get(line.measure.key) ?? 0) + line.elementCount);
        untargetedByGroup.set(line.group.key, perMeasure);
      }
      continue;
    }

    // Rooms and spaces are areas to read, not work a native list leaves out unless explicitly rated.
    if (system === null && !lineMatched && isSpaceLine(line)) continue;

    let stat = modelKeyStats.get(key);
    if (!stat) {
      const groupLabel = system !== null || selector === "groupKey" ? line.group.label : key;
      stat = { matched: false, groupLabel, measures: new Set(), perMeasure: new Map() };
      modelKeyStats.set(key, stat);
    }
    if (lineMatched) stat.matched = true;
    stat.measures.add(line.measure.key);
    stat.perMeasure.set(line.measure.key, (stat.perMeasure.get(line.measure.key) ?? 0) + line.elementCount);
  }

  let matchedModelKeys = 0;
  const unmatchedModelKeys: CostRateTableUnmatchedKey[] = [];
  for (const [key, stat] of modelKeyStats) {
    if (stat.matched) {
      matchedModelKeys++;
      continue;
    }
    const elementCount = Math.max(0, ...stat.perMeasure.values());
    const tableMeasures = [...(tableMeasuresByCode.get(key) ?? [])].sort();
    unmatchedModelKeys.push({
      key,
      groupLabel: stat.groupLabel,
      measures: [...stat.measures].sort(),
      elementCount,
      ...(tableMeasures.length > 0 ? { tableMeasures } : {}),
    });
  }
  unmatchedModelKeys.sort((a, b) => a.key.localeCompare(b.key));

  const unusedTableRows: CostRateTableUnusedRow[] = entries
    .filter((e) => !usedRows.has(e.row))
    .map((e) => ({
      row: e.row,
      code: e.code,
      measure: e.measure,
      per: e.per,
      ...(e.description ? { description: e.description } : {}),
    }))
    .sort((a, b) => a.row - b.row);

  let untargetedElementCount = 0;
  for (const perMeasure of untargetedByGroup.values()) {
    untargetedElementCount += Math.max(0, ...perMeasure.values());
  }

  return {
    ...(phaseId !== undefined ? { phaseId } : {}),
    modelKeys: modelKeyStats.size,
    matchedModelKeys,
    unmatchedModelKeys,
    unusedTableRows,
    untargetedElementCount,
  };
}

/**
 * Read a pasted table of unit rates into a private `CostSourceDef` and an import report. `measures` are the
 * measures the model can take (`measureDefs()`): a row's measure must be one of them, and its unit must fit
 * that measure's kind. Rows that can't be used are listed in `report.rejected` and left out; a code and
 * measure given two different rates leaves out every row for it, so the model line shows as unpriced
 * rather than taking one of them silently. Pass `model` when `spec.coverage` is enabled.
 */
export function costSourceFromTable(
  text: string,
  spec: CostRateTableSpec,
  measures: ReadonlyMap<string, Pick<MeasureDef, "kind">>,
  model?: Pick<ModelState, "elements">,
): CostRateTableImport {
  if (typeof text !== "string") throw new CostRateTableError("Give the table as text: CSV or tab-separated, with a header row.");
  if (text.length > COST_RATE_TABLE_MAX_CHARS) throw new CostRateTableError(`The table is ${text.length} characters; the most read at once is ${COST_RATE_TABLE_MAX_CHARS}.`);
  const { currency, party } = spec;
  const owner = party?.id;
  requireText(spec.id, "the source's id");
  requireText(spec.basis, "the source's basis");
  if (typeof owner !== "string" || owner.trim() === "") throw new CostRateTableError("Give the party that owns the rates, with its id.");
  if (!isCurrencyCode(currency)) throw new CostRateTableError(`"${String(currency)}" isn't a currency code (three capital letters, like USD).`);
  if (!ISO_DATE.safeParse(spec.effectiveDate).success) throw new CostRateTableError("Give effectiveDate as an ISO 8601 date, like 2027-03-01.");
  const sharing = spec.visibility;
  if (!sharing || (sharing.kind !== "party_only" && !(sharing.kind === "shared_with" && Array.isArray(sharing.parties)))) {
    throw new CostRateTableError('Give visibility as { kind: "party_only" } or { kind: "shared_with", parties: [...] }.');
  }
  // A caller may reuse the input array for another import. Keep this reader's
  // price list bound to the parties it was shared with at intake.
  const visibility: CostVisibility = sharing.kind === "party_only" ? Object.freeze({ kind: "party_only" }) :
    Object.freeze({ kind: "shared_with", parties: Object.freeze(sharing.parties.map((id) => requireText(id, "a party id"))) });
  const target = spec.target;
  if (target && typeof target === "object" && "system" in target && "selector" in target) {
    throw new CostRateTableError("Choose just one code target, either a classification system or a selector.");
  }
  const system = target && typeof target === "object" && "system" in target ? requireText(target.system, "target.system") : null;
  const rawSelector = target && typeof target === "object" && "selector" in target ? target.selector : null;
  const selector: SelectorKey | null =
    typeof rawSelector === "string" && ["classId", "groupKey", "typeId", "sizeGroup", "systemKind"].includes(rawSelector)
      ? (rawSelector as SelectorKey)
      : null;
  if (!system && !selector) {
    throw new CostRateTableError('Say what the code column holds: target: { system: "<classification system>" } or target: { selector: "classId" | "groupKey" | "typeId" | "sizeGroup" | "systemKind" }.');
  }

  let checkCoverage = false;
  let coveragePhaseId: string | undefined;
  if (spec.coverage !== undefined && spec.coverage !== false) {
    if (spec.coverage === true) {
      checkCoverage = true;
    } else if (typeof spec.coverage === "object" && spec.coverage !== null && !Array.isArray(spec.coverage)) {
      checkCoverage = true;
      if (spec.coverage.phaseId !== undefined) coveragePhaseId = requireText(spec.coverage.phaseId, "coverage.phaseId");
    } else {
      throw new CostRateTableError('Give coverage as true, false, or { phaseId }.');
    }
    if (!model) throw new CostRateTableError("coverage needs a model to check the table against.");
  }

  const spellings = new Map<string, string>();
  const spellingRows = new Map<string, { readonly to: string; readonly rows: number[] }>();
  for (const [from, to] of Object.entries(spec.unitSpellings ?? {})) {
    if (typeof to !== "string" || !isUnitCode(to)) throw new CostRateTableError(`unitSpellings maps "${from}" to "${String(to)}", which isn't a bim-units code.`);
    const key = from.trim();
    const previous = spellings.get(key);
    if (!key || (isUnitCode(key) && key !== to) || (previous !== undefined && previous !== to)) {
      throw new CostRateTableError(`unitSpellings needs an unambiguous spelling for "${from}" without changing an existing unit code.`);
    }
    spellings.set(key, to);
  }

  const canonical = costRateTableCanonicalText(text);
  const digest = contentDigestOfSync(utf8Bytes(canonical), "sha384");
  if (spec.digest !== undefined) {
    const pin = parseContentDigest(spec.digest);
    if (!pin || pin.alg === "sha256") throw new CostRateTableError("Give the recorded digest as sha384: or sha512: and lowercase hex.");
    const now = pin.alg === "sha384" ? digest : contentDigestOfSync(utf8Bytes(canonical), "sha512");
    if (now !== spec.digest) throw new CostRateTableError(`This table's digest is ${now}, not the recorded ${spec.digest}: the table has changed.`);
  }

  const firstLine = canonical.split("\n", 1)[0] ?? "";
  const delimiter = spec.delimiter ?? (firstLine.includes("\t") ? "tab" : "comma");
  if (delimiter !== "comma" && delimiter !== "tab") throw new CostRateTableError('delimiter is "comma" or "tab".');
  const table = cellsOf(canonical, delimiter);
  const header = (table[0] ?? []).map((cell) => cell.trim());
  if (header.every((cell) => cell === "")) throw new CostRateTableError("The table has no header row.");
  const columns = spec.columns ?? ({} as CostRateTableColumns);
  const lookupColumn = (name: unknown, label: string): number => {
    const wanted = requireText(name, label).trim();
    const at = header.indexOf(wanted);
    if (at < 0) throw new CostRateTableError(`${label} names "${wanted}", which isn't in the header row (${header.filter(Boolean).map((h) => `"${h}"`).join(", ")}).`);
    if (header.indexOf(wanted, at + 1) >= 0) throw new CostRateTableError(`The header row has "${wanted}" twice.`);
    return at;
  };
  const optionalColumn = (name: unknown, label: string): number | null => (name === undefined ? null : lookupColumn(name, label));

  const rawBreakdown = columns.breakdown;
  if (rawBreakdown !== undefined && (typeof rawBreakdown !== "object" || rawBreakdown === null || Array.isArray(rawBreakdown))) {
    throw new CostRateTableError("columns.breakdown must be an object naming breakdown columns (material, laborHours, laborRate, crew, equipment, subcontract, indirectPct, markupPct).");
  }
  const bCols = rawBreakdown ?? {};
  if ((bCols.laborHours !== undefined) !== (bCols.laborRate !== undefined)) {
    throw new CostRateTableError("columns.breakdown needs both laborHours and laborRate together.");
  }
  if (bCols.crew !== undefined && bCols.laborHours === undefined) {
    throw new CostRateTableError("columns.breakdown.crew needs laborHours and laborRate.");
  }

  const at = {
    code: lookupColumn(columns.code, "columns.code"),
    measure: lookupColumn(columns.measure, "columns.measure"),
    per: lookupColumn(columns.per, "columns.per"),
    rate: lookupColumn(columns.rate, "columns.rate"),
    description: optionalColumn(columns.description, "columns.description"),
    currency: optionalColumn(columns.currency, "columns.currency"),
  };
  const breakdownAt = {
    material: optionalColumn(bCols.material, "columns.breakdown.material"),
    laborHours: optionalColumn(bCols.laborHours, "columns.breakdown.laborHours"),
    laborRate: optionalColumn(bCols.laborRate, "columns.breakdown.laborRate"),
    crew: optionalColumn(bCols.crew, "columns.breakdown.crew"),
    equipment: optionalColumn(bCols.equipment, "columns.breakdown.equipment"),
    subcontract: optionalColumn(bCols.subcontract, "columns.breakdown.subcontract"),
    indirectPct: optionalColumn(bCols.indirectPct, "columns.breakdown.indirectPct"),
    markupPct: optionalColumn(bCols.markupPct, "columns.breakdown.markupPct"),
  };
  const hasBreakdownColumns = Object.values(breakdownAt).some((index) => index !== null);
  const mappedColumns = [...Object.values(at), ...Object.values(breakdownAt)].filter((index): index is number => index !== null);
  if (new Set(mappedColumns).size !== mappedColumns.length) throw new CostRateTableError("Use a distinct column for each price list field.");
  if (table.length - 1 > COST_RATE_TABLE_MAX_ROWS) throw new CostRateTableError(`The table has ${table.length - 1} rows; the most read at once is ${COST_RATE_TABLE_MAX_ROWS}.`);

  const digits = currencyMinorDigits(currency);
  const rejected: CostRateTableRejection[] = [];
  const repeated: { row: number; sameAs: number }[] = [];
  type Candidate = {
    readonly row: number;
    readonly code: string;
    readonly measure: string;
    readonly per: string;
    readonly description?: string;
    readonly rate: CostRate;
    readonly ratio: DecimalRatio;
    readonly breakdown?: ParsedBreakdown;
    readonly rounded: boolean;
  };
  const byKey = new Map<string, Candidate[]>();
  let rows = 0;
  const provenance = Object.freeze({ ownedBy: Object.freeze({ party: owner }), source: spec.id, date: spec.effectiveDate });

  for (let i = 1; i < table.length; i++) {
    const cells = (table[i] ?? []).map((cell) => cell.trim());
    if (cells.every((cell) => cell === "")) continue;
    rows++;
    const row = i + 1;
    const cell = (index: number | null) => (index === null ? "" : (cells[index] ?? ""));
    const code = cell(at.code);
    const reject = (why: string) => rejected.push({ row, code, why });
    if (cells.length !== header.length) {
      reject(`row has ${cells.length} cells but the header has ${header.length}. Check the separators${delimiter === "comma" ? " and quote values containing commas" : ""}.`);
      continue;
    }
    if (code === "") { reject("code is blank"); continue; }
    const measure = cell(at.measure);
    const def = measures.get(measure);
    if (measure === "") { reject("measure is blank"); continue; }
    if (!def) { reject(`measure "${measure}" isn't one the model measures (like qto.length, qto.area or qto.count)`); continue; }
    const written = cell(at.per);
    if (written === "") { reject("unit is blank"); continue; }
    const mapped = spellings.get(written);
    const per = mapped ?? written;
    if (!mapped && !isUnitCode(per)) { reject(`unit "${written}" isn't a bim-units code and isn't in unitSpellings`); continue; }
    if (!unitAllowed(def.kind as Kind, per)) { reject(`unit "${written}"${mapped ? ` (${mapped})` : ""} isn't a ${def.kind}, which ${measure} is`); continue; }
    const rowCurrency = cell(at.currency);
    if (rowCurrency !== "" && rowCurrency !== currency) { reject(`currency ${rowCurrency} isn't the source's ${currency}`); continue; }
    const rateText = cell(at.rate);
    if (rateText === "") { reject("rate is blank"); continue; }
    const amount = minorOf(rateText, digits);
    if (!amount) { reject(`rate "${rateText}" isn't a number (digits and an optional decimal point, no currency sign, not negative)`); continue; }

    let parsedBreakdown: ParsedBreakdown | undefined;
    if (hasBreakdownColumns) {
      const matText = cell(breakdownAt.material);
      const hrsText = cell(breakdownAt.laborHours);
      const labRateText = cell(breakdownAt.laborRate);
      const crewText = cell(breakdownAt.crew);
      const eqText = cell(breakdownAt.equipment);
      const subText = cell(breakdownAt.subcontract);
      const indText = cell(breakdownAt.indirectPct);
      const mkText = cell(breakdownAt.markupPct);

      if ((hrsText !== "") !== (labRateText !== "")) {
        reject("breakdown laborHours and laborRate must both be given or both left blank");
        continue;
      }
      if (crewText !== "" && hrsText === "") {
        reject("breakdown crew needs laborHours and laborRate");
        continue;
      }

      let badBreakdown: string | null = null;
      const parseMoneyPart = (raw: string, label: string) => {
        if (raw === "") return undefined;
        const parsed = minorOf(raw, digits);
        if (!parsed) badBreakdown = `${label} "${raw}" isn't a number (digits and an optional decimal point, no currency sign, not negative)`;
        return parsed ?? undefined;
      };
      const mat = parseMoneyPart(matText, "breakdown material");
      const labRate = badBreakdown ? undefined : parseMoneyPart(labRateText, "breakdown laborRate");
      const eq = badBreakdown ? undefined : parseMoneyPart(eqText, "breakdown equipment");
      const sub = badBreakdown ? undefined : parseMoneyPart(subText, "breakdown subcontract");

      let labHours: { readonly value: number; readonly ratio: DecimalRatio } | undefined;
      if (!badBreakdown && hrsText !== "") {
        const parsed = nonNegativeNumberOf(hrsText);
        if (!parsed) badBreakdown = `breakdown laborHours "${hrsText}" isn't a non-negative number`;
        else labHours = parsed;
      }
      let indPct: { readonly value: number; readonly ratio: DecimalRatio } | undefined;
      if (!badBreakdown && indText !== "") {
        const parsed = percentageOf(indText);
        if (!parsed) badBreakdown = `breakdown indirectPct "${indText}" isn't a percentage from 0 to 100 (plain number, no % sign)`;
        else indPct = parsed;
      }
      let mkPct: { readonly value: number; readonly ratio: DecimalRatio } | undefined;
      if (!badBreakdown && mkText !== "") {
        const parsed = percentageOf(mkText);
        if (!parsed) badBreakdown = `breakdown markupPct "${mkText}" isn't a percentage from 0 to 100 (plain number, no % sign)`;
        else mkPct = parsed;
      }
      if (badBreakdown) {
        reject(badBreakdown);
        continue;
      }

      const hasDirect = mat !== undefined || (labHours !== undefined && labRate !== undefined) || eq !== undefined || sub !== undefined;
      if (!hasDirect && (indPct !== undefined || mkPct !== undefined)) {
        reject("breakdown indirectPct or markupPct needs at least one direct cost column (material, labor, equipment or subcontract)");
        continue;
      }
      if (hasDirect) {
        const labor: LaborRateComponent | undefined =
          labHours !== undefined && labRate !== undefined
            ? Object.freeze({ hoursPerUnit: labHours.value, ratePerHour: Object.freeze(money(labRate.minor, currency)), ...(crewText !== "" ? { crew: crewText } : {}) })
            : undefined;
        const breakdown: CostRateBreakdown = Object.freeze({
          ...(mat !== undefined ? { material: Object.freeze(money(mat.minor, currency)) } : {}),
          ...(labor !== undefined ? { labor } : {}),
          ...(eq !== undefined ? { equipment: Object.freeze(money(eq.minor, currency)) } : {}),
          ...(sub !== undefined ? { subcontract: Object.freeze(money(sub.minor, currency)) } : {}),
          ...(indPct !== undefined ? { indirectPct: indPct.value } : {}),
          ...(mkPct !== undefined ? { markupPct: mkPct.value } : {}),
        });
        parsedBreakdown = {
          breakdown,
          rounded: Boolean(mat?.rounded || labRate?.rounded || eq?.rounded || sub?.rounded),
          ratios: {
            ...(mat ? { material: mat.ratio } : {}),
            ...(labHours ? { laborHours: labHours.ratio } : {}),
            ...(labRate ? { laborRate: labRate.ratio } : {}),
            ...(crewText !== "" ? { crew: crewText } : {}),
            ...(eq ? { equipment: eq.ratio } : {}),
            ...(sub ? { subcontract: sub.ratio } : {}),
            ...(indPct ? { indirectPct: indPct.ratio } : {}),
            ...(mkPct ? { markupPct: mkPct.ratio } : {}),
          },
        };
      }
    }

    if (mapped) {
      const used = spellingRows.get(written) ?? { to: mapped, rows: [] };
      used.rows.push(row);
      spellingRows.set(written, used);
    }
    const description = cell(at.description);
    const rate: CostRate = {
      ...(system ? { classification: Object.freeze({ system, code }) } : { [selector as string]: code }),
      unitRate: money(amount.minor, currency),
      ...(parsedBreakdown ? { breakdown: parsedBreakdown.breakdown } : {}),
      ...(description ? { description } : {}),
      measure,
      per,
      provenance,
    };
    const key = `${code}\u0000${measure}`;
    const list = byKey.get(key) ?? [];
    list.push({
      row,
      code,
      measure,
      per,
      ...(description ? { description } : {}),
      rate,
      ratio: amount.ratio,
      ...(parsedBreakdown ? { breakdown: parsedBreakdown } : {}),
      rounded: amount.rounded || Boolean(parsedBreakdown?.rounded),
    });
    byKey.set(key, list);
  }

  const acceptedEntries: AcceptedEntry[] = [];
  let rounded = 0;
  for (const list of byKey.values()) {
    const first = list[0];
    if (!first) continue;
    // Two rates for one code and measure: neither is taken, so the line shows unpriced instead of guessing.
    // Distinct pasted prices or breakdowns can round to the same minor unit.
    const conflict = list.find(
      (c) =>
        c.rate.per !== first.rate.per ||
        c.ratio.numerator * first.ratio.denominator !== first.ratio.numerator * c.ratio.denominator ||
        !breakdownsEqual(c.breakdown, first.breakdown),
    );
    if (conflict) {
      // Name a conflicting pair once. Each rejected row already has its own number.
      const why = `${first.rate.measure} for this code has different rates on rows ${first.row}, ${conflict.row}`;
      for (const c of list) rejected.push({ row: c.row, code: c.code, why });
      continue;
    }
    const frozenRate = Object.freeze(first.rate);
    acceptedEntries.push({
      row: first.row,
      code: first.code,
      measure: first.measure,
      per: first.per,
      ...(first.description ? { description: first.description } : {}),
      rate: frozenRate,
    });
    if (first.rounded) rounded++;
    for (const c of list.slice(1)) repeated.push({ row: c.row, sameAs: first.row });
  }
  rejected.sort((a, b) => a.row - b.row);
  repeated.sort((a, b) => a.row - b.row);

  const rates = Object.freeze(acceptedEntries.map((e) => e.rate));
  const breakdownGaps = rateBreakdownGaps(rates);
  const coverage = checkCoverage && model ? computeTableCoverage(model, acceptedEntries, system, selector, coveragePhaseId) : undefined;
  const source: CostSourceDef = Object.freeze({
    id: spec.id,
    party: Object.freeze({ kind: party.kind, id: owner, label: party.label }),
    basis: spec.basis,
    ...(spec.basisLevel !== undefined ? { basisLevel: spec.basisLevel } : {}),
    currency,
    effectiveDate: spec.effectiveDate,
    visibility,
    rates: () => rates,
  });
  return {
    source,
    report: {
      rows,
      accepted: rates.length,
      rounded,
      delimiter,
      digest,
      rejected,
      repeated,
      spellings: [...spellingRows].map(([from, used]) => ({ from, to: used.to, rows: used.rows })),
      ...(breakdownGaps.length > 0 ? { breakdownGaps } : {}),
      ...(coverage !== undefined ? { coverage } : {}),
    },
  };
}
