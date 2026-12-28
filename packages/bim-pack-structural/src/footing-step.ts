// SPDX-License-Identifier: Apache-2.0
import { planAreaCoverage, type BimElement } from "@permitzip/bim-kernel";
import { readFootingButts } from "./footing-butt";
import type { Vec2 } from "@permitzip/bim-kernel/types";
import { drawnFootingThicknessMm, footingPlanOutline, footingTopMm } from "./bodies";
import { readFootingSteps, toWorld } from "./footing-outline";
import { isWallFooting } from "./stem-walls";

/**
 * The typical footing step (detail "TYP FOOTING STEP"): a continuous footing of thickness T whose top of footing steps
 * down in stages. The top steps down in risers, and the bottom steps down in the same number of drops, each drop
 * back from the first riser so the footing stays thicker than T only through the step. Both end where the top has
 * stepped all the way down and the bottoms meet.
 *
 * From the first riser back into the higher footing: the last bottom drop is at least 8" back, and each earlier drop is
 * at least twice the drop further. The risers of the top are the same distance apart.
 *
 * The numbers are the owner's typical detail: a drop of at most 2'-0", the run between two drops at least twice
 * the drop, the last drop at least 8" back from the first riser, and each riser a whole number of 8" masonry courses
 * so the steps align with the masonry. They are a drafting standard, not a code requirement, and each can be set for a
 * project. Nothing here checks bearing, frost depth, reinforcement or the lap of the bars.
 */
export interface FootingStepLimits {
  /** The most one drop in the higher footing's bottom may be, mm. */
  readonly maxDropMm: number;
  /** Two drops are at least this many times the larger drop apart. */
  readonly minRunFactor: number;
  /** The last drop is at least this far back from the riser, mm. */
  readonly minRiserOffsetMm: number;
  /** The riser (the change in top of footing) is a whole number of these, mm. 0 turns the check off. */
  readonly courseMm: number;
}

const MM_PER_IN = 25.4;

export const FOOTING_STEP_LIMITS: FootingStepLimits = {
  maxDropMm: 24 * MM_PER_IN,
  minRunFactor: 2,
  minRiserOffsetMm: 8 * MM_PER_IN,
  courseMm: 8 * MM_PER_IN,
};

/** Two elevations or stations this close are the same. */
const TOL_MM = 1;
/** Two end edges this close, in plan, are one riser line. */
const MEET_MM = 25;
const MAX_STAGES = 4;

/** What a step needs, as the planner gives it: the drops from the far end toward the riser, and where each falls. */
export interface FootingStepPlan {
  readonly riseMm: number;
  /** Each drop in the higher footing's bottom, from the far one toward the riser. They add up to the rise. */
  readonly dropsMm: readonly number[];
  /** Distance of each drop from the riser, mm, into the higher footing. The last is the riser offset. */
  readonly stationsMm: readonly number[];
  /**
   * The top of footing steps down the same number of times, in as many risers, the first at station 0. This is the
   * distance from each riser to the next, mm: one fewer than the drops. The footing between two risers is thicker
   * than T, because its bottom has already dropped.
   */
  readonly topRunsMm: readonly number[];
}

export type FootingStepPlanResult = { readonly ok: true; readonly plan: FootingStepPlan } | { readonly ok: false; readonly reason: string };

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const inchesText = (mm: number): string => `${Math.round((mm / MM_PER_IN) * 100) / 100} in.`;

/** Whether the rise is a whole number of courses. The course 0 turns the check off. */
export function riseOnCourse(riseMm: number, courseMm: number): boolean {
  if (!(courseMm > 0)) return true;
  return Math.abs(riseMm - Math.round(riseMm / courseMm) * courseMm) <= TOL_MM;
}

/**
 * Lays out a step that meets every limit. The rise is the change in top of footing. The bottom of the higher footing
 * drops in `stages` equal drops (default two, as the detail draws, or more if the rise needs them) that together
 * equal the rise, so the bottoms meet where the top has stepped all the way down. The top steps down in the same number of
 * risers, the first at station 0, each a drop lower than the last. The last drop sits `riserOffsetMm` back from the riser (at least
 * the minimum), and each earlier drop sits the minimum run back from the next.
 */
export function planFootingStep(input: { readonly riseMm: number; readonly stages?: number; readonly riserOffsetMm?: number; readonly limits?: FootingStepLimits }): FootingStepPlanResult {
  const limits = input.limits ?? FOOTING_STEP_LIMITS;
  const { riseMm } = input;
  if (!Number.isFinite(riseMm) || !(riseMm > TOL_MM)) return { ok: false, reason: "the rise (the change in top of footing) must be a positive length" };
  if (!riseOnCourse(riseMm, limits.courseMm)) {
    const below = Math.floor(riseMm / limits.courseMm) * limits.courseMm;
    const options = [below, below + limits.courseMm].filter((v) => v > 0).map(inchesText).join(" or ");
    return { ok: false, reason: `a rise of ${inchesText(riseMm)} is not a whole number of ${inchesText(limits.courseMm)} courses, so the step cannot align with the masonry; use ${options}` };
  }
  const needed = Math.max(1, Math.ceil((riseMm - TOL_MM) / limits.maxDropMm));
  // Each stage is one drop of the bottom and one riser of the top, and every riser is a whole number of courses.
  const stageOk = (n: number) => n >= needed && n <= MAX_STAGES && riseOnCourse(riseMm / n, limits.courseMm);
  let stages: number;
  if (input.stages !== undefined) {
    stages = input.stages;
    if (!Number.isInteger(stages) || stages < 1 || stages > MAX_STAGES) return { ok: false, reason: `stages must be a whole number from 1 to ${MAX_STAGES}` };
    if (stages < needed) return { ok: false, reason: `a rise of ${inchesText(riseMm)} needs at least ${needed} drops, because one drop is at most ${inchesText(limits.maxDropMm)}` };
    if (!stageOk(stages)) return { ok: false, reason: `a rise of ${inchesText(riseMm)} in ${stages} equal stages is ${inchesText(riseMm / stages)} each, which is not a whole number of ${inchesText(limits.courseMm)} courses; each riser must align with the masonry` };
  } else {
    // Two stages, as the detail draws, or the fewest more that the rise needs; one stage only where two cannot be whole courses.
    const order = [...Array.from({ length: MAX_STAGES - Math.max(2, needed) + 1 }, (_, i) => Math.max(2, needed) + i), ...Array.from({ length: Math.max(2, needed) - needed }, (_, i) => needed + i)];
    const found = order.find(stageOk);
    if (found === undefined) return { ok: false, reason: `a rise of ${inchesText(riseMm)} cannot be split into ${needed} to ${MAX_STAGES} equal stages that are each a whole number of ${inchesText(limits.courseMm)} courses and at most ${inchesText(limits.maxDropMm)}` };
    stages = found;
  }
  // A zero project minimum permits short setbacks. The last layer still needs a footprint.
  const offset = input.riserOffsetMm ?? (limits.minRiserOffsetMm || FOOTING_STEP_LIMITS.minRiserOffsetMm);
  if (round3(offset) <= 0) return { ok: false, reason: "give the last drop a positive setback so the bottom layer has a footprint" };
  if (!Number.isFinite(offset) || offset < limits.minRiserOffsetMm - TOL_MM) return { ok: false, reason: `the last drop must be at least ${inchesText(limits.minRiserOffsetMm)} back from the riser` };
  const drop = riseMm / stages;
  const dropsMm = Array.from({ length: stages }, () => round3(drop));
  const stationsMm: number[] = new Array<number>(stages).fill(0);
  let station = offset;
  for (let i = stages - 1; i >= 0; i--) {
    stationsMm[i] = round3(station);
    station += limits.minRunFactor * drop;
  }
  const topRunsMm = Array.from({ length: stages - 1 }, () => round3(limits.minRunFactor * drop));
  return { ok: true, plan: { riseMm, dropsMm, stationsMm, topRunsMm } };
}

/** A drop in the higher footing's bottom, `stationMm` back from the riser. A drop at station 0 is right at the riser. */
export interface BottomDrop {
  readonly stationMm: number;
  readonly dropMm: number;
}

export interface FootingStepProfile {
  readonly riseMm: number;
  readonly drops: readonly BottomDrop[];
}

export type FootingStepProblem =
  | { readonly kind: "course"; readonly riseMm: number; readonly courseMm: number }
  | { readonly kind: "drop"; readonly dropMm: number; readonly maxMm: number; readonly stationMm: number }
  | { readonly kind: "run"; readonly runMm: number; readonly minMm: number; readonly stationMm: number }
  | { readonly kind: "offset"; readonly offsetMm: number; readonly minMm: number };

/** Where a step falls short of the limits, in the order a reader meets it from the far end. Empty when it meets them. */
export function footingStepProblems(profile: FootingStepProfile, limits: FootingStepLimits = FOOTING_STEP_LIMITS): FootingStepProblem[] {
  const out: FootingStepProblem[] = [];
  if (!riseOnCourse(profile.riseMm, limits.courseMm)) out.push({ kind: "course", riseMm: profile.riseMm, courseMm: limits.courseMm });
  const drops = [...profile.drops].sort((a, b) => b.stationMm - a.stationMm);
  for (const [i, d] of drops.entries()) {
    if (d.dropMm > limits.maxDropMm + TOL_MM) out.push({ kind: "drop", dropMm: d.dropMm, maxMm: limits.maxDropMm, stationMm: d.stationMm });
    const next = drops[i + 1];
    if (next) {
      const runMm = d.stationMm - next.stationMm;
      const minMm = limits.minRunFactor * Math.max(d.dropMm, next.dropMm);
      if (runMm < minMm - TOL_MM) out.push({ kind: "run", runMm, minMm, stationMm: next.stationMm });
    }
  }
  const last = drops[drops.length - 1];
  if (last && last.stationMm < limits.minRiserOffsetMm - TOL_MM) out.push({ kind: "offset", offsetMm: last.stationMm, minMm: limits.minRiserOffsetMm });
  return out;
}

type Elements = Readonly<Record<string, BimElement>>;

/** A straight continuous footing: its two end edges, its run direction and the depths it has at each end. */
interface Strip {
  readonly id: string;
  readonly el: BimElement & { readonly kind: "component" };
  readonly topMm: number;
  readonly ends: readonly [Vec2, Vec2];
  /** Unit vector from end 0 to end 1. */
  readonly u: Vec2;
  readonly lengthMm: number;
  readonly widthMm: number;
}

const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const len = (a: Vec2): number => Math.hypot(a.x, a.y);

/** A footing read as a straight rectangular run, or null: not a continuous footing, not a rectangle, no top. */
function stripOf(elements: Elements, el: BimElement): Strip | null {
  if (!isWallFooting(el)) return null;
  const pts = footingPlanOutline(el);
  if (!pts || pts.length !== 4) return null;
  const [p0, p1, p2, p3] = pts as [Vec2, Vec2, Vec2, Vec2];
  const topMm = footingTopMm(elements, el);
  if (topMm === null) return null;
  const a = len(sub(p1, p0));
  const b = len(sub(p2, p1));
  // A strip at least twice as long as it is wide runs along its long side. A shorter piece, such as the footing between two
  // risers, runs the way the footing is turned.
  const long = Math.max(a, b);
  const short = Math.min(a, b);
  let along = a >= b;
  if (!(short > 0)) return null;
  if (long < 2 * short - TOL_MM) {
    const rad = (el.rotationDeg * Math.PI) / 180;
    const u0 = { x: Math.cos(rad), y: Math.sin(rad) };
    const e0 = sub(p1, p0);
    const e1 = sub(p2, p1);
    const turn = (e: Vec2): number => Math.abs(dot(e, u0)) / len(e);
    along = turn(e0) >= turn(e1);
  }
  const lengthMm = along ? a : b;
  const widthMm = along ? b : a;
  const ends: readonly [Vec2, Vec2] = along ? [mid(p3, p0), mid(p1, p2)] : [mid(p0, p1), mid(p2, p3)];
  const run = sub(ends[1], ends[0]);
  const l = len(run);
  if (!(l > 0)) return null;
  return { id: el.id, el, topMm, ends, u: { x: run.x / l, y: run.y / l }, lengthMm, widthMm };
}

/** The depths a strip has near one end, and where each deeper depth begins, measured as a distance from that end. */
interface EndDepths {
  /** The depth at the end itself, mm below its top. */
  readonly atEndMm: number;
  /** Deeper depths that reach the end, shallowest first: where each begins (distance from the end) and how much deeper it is than the one before. */
  readonly drops: readonly BottomDrop[];
  /** False when a deeper depth does not reach the end, which this reading does not cover. */
  readonly capped: boolean;
}

function depthsAtEnd(elements: Elements, strip: Strip, end: 0 | 1): EndDepths | null {
  const steps = readFootingSteps(strip.el.values);
  if (steps.kind === "invalid") return null;
  if (steps.kind === "none") {
    const t = drawnFootingThicknessMm(elements, strip.el);
    return t === null ? null : { atEndMm: t, drops: [], capped: true };
  }
  const drops: BottomDrop[] = [];
  let capped = true;
  let before = steps.steps[0]?.thicknessMm ?? 0;
  for (const [i, step] of steps.steps.entries()) {
    if (i === 0) continue;
    let nearest = Infinity;
    let farthest = -Infinity;
    for (const o of step.outlines) {
      for (const q of o) {
        const w = toWorld(q, strip.el.position, strip.el.rotationDeg);
        const fromStart = dot(sub(w, strip.ends[0]), strip.u);
        const fromEnd = end === 0 ? fromStart : strip.lengthMm - fromStart;
        nearest = Math.min(nearest, fromEnd);
        farthest = Math.max(farthest, fromEnd);
      }
    }
    if (nearest > MEET_MM) {
      capped = false;
      continue;
    }
    drops.push({ stationMm: farthest, dropMm: step.thicknessMm - before });
    before = step.thicknessMm;
  }
  return { atEndMm: before, drops, capped };
}

/** One change in top of footing, with the profile of the higher footing's bottom against the lower footing's. */
export interface FootingStepFound {
  readonly highId: string;
  readonly lowId: string;
  readonly riseMm: number;
  readonly profile: FootingStepProfile;
  /** Midpoint of the riser line, in plan. */
  readonly at: Vec2;
}

interface StripEnd { readonly strip: Strip; readonly end: 0 | 1 }

/** Index both ends once and use actual distances at bucket boundaries. */
function matchingEnds(strips: Iterable<Strip>) {
  const buckets = new Map<string, StripEnd[]>();
  const cell = (mm: number) => Math.floor(mm / MEET_MM);
  for (const strip of strips) {
    for (const end of [0, 1] as const) {
      const at = strip.ends[end];
      const key = `${cell(at.x)},${cell(at.y)}`;
      const list = buckets.get(key);
      if (list) list.push({ strip, end });
      else buckets.set(key, [{ strip, end }]);
    }
  }
  return function* (strip: Strip, end: 0 | 1): IterableIterator<StripEnd> {
    const at = strip.ends[end];
    const x = cell(at.x), y = cell(at.y);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const other of buckets.get(`${x + dx},${y + dy}`) ?? []) {
        const next = other.strip;
        if (next.id === strip.id || Math.abs(next.widthMm - strip.widthMm) > MEET_MM) continue;
        if (len(sub(next.ends[other.end], at)) > MEET_MM) continue;
        if (dot(next.u, strip.u) * (other.end === end ? 1 : -1) <= -0.999) yield other;
      }
    }
  };
}

/** A leg under a continuous top is concrete below the strip, not another
 * exposed top. Only a same-phase, flush slab covering the entire lower
 * footprint proves this. A gap, a cut or a partial overlap keeps the check. */
function buriedEnd(elements: Elements, high: Strip, low: Strip, neighbors: readonly StripEnd[]): boolean {
  for (const { strip: cap } of neighbors) {
    if (cap === low || Math.abs(cap.topMm - high.topMm) > TOL_MM) continue;
    if (cap.el.phaseCreated !== low.el.phaseCreated || cap.el.phaseDemolished !== low.el.phaseDemolished) continue;
    if (readFootingSteps(cap.el.values).kind !== "none" || readFootingButts(cap.el.values).kind !== "none") continue;
    const thickness = drawnFootingThicknessMm(elements, cap.el);
    if (thickness === null || Math.abs(cap.topMm - thickness - low.topMm) > 1e-5) continue;
    const target = footingPlanOutline(low.el), cover = footingPlanOutline(cap.el);
    if (!target || !cover) continue;
    const measured = planAreaCoverage({ outline: target }, [], [{ outline: cover }]);
    if (typeof measured !== "string" && measured.uncoveredArea.value === 0) return true;
  }
  return false;
}

/**
 * Every place two straight continuous footings meet end to end, in line and of one width, with tops of footing that
 * differ: the higher one's bottom against the lower one's. Footings that are not straight runs, that meet at an angle
 * or a different width, or whose deeper pieces stop short of the riser are not read as a step here.
 */
export function findFootingSteps(elements: Elements): FootingStepFound[] {
  const strips: Strip[] = [];
  for (const el of Object.values(elements)) {
    const strip = stripOf(elements, el);
    if (strip) strips.push(strip);
  }
  // A short intermediate run can be much shorter than the strip is wide.
  // Continue a known run through full-width end matches. Never infer an
  // end from two long strips merely sharing a side.
  const alternate = new Map<string, Strip>();
  for (const strip of strips) {
    if (strip.lengthMm < 2 * strip.widthMm - TOL_MM) continue;
    const rad = strip.el.rotationDeg * Math.PI / 180;
    const u = { x: Math.cos(rad), y: Math.sin(rad) };
    if (Math.abs(dot(strip.u, u)) > 0.001) continue;
    const center = mid(...strip.ends);
    const endAt = (d: number) => ({ x: center.x + d * u.x, y: center.y + d * u.y });
    alternate.set(strip.id, { ...strip, lengthMm: strip.widthMm, widthMm: strip.lengthMm, u,
      ends: [endAt(-strip.widthMm / 2), endAt(strip.widthMm / 2)] });
  }
  const continued = new Map<string, Strip>();
  if (alternate.size) {
    const matches = matchingEnds(alternate.values());
    const queue = strips.filter(strip => !alternate.has(strip.id));
    // A stepped underside ending at only one local X face establishes the
    // run even if every piece is shorter than its width. Two plain strips
    // touching along their sides still provide no directional evidence.
    for (const candidate of alternate.values()) {
      const start = depthsAtEnd(elements, candidate, 0);
      const finish = depthsAtEnd(elements, candidate, 1);
      if (!start || !finish || start.capped === finish.capped) continue;
      continued.set(candidate.id, candidate);
      queue.push(candidate);
    }
    for (const strip of queue) {
      for (const end of [0, 1] as const) {
        for (const { strip: next } of matches(strip, end)) {
          if (continued.has(next.id)) continue;
          continued.set(next.id, next);
          queue.push(next);
        }
      }
    }
  }

  const runs = continued.size ? strips.map(strip => continued.get(strip.id) ?? strip) : strips;
  const matches = matchingEnds(runs);
  const found: FootingStepFound[] = [];
  for (const strip of runs) {
    for (const end of [0, 1] as const) {
      const neighbors = [...matches(strip, end)];
      for (const other of neighbors) {
        // Each joint is reported just once, from its higher strip.
        const riseMm = strip.topMm - other.strip.topMm;
        if (riseMm <= TOL_MM) continue;
        if (neighbors.length > 1 && buriedEnd(elements, strip, other.strip, neighbors)) continue;
        const profile = profileOf(elements, { strip, end }, other);
        if (profile) found.push({ highId: strip.id, lowId: other.strip.id, riseMm, profile,
          at: mid(strip.ends[end], other.strip.ends[other.end]) });
      }
    }
  }
  return found;
}

function profileOf(elements: Elements, high: StripEnd, low: StripEnd): FootingStepProfile | null {
  const h = depthsAtEnd(elements, high.strip, high.end);
  const l = depthsAtEnd(elements, low.strip, low.end);
  if (!h || !l || !h.capped || !l.capped) return null;
  const riseMm = high.strip.topMm - low.strip.topMm;
  const drops: BottomDrop[] = [...h.drops];
  // The high footing's bottom at the riser against the low footing's: any difference is one more drop, right at the riser.
  const bottomHigh = high.strip.topMm - h.atEndMm;
  const bottomLow = low.strip.topMm - l.atEndMm;
  const gap = bottomHigh - bottomLow;
  if (gap > TOL_MM) drops.push({ stationMm: 0, dropMm: gap });
  return { riseMm, drops };
}
