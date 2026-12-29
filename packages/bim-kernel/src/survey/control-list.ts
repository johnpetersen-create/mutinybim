// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_UNIT_SYSTEM, lengthText, type UnitSystem } from "../display-units";
import { projectedUnitMm } from "../site-context-ingestion";
import { MAX_SITE_COORD_MM, SITE_BENCHMARK_LIMIT, SITE_LINEAR_UNITS, type SiteBenchmark, type SiteCrs, type SiteLinearUnit } from "../site";

/**
 * A received survey control list checked against the site's saved benchmarks.
 *
 * A surveyor or owner sends control points (id, easting, northing, elevation)
 * and says which CRS, datums and unit they are in. Before anyone sets out from
 * them, each point is compared with the benchmark of the same id saved on the
 * site. Nothing is converted between CRSs, datums or units, and no transform
 * is fitted: a list in another frame or unit is reported as not comparable,
 * with the difference named. US survey feet are not international feet.
 */

/** Header a control list starts with. A fifth `unit` column may give one row's unit. */
export const SURVEY_CONTROL_HEADER = "id,easting,northing,elevation";
/** At most this many points in one list. */
export const SURVEY_CONTROL_MAX_POINTS = 500;
/** At most this many characters of CSV text. */
export const SURVEY_CONTROL_MAX_CHARS = 200_000;

const UNIT_WORDS: Readonly<Record<SiteLinearUnit, string>> = { m: "metres", ft: "international feet", ftUS: "US survey feet" };
const ID_RE = /^[^\r\n,"]{1,120}$/;
const NUMBER_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const MAX_TOLERANCE_MM = 10_000;

/** Where the list came from. Kept on a benchmark added from it as a short note, never the file. */
export interface SurveyControlSource {
  readonly id: string;
  readonly revision?: string;
}

export interface SurveyControlListSpec {
  readonly source: SurveyControlSource;
  /** The list's CRS, horizontal datum, vertical datum and linear unit, as the sender states them. */
  readonly crsCode: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  readonly unit: SiteLinearUnit;
  /** CSV text with the header `id,easting,northing,elevation` (and optionally `,unit`). */
  readonly csv: string;
  /** Horizontal tolerance on the plan distance, vertical on the elevation difference, both mm. */
  readonly toleranceMm: { readonly horizontal: number; readonly vertical: number };
  /** How the reasons print lengths: the model's own unit system. Default imperial. */
  readonly unitSystem?: UnitSystem;
}

/**
 * matches: the saved benchmark agrees within tolerance. differs: it doesn't.
 * new_point: no saved benchmark has this id or name. not_comparable: the CRS,
 * a datum or the unit differs from the site's, or the row names more than one
 * saved benchmark, so nothing was compared.
 */
export type SurveyControlStatus = "matches" | "differs" | "new_point" | "not_comparable";

export interface SurveyControlPoint {
  readonly id: string;
  /** Line of the CSV text, counting the header as line 1. */
  readonly line: number;
  readonly status: SurveyControlStatus;
  /** The unit the row is in. */
  readonly unit: SiteLinearUnit;
  /** The frame the row was reviewed in: the list's CRS and datums, and the row's unit. A benchmark is added from it only while the site is still in this frame. */
  readonly frame: SurveyControlFrame;
  /** The values as received, in `unit`. */
  readonly received: { readonly easting: number; readonly northing: number; readonly elevation: number };
  /** The saved benchmark it was compared with, if any. */
  readonly benchmarkId: string | null;
  /** Received minus saved, mm. Horizontal parts are null when the saved benchmark has no easting and northing. */
  readonly deltaMm: { readonly easting: number | null; readonly northing: number | null; readonly horizontal: number | null; readonly elevation: number } | null;
  /** Why it differs, is not comparable, or what else to know. */
  readonly reason: string | null;
  readonly source: { readonly id: string; readonly revision: string | null; readonly line: number };
}

export interface SurveyControlFrame {
  readonly crsCode: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  readonly unit: SiteLinearUnit;
}

export interface SurveyControlReview {
  readonly source: { readonly id: string; readonly revision: string | null };
  /** The site's saved frame. */
  readonly site: SurveyControlFrame;
  /** The frame the list says it is in. */
  readonly received: SurveyControlFrame;
  /** How the list's frame differs from the site's. While any is listed, no point is compared. */
  readonly frameProblems: readonly string[];
  readonly toleranceMm: { readonly horizontal: number; readonly vertical: number };
  readonly points: readonly SurveyControlPoint[];
  readonly counts: Readonly<Record<SurveyControlStatus, number>>;
  /** Saved benchmarks the list does not mention. */
  readonly notInList: readonly string[];
}

/** A list that can't be read, or a site without the frame to compare with. */
export class SurveyControlListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SurveyControlListError";
  }
}

const fail = (message: string): never => {
  throw new SurveyControlListError(message);
};
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const tenth = (v: number) => Math.round(v * 10) / 10;
const isUnit = (v: string): v is SiteLinearUnit => (SITE_LINEAR_UNITS as readonly string[]).includes(v);
const unitText = (u: SiteLinearUnit) => `${u} (${UNIT_WORDS[u]})`;

/** Millimetres in one `unit`. */
export function surveyUnitMm(unit: SiteLinearUnit): number {
  return projectedUnitMm(unit);
}

/** The site's saved frame, or why it can't be compared with. */
function siteFrame(crs: SiteCrs | undefined): SurveyControlFrame {
  const crsCode = crs?.crsCode?.trim() ?? "";
  const horizontalDatum = crs?.horizontalDatum?.trim() ?? "";
  const verticalDatum = crs?.verticalDatum?.trim() ?? "";
  const unit = crs?.linearUnit;
  const missing = [
    crsCode ? null : "CRS code",
    horizontalDatum ? null : "horizontal datum",
    verticalDatum ? null : "vertical datum",
    unit ? null : "linear unit",
  ].filter((m): m is string => m !== null);
  if (!unit || missing.length > 0) {
    return fail(`The site has no saved ${missing.join(", ").replace(/, ([^,]*)$/, " or $1")}. Save the site's CRS, datums and unit first (building.setSiteCrs); nothing was compared.`);
  }
  return { crsCode, horizontalDatum, verticalDatum, unit };
}

interface Row { readonly id: string; readonly line: number; readonly unit: SiteLinearUnit; readonly easting: number; readonly northing: number; readonly elevation: number }

function parseRows(csv: string, listUnit: SiteLinearUnit): readonly Row[] {
  if (typeof csv !== "string" || !csv.trim()) fail(`Give the control list as CSV text starting with the header "${SURVEY_CONTROL_HEADER}".`);
  if (csv.length > SURVEY_CONTROL_MAX_CHARS) fail(`The control list is longer than ${SURVEY_CONTROL_MAX_CHARS} characters. Split it.`);
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  const headerAt = lines.findIndex((l) => l.trim() !== "");
  const header = (lines[headerAt] ?? "").split(",").map((c) => c.trim().toLowerCase());
  const withUnit = header.length === 5 && header[4] === "unit";
  if (header.slice(0, 4).join(",") !== SURVEY_CONTROL_HEADER || !(header.length === 4 || withUnit)) {
    fail(`Line ${headerAt + 1}: the header must be "${SURVEY_CONTROL_HEADER}" or "${SURVEY_CONTROL_HEADER},unit".`);
  }
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (let i = headerAt + 1; i < lines.length; i++) {
    const text = lines[i] ?? "";
    if (!text.trim() || text.trim().startsWith("#")) continue;
    const line = i + 1;
    const cells = text.split(",").map((c) => c.trim());
    if (cells.length !== header.length) fail(`Line ${line}: expected ${header.length} values, found ${cells.length}.`);
    const [id, e, n, z, u] = cells as [string, string, string, string, string | undefined];
    if (!ID_RE.test(id)) fail(`Line ${line}: give the point an id of 1 to 120 characters, without commas or quotes.`);
    if (seen.has(id)) fail(`Line ${line}: point "${id}" is listed twice.`);
    seen.add(id);
    const unit = u === undefined || u === "" ? listUnit : isUnit(u) ? u : fail(`Line ${line}: unit "${u}" is not one of ${SITE_LINEAR_UNITS.join(", ")}.`);
    const num = (v: string, what: string) => {
      if (!NUMBER_RE.test(v)) fail(`Line ${line}: ${what} "${v}" is not a plain number.`);
      const value = Number(v);
      if (!Number.isFinite(value) || Math.abs(value * surveyUnitMm(unit)) > MAX_SITE_COORD_MM) {
        fail(`Line ${line}: ${what} is outside the site coordinate range.`);
      }
      return value;
    };
    rows.push({ id, line, unit, easting: num(e, "easting"), northing: num(n, "northing"), elevation: num(z, "elevation") });
    if (rows.length > SURVEY_CONTROL_MAX_POINTS) fail(`The control list has more than ${SURVEY_CONTROL_MAX_POINTS} points. Split it.`);
  }
  if (rows.length === 0) fail("The control list has a header but no points.");
  return rows;
}

/**
 * Compare a received control list with the site's saved benchmarks, point by
 * point, by id (or, failing that, by benchmark name). Read only.
 */
export function reviewSurveyControlList(crs: SiteCrs | undefined, spec: SurveyControlListSpec): SurveyControlReview {
  const sourceId = typeof spec.source?.id === "string" ? spec.source.id.trim() : "";
  if (!sourceId || sourceId.length > 80) fail("Name the list's source in 1 to 80 characters (source.id).");
  const revision = typeof spec.source.revision === "string" && spec.source.revision.trim() ? spec.source.revision.trim() : null;
  if (revision !== null && revision.length > 40) fail("Keep the source revision to 40 characters.");
  for (const [key, v] of [["crsCode", spec.crsCode], ["horizontalDatum", spec.horizontalDatum], ["verticalDatum", spec.verticalDatum]] as const) {
    if (typeof v !== "string" || !v.trim() || v.length > 120) fail(`Say which ${key} the list is in (1 to 120 characters).`);
  }
  if (!isUnit(spec.unit)) fail(`Say which unit the list is in: ${SITE_LINEAR_UNITS.join(", ")}.`);
  const tol = spec.toleranceMm;
  for (const v of [tol?.horizontal, tol?.vertical]) {
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > MAX_TOLERANCE_MM) fail("Give a positive horizontal and vertical tolerance of at most 10 m.");
  }
  const site = siteFrame(crs);
  const received: SurveyControlFrame = { crsCode: spec.crsCode.trim(), horizontalDatum: spec.horizontalDatum.trim(), verticalDatum: spec.verticalDatum.trim(), unit: spec.unit };
  const rows = parseRows(spec.csv, spec.unit);
  const units: UnitSystem = spec.unitSystem === "metric" ? "metric" : DEFAULT_UNIT_SYSTEM;
  const len = (mm: number) => lengthText(mm, units);

  const frameProblems: string[] = [];
  if (!same(received.crsCode, site.crsCode)) frameProblems.push(`The list is in ${received.crsCode}; the site is in ${site.crsCode}.`);
  if (!same(received.horizontalDatum, site.horizontalDatum)) frameProblems.push(`Horizontal datum ${received.horizontalDatum} differs from the site's ${site.horizontalDatum}.`);
  if (!same(received.verticalDatum, site.verticalDatum)) frameProblems.push(`Vertical datum ${received.verticalDatum} differs from the site's ${site.verticalDatum}.`);

  const saved = crs?.benchmarks ?? [];
  const byId = new Map(saved.map((b) => [b.id, b]));
  const byName = new Map<string, SiteBenchmark[]>();
  for (const b of saved) byName.set(b.name, [...(byName.get(b.name) ?? []), b]);
  const used = new Set<string>();

  const points = rows.map((row): SurveyControlPoint => {
    const base = {
      id: row.id, line: row.line, unit: row.unit,
      frame: { ...received, unit: row.unit },
      received: { easting: row.easting, northing: row.northing, elevation: row.elevation },
      source: { id: sourceId, revision, line: row.line },
    };
    if (frameProblems.length > 0) return { ...base, status: "not_comparable", benchmarkId: null, deltaMm: null, reason: frameProblems.join(" ") + " Nothing was compared." };
    // Which saved benchmarks the row names, whether or not it can be compared with them.
    const exact = byId.get(row.id);
    const named = exact ? [exact] : (byName.get(row.id) ?? []);
    for (const m of named) used.add(m.id);
    if (row.unit !== site.unit) {
      return { ...base, status: "not_comparable", benchmarkId: null, deltaMm: null,
        reason: `Given in ${unitText(row.unit)}; the site's benchmarks are in ${unitText(site.unit)}. Nothing is converted.` };
    }
    if (named.length > 1) {
      return { ...base, status: "not_comparable", benchmarkId: null, deltaMm: null,
        reason: `${named.length} saved benchmarks are named ${row.id} (${named.map((m) => m.id).join(", ")}). Give the benchmark's id; nothing was compared.` };
    }
    const eMm = row.easting * surveyUnitMm(row.unit);
    const nMm = row.northing * surveyUnitMm(row.unit);
    const zMm = row.elevation * surveyUnitMm(row.unit);
    const b = named[0];
    if (!b) {
      const near = saved.find((s) => s.eastingMm !== undefined && s.northingMm !== undefined && Math.hypot(eMm - s.eastingMm, nMm - s.northingMm) <= tol.horizontal);
      return { ...base, status: "new_point", benchmarkId: null, deltaMm: null,
        reason: near ? `No saved benchmark is called ${row.id}, but ${near.id} is within the horizontal tolerance of it. Check it is not the same monument under another name.` : null };
    }
    const hasPlan = b.eastingMm !== undefined && b.northingMm !== undefined;
    const dE = b.eastingMm !== undefined && b.northingMm !== undefined ? eMm - b.eastingMm : null;
    const dN = b.eastingMm !== undefined && b.northingMm !== undefined ? nMm - b.northingMm : null;
    const dH = dE !== null && dN !== null ? Math.hypot(dE, dN) : null;
    const dZ = zMm - b.elevationMm;
    const offH = dH !== null && dH > tol.horizontal + 1e-6 ? dH : null;
    const offV = Math.abs(dZ) > tol.vertical + 1e-6;
    const notes: string[] = [];
    if (offH !== null) notes.push(`${len(offH)} apart on plan (tolerance ${len(tol.horizontal)}).`);
    if (offV) notes.push(`Elevation differs by ${len(dZ)} (tolerance ${len(tol.vertical)}).`);
    if (!hasPlan) notes.push(`${b.id} has no saved easting and northing; only the elevation was compared.`);
    return {
      ...base,
      status: offH !== null || offV ? "differs" : "matches",
      benchmarkId: b.id,
      deltaMm: { easting: dE === null ? null : tenth(dE), northing: dN === null ? null : tenth(dN), horizontal: dH === null ? null : tenth(dH), elevation: tenth(dZ) },
      reason: notes.length > 0 ? notes.join(" ") : null,
    };
  });

  const counts: Record<SurveyControlStatus, number> = { matches: 0, differs: 0, new_point: 0, not_comparable: 0 };
  for (const p of points) counts[p.status]++;
  return {
    source: { id: sourceId, revision },
    site, received, frameProblems,
    toleranceMm: { horizontal: tol.horizontal, vertical: tol.vertical },
    points, counts,
    notInList: frameProblems.length > 0 ? [] : saved.filter((b) => !used.has(b.id)).map((b) => b.id),
  };
}

/**
 * The benchmark to add for a `new_point` row, keeping the source as a short
 * note. Refuses a row that is not new, was reviewed in another CRS, datum or
 * unit than the site is in now, or whose id the site already has.
 */
export function surveyControlBenchmark(crs: SiteCrs | undefined, point: SurveyControlPoint): SiteBenchmark {
  if (!point || point.status !== "new_point") fail(`Only a new_point row can be added as a benchmark${point?.id ? `; ${point.id} is ${point.status}` : ""}.`);
  const site = siteFrame(crs);
  if (!ID_RE.test(point.id)) fail("The row's id can't be used as a benchmark id.");
  if (point.unit !== site.unit) fail(`${point.id} is in ${unitText(point.unit)}; the site's benchmarks are in ${unitText(site.unit)}.`);
  const f = point.frame;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  if (!f || typeof f !== "object" || !text(f.crsCode) || !text(f.horizontalDatum) || !text(f.verticalDatum)) {
    fail(`${point.id} does not say which CRS and datums it was reviewed in. Use a row from building.reviewSurveyControl.`);
  }
  const changed = [
    same(text(f.crsCode), site.crsCode) ? null : `CRS ${f.crsCode} (the site is now in ${site.crsCode})`,
    same(text(f.horizontalDatum), site.horizontalDatum) ? null : `horizontal datum ${f.horizontalDatum} (now ${site.horizontalDatum})`,
    same(text(f.verticalDatum), site.verticalDatum) ? null : `vertical datum ${f.verticalDatum} (now ${site.verticalDatum})`,
    f.unit === site.unit && f.unit === point.unit ? null : `unit ${String(f.unit)} (now ${site.unit})`,
  ].filter((c): c is string => c !== null);
  if (changed.length > 0) fail(`${point.id} was reviewed in ${changed.join(", ")}. Nothing is converted; review the list again.`);
  const values = [point.received?.easting, point.received?.northing, point.received?.elevation];
  if (!values.every((v) => typeof v === "number" && Number.isFinite(v))) fail(`${point.id} needs a finite easting, northing and elevation.`);
  const saved = crs?.benchmarks ?? [];
  if (saved.some((b) => b.id === point.id || b.name === point.id)) fail(`The site already has a benchmark called ${point.id}. Review the list again.`);
  if (saved.length >= SITE_BENCHMARK_LIMIT) fail(`The site already keeps ${SITE_BENCHMARK_LIMIT} benchmarks, the most it can.`);
  const src = point.source;
  if (typeof src?.id !== "string" || !src.id.trim() || !Number.isInteger(src.line)) fail(`${point.id} has lost its source note. Use a row from building.reviewSurveyControl.`);
  const mm = surveyUnitMm(point.unit);
  if (values.some((v) => Math.abs(v * mm) > MAX_SITE_COORD_MM)) fail(`${point.id} is outside the site coordinate range.`);
  const description = `From ${src.id}${src.revision ? ` rev ${src.revision}` : ""}, line ${src.line}.`.slice(0, 400);
  return {
    id: point.id,
    name: point.id,
    elevationMm: point.received.elevation * mm,
    eastingMm: point.received.easting * mm,
    northingMm: point.received.northing * mm,
    description,
  };
}
