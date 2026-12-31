// SPDX-License-Identifier: Apache-2.0
import { parseContentDigest, utf8Bytes, type ContentDigest } from "../authorship/canonical";
import { contentDigestOfSync } from "../authorship/content-digest";
import { DEFAULT_UNIT_SYSTEM, lengthText, type UnitSystem } from "../display-units";
import { isReadonlyArray } from "../is-readonly-array";
import { isPlaced } from "../placement/types";
import { projectedUnitMm } from "../site-context-ingestion";
import {
  MAX_SITE_COORD_MM,
  SITE_BENCHMARK_LIMIT,
  SITE_LINEAR_UNITS,
  modelToShared,
  type SiteBenchmark,
  type SiteCrs,
  type SiteFrame,
  type SiteLinearUnit,
} from "../site";
import { elementsOfKind, isLiveElement } from "../store";
import type { ModelState, PartInstance } from "../types";

/**
 * A received survey control list checked against the site's saved benchmarks
 * and, optionally, placed part insertion points.
 *
 * A sender supplies control points (id, easting, northing, elevation) and says
 * which CRS, datums and unit they are in. Optionally, the caller pins the exact
 * raw CSV bytes with a content digest (`sha256:`, `sha384:`, or `sha512:`) and
 * records the list's `purpose` and `recipient`. Before anyone sets out from
 * them, each point is compared with the benchmark of the same id saved on the
 * site (and any requested placed parts are compared via the site's shared frame
 * and grid scale factor). Nothing is converted between CRSs, datums or units,
 * and no transform is fitted: a list in another frame or unit is reported as
 * not comparable, with the difference named. US survey feet are not
 * international feet.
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
const MAX_META_CHARS = 200;

/** Where the list came from. Kept on a benchmark added from it as a short note, never the file. */
export interface SurveyControlSource {
  readonly id: string;
  readonly revision?: string;
}

/** One placed part to compare against a received survey control point. */
export interface SurveyControlPartCheckSpec {
  /** Element id or unique mark of a placed part in the model. */
  readonly partId: string;
  /** Control point id in the CSV to compare against. Absent: matches the part's id, else its mark. */
  readonly pointId?: string;
}

/** Model context required when comparing placed part insertion points against the control list. */
export interface SurveyControlPartContext {
  readonly site: SiteFrame;
  readonly elements: ModelState["elements"];
}

export interface SurveyControlListSpec {
  readonly source: SurveyControlSource;
  /** Optional explicit purpose for which the control list was received or issued (1 to 200 chars). */
  readonly purpose?: string;
  /** Optional explicit recipient of the control list (1 to 200 chars). */
  readonly recipient?: string;
  /** The list's CRS, horizontal datum, vertical datum and linear unit, as the sender states them. */
  readonly crsCode: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  readonly unit: SiteLinearUnit;
  /** CSV text with the header `id,easting,northing,elevation` (and optionally `,unit`). */
  readonly csv: string;
  /**
   * Optional expected content digest of the exact raw CSV UTF-8 bytes
   * (`sha256:<64 hex>`, `sha384:<96 hex>`, or `sha512:<128 hex>`, lowercase).
   * Verified before parsing; a mismatch fails closed.
   */
  readonly expectedDigest?: string;
  /** Horizontal tolerance on the plan distance, vertical on the elevation difference, both mm. */
  readonly toleranceMm: { readonly horizontal: number; readonly vertical: number };
  /**
   * Optional placed parts whose world insertion points are compared against the
   * received control list (part id / unique mark, or `{ partId, pointId }`).
   */
  readonly parts?: readonly (string | SurveyControlPartCheckSpec)[];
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

/** Outcome of comparing one placed part's insertion point against a control row. */
export type SurveyControlPartStatus =
  | "matches"
  | "differs"
  | "missing_part"
  | "missing_point"
  | "not_placed"
  | "not_comparable";

/** Exact content digests of the raw received CSV text and pin verification status. */
export interface SurveyControlCsvDigest {
  readonly sha256: ContentDigest;
  readonly sha512: ContentDigest;
  /** The expected digest pin supplied by the caller, or null when omitted. */
  readonly expected: string | null;
  /** "verified" when expectedDigest matched the exact raw CSV bytes; "not_pinned" when omitted. */
  readonly status: "verified" | "not_pinned";
}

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
  readonly source: {
    readonly id: string;
    readonly revision: string | null;
    readonly line: number;
    readonly purpose?: string;
    readonly recipient?: string;
  };
}

/** One placed part's world insertion point compared against a received control point. */
export interface SurveyControlPartCheck {
  /** Caller's part reference (id or mark). */
  readonly ref: string;
  /** Resolved live part id, or null when missing or ambiguous. */
  readonly partId: string | null;
  /** Resolved live part mark, or null when missing or ambiguous. */
  readonly partMark: string | null;
  /** Matched CSV control point id, or null when no CSV row matched. */
  readonly pointId: string | null;
  /** Line of the CSV text (counting the header as line 1), or null when no CSV row matched. */
  readonly line: number | null;
  readonly status: SurveyControlPartStatus;
  /** The unit of the matched CSV row, or null when no CSV row matched. */
  readonly unit: SiteLinearUnit | null;
  /** The values as received in the matched CSV row, or null when no row matched. */
  readonly received: { readonly easting: number; readonly northing: number; readonly elevation: number } | null;
  /** The placed part's world insertion point in model millimetres, or null when unavailable. */
  readonly partModelMm: { readonly x: number; readonly y: number; readonly z: number } | null;
  /** The placed part's world insertion point projected in the site's frame (mm), or null when unavailable. */
  readonly partSiteMm: { readonly easting: number; readonly northing: number; readonly elevation: number } | null;
  /** Received minus placed part, mm. Null when not compared. */
  readonly deltaMm: {
    readonly easting: number;
    readonly northing: number;
    readonly horizontal: number;
    readonly elevation: number;
  } | null;
  readonly reason: string | null;
}

export interface SurveyControlFrame {
  readonly crsCode: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  readonly unit: SiteLinearUnit;
}

export interface SurveyControlReview {
  readonly source: { readonly id: string; readonly revision: string | null };
  /** Explicit purpose recorded for the received control list, or null when omitted. */
  readonly purpose: string | null;
  /** Explicit recipient recorded for the received control list, or null when omitted. */
  readonly recipient: string | null;
  /** Exact raw-bytes content digests of the CSV and pin verification state. */
  readonly csvDigest: SurveyControlCsvDigest;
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
  /** Placed part insertion point checks requested by the caller (empty when none requested). */
  readonly partChecks: readonly SurveyControlPartCheck[];
  /** Counts per status across `partChecks`. */
  readonly partCounts: Readonly<Record<SurveyControlPartStatus, number>>;
}

/** A list that can't be read, or a site without the frame to compare with. */
export class SurveyControlListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SurveyControlListError";
  }
}

function fail(message: string): never {
  throw new SurveyControlListError(message);
}
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const tenth = (v: number) => {
  const r = Math.round(v * 10) / 10;
  return r === 0 ? 0 : r;
};
const isUnit = (v: string): v is SiteLinearUnit => (SITE_LINEAR_UNITS as readonly string[]).includes(v);
const unitText = (u: SiteLinearUnit) => `${u} (${UNIT_WORDS[u]})`;

/** Millimetres in one `unit`. */
export function surveyUnitMm(unit: SiteLinearUnit): number {
  return projectedUnitMm(unit);
}

function optionalMeta(value: string | undefined, field: "purpose" | "recipient"): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string") fail(`Give ${field} as a string of 1 to ${MAX_META_CHARS} characters, or omit it.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_META_CHARS) fail(`Give ${field} in 1 to ${MAX_META_CHARS} characters, or omit it.`);
  return trimmed;
}

/** Verify the optional CSV digest pin on exact raw UTF-8 bytes before any BOM stripping or parsing. */
function verifyCsvDigest(csv: string, expectedDigest: string | undefined): SurveyControlCsvDigest {
  if (typeof csv !== "string" || !csv.trim()) fail(`Give the control list as CSV text starting with the header "${SURVEY_CONTROL_HEADER}".`);
  if (csv.length > SURVEY_CONTROL_MAX_CHARS) fail(`The control list is longer than ${SURVEY_CONTROL_MAX_CHARS} characters. Split it.`);
  const rawBytes = utf8Bytes(csv);
  const sha256 = contentDigestOfSync(rawBytes, "sha256");
  const sha512 = contentDigestOfSync(rawBytes, "sha512");
  if (expectedDigest === undefined) return { sha256, sha512, expected: null, status: "not_pinned" };
  if (typeof expectedDigest !== "string") {
    fail('Give expectedDigest as "sha256:<64 hex>", "sha384:<96 hex>", or "sha512:<128 hex>" in lowercase.');
  }
  const parsed = parseContentDigest(expectedDigest);
  if (!parsed) {
    fail('Give expectedDigest as "sha256:<64 hex>", "sha384:<96 hex>", or "sha512:<128 hex>" in lowercase.');
  }
  const actual = parsed.alg === "sha256" ? sha256 : parsed.alg === "sha512" ? sha512 : contentDigestOfSync(rawBytes, "sha384");
  if (actual !== expectedDigest) {
    fail(`CSV content digest mismatch (${parsed.alg}): expected ${expectedDigest}, got ${actual}. The CSV bytes differ from the pinned file; nothing was parsed or compared.`);
  }
  return { sha256, sha512, expected: expectedDigest, status: "verified" };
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

interface NormalizedPartCheck {
  readonly ref: string;
  readonly pointId: string | null;
}

function normalizePartSpecs(parts: SurveyControlListSpec["parts"]): readonly NormalizedPartCheck[] {
  if (parts === undefined) return [];
  if (!isReadonlyArray(parts)) fail("Give parts as an array of part ids/marks or { partId, pointId } objects.");
  if (parts.length > SURVEY_CONTROL_MAX_POINTS) fail(`Check at most ${SURVEY_CONTROL_MAX_POINTS} parts in one review.`);
  return parts.map((entry, idx): NormalizedPartCheck => {
    if (typeof entry === "string") {
      const ref = entry.trim();
      if (!ref || ref.length > 120) fail(`parts[${idx}]: give a part id or mark of 1 to 120 characters.`);
      return { ref, pointId: null };
    }
    if (!entry || typeof entry !== "object") fail(`parts[${idx}]: give a part id/mark string or { partId, pointId }.`);
    const ref = typeof entry.partId === "string" ? entry.partId.trim() : "";
    if (!ref || ref.length > 120) fail(`parts[${idx}].partId: give a part id or mark of 1 to 120 characters.`);
    if (entry.pointId !== undefined) {
      const pointId = typeof entry.pointId === "string" ? entry.pointId.trim() : "";
      if (!pointId || pointId.length > 120) {
        fail(`parts[${idx}].pointId: give a control point id of 1 to 120 characters, or omit it.`);
      }
      return { ref, pointId };
    }
    return { ref, pointId: null };
  });
}

function checkPlacedParts(
  targets: readonly NormalizedPartCheck[],
  rows: readonly Row[],
  site: SurveyControlFrame,
  frameProblems: readonly string[],
  tol: { readonly horizontal: number; readonly vertical: number },
  len: (mm: number) => string,
  partContext: SurveyControlPartContext | undefined,
): { readonly partChecks: readonly SurveyControlPartCheck[]; readonly partCounts: Readonly<Record<SurveyControlPartStatus, number>> } {
  const partCounts: Record<SurveyControlPartStatus, number> = {
    matches: 0,
    differs: 0,
    missing_part: 0,
    missing_point: 0,
    not_placed: 0,
    not_comparable: 0,
  };
  if (targets.length === 0) return { partChecks: [], partCounts };
  if (!partContext) fail("Checking placed part insertion points requires the site frame and model elements.");

  const k = partContext.site.crs?.gridScaleFactor ?? 1;
  if (!(Number.isFinite(k) && k > 0)) fail(`The saved grid scale factor (${String(k)}) can't be used to compare placed parts.`);

  const rowsById = new Map<string, Row>(rows.map((r) => [r.id, r]));
  const liveParts = elementsOfKind(partContext.elements, "part").filter((p) => isLiveElement(p));
  const partsById = new Map<string, PartInstance>();
  const partsByMark = new Map<string, PartInstance[]>();
  for (const part of liveParts) {
    partsById.set(part.id, part);
    const mark = part.mark.trim();
    if (mark) {
      const list = partsByMark.get(mark);
      if (list) list.push(part);
      else partsByMark.set(mark, [part]);
    }
  }

  const origin = partContext.site.basePointShared;
  const partChecks = targets.map((target): SurveyControlPartCheck => {
    const exact = partsById.get(target.ref);
    const matched = exact ? [exact] : (partsByMark.get(target.ref) ?? []);
    if (matched.length === 0) {
      return {
        ref: target.ref, partId: null, partMark: null, pointId: target.pointId, line: null,
        status: "missing_part", unit: null, received: null, partModelMm: null, partSiteMm: null, deltaMm: null,
        reason: `No live part with id or mark "${target.ref}" was found in the model.`,
      };
    }
    if (matched.length > 1) {
      return {
        ref: target.ref, partId: null, partMark: target.ref, pointId: target.pointId, line: null,
        status: "not_comparable", unit: null, received: null, partModelMm: null, partSiteMm: null, deltaMm: null,
        reason: `${matched.length} live parts share mark "${target.ref}" (${matched.map((p) => p.id).join(", ")}). Pass the part id; nothing was compared.`,
      };
    }
    const [part] = matched;
    if (!part) {
      return {
        ref: target.ref, partId: null, partMark: null, pointId: target.pointId, line: null,
        status: "missing_part", unit: null, received: null, partModelMm: null, partSiteMm: null, deltaMm: null,
        reason: `No live part with id or mark "${target.ref}" was found in the model.`,
      };
    }
    const partMark = part.mark.trim() || null;
    if (!isPlaced(part)) {
      return {
        ref: target.ref, partId: part.id, partMark, pointId: target.pointId, line: null,
        status: "not_placed", unit: null, received: null, partModelMm: null, partSiteMm: null, deltaMm: null,
        reason: `Part ${part.id}${partMark ? ` (${partMark})` : ""} is planned, not placed yet; it has no world insertion point.`,
      };
    }
    const level = partContext.elements[part.levelId];
    if (!isLiveElement(level) || level.kind !== "level") {
      return {
        ref: target.ref, partId: part.id, partMark, pointId: target.pointId, line: null,
        status: "not_comparable", unit: null, received: null, partModelMm: null, partSiteMm: null, deltaMm: null,
        reason: `Host level "${part.levelId}" for part ${part.id} is not available; nothing was compared.`,
      };
    }
    const partModelMm = { x: part.position.x, y: part.position.y, z: level.elevationMm + part.offsetMm };
    const shared = modelToShared(partContext.site, partModelMm);
    const partSiteMm = {
      easting: origin.eastWest + k * (shared.eastWest - origin.eastWest),
      northing: origin.northSouth + k * (shared.northSouth - origin.northSouth),
      elevation: shared.elevation,
    };

    const row = target.pointId !== null
      ? rowsById.get(target.pointId)
      : (rowsById.get(part.id) ?? (partMark ? rowsById.get(partMark) : undefined));
    if (!row) {
      const wanted = target.pointId !== null
        ? `"${target.pointId}"`
        : partMark && partMark !== part.id
          ? `"${part.id}" or mark "${partMark}"`
          : `"${part.id}"`;
      return {
        ref: target.ref, partId: part.id, partMark, pointId: target.pointId, line: null,
        status: "missing_point", unit: null, received: null, partModelMm, partSiteMm, deltaMm: null,
        reason: `No row in the received control list matches ${wanted}.`,
      };
    }
    const received = { easting: row.easting, northing: row.northing, elevation: row.elevation };
    if (frameProblems.length > 0) {
      return {
        ref: target.ref, partId: part.id, partMark, pointId: row.id, line: row.line,
        status: "not_comparable", unit: row.unit, received, partModelMm, partSiteMm, deltaMm: null,
        reason: frameProblems.join(" ") + " Nothing was compared.",
      };
    }
    if (row.unit !== site.unit) {
      return {
        ref: target.ref, partId: part.id, partMark, pointId: row.id, line: row.line,
        status: "not_comparable", unit: row.unit, received, partModelMm, partSiteMm, deltaMm: null,
        reason: `Given in ${unitText(row.unit)}; the site is in ${unitText(site.unit)}. Nothing is converted.`,
      };
    }
    const mm = surveyUnitMm(row.unit);
    const dE = row.easting * mm - partSiteMm.easting;
    const dN = row.northing * mm - partSiteMm.northing;
    const dH = Math.hypot(dE, dN);
    const dZ = row.elevation * mm - partSiteMm.elevation;
    const offH = dH > tol.horizontal + 1e-6;
    const offV = Math.abs(dZ) > tol.vertical + 1e-6;
    const notes: string[] = [];
    if (offH) notes.push(`${len(dH)} apart on plan (tolerance ${len(tol.horizontal)}).`);
    if (offV) notes.push(`Elevation differs by ${len(dZ)} (tolerance ${len(tol.vertical)}).`);
    return {
      ref: target.ref, partId: part.id, partMark, pointId: row.id, line: row.line,
      status: offH || offV ? "differs" : "matches",
      unit: row.unit,
      received,
      partModelMm,
      partSiteMm,
      deltaMm: { easting: tenth(dE), northing: tenth(dN), horizontal: tenth(dH), elevation: tenth(dZ) },
      reason: notes.length > 0 ? notes.join(" ") : null,
    };
  });

  for (const check of partChecks) partCounts[check.status]++;
  return { partChecks, partCounts };
}

/**
 * Compare a received control list with the site's saved benchmarks (and
 * optionally placed part insertion points), point by point. Read only.
 */
export function reviewSurveyControlList(
  crs: SiteCrs | undefined,
  spec: SurveyControlListSpec,
  partContext?: SurveyControlPartContext,
): SurveyControlReview {
  const sourceId = typeof spec.source?.id === "string" ? spec.source.id.trim() : "";
  if (!sourceId || sourceId.length > 80) fail("Name the list's source in 1 to 80 characters (source.id).");
  const revision = typeof spec.source.revision === "string" && spec.source.revision.trim() ? spec.source.revision.trim() : null;
  if (revision !== null && revision.length > 40) fail("Keep the source revision to 40 characters.");
  const purpose = optionalMeta(spec.purpose, "purpose");
  const recipient = optionalMeta(spec.recipient, "recipient");
  for (const [key, v] of [["crsCode", spec.crsCode], ["horizontalDatum", spec.horizontalDatum], ["verticalDatum", spec.verticalDatum]] as const) {
    if (typeof v !== "string" || !v.trim() || v.length > 120) fail(`Say which ${key} the list is in (1 to 120 characters).`);
  }
  if (!isUnit(spec.unit)) fail(`Say which unit the list is in: ${SITE_LINEAR_UNITS.join(", ")}.`);
  const tol = spec.toleranceMm;
  for (const v of [tol?.horizontal, tol?.vertical]) {
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > MAX_TOLERANCE_MM) fail("Give a positive horizontal and vertical tolerance of at most 10 m.");
  }
  const partTargets = normalizePartSpecs(spec.parts);
  // Pin check runs on exact raw CSV bytes BEFORE any parsing or site comparison.
  const csvDigest = verifyCsvDigest(spec.csv, spec.expectedDigest);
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

  const pointSourceMeta = {
    ...(purpose !== null ? { purpose } : {}),
    ...(recipient !== null ? { recipient } : {}),
  };

  const points = rows.map((row): SurveyControlPoint => {
    const base = {
      id: row.id, line: row.line, unit: row.unit,
      frame: { ...received, unit: row.unit },
      received: { easting: row.easting, northing: row.northing, elevation: row.elevation },
      source: { id: sourceId, revision, line: row.line, ...pointSourceMeta },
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
  const { partChecks, partCounts } = checkPlacedParts(partTargets, rows, site, frameProblems, tol, len, partContext);

  return {
    source: { id: sourceId, revision },
    purpose,
    recipient,
    csvDigest,
    site,
    received,
    frameProblems,
    toleranceMm: { horizontal: tol.horizontal, vertical: tol.vertical },
    points,
    counts,
    notInList: frameProblems.length > 0 ? [] : saved.filter((b) => !used.has(b.id)).map((b) => b.id),
    partChecks,
    partCounts,
  };
}

/**
 * The benchmark to add for a `new_point` row, keeping the source as a short
 * note (including `purpose` and `recipient` when recorded). Refuses a row that
 * is not new, was reviewed in another CRS, datum or unit than the site is in
 * now, or whose id the site already has.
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
  const metaParts: string[] = [];
  if (typeof src.purpose === "string" && src.purpose.trim()) metaParts.push(`purpose: ${src.purpose.trim()}`);
  if (typeof src.recipient === "string" && src.recipient.trim()) metaParts.push(`recipient: ${src.recipient.trim()}`);
  const metaSuffix = metaParts.length > 0 ? ` (${metaParts.join("; ")})` : "";
  const description = `From ${src.id}${src.revision ? ` rev ${src.revision}` : ""}, line ${src.line}${metaSuffix}.`.slice(0, 400);
  return {
    id: point.id,
    name: point.id,
    elevationMm: point.received.elevation * mm,
    eastingMm: point.received.easting * mm,
    northingMm: point.received.northing * mm,
    description,
  };
}

/** Deterministic plain-text summary of a survey control review for notes, logs and sheets. */
export function formatSurveyControlReview(review: SurveyControlReview, unitSystem: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  const lines: string[] = [];
  const len = (mm: number | null) => (mm === null ? "-" : lengthText(mm, unitSystem));
  const src = `${review.source.id}${review.source.revision ? ` rev ${review.source.revision}` : ""}`;
  lines.push(`Source: ${src}`);
  if (review.purpose !== null) lines.push(`Purpose: ${review.purpose}`);
  if (review.recipient !== null) lines.push(`Recipient: ${review.recipient}`);
  lines.push(`CSV digest (${review.csvDigest.status}): ${review.csvDigest.expected ?? review.csvDigest.sha256}`);
  lines.push(`Site frame: ${review.site.crsCode}, ${review.site.horizontalDatum}, ${review.site.verticalDatum}, ${review.site.unit}`);
  lines.push(`Received frame: ${review.received.crsCode}, ${review.received.horizontalDatum}, ${review.received.verticalDatum}, ${review.received.unit}`);
  lines.push(`Tolerance: horizontal ${len(review.toleranceMm.horizontal)}, vertical ${len(review.toleranceMm.vertical)}`);
  if (review.frameProblems.length > 0) lines.push(`Frame problems: ${review.frameProblems.join(" ")}`);
  for (const p of review.points) {
    const detail = p.deltaMm
      ? `dE=${len(p.deltaMm.easting)} dN=${len(p.deltaMm.northing)} plan=${len(p.deltaMm.horizontal)} dZ=${len(p.deltaMm.elevation)}`
      : (p.reason ?? "");
    lines.push(`Benchmark ${p.id} [line ${p.line}]: ${p.status}${detail ? ` (${detail})` : ""}`);
  }
  for (const part of review.partChecks) {
    const label = part.partId ? `${part.partId}${part.partMark && part.partMark !== part.partId ? ` (${part.partMark})` : ""}` : part.ref;
    const detail = part.deltaMm
      ? `point=${part.pointId} dE=${len(part.deltaMm.easting)} dN=${len(part.deltaMm.northing)} plan=${len(part.deltaMm.horizontal)} dZ=${len(part.deltaMm.elevation)}`
      : (part.reason ?? "");
    lines.push(`Part ${label}: ${part.status}${detail ? ` (${detail})` : ""}`);
  }
  return lines.join("\n");
}
