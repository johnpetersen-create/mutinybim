// SPDX-License-Identifier: Apache-2.0
import { caseworkRuns } from "@permitzip/bim-kernel";
import { countertopReports, COUNTERTOP_KIND, type CountertopOptions, type CountertopReport } from "@permitzip/bim-pack-architecture";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onCompleteWorking } from "./working";

/** A hole through the top: a box centred at `at`, or its own corners. */
export interface CountertopCutoutSpec {
  readonly at?: PlanPoint;
  readonly width?: Measure;
  readonly depth?: Measure;
  /** Counter-clockwise. Default 0. */
  readonly rotationDeg?: number;
  readonly points?: readonly PlanPoint[];
}

export interface CountertopSpec {
  /** Cabinets in one straight run. The top takes their line, depth and height. Or give `level`, `points` and `underside`. */
  readonly casework?: readonly string[];
  /** Past the run. `left` and `right` are as seen looking along it, the way its cabinets are turned. */
  readonly overhang?: { readonly start?: Measure; readonly end?: Measure; readonly left?: Measure; readonly right?: Measure };
  readonly level?: string;
  readonly points?: readonly PlanPoint[];
  /** The underside above the level. */
  readonly underside?: Measure;
  readonly thickness: Measure;
  readonly cutouts?: readonly CountertopCutoutSpec[];
  /** Material id, such as "architecture.quartz_counter". */
  readonly material?: string;
  readonly mark?: string;
  readonly id?: string;
}

export interface CountertopReportSpec {
  /** Only these tops. Default: every countertop. */
  readonly ids?: readonly string[];
  /** Report a top that reaches further than this past the casework under it. */
  readonly maxReach?: Measure;
  /** Report a cutout that leaves a narrower strip of top than this. */
  readonly minStrip?: Measure;
}

const SPEC_OPTIONS = knownOptionKeys<CountertopSpec>({ casework: true, overhang: true, level: true, points: true, underside: true, thickness: true, cutouts: true, material: true, mark: true, id: true });
const OVERHANG_OPTIONS = knownOptionKeys<NonNullable<CountertopSpec["overhang"]>>({ start: true, end: true, left: true, right: true });
const CUTOUT_OPTIONS = knownOptionKeys<CountertopCutoutSpec>({ at: true, width: true, depth: true, rotationDeg: true, points: true });
const REPORT_OPTIONS = knownOptionKeys<CountertopReportSpec>({ ids: true, maxReach: true, minStrip: true });

const HELPER = "building.countertop";
interface Flat { readonly x: number; readonly y: number }
const flat = (p: PlanPoint): Flat => ({ x: measureIn(p.x, "mm"), y: measureIn(p.y, "mm") });
const tenth = (n: number): number => Math.round(n * 10) / 10;

function runOutline(ctx: ScriptContext, ids: readonly string[], overhang: CountertopSpec["overhang"]): { readonly levelId: string; readonly undersideMm: number; readonly outline: readonly Flat[] } {
  const found = onCompleteWorking(ctx, HELPER, (model) => {
    try { return caseworkRuns(model.elements, { elementIds: ids }); } catch (error) { throw new ScriptRunError(`${HELPER}: ${error instanceof Error ? error.message : String(error)}`); }
  });
  const [run, ...others] = found.runs;
  if (found.notMeasured.length > 0) throw new ScriptRunError(`${HELPER}: ${found.notMeasured.map((n) => n.elementId).join(", ")} has no height or size of its own, so the top's height isn't known. Give the cabinet a height.`);
  if (!run || others.length > 0) throw new ScriptRunError(`${HELPER}: these cabinets make ${found.runs.length} runs, not one. Draw a top for each run, or give level, points and underside for one that turns a corner.`);
  if (overhang) assertKnownOptions(overhang, OVERHANG_OPTIONS, HELPER);
  const past = (m: Measure | undefined): number => (m === undefined ? 0 : measureIn(m, "mm"));
  const a = (run.rotationDeg * Math.PI) / 180, u = { x: Math.cos(a), y: Math.sin(a) };
  // The run's two ends can be listed either way round; the direction is its cabinets'.
  const forward = (run.end.x - run.start.x) * u.x + (run.end.y - run.start.y) * u.y >= 0;
  const [from, to] = forward ? [run.start, run.end] : [run.end, run.start];
  const at = (p: Flat, along: number, left: number): Flat => ({ x: tenth(p.x + u.x * along - u.y * left), y: tenth(p.y + u.y * along + u.x * left) });
  const half = run.depthMm / 2, right = -half - past(overhang?.right), left = half + past(overhang?.left);
  return { levelId: run.levelId, undersideMm: run.baseMm + run.heightMm, outline: [at(from, -past(overhang?.start), right), at(to, past(overhang?.end), right), at(to, past(overhang?.end), left), at(from, -past(overhang?.start), left)] };
}

function cutoutRing(c: CountertopCutoutSpec, i: number): readonly Flat[] {
  assertKnownOptions(c, CUTOUT_OPTIONS, `${HELPER} cutouts[${i}]`);
  if (c.points) {
    if (c.at !== undefined || c.width !== undefined || c.depth !== undefined || c.rotationDeg !== undefined) throw new ScriptRunError(`${HELPER}: cutouts[${i}] has points, so leave out at, width, depth and rotationDeg.`);
    return c.points.map(flat);
  }
  if (!c.at || !c.width || !c.depth) throw new ScriptRunError(`${HELPER}: give cutouts[${i}] at, width and depth, or points.`);
  const o = flat(c.at), w = measureIn(c.width, "mm") / 2, d = measureIn(c.depth, "mm") / 2, r = ((c.rotationDeg ?? 0) * Math.PI) / 180;
  if (!(w > 0 && d > 0 && Number.isFinite(w) && Number.isFinite(d))) throw new ScriptRunError(`${HELPER}: cutouts[${i}] needs a width and depth above 0.`);
  if (!Number.isFinite(r)) throw new ScriptRunError(`${HELPER}: give cutouts[${i}] a finite rotation in degrees.`);
  return ([[-w, -d], [w, -d], [w, d], [-w, d]] as const).map(([x, y]) => ({ x: tenth(o.x + x * Math.cos(r) - y * Math.sin(r)), y: tenth(o.y + x * Math.sin(r) + y * Math.cos(r)) }));
}

export function drawCountertop(ctx: ScriptContext, spec: CountertopSpec): string {
  assertKnownOptions(spec, SPEC_OPTIONS, HELPER);
  const drawn = spec.level !== undefined || spec.points !== undefined || spec.underside !== undefined;
  if (spec.casework && drawn) throw new ScriptRunError(`${HELPER}: casework gives the top its level, outline and height. Leave out level, points and underside, or leave out casework.`);
  if (!spec.casework && spec.overhang) throw new ScriptRunError(`${HELPER}: overhang goes with casework. Draw it into points instead.`);
  let place: { readonly levelId: string; readonly undersideMm: number; readonly outline: readonly Flat[] };
  if (spec.casework) place = runOutline(ctx, spec.casework, spec.overhang);
  else if (spec.level !== undefined && spec.points && spec.underside) place = { levelId: levelOf(ctx, spec.level), undersideMm: measureIn(spec.underside, "mm"), outline: spec.points.map(flat) };
  else throw new ScriptRunError(`${HELPER}: give casework, or level, points and underside.`);
  const elementId = spec.id ?? ctx.id("countertop");
  const holes = (spec.cutouts ?? []).map(cutoutRing);
  ctx.edit({
    type: "create_element", kind: COUNTERTOP_KIND, elementId, levelId: place.levelId, size: { thicknessMm: measureIn(spec.thickness, "mm") },
    placement: { kind: "area", outline: place.outline, ...(holes.length > 0 ? { holes } : {}) },
    values: { "architecture.base_offset_mm": tenth(place.undersideMm), ...(spec.material ? { "material.id": spec.material } : {}), ...(spec.mark ? { mark: spec.mark } : {}) },
  });
  return elementId;
}

export function reportCountertops(ctx: ScriptContext, spec: CountertopReportSpec): readonly CountertopReport[] {
  assertKnownOptions(spec, REPORT_OPTIONS, "building.countertopReport");
  const options: CountertopOptions = { ...(spec.ids ? { ids: spec.ids } : {}), ...(spec.maxReach ? { maxReachMm: measureIn(spec.maxReach, "mm") } : {}), ...(spec.minStrip ? { minStripMm: measureIn(spec.minStrip, "mm") } : {}) };
  const out = onCompleteWorking(ctx, "building.countertopReport", (model) => countertopReports(model, options));
  if ("refused" in out) throw new ScriptRunError(`building.countertopReport: ${out.refused}`);
  return out;
}
