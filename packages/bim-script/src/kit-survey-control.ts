// SPDX-License-Identifier: Apache-2.0
import { SITE_ID, SurveyControlListError, reviewSurveyControlList, siteOf, surveyControlBenchmark, unitSystemOf, type ModelState, type SiteCrs, type SurveyControlPoint, type SurveyControlReview } from "@permitzip/bim-kernel";
import { lengthOptionIn } from "./length-option";
import type { Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { onWorking, sliceOf } from "./working";

export type { SurveyControlFrame, SurveyControlPoint, SurveyControlReview, SurveyControlStatus } from "@permitzip/bim-kernel";

/** What `building.reviewSurveyControl` checks: a received control list and the frame its sender says it is in. */
export interface SurveyControlSpec {
  /** Who sent it and which revision. Kept on a benchmark added from it. */
  readonly source: { readonly id: string; readonly revision?: string };
  /** The list's CRS code, such as "EPSG:2263". */
  readonly crs: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  /** The list's unit. US survey feet ("ftUS") are not international feet ("ft"). */
  readonly units: "m" | "ft" | "ftUS";
  /** CSV text: header `id,easting,northing,elevation`, optionally `,unit` for a row in another unit. */
  readonly csv: string;
  /** Horizontal applies to the plan distance, vertical to the elevation difference. */
  readonly tolerance: { readonly horizontal: Measure; readonly vertical: Measure };
}

const OPTIONS = knownOptionKeys<SurveyControlSpec>({ source: true, crs: true, horizontalDatum: true, verticalDatum: true, units: true, csv: true, tolerance: true });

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
 * Compare a received survey control list with the site's saved benchmarks, point by point: matches (with the
 * difference per axis), differs, new_point, or not_comparable when the CRS, a datum or the unit differs from
 * the site's. Nothing is converted and no transform is fitted. Read only. Declare reads: { kinds: ["site"] }.
 */
export function reviewSurveyControl(ctx: ScriptContext, spec: SurveyControlSpec): SurveyControlReview {
  const helper = "building.reviewSurveyControl";
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${helper} needs { source, crs, horizontalDatum, verticalDatum, units, csv, tolerance }.`);
  assertKnownOptions(spec, OPTIONS, helper);
  const toleranceMm = { horizontal: lengthMm(helper, spec.tolerance?.horizontal, "tolerance.horizontal"), vertical: lengthMm(helper, spec.tolerance?.vertical, "tolerance.vertical") };
  return onWorking(ctx, helper, (model) => {
    const crs = savedCrs(ctx, helper, model);
    return wrap(helper, () => reviewSurveyControlList(crs, {
      source: spec.source, crsCode: spec.crs, horizontalDatum: spec.horizontalDatum, verticalDatum: spec.verticalDatum,
      unit: spec.units, csv: spec.csv, toleranceMm, unitSystem: unitSystemOf(model),
    }));
  });
}

/**
 * Stage one benchmark from a `new_point` row of `building.reviewSurveyControl`. Keeps the site's CRS, datums,
 * unit, grid factor and other benchmarks, and notes the source id, revision and line on the benchmark. Saved
 * only when the person applies the run. Returns the benchmark id.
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
