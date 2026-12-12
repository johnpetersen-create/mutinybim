import type { SystemKind } from "../parts";
import type { Vec2 } from "../types";
import { normalizeWorkingAngleDeg } from "../work-frame";
import { DEFAULT_PIPE_TURN_ANGLES, pipeTurnAngles, planStepsFor, turnAnglesWords } from "./pipe/turn-angles";
import type { RunDomain, RunPoint, RunSize } from "./types";
import { activePackSet } from "../packs/scope";
import { fittingFamilies } from "./fittings/library";

/**
 * The angles routed runs may take.
 *
 * Duct: a level or sloped leg may head any way in plan, and an elbow may turn
 * any angle up to `MAX_DUCT_TURN_DEG`. Sheet-metal elbows are made to the
 * angle (radius, gored and mitred elbows), and their loss coefficients
 * follow it (`bendAngleFactor`, `mitreCoefficient`). Families made only for
 * some turns (mitred with vanes: 45° and 90°) refuse other angles with the reason.
 *
 * Pipe turns only at the angles its elbows are made for, and heads in plan
 * on those angles' steps (`pipe/turn-angles.ts` reads them from the fitting
 * families in force: 45° / 90° and 45° steps unless a family makes others).
 *
 * The Route tool snaps to `ROUTE_SNAP_ANGLES_DEG` from the working angle;
 * holding Alt (Option) draws at any angle.
 */

/** Turns sharper than this fold the throat over the heel; make them as two elbows. */
export const MAX_DUCT_TURN_DEG = 135;

/** Plan headings the Route tool snaps to, in degrees from the working angle (and every multiple up to 360°). */
export const ROUTE_SNAP_ANGLES_DEG: readonly number[] = [15, 22.5];

/** The headings a snap may land on, 0 to 360° (multiples of 15° and of 22.5°). */
export function routeSnapHeadings(): number[] {
  const out = new Set<number>();
  for (const step of ROUTE_SNAP_ANGLES_DEG) for (let a = 0; a < 360 - 1e-9; a += step) out.add(Math.round(a * 1000) / 1000);
  return [...out].sort((a, b) => a - b);
}

/** Why leg `i` (vector `v`, not plumb) can't head that way in plan, or null. `angles`: the pipe's turns (45° and 90° when absent). `workFrameDeg`: active working angle (0 when absent). */
export function ductLegPlanIssue(i: number, v: RunPoint, pipe: boolean, angles: readonly number[] = DEFAULT_PIPE_TURN_ANGLES, workFrameDeg = 0): string | null {
  if (!pipe) return null;
  const deg = (((Math.atan2(v.y, v.x) * 180) / Math.PI) + 360) % 360;
  const steps = planStepsFor(angles);
  const frame = Number.isFinite(workFrameDeg) ? normalizeWorkingAngleDeg(workFrameDeg) : 0;
  const relDeg = (((deg - frame) % 360) + 360) % 360;
  if (headingOnSteps(relDeg, steps)) return null;
  if (Math.abs(frame) > 1e-6 && headingOnSteps(deg, steps)) return null;
  // Nearly on a legal heading (a point a hair off line): say how far off, since a rounded "180°" reads as legal.
  const nearRel = nearestStepHeading(relDeg, steps);
  const off = Math.abs(relDeg - nearRel);
  const nearWorld = (((nearRel + frame) % 360) + 360) % 360;
  const nearLabel = Math.abs(frame) > 1e-6 ? `${(Math.round(nearWorld * 100) / 100)}°` : `${(nearWorld % 360).toFixed(0)}°`;
  const at = off < 1 ? `${deg.toFixed(2)}°, ${off.toFixed(2)}° off ${nearLabel}` : `${deg.toFixed(0)}°`;
  const fix = off < 1 ? `; line its points up on ${nearLabel}` : "";
  if (Math.abs(frame) > 1e-6) {
    const shownFrame = Math.round(frame * 100) / 100;
    if (steps.length === 1 && steps[0] === 45) return `Leg ${i + 1} runs at ${at}; draw pipe square to the working angle (${shownFrame}°) or at 45°${fix}`;
    return `Leg ${i + 1} runs at ${at}; this run's pipe elbows turn ${turnAnglesWords(angles)}, so draw it at a multiple of ${turnAnglesWords(steps)} from the working angle (${shownFrame}°)${fix}`;
  }
  if (steps.length === 1 && steps[0] === 45) return `Leg ${i + 1} runs at ${at}; draw pipe east-west, north-south or at 45°${fix}`;
  return `Leg ${i + 1} runs at ${at}; this run's pipe elbows turn ${turnAnglesWords(angles)}, so draw it at a multiple of ${turnAnglesWords(steps)} from east-west${fix}`;
}

/** The heading on `steps` nearest `deg` (0 to 360°). */
function nearestStepHeading(deg: number, steps: readonly number[]): number {
  let best = Number.NaN;
  for (const step of steps) {
    const h = Math.round(deg / step) * step;
    if (Number.isNaN(best) || Math.abs(deg - h) < Math.abs(deg - best)) best = h;
  }
  return Number.isNaN(best) ? deg : best;
}

function headingOnSteps(deg: number, steps: readonly number[]): boolean {
  return steps.some((step) => {
    const off = ((deg % step) + step) % step;
    return off < 0.01 || off > step - 0.01;
  });
}

/**
 * Elbows of `domain` made to any angle in the set in force: the sharpest
 * turn they make, or null when no such family is in force. A domain whose
 * add-on makes its turns that way (field bends) heads any way in plan.
 */
export function anyAngleTurnLimit(domain: RunDomain): number | null {
  if (domain === "pipe") return null;
  return activePackSet().memo(`kernel.any_angle_turn#${domain}`, () => {
    let most: number | null = null;
    for (const f of fittingFamilies()) {
      if (f.domain !== domain || f.angles !== "any") continue; // only turning fittings say what they turn
      const max = f.maxTurnDeg ?? MAX_DUCT_TURN_DEG;
      most = most === null ? max : Math.max(most, max);
    }
    return most;
  });
}

/** True when a routed segment's plan heading is one routing makes. `angles`: a pipe's turns (45° and 90° when absent). `workFrameDeg`: active working angle (0 when absent). */
export function planHeadingOk(domain: RunDomain, d: RunPoint, angles: readonly number[] = DEFAULT_PIPE_TURN_ANGLES, workFrameDeg = 0): boolean {
  if (domain === "duct" || domain === "profile") return true;
  if (anyAngleTurnLimit(domain) !== null) return true;
  const deg = (((Math.atan2(d.y, d.x) * 180) / Math.PI) + 360) % 360;
  const steps = planStepsFor(angles);
  const frame = Number.isFinite(workFrameDeg) ? normalizeWorkingAngleDeg(workFrameDeg) : 0;
  const relDeg = (((deg - frame) % 360) + 360) % 360;
  return headingOnSteps(relDeg, steps) || (Math.abs(frame) > 1e-6 && headingOnSteps(deg, steps));
}

/** The elbow angle for a turn of `turn` degrees at point `at`, or the reason no elbow makes it. `angles`: a pipe's turns (45° and 90° when absent). */
export function elbowTurnFor(pipe: boolean, turn: number, tolDeg: number, at: number, angles: readonly number[] = DEFAULT_PIPE_TURN_ANGLES, maxTurnDeg: number = MAX_DUCT_TURN_DEG): number | string {
  if (pipe) {
    let best: number | null = null;
    for (const a of angles) if (Math.abs(turn - a) <= tolDeg && (best === null || Math.abs(turn - a) < Math.abs(turn - best))) best = a;
    if (best === null) return `The turn at point ${at} is ${turn.toFixed(0)}°; this run's pipe elbows turn ${turnAnglesWords(angles)}`;
    return best;
  }
  if (turn > maxTurnDeg + 0.5) return `The turn at point ${at} is ${turn.toFixed(0)}°; an elbow turns at most ${maxTurnDeg}°, so turn it in two elbows with a straight piece between`;
  return Math.round(turn * 100) / 100;
}

// ------------------------------------------------------------------ discipline-neutral legal angle snapping & L-route helpers

/** Angle snap mode requested by an editor or tool (`"snap"` uses the run's natural legal headings). */
export type RouteSnapMode = "90" | "45" | "snap" | "free";

/** Inputs used to resolve a run's legal plan headings and elbow turns from its fitting families. */
export interface RunAngleConstraintsInput {
  readonly domain: RunDomain;
  readonly systemKind?: SystemKind | undefined;
  readonly size?: RunSize | undefined;
  /** Optional explicit override of discrete elbow turn angles (degrees), e.g. `[45, 90]`. */
  readonly discreteTurnAngles?: readonly number[] | undefined;
  /** Optional active working angle (degrees, counter-clockwise from model +X) to shift legal plan headings. */
  readonly workFrameDeg?: number | undefined;
}

/** Legal heading and turn-angle constraints for a routed run. */
export interface LegalRunAngles {
  /** True when fittings allow arbitrary plan headings (not restricted to discrete steps). */
  readonly allowsAnyAngle: boolean;
  /** The plan frame can rotate even when the turns themselves are discrete. */
  readonly arbitraryHeadings?: true;
  /** Allowed discrete elbow turn angles (degrees, ascending). Empty when `allowsAnyAngle` is true. */
  readonly turnAnglesDeg: readonly number[];
  /** Plan heading step divisors (degrees, descending). Empty when `allowsAnyAngle` is true. */
  readonly planStepsDeg: readonly number[];
  /** Concrete legal plan headings in `[0, 360)` (degrees, ascending). */
  readonly headingsDeg: readonly number[];
  /** Maximum turn a single elbow can make (degrees). */
  readonly maxTurnDeg: number;
  /** Working angle already folded into `headingsDeg` (set only when a non-zero `workFrameDeg` was requested). */
  readonly workFrameDeg?: number;
}

const round3Mm = (v: number): number => Math.round(v * 1000) / 1000 || 0;

function normalizeDeg(deg: number): number {
  const n = ((deg % 360) + 360) % 360;
  return Math.abs(n - 360) < 1e-6 || Math.abs(n) < 1e-6 ? 0 : Math.round(n * 1000) / 1000;
}

function angularDiffDeg(a: number, b: number): number {
  const d = Math.abs(normalizeDeg(a) - normalizeDeg(b));
  return d > 180 ? 360 - d : d;
}

function headingsForSteps(steps: readonly number[]): number[] {
  const out = new Set<number>();
  for (const step of steps) {
    if (!Number.isFinite(step) || step <= 0) continue;
    for (let a = 0; a < 360 - 1e-9; a += step) out.add(Math.round(a * 1000) / 1000);
  }
  return [...out].sort((a, b) => a - b);
}

function snapLengthMm(lengthMm: number, gridMm: number, minMm = 1): number {
  const clamped = Math.max(minMm, lengthMm);
  if (!Number.isFinite(gridMm) || gridMm <= 0) return Math.max(minMm, Math.round(clamped));
  const snapped = Math.round(clamped / gridMm) * gridMm;
  return round3Mm(Math.max(minMm, snapped < minMm ? Math.ceil(minMm / gridMm) * gridMm : snapped));
}

function unitVec2(v: Vec2): Vec2 | null {
  const l = Math.hypot(v.x, v.y);
  if (l < 1e-6) return null;
  return { x: v.x / l, y: v.y / l };
}

function shiftHeadings(headings: readonly number[], byDeg: number): readonly number[] {
  if (!Number.isFinite(byDeg) || Math.abs(byDeg) < 1e-6) return headings;
  return [...new Set(headings.map((h) => Math.round(normalizeDeg(h + byDeg) * 1e6) / 1e6))].sort((a, b) => a - b);
}

/**
 * Compute the legal snapping headings and elbow turns for any run, system and fitting set.
 * Domains whose fittings turn to any angle allow arbitrary headings unless `discreteTurnAngles`
 * is specified; discrete-angle domains (such as pipe) derive their headings from the fitting
 * families in force (`pipeTurnAngles` / `planStepsFor`).
 */
export function legalRunAngles(input: RunAngleConstraintsInput): LegalRunAngles {
  const base = modelAxisRunAngles(input);
  const frame = input.workFrameDeg !== undefined && Number.isFinite(input.workFrameDeg) ? normalizeWorkingAngleDeg(input.workFrameDeg) : 0;
  if (Math.abs(frame) < 1e-6) return base;
  return { ...base, headingsDeg: shiftHeadings(base.headingsDeg, frame), workFrameDeg: frame };
}

function modelAxisRunAngles(input: RunAngleConstraintsInput): LegalRunAngles {
  if (input.domain === "profile") return { allowsAnyAngle: false, arbitraryHeadings: true, turnAnglesDeg: [90],
    planStepsDeg: [], headingsDeg: routeSnapHeadings(), maxTurnDeg: 90 };
  if (input.discreteTurnAngles && input.discreteTurnAngles.length > 0) {
    const turns = [...new Set(input.discreteTurnAngles.filter((a) => Number.isFinite(a) && a > 0 && a <= 180))].sort((a, b) => a - b);
    if (turns.length > 0) {
      const steps = planStepsFor(turns);
      return {
        allowsAnyAngle: false,
        turnAnglesDeg: turns,
        planStepsDeg: steps,
        headingsDeg: headingsForSteps(steps),
        maxTurnDeg: Math.max(...turns, 90),
      };
    }
  }
  // Probe planHeadingOk with an off-step vector so domains allowing arbitrary headings are detected without naming trades.
  const anyHeading = planHeadingOk(input.domain, { x: 1, y: 0.37, z: 0 });
  if (anyHeading) {
    return {
      allowsAnyAngle: true,
      turnAnglesDeg: [],
      planStepsDeg: [],
      headingsDeg: routeSnapHeadings(),
      maxTurnDeg: anyAngleTurnLimit(input.domain) ?? MAX_DUCT_TURN_DEG,
    };
  }
  const turns = input.domain === "pipe" ? pipeTurnAngles(input.systemKind, input.size?.shape === "pipe" ? input.size : undefined) : DEFAULT_PIPE_TURN_ANGLES;
  const steps = planStepsFor(turns);
  return {
    allowsAnyAngle: false,
    turnAnglesDeg: turns,
    planStepsDeg: steps,
    headingsDeg: headingsForSteps(steps),
    maxTurnDeg: Math.max(...turns, 90),
  };
}

/** True when a single elbow (or straight continuation) can legally make a turn of `turnDeg`. */
export function isLegalTurnAngle(legal: LegalRunAngles, turnDeg: number, tolDeg = 0.5): boolean {
  if (turnDeg <= tolDeg) return true;
  if (legal.allowsAnyAngle) return turnDeg <= legal.maxTurnDeg + tolDeg;
  return legal.turnAnglesDeg.some((a) => Math.abs(turnDeg - a) <= tolDeg);
}

/**
 * The concrete plan headings (degrees in `[0, 360)`) to snap to for `legal` under `mode`.
 * Returns `null` ONLY when `mode === "free"` AND the run's fittings allow arbitrary angles;
 * discrete-angle runs ALWAYS return their legal headings even in `"free"` mode so clicks never
 * produce an illegal off-axis leg.
 */
export function effectiveSnapHeadings(legal: LegalRunAngles, mode: RouteSnapMode): readonly number[] | null {
  if (mode === "90") return [0, 90, 180, 270];
  if (mode === "45") {
    const h45 = headingsForSteps([45]);
    if (legal.allowsAnyAngle || legal.arbitraryHeadings) return h45;
    const filtered = h45.filter((h) => legal.headingsDeg.some((l) => angularDiffDeg(h, l) < 0.05));
    return filtered.length > 0 ? filtered : legal.headingsDeg;
  }
  if (mode === "free") {
    return legal.allowsAnyAngle || legal.arbitraryHeadings ? null : legal.headingsDeg;
  }
  return legal.headingsDeg;
}

/** Effective work-frame angle for snapping: discrete-angle runs keep model axes unless the frame itself sits on a legal step. */
function effectiveFrameDeg(legal: LegalRunAngles, workFrameDeg = 0): number {
  if (!Number.isFinite(workFrameDeg) || Math.abs(workFrameDeg) < 1e-6) return 0;
  if (legal.allowsAnyAngle || legal.arbitraryHeadings) return workFrameDeg;
  return headingOnSteps(normalizeDeg(workFrameDeg), legal.planStepsDeg) ? workFrameDeg : 0;
}

export interface OrthogonalLRouteInput {
  readonly from: Vec2;
  readonly to: Vec2;
  /** Outward direction the first leg must leave `from` along (e.g. a branch takeoff or connector). */
  readonly startDir?: Vec2 | undefined;
  /** Outward direction of the target connector at `to` (the final leg must arrive along `-endDir`). */
  readonly endDir?: Vec2 | undefined;
  readonly workFrameDeg?: number | undefined;
  readonly gridMm?: number | undefined;
  readonly minLegMm?: number | undefined;
  readonly legal?: LegalRunAngles | undefined;
}

/**
 * Build a clean in-plane orthogonal route (1 straight leg, 2-leg L-bend, or 3-leg Z-jog)
 * from `from` to `to`, honoring `startDir` (leaving straight out) and `endDir` (arriving
 * straight into a connector or branch). Returns the intermediate and final waypoints after `from`.
 */
export function planOrthogonalLRoute(input: OrthogonalLRouteInput): readonly Vec2[] | null {
  const { from, to } = input;
  const minLeg = Math.max(1, input.minLegMm ?? 152.4);
  const grid = input.gridMm ?? 0;
  const u = input.startDir ? unitVec2(input.startDir) : null;
  const v = input.endDir ? unitVec2(input.endDir) : null;
  const rPt = (p: Vec2): Vec2 => ({ x: round3Mm(p.x), y: round3Mm(p.y) });

  if (u && v) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const det = u.x * v.y - u.y * v.x;
    if (Math.abs(det) > 0.1) {
      const a = (dx * v.y - dy * v.x) / det;
      const b = (dx * u.y - dy * u.x) / det;
      if (a >= minLeg - 0.5 && b >= minLeg - 0.5) {
        const corner = rPt({ x: from.x + u.x * a, y: from.y + u.y * a });
        return [corner, rPt(to)];
      }
      // Behind one of the connectors: leave straight out by minLeg, jog to clear, arrive along -v.
      const clearA = Math.max(minLeg, a);
      const clearB = Math.max(minLeg, b);
      const p1 = rPt({ x: from.x + u.x * clearA, y: from.y + u.y * clearA });
      const p2 = rPt({ x: to.x + v.x * clearB, y: to.y + v.y * clearB });
      const left = { x: -u.y, y: u.x };
      const corner = rPt({ x: p1.x + left.x * ((p2.x - p1.x) * left.x + (p2.y - p1.y) * left.y), y: p1.y + left.y * ((p2.x - p1.x) * left.x + (p2.y - p1.y) * left.y) });
      const pts = [p1, corner, p2, rPt(to)].filter((p, i, arr) => i === 0 || Math.hypot(p.x - arr[i - 1]!.x, p.y - arr[i - 1]!.y) > 1);
      return pts.length > 0 ? pts : null;
    }
    // Parallel or opposite startDir and endDir: straight if colinear, else 3-leg Z-jog.
    const left = { x: -u.y, y: u.x };
    const along = dx * u.x + dy * u.y;
    const perp = dx * left.x + dy * left.y;
    const facing = u.x * v.x + u.y * v.y < -0.9;
    if (facing && Math.abs(perp) < 1 && along >= minLeg - 0.5) return [rPt(to)];
    if (facing && along >= 2 * minLeg && Math.abs(perp) >= minLeg) {
      const mid = along / 2;
      const c1 = rPt({ x: from.x + u.x * mid, y: from.y + u.y * mid });
      const c2 = rPt({ x: c1.x + left.x * perp, y: c1.y + left.y * perp });
      return [c1, c2, rPt(to)];
    }
    const p1 = rPt({ x: from.x + u.x * minLeg, y: from.y + u.y * minLeg });
    const p2 = rPt({ x: to.x + v.x * minLeg, y: to.y + v.y * minLeg });
    const jogSide = Math.abs(perp) >= minLeg ? 0 : minLeg;
    const c1 = rPt({ x: p1.x + left.x * (perp + jogSide), y: p1.y + left.y * (perp + jogSide) });
    const pts = [p1, c1, p2, rPt(to)].filter((p, i, arr) => i === 0 || Math.hypot(p.x - arr[i - 1]!.x, p.y - arr[i - 1]!.y) > 1);
    return pts.length > 0 ? pts : null;
  }

  if (u) {
    const left = { x: -u.y, y: u.x };
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const along = dx * u.x + dy * u.y;
    const perp = dx * left.x + dy * left.y;
    if (Math.abs(perp) < 1 && along >= minLeg - 0.5) {
      const d = snapLengthMm(along, grid, minLeg);
      return [rPt({ x: from.x + u.x * d, y: from.y + u.y * d })];
    }
    const leg1 = snapLengthMm(along, grid, minLeg);
    const sideSign = perp >= 0 ? 1 : -1;
    const leg2 = snapLengthMm(Math.abs(perp), grid, minLeg);
    const corner = rPt({ x: from.x + u.x * leg1, y: from.y + u.y * leg1 });
    const end = rPt({ x: corner.x + left.x * sideSign * leg2, y: corner.y + left.y * sideSign * leg2 });
    return [corner, end];
  }

  if (v) {
    const left = { x: -v.y, y: v.x };
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const out = dx * v.x + dy * v.y;
    const side = dx * left.x + dy * left.y;
    if (Math.abs(side) < 1 && out >= minLeg - 0.5) return [rPt(to)];
    if (out >= minLeg - 0.5 && Math.abs(side) >= minLeg - 0.5) {
      const corner = rPt({ x: to.x + v.x * out, y: to.y + v.y * out });
      return [corner, rPt(to)];
    }
    const clearOut = Math.max(minLeg, out);
    const c2 = rPt({ x: to.x + v.x * clearOut, y: to.y + v.y * clearOut });
    const c1 = rPt({ x: from.x + v.x * (clearOut - out), y: from.y + v.y * (clearOut - out) });
    const pts = [c1, c2, rPt(to)].filter((p, i, arr) => i === 0 || Math.hypot(p.x - arr[i - 1]!.x, p.y - arr[i - 1]!.y) > 1);
    return pts.length > 0 ? pts : null;
  }

  // Free start and free target: orthogonal 2-leg L-bend aligned with the active working frame.
  const frameDeg = input.workFrameDeg !== undefined && Number.isFinite(input.workFrameDeg) ? normalizeWorkingAngleDeg(input.workFrameDeg) : 0;
  const rad = (frameDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  if (Math.hypot(lx, ly) < 1e-6) return null;
  const absX = Math.abs(lx);
  const absY = Math.abs(ly);
  const toWorld = (wx: number, wy: number): Vec2 => rPt({ x: from.x + wx * cos - wy * sin, y: from.y + wx * sin + wy * cos });
  if (absX < minLeg || absY < minLeg) {
    if (absX >= absY) {
      const d = snapLengthMm(absX, grid, minLeg) * Math.sign(lx || 1);
      return [toWorld(d, 0)];
    }
    const d = snapLengthMm(absY, grid, minLeg) * Math.sign(ly || 1);
    return [toWorld(0, d)];
  }
  const sx = snapLengthMm(absX, grid, minLeg) * Math.sign(lx);
  const sy = snapLengthMm(absY, grid, minLeg) * Math.sign(ly);
  const corner = absX >= absY ? toWorld(sx, 0) : toWorld(0, sy);
  return [corner, toWorld(sx, sy)];
}

export interface SnapRouteWaypointInput {
  readonly from: Vec2;
  readonly raw: Vec2;
  readonly legal: LegalRunAngles;
  readonly mode: RouteSnapMode;
  readonly gridMm: number;
  readonly workFrameDeg?: number | undefined;
  /** When true, discrete-angle runs snap relative to `workFrameDeg` instead of falling back to model axes. */
  readonly honorWorkFrame?: boolean | undefined;
  /** Previous leg heading (or connector outward vector) used to enforce legal elbow turns. */
  readonly incomingDir?: Vec2 | undefined;
  /** When true, the first leg must leave straight along `incomingDir` (e.g. a branch takeoff or part connector). */
  readonly mustLeaveAlongIncoming?: boolean | undefined;
  /**
   * When to auto-insert a clean 2-leg L-bend:
   * - `"off"`: always single snapped leg
   * - `"when_blocked"` (default): 2-leg L-bend when leaving `mustLeaveAlongIncoming` off-axis or when no single elbow can reach the cursor direction
   * - `"off_axis"`: also 2-leg orthogonal L-bend when clicking off-axis under `"90"` or `"45"` snap
   */
  readonly autoLRoute?: "off" | "when_blocked" | "off_axis" | undefined;
  readonly minLegMm?: number | undefined;
}

export interface SnapRouteWaypointResult {
  /** One point (direct leg) or two points (`[corner, target]` for a clean 2-leg L-bend). */
  readonly points: readonly Vec2[];
  /** Plan heading (degrees in `[0, 360)`) of the final leg. */
  readonly headingDeg: number;
  /** True when a 2-leg elbowed L-route was inserted automatically. */
  readonly autoBent: boolean;
}

/**
 * Snap a raw plan pointer `raw` from `from` to a guaranteed-legal waypoint (or clean 2-leg
 * elbowed L-route) for any run domain, fitting set and angle-snap mode. Never emits an
 * illegal heading that the kernel would refuse.
 */
export function snapRouteWaypoint(input: SnapRouteWaypointInput): SnapRouteWaypointResult {
  const { from, raw, mode, gridMm } = input;
  // Headings folded onto a working angle by `legalRunAngles` go back onto model axes; the frame is applied once below.
  const legalShift = input.legal.workFrameDeg ?? 0;
  const legal: LegalRunAngles = Math.abs(legalShift) < 1e-6 ? input.legal : { ...input.legal, headingsDeg: shiftHeadings(input.legal.headingsDeg, -legalShift) };
  const honorFrame = input.honorWorkFrame === true || Math.abs(legalShift) > 1e-6;
  const requestedFrame = input.workFrameDeg ?? (Math.abs(legalShift) > 1e-6 ? legalShift : undefined);
  const autoL = input.autoLRoute ?? "when_blocked";
  const minLeg = Math.max(1, input.minLegMm ?? 152.4);
  const dx = raw.x - from.x;
  const dy = raw.y - from.y;
  const rawLen = Math.hypot(dx, dy);
  if (rawLen < 1e-6) return { points: [{ x: round3Mm(from.x), y: round3Mm(from.y) }], headingDeg: 0, autoBent: false };

  const inDir = input.incomingDir ? unitVec2(input.incomingDir) : null;
  const inDeg = inDir ? normalizeDeg((Math.atan2(inDir.y, inDir.x) * 180) / Math.PI) : null;

  // 1. Anchor that must leave straight out (branch takeoff, part connector, fitting open port):
  if (input.mustLeaveAlongIncoming && inDir && inDeg !== null) {
    const left = { x: -inDir.y, y: inDir.x };
    const along = dx * inDir.x + dy * inDir.y;
    const perp = dx * left.x + dy * left.y;
    const nearlyStraight = along > 0 && Math.abs(perp) < minLeg * 0.65 && Math.abs(perp) < along * 0.35;
    if (autoL === "off" || nearlyStraight) {
      const dist = snapLengthMm(along, gridMm, gridMm > 0 ? gridMm : 1);
      const pt = { x: round3Mm(from.x + inDir.x * dist), y: round3Mm(from.y + inDir.y * dist) };
      return { points: [pt], headingDeg: inDeg, autoBent: false };
    }
    const lpts = planOrthogonalLRoute({ from, to: raw, startDir: inDir, gridMm, minLegMm: minLeg, legal });
    if (lpts && lpts.length > 0) {
      const prevPt = lpts.length >= 2 ? lpts[lpts.length - 2]! : from;
      const lastPt = lpts[lpts.length - 1]!;
      const headingDeg = normalizeDeg((Math.atan2(lastPt.y - prevPt.y, lastPt.x - prevPt.x) * 180) / Math.PI);
      return { points: lpts, headingDeg, autoBent: lpts.length > 1 };
    }
  }

  const frameDeg = honorFrame
    ? (requestedFrame !== undefined && Number.isFinite(requestedFrame) ? normalizeWorkingAngleDeg(requestedFrame) : 0)
    : effectiveFrameDeg(legal, requestedFrame ?? 0);
  const rawModelDeg = normalizeDeg((Math.atan2(dy, dx) * 180) / Math.PI);
  const headings = effectiveSnapHeadings(legal, mode);

  // 2. Arbitrary angle allowed (only when mode === "free" AND fittings allow any angle):
  if (headings === null) {
    let chosenDeg = rawModelDeg;
    if (inDeg !== null && !isLegalTurnAngle(legal, angularDiffDeg(inDeg, chosenDeg))) {
      // Clamp back-turn to the maximum legal elbow turn on the side the pointer is on.
      const signed = ((rawModelDeg - inDeg + 540) % 360) - 180;
      const sign = signed >= 0 ? 1 : -1;
      chosenDeg = normalizeDeg(inDeg + sign * legal.maxTurnDeg);
    }
    const rad = (chosenDeg * Math.PI) / 180;
    const ux = Math.round(Math.cos(rad) * 1e9) / 1e9;
    const uy = Math.round(Math.sin(rad) * 1e9) / 1e9;
    const proj = dx * ux + dy * uy;
    const dist = snapLengthMm(proj, gridMm, gridMm > 0 ? gridMm : 1);
    return {
      points: [{ x: round3Mm(from.x + ux * dist), y: round3Mm(from.y + uy * dist) }],
      headingDeg: chosenDeg,
      autoBent: false,
    };
  }

  // 3. Discrete snap headings: filter to headings that make a legal turn from `inDir` (if present).
  const candidates = headings.map((h) => normalizeDeg(h + frameDeg));
  let pool = candidates;
  if (inDeg !== null) {
    const valid = candidates.filter((h) => isLegalTurnAngle(legal, angularDiffDeg(inDeg, h)));
    if (valid.length > 0) {
      pool = valid;
    } else {
      const fullValid = legal.headingsDeg.map((h) => normalizeDeg(h + frameDeg)).filter((h) => isLegalTurnAngle(legal, angularDiffDeg(inDeg, h)));
      if (fullValid.length > 0) pool = fullValid;
    }
  }

  let bestDeg = pool[0] ?? 0;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const h of pool) {
    const gap = angularDiffDeg(h, rawModelDeg);
    if (gap < bestGap) {
      bestGap = gap;
      bestDeg = h;
    }
  }

  // 4. Optional 2-leg L-route fallback when clicking clearly off-axis (or turning back past maxTurnDeg):
  if (autoL === "off_axis" && (mode === "90" || mode === "45") && bestGap > 10) {
    const lpts = planOrthogonalLRoute({
      from,
      to: raw,
      ...(inDir && !isLegalTurnAngle(legal, angularDiffDeg(inDeg!, rawModelDeg)) ? { startDir: { x: -inDir.y, y: inDir.x } } : {}),
      workFrameDeg: frameDeg,
      gridMm,
      minLegMm: minLeg,
      legal,
    });
    if (lpts && lpts.length === 2) {
      const [c, end] = lpts;
      const firstLegDeg = normalizeDeg((Math.atan2(c!.y - from.y, c!.x - from.x) * 180) / Math.PI);
      const okFirst = inDeg === null || isLegalTurnAngle(legal, angularDiffDeg(inDeg, firstLegDeg));
      if (okFirst) {
        const headingDeg = normalizeDeg((Math.atan2(end!.y - c!.y, end!.x - c!.x) * 180) / Math.PI);
        return { points: lpts, headingDeg, autoBent: true };
      }
    }
  }

  if (autoL !== "off" && inDir && inDeg !== null && angularDiffDeg(inDeg, rawModelDeg) > legal.maxTurnDeg + 5) {
    // Pointer is behind the incoming leg beyond a single elbow's max turn:
    // if there is room sideways + backwards, build a clean 90° + 90° U-turn bend.
    const left = { x: -inDir.y, y: inDir.x };
    const side = dx * left.x + dy * left.y;
    const back = -(dx * inDir.x + dy * inDir.y);
    if (Math.abs(side) >= minLeg && back >= minLeg && isLegalTurnAngle(legal, 90)) {
      const sideSign = side >= 0 ? 1 : -1;
      const leg1 = snapLengthMm(Math.abs(side), gridMm, minLeg);
      const leg2 = snapLengthMm(back, gridMm, minLeg);
      const corner = { x: round3Mm(from.x + left.x * sideSign * leg1), y: round3Mm(from.y + left.y * sideSign * leg1) };
      const end = { x: round3Mm(corner.x - inDir.x * leg2), y: round3Mm(corner.y - inDir.y * leg2) };
      const headingDeg = normalizeDeg(inDeg + 180);
      return { points: [corner, end], headingDeg, autoBent: true };
    }
  }

  const rad = (bestDeg * Math.PI) / 180;
  const ux = Math.round(Math.cos(rad) * 1e9) / 1e9;
  const uy = Math.round(Math.sin(rad) * 1e9) / 1e9;
  const proj = dx * ux + dy * uy;
  const dist = snapLengthMm(proj > 0 ? proj : rawLen, gridMm, gridMm > 0 ? gridMm : 1);
  return {
    points: [{ x: round3Mm(from.x + ux * dist), y: round3Mm(from.y + uy * dist) }],
    headingDeg: bestDeg,
    autoBent: false,
  };
}
