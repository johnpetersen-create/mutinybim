import { asElementId, lengthText } from "@permitzip/bim-kernel";
import { to, type Quantity } from "@permitzip/bim-units";
import { querySurfaceElevation, type BimElement } from "@permitzip/bim-pack/runtime";
import { CIVIL_CLASS } from "./ids";
import type { StormNetworkResult } from "./network";
import { finishedGradingSurfaces } from "./surfaces";

/**
 * The civil checks, as plain findings over a solved storm network. The lint
 * rules (`pack.ts`) emit these through the lint runner; an agent or a test
 * can read them directly.
 */

export const INLET_OVERLOADED_RULE = "civil.inlet_overloaded";
export const SLOPE_BELOW_MINIMUM_RULE = "civil.slope_below_minimum";
export const RIM_GRADE_MISMATCH_RULE = "civil.rim_grade_mismatch";

export interface CivilFinding {
  readonly rule: typeof INLET_OVERLOADED_RULE | typeof SLOPE_BELOW_MINIMUM_RULE | typeof RIM_GRADE_MISMATCH_RULE;
  readonly severity: "warning" | "error";
  /** The element the finding is about first (the inlet; the pipe; the structure), then the others it names. */
  readonly elementIds: readonly string[];
  /** Plain words, at most 160 characters. */
  readonly message: string;
  readonly fix: string;
}

const cfs = (q: Quantity<"flow_liquid">): string => to(q, "cfs").toFixed(2);

function clip(text: string): string {
  return text.length <= 160 ? text : `${text.slice(0, 157)}...`;
}

/** An inlet whose catchments send it more than its stated capacity. Inlets with no capacity are not judged. */
export function inletOverloadFindings(net: StormNetworkResult): CivilFinding[] {
  const out: CivilFinding[] = [];
  for (const s of net.site.structures) {
    if (s.classId !== CIVIL_CLASS.stormInlet || s.capacity === null) continue;
    const q = net.surfaceRunoff.get(s.id);
    if (q === undefined || q <= s.capacity) continue;
    const from = net.site.catchments.filter((c) => c.drainsTo === s.id).map((c) => c.id);
    out.push({
      rule: INLET_OVERLOADED_RULE,
      severity: "warning",
      elementIds: [s.id, ...from],
      message: clip(`${s.name} takes ${cfs(q)} cfs of runoff but can take ${cfs(s.capacity)} cfs`),
      fix: "Add an inlet, use a larger grate, or send part of the catchment elsewhere",
    });
  }
  return out;
}

function slopePairPct(slope: number | null, minSlope: number): [string, string] {
  if (slope === null) return ["no", `${(minSlope * 100).toFixed(2)} %`];
  const s = slope * 100;
  const m = minSlope * 100;
  let digits = 2;
  while (digits < 6 && s < m && s.toFixed(digits) === m.toFixed(digits)) {
    digits++;
  }
  return [`${s.toFixed(digits)} %`, `${m.toFixed(digits)} %`];
}

/** A storm pipe that falls less than its minimum slope (or rises). */
export function slopeFindings(net: StormNetworkResult): CivilFinding[] {
  const out: CivilFinding[] = [];
  for (const p of net.pipes) {
    const g = p.gravity;
    if (!g || g.status !== "too_flat" || g.minSlope === null) continue;
    const [slopePct, minSlopePct] = slopePairPct(g.slope, g.minSlope);
    out.push({
      rule: SLOPE_BELOW_MINIMUM_RULE,
      severity: "warning",
      elementIds: [p.id, p.from, p.to],
      message: clip(`Storm pipe ${p.id} runs at ${slopePct} slope; it needs at least ${minSlopePct} (${lengthText(g.shortfallMm ?? 0, net.units, { round: "up" })} more fall)`),
      fix: `Lower the invert at ${p.to} or raise it at ${p.from}`,
    });
  }
  return out;
}

/**
 * Default vertical tolerance (mm) between a storm manhole/inlet rim and the
 * proposed grading surface (~0.08 ft / 1 in). Larger offsets flag a buried or
 * proud rim so grading and structure schedules never silently disagree.
 */
export const DEFAULT_RIM_GRADE_TOLERANCE_MM = 25;

/**
 * Storm manholes and inlets whose rim sits below (buried) or proud above the
 * proposed grading surface beyond `toleranceMm`. Outfall headwalls are skipped
 * because they intentionally emerge on slopes rather than flush finished grade.
 */
export function rimGradeFindings(
  net: StormNetworkResult,
  elements: Readonly<Record<string, BimElement>>,
  toleranceMm = DEFAULT_RIM_GRADE_TOLERANCE_MM,
): CivilFinding[] {
  const proposed = finishedGradingSurfaces(elements).filter((s) => s.role === "proposed");
  if (proposed.length === 0) return [];
  const out: CivilFinding[] = [];
  for (const s of net.site.structures) {
    if (s.classId !== CIVIL_CLASS.manhole && s.classId !== CIVIL_CLASS.stormInlet) continue;
    if (s.rim === null) continue;
    const rimMm = to(s.rim, "mm");
    for (const surface of proposed) {
      const sample = querySurfaceElevation(elements, s.position.x, s.position.y, { elementId: asElementId(surface.id) });
      if (!sample) continue;
      const diffMm = rimMm - sample.elevationMm;
      if (Math.abs(diffMm) <= toleranceMm) break;
      const relation = diffMm < 0 ? "below" : "above";
      out.push({
        rule: RIM_GRADE_MISMATCH_RULE,
        severity: "warning",
        elementIds: [s.id, surface.id],
        message: clip(`${s.name} rim (${lengthText(rimMm, net.units)}) sits ${lengthText(Math.abs(diffMm), net.units)} ${relation} proposed grade (${lengthText(sample.elevationMm, net.units)})`),
        fix: `Set ${s.name} rim elevation to ${lengthText(sample.elevationMm, net.units)} or regrade ${surface.name}`,
      });
      break;
    }
  }
  return out;
}
