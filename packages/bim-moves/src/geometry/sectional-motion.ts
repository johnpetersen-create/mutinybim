// SPDX-License-Identifier: Apache-2.0
/** Rigid-panel motion on a sectional door track.
 *
 * A six-section (by default) sectional door in a line / tangent arc / line
 * track, its exact rigid-chord kinematics, and Graph 01 requests that encode
 * the motion piece by piece. No new solver: the graph pieces are plain
 * GraphRequests for `solveGraph` / `readGraph`.
 *
 * Units. Spec values are millimetres. They become metres exactly once, in
 * `trackOf`, which every other function uses. Graph angular values are degrees.
 *
 * Datum D (door-local): origin at the opening centre on the finished floor of
 * the opening's level; x along the width (positive to the operator side seen
 * from inside), y into the garage (track side), z up. World placement, wall
 * orientation and host side are NOT applied here.
 *
 * Model. Rollers sit on the hinge lines: roller 0 at the bottom edge of S1,
 * roller k on the hinge between Sk and Sk+1, roller n at the top edge of Sn.
 * Each section is a rigid chord of length L = openingHeight / sections between
 * its lower and upper roller. The hinge axis is the roller axis (a common
 * roller joint). The panel lies on the outside of the roller line, its
 * mid-plane `rollerToPanelFace + thickness / 2` from it. Roller centres in a
 * pose are reported at mid-width (x = 0); real rollers sit at both jambs with
 * the same y and z.
 *
 * Track (roller centreline, y–z plane): arc length s from the bottom of the
 * vertical run at z = 0.
 *   vertical   s ∈ [0, Lv]          y = y0, z = s,  Lv = openingHeight + highLift
 *   arc        s ∈ [Lv, Lv + La]    centre (y0 + R, Lv), La = πR/2
 *   horizontal s ∈ [Lv + La, total] z = Lv + R (the horizontal roller line)
 * Travel 0..1 is the TOP roller's arc length, linear from closed (s = n·L, all
 * rollers on the vertical run) to fully open (bottom roller at the end of the
 * arc, s = Lv + La + n·L, every roller on the horizontal run).
 *
 * Section frame (SectionPose.r, .t): origin at the lower hinge line projected
 * to the panel mid-plane, at mid-width; local z runs up the panel when closed
 * (toward the upper roller), local y is panel thickness toward the garage,
 * local x along the width. r = Rx(-φ), φ = the chord's tilt from vertical
 * toward the garage (0 closed, 90° when horizontal).
 */
import type { Body3, Constraint3, GraphRequest, Joint3, Reading3, Scalar } from "./joint-graph-witness";

/** Every number in millimetres (sections is a count). */
export interface SectionalSpec {
  openingWidthMm: number;
  openingHeightMm: number;
  sections: number;
  trackRadiusMm: number;
  /** Vertical track run above the opening head before the bend starts. */
  highLiftMm: number;
  /** Length of the horizontal return after the bend (roller centreline). */
  horizontalRunMm: number;
  /** y (D frame) of the vertical roller centreline. */
  trackLineYMm: number;
  /** Physical panel thickness. Never the wall depth. */
  panelThicknessMm: number;
  /** Roller centreline to the panel's inside (garage) face. */
  rollerToPanelFaceMm: number;
  /** Clear gap between adjacent panel bodies (body shapes only). */
  panelGapMm: number;
}

type TrackSegment = "vertical" | "arc" | "horizontal";
interface Track {
  y0: number; R: number; Lv: number; La: number; Lh: number; total: number;
  yc: number; zt: number; L: number; n: number; width: number; thickness: number;
  /** Roller line to panel mid-plane. */ mid: number; gap: number;
  sClosed: number; sOpen: number;
}

function validateSpec(spec: SectionalSpec): void {
  for (const [k, v] of Object.entries(spec)) if (typeof v !== "number" || !Number.isFinite(v)) throw RangeError(`${k} must be a finite number`);
  if (!Number.isInteger(spec.sections) || spec.sections < 1 || spec.sections > 12) throw RangeError("sections must be an integer 1..12");
  for (const k of ["openingWidthMm", "openingHeightMm", "trackRadiusMm", "panelThicknessMm"] as const)
    if (!(spec[k] > 0)) throw RangeError(`${k} must be positive`);
  for (const k of ["highLiftMm", "rollerToPanelFaceMm", "panelGapMm"] as const)
    if (!(spec[k] >= 0)) throw RangeError(`${k} must not be negative`);
  if (spec.panelGapMm >= spec.openingHeightMm / spec.sections) throw RangeError("panelGapMm must be smaller than a section");
  if (spec.horizontalRunMm < spec.openingHeightMm) throw RangeError("horizontalRunMm must hold the whole door (≥ openingHeightMm)");
}

function trackOf(spec: SectionalSpec): Track {
  validateSpec(spec);
  const mm = 1e-3;
  const R = spec.trackRadiusMm * mm, H = spec.openingHeightMm * mm, n = spec.sections;
  const Lv = H + spec.highLiftMm * mm, La = Math.PI * R / 2, Lh = spec.horizontalRunMm * mm, y0 = spec.trackLineYMm * mm;
  const L = H / n;
  return {
    y0, R, Lv, La, Lh, total: Lv + La + Lh, yc: y0 + R, zt: Lv + R, L, n,
    width: spec.openingWidthMm * mm, thickness: spec.panelThicknessMm * mm,
    mid: (spec.rollerToPanelFaceMm + spec.panelThicknessMm / 2) * mm, gap: spec.panelGapMm * mm,
    sClosed: n * L, sOpen: Lv + La + n * L,
  };
}

function segmentAt(T: Track, s: number): TrackSegment {
  return s <= T.Lv ? "vertical" : s <= T.Lv + T.La ? "arc" : "horizontal";
}
/** Track point at arc length s; extends the end segments linearly outside [0, total]. */
function pointAt(T: Track, s: number): [number, number] {
  if (s <= T.Lv) return [T.y0, s];
  if (s <= T.Lv + T.La) {
    const a = (s - T.Lv) / T.R;
    return [T.yc - T.R * Math.cos(a), T.Lv + T.R * Math.sin(a)];
  }
  return [T.yc + (s - T.Lv - T.La), T.zt];
}
/** Trail roller arc length: the point on the track at chord distance L before `s`.
 * The track turns 90° in total, so the chord from s is strictly increasing in
 * arc separation; the root is unique and lies in [s − √2·L, s − L]. Bisection
 * to the last representable float. */
function trailOf(T: Track, s: number, L = T.L): number {
  const [py, pz] = pointAt(T, s);
  const f = (q: number) => { const [y, z] = pointAt(T, q); return Math.hypot(py - y, pz - z) - L; };
  let lo = s - 1.5 * L, hi = s - L;
  if (f(hi) >= 0) return hi; // both rollers on one straight: exact
  for (let i = 0; i < 200; i++) {
    const m = (lo + hi) / 2;
    if (m <= lo || m >= hi) break;
    if (f(m) > 0) lo = m; else hi = m;
  }
  return Math.abs(f(lo)) <= Math.abs(f(hi)) ? lo : hi;
}
function atIndex<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new RangeError("Incomplete sectional motion at index " + index);
  return item;
}

function rollerS(T: Track, sTop: number): number[] {
  const s = new Array<number>(T.n + 1);
  s[T.n] = sTop;
  for (let k = T.n; k > 0; k--) s[k - 1] = trailOf(T, atIndex(s, k));
  return s;
}

// Phases: top-roller intervals in which no roller changes track segment.
// ---------------------------------------------------------------------------
interface SectionalPhase {
  /** Top-roller arc length range, metres. */ sTop: [number, number];
  travel: [number, number];
  /** Segment of rollers 0..n inside the open interval. */ segments: TrackSegment[];
}

/** Every segment-change event of rollers k ≥ firstRoller, then the intervals between. */
export function sectionalPhases(spec: SectionalSpec, firstRoller = 0): SectionalPhase[] {
  const T = trackOf(spec), cuts: number[] = [];
  for (let k = firstRoller; k <= T.n; k++) for (const b of [T.Lv, T.Lv + T.La]) {
    const at = (sTop: number) => atIndex(rollerS(T, sTop), k) - b;
    if (!(at(T.sClosed) < 0 && at(T.sOpen) > 0)) continue;
    let lo = T.sClosed, hi = T.sOpen;
    for (let i = 0; i < 200; i++) {
      const m = (lo + hi) / 2;
      if (m <= lo || m >= hi) break;
      if (at(m) < 0) lo = m; else hi = m;
    }
    cuts.push(hi);
  }
  cuts.sort((a, b) => a - b);
  // A roller can numerically cross a join a few ulps before fully open.
  // Coalesce coincident events toward the true endpoints, never away from them.
  const unique = [T.sClosed];
  for (const cut of cuts) {
    if (cut - atIndex(unique, unique.length - 1) > 1e-12 && T.sOpen - cut > 1e-12) unique.push(cut);
  }
  unique.push(T.sOpen);
  const span = T.sOpen - T.sClosed;
  return unique.slice(1).map((b, i) => {
    const a = atIndex(unique, i), mid = rollerS(T, (a + b) / 2);
    return { sTop: [a, b], travel: [(a - T.sClosed) / span, (b - T.sClosed) / span], segments: mid.map(v => segmentAt(T, v)) };
  });
}

/** Row tolerance for segment membership: metres for straights, degrees for the arc. */
const SEGMENT_TOLERANCE = { metres: 1e-6, degrees: 1e-6 } as const;

/** Seed half-width around our float root at the range start (metres or degrees). Selects the branch only. */
const SEED_RADIUS = 1e-5;

interface SectionalGraphOptions {
  /** Lowest section included (1 = whole door, n = top section only). */
  fromSection?: number;
  /** Top-roller arc-length range in metres. Default: the phase's own range. */
  range?: readonly [number, number];
  /** Ground bodies (D frame, metres). Each panel is paired with each. */
  obstacles?: readonly Body3[];
  maxDepth?: number; maxLeaves?: number;
}

const num = (a: number): Scalar => a;
const d0: Scalar = { d: 0 };
const plus = (a: Scalar, b: Scalar): Scalar => ({ op: "+", a, b });
const minus = (a: Scalar, b: Scalar): Scalar => ({ op: "-", a, b });
const times = (a: Scalar, b: Scalar): Scalar => ({ op: "*", a, b });
const point = (frame: number, p: readonly [number, number, number], axis: 0 | 1 | 2): Scalar => ({ op: "point", frame, point: [p[0], p[1], p[2]], axis });

/** Lead roller (y, z) as a function of the top-roller driver, on one segment. */
function driverLead(T: Track, seg: TrackSegment): [Scalar, Scalar] {
  if (seg === "vertical") return [num(T.y0), d0];
  if (seg === "horizontal") return [plus(num(T.yc - T.Lv - T.La), d0), num(T.zt)];
  const alpha = times(minus(d0, num(T.Lv)), num(180 / (Math.PI * T.R)));
  return [minus(num(T.yc), times(num(T.R), { op: "cos", a: alpha })), plus(num(T.Lv), times(num(T.R), { op: "sin", a: alpha }))];
}

/** Implicit variables of one section at a known float state: [carrier, relative hinge angle (deg)]. */
function seedValues(T: Track, seg: TrackSegment, sLower: number, lower: [number, number], upper: [number, number]): [number, number] {
  const theta = -Math.atan2(upper[0] - lower[0], upper[1] - lower[1]) * 180 / Math.PI;
  if (seg === "vertical") return [lower[1], theta];
  if (seg === "horizontal") return [sLower - T.Lv - T.La, theta];
  const carrier = -(sLower - T.Lv) / T.R * 180 / Math.PI;
  return [carrier, theta - carrier];
}

/** One phase of the door (sections fromSection..n) as a plain GraphRequest.
 * Frames per section k: carrier (lower roller on its segment), hinge (R about x
 * at the lower roller, frame origin = lower roller centre), section (fixed at
 * [0, −mid, 0]: the SectionPose frame). Two implicit variables per section;
 * two closure equations put its upper roller on the lead roller. Rows keep each
 * lower roller on its segment within SEGMENT_TOLERANCE. */
export function sectionalGraphRequest(spec: SectionalSpec, phase: SectionalPhase, options: SectionalGraphOptions = {}): GraphRequest {
  const T = trackOf(spec), n = T.n, from = options.fromSection ?? 1;
  if (!Number.isInteger(from) || from < 1 || from > n) throw RangeError("fromSection must be 1..n");
  const [a, b] = options.range ?? phase.sTop;
  // Each phase fixes the track segment for every roller. Extrapolating its
  // equations through a transition can turn a contact into a clear result.
  if (!(phase.sTop[0] <= a && a <= b && b <= phase.sTop[1]))
    throw RangeError("range must be ordered and inside the selected phase");
  const start = rollerS(T, a), pts = start.map(v => pointAt(T, v));
  const joints: Joint3[] = [], constraints: Constraint3[] = [], rows: Reading3[] = [], seed: [number, number][] = [], bodies: Body3[] = [];
  const hingeFrame: number[] = [], sectionFrame: number[] = [];
  const included = Array.from({ length: n - from + 1 }, (_, i) => from + i);
  for (const [i, k] of included.entries()) {
    const seg = atIndex(phase.segments, k - 1), xc = 2 * i, xh = 2 * i + 1, id = "S" + k;
    const carrier = joints.length;
    if (seg === "vertical") joints.push({ id: id + " lower roller on vertical", parent: -1, kind: "P", axis: 2, at: [0, T.y0, 0], q: [{ x: xc }] });
    else if (seg === "horizontal") joints.push({ id: id + " lower roller on horizontal", parent: -1, kind: "P", axis: 1, at: [0, T.yc, T.zt], q: [{ x: xc }] });
    else joints.push({ id: id + " lower roller on arc", parent: -1, kind: "R", axis: 0, at: [0, T.yc, T.Lv], q: [{ x: xc }] });
    hingeFrame.push(joints.length);
    joints.push({ id: id + " hinge", parent: carrier, kind: "R", axis: 0, at: seg === "arc" ? [0, -T.R, 0] : [0, 0, 0], q: [{ x: xh }] });
    sectionFrame.push(joints.length);
    joints.push({ id, parent: atIndex(hingeFrame, i), kind: "fixed", axis: 0, at: [0, -T.mid, 0], q: [] });
    const [vc, vh] = seedValues(T, seg, atIndex(start, k - 1), atIndex(pts, k - 1), atIndex(pts, k));
    // Equal seed radii in both units: Krawczyk's scaled norm compares widths across rows.
    seed.push([vc - SEED_RADIUS, vc + SEED_RADIUS], [vh - SEED_RADIUS, vh + SEED_RADIUS]);
    const tm = SEGMENT_TOLERANCE.metres, td = SEGMENT_TOLERANCE.degrees;
    if (seg === "vertical") rows.push(
      { id: id + " lower roller at or above track foot", value: { x: xc }, relation: ">=", limit: -tm },
      { id: id + " lower roller at or below bend start", value: { x: xc }, relation: "<=", limit: T.Lv + tm });
    else if (seg === "arc") rows.push(
      { id: id + " lower roller past bend start", value: { x: xc }, relation: "<=", limit: td },
      { id: id + " lower roller before bend end", value: { x: xc }, relation: ">=", limit: -90 - td });
    else rows.push(
      { id: id + " lower roller past bend end", value: { x: xc }, relation: ">=", limit: -tm },
      { id: id + " lower roller within horizontal run", value: { x: xc }, relation: "<=", limit: T.Lh + tm });
  }
  for (const [i, k] of included.entries()) {
    const lead: [Scalar, Scalar] = k === n ? driverLead(T, atIndex(phase.segments, n))
      : [point(atIndex(hingeFrame, i + 1), [0, 0, 0], 1), point(atIndex(hingeFrame, i + 1), [0, 0, 0], 2)];
    constraints.push(
      { kind: "zero", value: minus(point(atIndex(hingeFrame, i), [0, 0, T.L], 1), lead[0]) },
      { kind: "zero", value: minus(point(atIndex(hingeFrame, i), [0, 0, T.L], 2), lead[1]) });
  }
  const obstacles = options.obstacles ?? [];
  if (obstacles.length) {
    included.forEach((k, i) => bodies.push({ id: "S" + k + " panel", frame: atIndex(sectionFrame, i), shape: {
      kind: "box", center: [0, 0, T.L / 2], half: [T.width / 2, T.thickness / 2, (T.L - T.gap) / 2] } }));
    bodies.push(...obstacles);
  }
  const pairs = obstacles.flatMap((_, j) => included.map((_, i) => [i, included.length + j] as const));
  return {
    graph: {
      drivers: [{ id: "Top roller arc length (m)", range: [a, b] }],
      joints, seed, constraints, rows, bodies, pairs, excludeAdjacent: false,
      maxDepth: options.maxDepth ?? 26, maxLeaves: options.maxLeaves ?? 1024,
    },
    motion: { kind: "box" },
  };
}
