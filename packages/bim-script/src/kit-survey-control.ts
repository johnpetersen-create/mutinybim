// SPDX-License-Identifier: Apache-2.0
import {
  SITE_ID,
  SurveyControlListError,
  compareBenchmarksWithTerrain,
  reviewSurveyControlList,
  siteOf,
  surveyControlBenchmark,
  unitSystemOf,
  type BenchmarkTerrainReport,
  type ModelState,
  type SiteCrs,
  type SurveyControlPartCheckSpec,
  type SurveyControlPoint,
  type SurveyControlReview,
} from "@permitzip/bim-kernel";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { lengthOptionIn } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

export type {
  BenchmarkTerrainReport,
  BenchmarkTerrainRow,
  SurveyControlCsvDigest,
  SurveyControlFrame,
  SurveyControlPartCheck,
  SurveyControlPartCheckSpec,
  SurveyControlPartStatus,
  SurveyControlPoint,
  SurveyControlReview,
  SurveyControlStatus,
} from "@permitzip/bim-kernel";

/** What `building.reviewSurveyControl` checks: a received control list, optional owner metadata/digest pin, and optional placed parts. */
export interface SurveyControlSpec {
  /** Who sent it and which revision. Kept on a benchmark added from it. */
  readonly source: { readonly id: string; readonly revision?: string };
  /** Optional explicit purpose for which the control list was received or issued (1 to 200 characters). */
  readonly purpose?: string;
  /** Optional explicit recipient of the control list (1 to 200 characters). */
  readonly recipient?: string;
  /** The list's CRS code, such as "EPSG:2263". */
  readonly crs: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  /** The list's unit. US survey feet ("ftUS") are not international feet ("ft"). */
  readonly units: "m" | "ft" | "ftUS";
  /** CSV text: header `id,easting,northing,elevation`, optionally `,unit` for a row in another unit. */
  readonly csv: string;
  /** Optional expected content digest of the exact raw CSV bytes (`sha256:`, `sha384:`, or `sha512:` lowercase hex). Mismatch fails closed before parsing. */
  readonly expectedDigest?: string;
  /** Horizontal applies to the plan distance, vertical to the elevation difference. */
  readonly tolerance: { readonly horizontal: Measure; readonly vertical: Measure };
  /** Optional placed parts (element id / unique mark, or `{ partId, pointId }`) whose world insertion points are compared against the control list. Requires `"part"` and `levels: true` in `reads`. */
  readonly parts?: readonly (string | SurveyControlPartCheckSpec)[];
}

const OPTIONS = knownOptionKeys<SurveyControlSpec>({
  source: true,
  purpose: true,
  recipient: true,
  crs: true,
  horizontalDatum: true,
  verticalDatum: true,
  units: true,
  csv: true,
  expectedDigest: true,
  tolerance: true,
  parts: true,
});
const SOURCE_OPTIONS = knownOptionKeys<SurveyControlSpec["source"]>({ id: true, revision: true });
const TOLERANCE_OPTIONS = knownOptionKeys<SurveyControlSpec["tolerance"]>({ horizontal: true, vertical: true });
const PART_CHECK_OPTIONS = knownOptionKeys<SurveyControlPartCheckSpec>({ partId: true, pointId: true });

/** A length made by units.*: exactly { kind, value }. Any other field, such as a hand-written `unit`, is refused, because the value is metres whatever it says. */
function lengthMm(helper: string, value: Measure | undefined, what: string): number {
  if (typeof value !== "object" || value === null || value.kind !== "length") throw new ScriptRunError(`${helper}: ${what} must be a length, like units.mm(10).`);
  return lengthOptionIn(value, "mm", `${helper}: ${what}`);
}

function savedCrs(ctx: ScriptContext, helper: string, model: ModelState): SiteCrs | undefined {
  const slice = sliceOf(ctx);
  if (model.elements[SITE_ID]?.kind !== "site") {
    if (slice && !sliceHoldsAll(slice, "site")) throw new ScriptReadError(`${helper} compares with the site's saved benchmarks. Add "site" to reads.kinds.`);
    throw new ScriptRunError(`${helper}: the model has no site yet. Save the site's CRS and benchmarks first (building.setSiteCrs).`);
  }
  return siteOf(model).crs;
}

function wrap<T>(helper: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof SurveyControlListError) throw new ScriptRunError(`${helper}: ${error.message}`);
    throw error;
  }
}

/**
 * Compare a received survey control list with the site's saved benchmarks (and optionally placed part insertion
 * points), point by point: matches (with the difference per axis), differs, new_point, or not_comparable when
 * the CRS, a datum or the unit differs from the site's. Supports optional owner `purpose`/`recipient` metadata
 * and an optional raw-bytes CSV digest pin (`expectedDigest`). Nothing is converted and no transform is fitted.
 * Read only. Declare `reads: { kinds: ["site"] }` (plus `levels: true` and `"part"` when checking `parts`).
 */
export function reviewSurveyControl(ctx: ScriptContext, spec: SurveyControlSpec): SurveyControlReview {
  const helper = "building.reviewSurveyControl";
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${helper} needs { source, crs, horizontalDatum, verticalDatum, units, csv, tolerance }.`);
  assertKnownOptions(spec, OPTIONS, helper);
  if (spec.source && typeof spec.source === "object") assertKnownOptions(spec.source, SOURCE_OPTIONS, `${helper}.source`);
  if (spec.tolerance && typeof spec.tolerance === "object") assertKnownOptions(spec.tolerance, TOLERANCE_OPTIONS, `${helper}.tolerance`);
  if (Array.isArray(spec.parts)) {
    for (const [idx, item] of spec.parts.entries()) {
      if (item && typeof item === "object") assertKnownOptions(item, PART_CHECK_OPTIONS, `${helper}.parts[${idx}]`);
    }
  }
  const toleranceMm = { horizontal: lengthMm(helper, spec.tolerance?.horizontal, "tolerance.horizontal"), vertical: lengthMm(helper, spec.tolerance?.vertical, "tolerance.vertical") };
  return onWorking(ctx, helper, (model) => {
    const crs = savedCrs(ctx, helper, model);
    const site = siteOf(model);
    const review = wrap(helper, () => reviewSurveyControlList(crs, {
      source: spec.source,
      ...(spec.purpose !== undefined ? { purpose: spec.purpose } : {}),
      ...(spec.recipient !== undefined ? { recipient: spec.recipient } : {}),
      crsCode: spec.crs,
      horizontalDatum: spec.horizontalDatum,
      verticalDatum: spec.verticalDatum,
      unit: spec.units,
      csv: spec.csv,
      ...(spec.expectedDigest !== undefined ? { expectedDigest: spec.expectedDigest } : {}),
      toleranceMm,
      ...(spec.parts !== undefined ? { parts: spec.parts } : {}),
      unitSystem: unitSystemOf(model),
    }, { site, elements: model.elements }));
    const slice = sliceOf(ctx);
    if (slice && review.partChecks.length > 0) {
      if (review.partChecks.some((p) => p.status === "missing_part") && !sliceHoldsAll(slice, "part")) {
        throw new ScriptReadError(`${helper} checks placed parts. Add "part" to reads.kinds (and levels: true).`);
      }
      if (review.partChecks.some((p) => p.status === "not_comparable" && p.reason?.startsWith("Host level ")) && !sliceHoldsAll(slice, "level")) {
        throw new ScriptReadError(`${helper} needs each placed part's host level elevation. Add levels: true to reads.`);
      }
    }
    return review;
  });
}

/**
 * Stage one benchmark from a `new_point` row of `building.reviewSurveyControl`. Keeps the site's CRS, datums,
 * unit, grid factor and other benchmarks, and notes the source id, revision, line (and purpose/recipient when
 * recorded) on the benchmark. Saved only when the person applies the run. Returns the benchmark id.
 */
export function addSurveyBenchmark(ctx: ScriptContext, point: SurveyControlPoint): string {
  const helper = "building.addSurveyBenchmark";
  if (!point || typeof point !== "object") throw new ScriptRunError(`${helper} needs a new_point row from building.reviewSurveyControl.`);
  const next = onWorking(ctx, helper, (model) => {
    const crs = savedCrs(ctx, helper, model);
    const benchmark = wrap(helper, () => surveyControlBenchmark(crs, point));
    return [...(crs?.benchmarks ?? []), benchmark];
  });
  ctx.edit({ type: "set_site_crs", crs: { benchmarks: next } });
  return point.id;
}

/** What `building.compareBenchmarksWithTerrain` checks: one terrain surface, the height datum its source states, and how far apart is fine. */
export interface BenchmarkTerrainCheckSpec {
  readonly surface: string;
  /** Such as "NAVD88" or "EGM2008". A surface doesn't store its datum. */
  readonly terrainDatum: string;
  readonly tolerance: Measure;
}

const TERRAIN_OPTIONS = knownOptionKeys<BenchmarkTerrainCheckSpec>({ surface: true, terrainDatum: true, tolerance: true });

/** Read a terrain surface at each saved site benchmark and report how far apart they are. Read only. */
export function compareBenchmarksTerrain(ctx: ScriptContext, spec: BenchmarkTerrainCheckSpec): BenchmarkTerrainReport {
  const helper = "building.compareBenchmarksWithTerrain";
  assertKnownOptions(spec, TERRAIN_OPTIONS, helper);
  if (typeof spec.terrainDatum !== "string") throw new ScriptRunError(`${helper}: terrainDatum is the height datum the terrain's source states, such as "NAVD88".`);
  const toleranceMm = lengthMm(helper, spec.tolerance, "tolerance");
  return onWorking(ctx, helper, (model) => {
    savedCrs(ctx, helper, model);
    if (!model.elements[spec.surface] && sliceOf(ctx)) throw new ScriptReadError(`${helper}: there is no ${spec.surface} here. Add the surface to reads.ids, or "civil.grading_surface" to reads.kinds.`);
    try {
      return compareBenchmarksWithTerrain(model, { surfaceId: spec.surface, terrainDatum: spec.terrainDatum, toleranceMm });
    } catch (error) {
      throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
