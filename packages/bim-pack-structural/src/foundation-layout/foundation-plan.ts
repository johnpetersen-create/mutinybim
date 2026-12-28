// SPDX-License-Identifier: Apache-2.0
import { measureIn } from "@permitzip/bim-units";
import { clipPolygonToConvex, fineLengthText, isConvexRing, planAreaCoverage, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { computeButt } from "../footing-butt";
import { outlineChords, type OutlineCorner } from "../footing-outline";
import { along, arcEdge, arcHeading, arcLength, arcPoint, areaOf, band, cross, dot, endAgainst, keepSide, rect, sharedArea, sub, type WallArc } from "./strip-shapes";

/**
 * A house's footings, stem walls, pads and pedestals under the walls and
 * columns an engineer names, as plain geometry. Nothing here reads a model or
 * decides what bears: a wall not named gets nothing, and every size and
 * elevation is stated. Where strips meet, one runs through and the others butt
 * to it, or end at its edge, so no concrete is counted twice. A junction this can't lay is an
 * error, never a guess.
 */

export interface FoundationWall { readonly id: string; readonly label: string; readonly start: Vec2; readonly end: Vec2; /** A curved wall's arc, from `start` to `end`. */ readonly arc?: WallArc; readonly thicknessMm: number; /** Its base, as an elevation. */ readonly baseMm: number }
export interface FoundationColumn { readonly id: string; readonly label: string; readonly at: Vec2; readonly rotationDeg: number; readonly baseMm: number }
export interface StripSize { readonly widthMm: number; readonly thicknessMm: number; readonly topMm: number; /** Past a free end of the wall's line. Left out, as far as past its sides. */ readonly endMm?: number; /** The leg of a step down from this strip: how far the thickened step runs under its end. */ readonly legMm?: number }
export interface StemSize { readonly thicknessMm: number }
export interface PadSize { readonly widthMm: number; readonly depthMm: number; readonly thicknessMm: number; readonly topMm: number; /** Its corners about the column, turned with it, where it isn't a rectangle: `widthMm` and `depthMm` are then the size they span. */ readonly outline?: readonly Vec2[] }
export interface PedestalSize { readonly widthMm: number; readonly depthMm: number; readonly round?: boolean }

export interface FoundationPlanInputs {
  readonly walls: readonly { readonly wall: FoundationWall; readonly strip: StripSize; readonly stem?: StemSize }[];
  /** `pad` null: the column stands on a named wall's strip. */
  readonly columns: readonly { readonly column: FoundationColumn; readonly pad: PadSize | null; readonly pedestal?: PedestalSize }[];
  /** One pad under two or more columns in a line, centered between the outer two unless shifted along that line. */
  readonly combined?: readonly { readonly columns: readonly { readonly column: FoundationColumn; readonly pedestal?: PedestalSize }[]; readonly pad: PadSize; readonly shiftMm?: number }[];
  readonly unitSystem?: UnitSystem;
}

export interface PlannedStrip extends StripSize { /** A curved strip's outline as corners and bulges, `outline` being its chords. */ readonly corners?: readonly OutlineCorner[]; readonly hostId: string; readonly wallThicknessMm: number; readonly start: Vec2; readonly end: Vec2; /** 0 up to 180: a strip has no front. */ readonly rotationDeg: number; readonly lengthMm: number; /** How far the wall's own start is along the strip. */ readonly wallAtMm: number; readonly outline: readonly Vec2[]; /** Lay it as this outline, not a rectangle: an end is cut on an angle, or it is curved. */ readonly shaped: boolean; readonly arc?: WallArc; /** Hosts of the strips and pads it butts to. */ readonly buttsTo: readonly string[]; readonly volumeMm3: number }
export interface PlannedStem { readonly hostId: string; /** The wall's own length, which distances along it are measured on. */ readonly runMm: number; readonly start: Vec2; readonly end: Vec2; readonly arc?: WallArc; readonly thicknessMm: number; readonly heightMm: number; readonly baseMm: number; readonly volumeMm3: number }
export interface PlannedPad extends Omit<PadSize, "outline"> { /** Its outline was stated, not a rectangle. */ readonly shaped: boolean; /** The column it is under; a combined pad's first. */ readonly hostId: string; /** Every column it carries. */ readonly carries: readonly string[]; readonly at: Vec2; readonly rotationDeg: number; readonly outline: readonly Vec2[]; readonly volumeMm3: number }
export interface PlannedPedestal extends PedestalSize { readonly hostId: string; readonly at: Vec2; readonly rotationDeg: number; readonly baseMm: number; readonly heightMm: number; readonly volumeMm3: number }
/** Concrete that makes a step: a leg under the higher strip's end, or the piece that carries it over the lower strip's edge to the wall there. */
export interface PlannedLeg { /** The higher strip's wall. */ readonly hostId: string; readonly lowerId: string; readonly kind: "leg" | "infill"; readonly at: Vec2; readonly rotationDeg: number; readonly widthMm: number; readonly depthMm: number; readonly topMm: number; readonly thicknessMm: number; readonly outline: readonly Vec2[]; readonly volumeMm3: number }
export interface PlannedJoint { readonly kind: "corner" | "tee" | "step" | "cross" | "in_line" | "pad" | "over"; readonly between: readonly [string, string]; readonly through: string | null; /** The second's top over the first's. */ readonly stepMm: number }
export interface FoundationFinding { readonly severity: "error" | "warning" | "info"; readonly code: string; readonly ids: readonly string[]; readonly message: string }
export interface FoundationPlan {
  readonly strips: readonly PlannedStrip[]; readonly stems: readonly PlannedStem[]; readonly legs: readonly PlannedLeg[]; readonly pads: readonly PlannedPad[]; readonly pedestals: readonly PlannedPedestal[];
  readonly joints: readonly PlannedJoint[]; readonly findings: readonly FoundationFinding[];
  /** Columns that stand on a strip, and how far along it from its start. */
  readonly onStrips: readonly { readonly columnId: string; readonly stripId: string; readonly atMm: number }[];
  /** Where each named column stands. */
  readonly columnsAt: Readonly<Record<string, Vec2>>;
  /** No error: it can be laid. */
  readonly complete: boolean;
  readonly concreteMm3: { readonly strips: number; /** Step legs and infill. */ readonly legs: number; readonly stems: number; readonly pads: number; readonly pedestals: number; readonly total: number };
}

const TOL = 1;
/** To a ten-thousandth of a millimetre, so 24 in is stored as 609.6 and reads back the same from a file. */
const tidy = (n: number): number => Math.round(n * 1e4) / 1e4 + 0;
const tidyPoint = (p: Vec2): Vec2 => ({ x: tidy(p.x), y: tidy(p.y) });
const tidySize = <T extends object>(size: T): T => Object.fromEntries(Object.entries(size).map(([k, v]) => [k, typeof v === "number" ? tidy(v) : v])) as T;
const SQUARE = Math.sin(Math.PI / 180);
const AREA = 100;
/** The plan area two outlines share. */
const overlap = (a: readonly Vec2[], b: readonly Vec2[]): number => { if (!isConvexRing(b)) return sharedArea(a, b); const both = clipPolygonToConvex(a, b); return both.length < 3 ? 0 : areaOf(both); };
const turnOf = (d: Vec2): number => tidy(tidy((Math.atan2(d.y, d.x) * 180) / Math.PI + 360) % 180);
/** A stated outline set at a point and turned, counter-clockwise. Null when it crosses itself. */
const shapeAt = (own: readonly Vec2[], at: Vec2, deg: number): Vec2[] | null => {
  const r = (deg * Math.PI) / 180, side = (a: Vec2, b: Vec2, c: Vec2) => cross(sub(b, a), sub(c, a)), n = own.length;
  const crosses = own.some((a, i) => own.some((c, j) => { const [b, d] = [own[(i + 1) % n] ?? a, own[(j + 1) % n] ?? c]; return j > i + 1 && !(i === 0 && j === n - 1) && side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0; }));
  if (n < 3 || crosses || areaOf(own) < AREA) return null;
  const twice = own.reduce((s, p, i) => s + cross(p, own[(i + 1) % n] ?? p), 0), turned = own.map((p) => ({ x: at.x + p.x * Math.cos(r) - p.y * Math.sin(r), y: at.y + p.x * Math.sin(r) + p.y * Math.cos(r) }));
  return twice < 0 ? turned.reverse() : turned;
};
/** The sharpest angle two strips are laid at. */
const SHARPEST = Math.sin(Math.PI / 6);

interface Line { readonly wallMm: number; readonly id: string; readonly label: string; readonly a: Vec2; readonly d: Vec2; readonly len: number; readonly size: StripSize; readonly ext: number; t0: number; t1: number; stem0: number; stem1: number; fixed0: boolean; fixed1: boolean; /** Ends cut to another footing's edge. */ cut0: readonly Vec2[] | null; cut1: readonly Vec2[] | null }
interface Curve { readonly id: string; readonly label: string; readonly arc: WallArc; readonly wallMm: number; readonly size: StripSize; readonly ext: number; u0: number; u1: number; /** Where an end is cut: keep the side `keep` points to. */ readonly cuts: { readonly on: Vec2; readonly keep: Vec2 }[] }
const lineOutline = (l: Line): Vec2[] => {
  const [sr, er, el, sl] = band(l.a, l.d, l.t0, l.t1, l.size.widthMm / 2);
  if (!sr || !er || !el || !sl) return [];
  return [...(l.cut0 ? l.cut0.slice(-1) : [sr]), ...(l.cut1 ?? [er, el]), ...(l.cut0 ? l.cut0.slice(0, -1) : [sl])];
};
/** Its two curved sides joined by straight ends, as corners with bulges: one arc a side, however its ends are cut. */
const curveSides = (c: Curve): readonly [OutlineCorner[], OutlineCorner[]] => {
  const edge = (r: number) => c.cuts.reduce<Vec2[]>((p, k) => keepSide(p, k.on, k.keep), arcEdge(c.arc, c.u0, c.u1, r));
  const half = c.size.widthMm / 2, [inner, outer] = [edge(c.arc.radiusMm - half), edge(c.arc.radiusMm + half)];
  const bulgeOf = (p: readonly Vec2[]) => { const [a, b] = [p[0], p[p.length - 1]]; if (!a || !b) return 0; const at = (q: Vec2) => Math.atan2(q.y - c.arc.center.y, q.x - c.arc.center.x); let turn = at(b) - at(a); while (turn * c.arc.sweep < 0) turn += 2 * Math.PI * Math.sign(c.arc.sweep); return Math.tan(turn / 4); };
  const side = (p: readonly Vec2[]): OutlineCorner[] => { const [a, b] = [p[0], p[p.length - 1]]; return a && b ? [{ ...a, bulge: bulgeOf(p) }, b] : []; };
  return [side(inner ?? []), side(outer ?? [])];
};
const backwards = ([a, b]: readonly OutlineCorner[]): OutlineCorner[] => (a && b ? [{ x: b.x, y: b.y, bulge: -(a.bulge ?? 0) }, { x: a.x, y: a.y }] : []);
/** Counter-clockwise: along the outer side and back along the inner when it turns left, the other way about when it turns right. */
const curveCorners = (c: Curve): OutlineCorner[] => { const [inner, outer] = curveSides(c); return c.arc.sweep > 0 ? [...outer, ...backwards(inner)] : [...inner, ...backwards(outer)]; };
const curveOutline = (c: Curve): Vec2[] => outlineChords(curveCorners(c));

export function planFoundation(input: FoundationPlanInputs): FoundationPlan {
  const say = (mm: number) => fineLengthText(mm, input.unitSystem ?? "imperial");
  const findings: FoundationFinding[] = [];
  const add = (severity: FoundationFinding["severity"], code: string, ids: readonly string[], message: string) => { findings.push({ severity, code, ids, message }); };
  const joints: PlannedJoint[] = [];
  const combined = input.combined ?? [];
  const columns = [...input.columns.map((c) => c.column), ...combined.flatMap((g) => g.columns.map((c) => c.column))];
  const names = new Map([...input.walls.map((w) => w.wall), ...columns].map((h) => [h.id, h.label]));
  const name = (id: string) => names.get(id) ?? id;

  const lines: Line[] = [];
  const curves: Curve[] = [];
  const legs: PlannedLeg[] = [];
  for (const { wall, strip } of input.walls) {
    if (wall.arc) {
      const ext = strip.endMm ?? Math.max(0, (strip.widthMm - wall.thicknessMm) / 2), turn = ext / arcLength(wall.arc);
      if (strip.widthMm < wall.thicknessMm - 0.5) add("error", "strip-narrow", [wall.id], `The ${say(strip.widthMm)} strip under ${wall.label} is narrower than the wall.`);
      if (strip.widthMm / 2 >= wall.arc.radiusMm - TOL) { add("error", "curve-tight", [wall.id], `${wall.label} curves too tightly for a ${say(strip.widthMm)} strip.`); continue; }
      curves.push({ id: wall.id, label: wall.label, arc: wall.arc, wallMm: wall.thicknessMm, size: strip, ext, u0: -turn, u1: 1 + turn, cuts: [] });
      continue;
    }
    const v = sub(wall.end, wall.start);
    const len = Math.hypot(v.x, v.y);
    if (!(len > TOL)) { add("error", "no-length", [wall.id], `${wall.label} has no length.`); continue; }
    if (strip.widthMm < wall.thicknessMm - 0.5) add("error", "strip-narrow", [wall.id], `The ${say(strip.widthMm)} strip under ${wall.label} is narrower than the wall.`);
    const ext = strip.endMm ?? Math.max(0, (strip.widthMm - wall.thicknessMm) / 2);
    lines.push({ wallMm: wall.thicknessMm, id: wall.id, label: wall.label, a: wall.start, d: { x: v.x / len, y: v.y / len }, len, size: strip, ext, t0: -ext, t1: len + ext, stem0: 0, stem1: len, fixed0: false, fixed1: false, cut0: null, cut1: null });
  }
  if (new Set(input.walls.map((w) => w.wall.id)).size !== input.walls.length || new Set(columns.map((c) => c.id)).size !== columns.length) add("error", "named-twice", [], "A wall or column is named twice.");

  const leg = (high: Line, low: { readonly id: string }, kind: PlannedLeg["kind"], t0: number, t1: number, topMm: number, bottomMm: number): PlannedLeg => {
    const outline = band(high.a, high.d, t0, t1, high.size.widthMm / 2);
    return { hostId: high.id, lowerId: low.id, kind, at: tidyPoint(along(high.a, high.d, (t0 + t1) / 2)), rotationDeg: turnOf(high.d), widthMm: tidy(t1 - t0), depthMm: tidy(high.size.widthMm), topMm: tidy(topMm), thicknessMm: tidy(topMm - bottomMm), outline, volumeMm3: areaOf(outline) * (topMm - bottomMm) };
  };
  const faceOf = (id: string, wallMm: number) => (input.walls.find((w) => w.wall.id === id)?.stem?.thicknessMm ?? wallMm) / 2;

  // Straight runs that carry on from one wall to the next.
  const pairs = lines.flatMap((p, i) => lines.slice(i + 1).map((q) => [p, q] as const));
  const raw = (l: Line) => band(l.a, l.d, -l.ext, l.len + l.ext, l.size.widthMm / 2);
  for (const [p, q] of pairs) {
    if (Math.abs(cross(p.d, q.d)) > SQUARE) continue;
    if (overlap(raw(p), raw(q)) < AREA && Math.abs(cross(sub(q.a, p.a), p.d)) > TOL) continue;
    const ends = [dot(sub(q.a, p.a), p.d), dot(sub(along(q.a, q.d, q.len), p.a), p.d)] as const;
    const [near, far] = ends[0] <= ends[1] ? ends : [ends[1], ends[0]];
    const gap = Math.max(near - p.len, -far);
    if (gap > p.ext + q.ext) continue;
    if (gap < -TOL && Math.abs(cross(sub(q.a, p.a), p.d)) > TOL) { add("error", "side-by-side", [p.id, q.id], `The strips under ${p.label} and ${q.label} overlap side by side. Give one strip to the pair, or make them narrower.`); continue; }
    if (gap < -TOL) { add("error", "same-line", [p.id, q.id], `${p.label} and ${q.label} run over each other.`); continue; }
    // They meet halfway across any gap. Neither runs past.
    const after = near - p.len >= -far;
    const mid = Math.max(0, gap) / 2;
    if (after) { p.t1 = p.len + mid; p.fixed1 = true; } else { p.t0 = -mid; p.fixed0 = true; }
    const qStart = dot(q.d, p.d) > 0 === after;
    if (qStart) { q.t0 = -mid; q.fixed0 = true; } else { q.t1 = q.len + mid; q.fixed1 = true; }
    const step = q.size.topMm - p.size.topMm;
    joints.push({ kind: "in_line", between: [p.id, q.id], through: null, stepMm: step });
    const [low, high] = step > 0 ? [p, q] : [q, p];
    const legMm = high.size.legMm ?? low.size.legMm;
    if (Math.abs(step) > TOL && legMm) {
      const highStart = high === p ? !after : qStart, bottom = low.size.topMm - low.size.thicknessMm, top = high.size.topMm - high.size.thicknessMm;
      if (legMm > high.len) add("error", "leg-long", [high.id], `The ${say(legMm)} step leg is longer than ${high.label}.`);
      else if (top - bottom > TOL) legs.push(leg(high, low, "leg", highStart ? high.t0 : high.t1 - legMm, highStart ? high.t0 + legMm : high.t1, top, bottom));
    } else if (Math.abs(step) > TOL) {
      const clear = Math.abs(step) >= high.size.thicknessMm - TOL;
      add("warning", "step", [p.id, q.id], `The footing steps ${say(Math.abs(step))} between ${p.label} and ${q.label}. The two strips end at the step${clear ? " and don't touch" : ""}: detail the step.`);
    }
  }

  // Corners, tees and crossings.
  const edges: { a: string; b: string }[] = [];
  interface Crossing { readonly of: readonly [Line, Line]; readonly end: readonly ["start" | "end" | "mid", "start" | "end" | "mid"]; readonly t: readonly [number, number]; readonly sin: number }
  const crossings = new Map<string, Crossing>();
  /** The sine each pair of stem walls meets at. */
  const sines = new Map<string, number>();
  for (const [p, q] of pairs) {
    const c = cross(p.d, q.d);
    if (Math.abs(c) <= SQUARE || overlap(raw(p), raw(q)) < AREA) continue;
    const square = Math.abs(dot(p.d, q.d)) <= SQUARE, sin = Math.abs(c);
    if (sin < SHARPEST) { add("error", "too-sharp", [p.id, q.id], `${p.label} and ${q.label} meet at less than 30 degrees. Draw one footing for both.`); continue; }
    const step = q.size.topMm - p.size.topMm;
    const tp = cross(sub(q.a, p.a), q.d) / c;
    const tq = cross(sub(q.a, p.a), p.d) / c;
    const where = (l: Line, t: number, o: Line): "start" | "end" | "mid" => { const reach = (o.size.widthMm / 2 + (square ? 0 : (l.size.widthMm / 2) * Math.abs(dot(p.d, q.d)))) / sin + l.ext + TOL; return t < reach && t <= l.len / 2 ? "start" : t > l.len - reach ? "end" : "mid"; };
    const [wp, wq] = [where(p, tp, q), where(q, tq, p)];
    const kind = wp === "mid" && wq === "mid" ? "cross" : wp === "mid" || wq === "mid" ? "tee" : "corner";
    if (Math.abs(step) > TOL) {
      const [low, high] = step > 0 ? [p, q] : [q, p];
      const [wl, wh] = step > 0 ? [wp, wq] : [wq, wp], [tl, th] = step > 0 ? [tp, tq] : [tq, tp];
      const bottom = high.size.topMm - high.size.thicknessMm, legMm = high.size.legMm;
      if (legMm && wh !== "mid" && square) {
        // The higher strip stops at the lower one's edge, over a leg, and an infill carries it on to the wall below.
        const s = wh === "start" ? 1 : -1, face = faceOf(low.id, low.wallMm), edge = th + (s * low.size.widthMm) / 2;
        const span = (from: number, to: number) => (from < to ? [from, to] as const : [to, from] as const);
        const lowBottom = low.size.topMm - low.size.thicknessMm;
        if (face >= low.size.widthMm / 2 - TOL) add("error", "no-seat", [high.id, low.id], `The wall on the strip under ${low.label} is as wide as the strip, so the higher one has nothing to land on.`);
        else {
          if (bottom - lowBottom > TOL) legs.push(leg(high, low, "leg", ...span(edge, edge + s * legMm), bottom, lowBottom));
          legs.push(leg(high, low, "infill", ...span(th + s * face, edge), high.size.topMm, low.size.topMm));
          if (wh === "start") { high.t0 = edge; high.fixed0 = true; high.stem0 = th + face; } else { high.t1 = edge; high.fixed1 = true; high.stem1 = th - face; }
          if (wl === "start") { low.stem0 = Math.min(low.stem0, tl - faceOf(high.id, high.wallMm)); if (!low.fixed0) low.t0 = Math.min(low.t0, tl - high.size.widthMm / 2); }
          if (wl === "end") { low.stem1 = Math.max(low.stem1, tl + faceOf(high.id, high.wallMm)); if (!low.fixed1) low.t1 = Math.max(low.t1, tl + high.size.widthMm / 2); }
          joints.push({ kind: "step", between: [p.id, q.id], through: low.id, stepMm: step });
        }
        continue;
      }
      if (bottom < low.size.topMm - TOL) { add("error", "top-differs", [p.id, q.id], `The strips under ${p.label} and ${q.label} meet with tops ${say(Math.abs(step))} apart. ${wh === "mid" ? `The higher one runs through, so step the strip under ${low.label} up along its own length first.` : square ? `Give them one top here, or give the strip under ${high.label} a step leg.` : "Give them one top here, and step the footing along a straight run."}`); continue; }
      joints.push({ kind: "over", between: [p.id, q.id], through: null, stepMm: step });
      add("warning", "passes-over", [p.id, q.id], `The strip under ${high.label} passes over the one under ${low.label} without touching it. Verify what it bears on there.`);
      continue;
    }
    // Toward the crossing's far side, a strip that runs through must cover the other's full width where it arrives.
    const away = (l: Line, w: "start" | "end" | "mid") => (w === "start" ? l.d : { x: -l.d.x, y: -l.d.y });
    const inner = kind === "corner" ? dot(away(p, wp), away(q, wq)) : 0;
    const run = (l: Line, w: "start" | "end" | "mid", t: number, o: Line) => {
      if (w === "mid") return;
      const past = kind !== "corner" ? 0 : square ? o.size.widthMm / 2 : Math.max((o.size.widthMm / 2) * sin, (o.size.widthMm / 2 - (l.size.widthMm / 2) * inner) / sin);
      if (w === "start") { l.stem0 = Math.min(l.stem0, t); if (!l.fixed0) l.t0 = kind === "corner" ? Math.min(l.t0, t - past) : t; } else { l.stem1 = Math.max(l.stem1, t); if (!l.fixed1) l.t1 = kind === "corner" ? Math.max(l.t1, t + past) : t; }
    };
    run(p, wp, tp, q);
    run(q, wq, tq, p);
    joints.push({ kind, between: [p.id, q.id], through: null, stepMm: 0 });
    edges.push({ a: p.id, b: q.id });
    crossings.set(`${p.id}|${q.id}`, { of: [p, q], end: [wp, wq], t: [tp, tq], sin });
    sines.set(`${p.id}|${q.id}`, sin);
  }

  // Curved strips: carried on from a tangent run, or ended at the edge of what they meet.
  const across = (l: Line): Vec2 => ({ x: -l.d.y, y: l.d.x });
  curves.forEach((c, i) => {
    const half = c.size.widthMm / 2, length = arcLength(c.arc);
    for (const e of [0, 1] as const) {
      const at = arcPoint(c.arc, e), h = arcHeading(c.arc, e), out = e === 1 ? h : { x: -h.x, y: -h.y };
      const stop = () => { if (e === 0) c.u0 = 0; else c.u1 = 1; };
      const run = (id: string, label: string, size: StripSize) => {
        stop();
        const step = size.topMm - c.size.topMm;
        joints.push({ kind: "in_line", between: [c.id, id], through: null, stepMm: step });
        if (Math.abs(step) > TOL) add("warning", "step", [c.id, id], `The footing steps ${say(Math.abs(step))} between ${c.label} and ${label}. A step at a curved strip is not laid: detail it.`);
      };
      for (const l of lines) {
        const v = sub(at, l.a), t = dot(v, l.d), side = dot(v, across(l)), hl = l.size.widthMm / 2, reach = l.ext + half + TOL;
        if (t < -reach || t > l.len + reach || Math.abs(side) > hl + c.ext + TOL) continue;
        const sin = Math.abs(cross(out, l.d));
        if (sin <= SQUARE) {
          const start = Math.abs(t) < Math.abs(t - l.len), gap = start ? Math.abs(t) : Math.abs(t - l.len);
          if (Math.abs(side) > TOL || gap > TOL || (dot(out, l.d) > 0) !== start) { add("error", "curve-meets", [c.id, l.id], `${c.label} and ${l.label} run alongside each other where they meet. End them at one point.`); continue; }
          if (start) { l.t0 = 0; l.fixed0 = true; } else { l.t1 = l.len; l.fixed1 = true; }
          run(l.id, l.label, l.size);
          continue;
        }
        if (sin < SHARPEST) { add("error", "too-sharp", [c.id, l.id], `${c.label} and ${l.label} meet at less than 30 degrees. Draw one footing for both.`); continue; }
        if (Math.abs(l.size.topMm - c.size.topMm) > TOL) { add("error", "top-differs", [c.id, l.id], `The strips under ${c.label} and ${l.label} meet with tops ${say(Math.abs(l.size.topMm - c.size.topMm))} apart. Give them one top here.`); continue; }
        const body = arcPoint(c.arc, e === 1 ? 1 - Math.min(0.5, (hl + half) / length) : Math.min(0.5, (hl + half) / length));
        const s = Math.sign(dot(sub(body, l.a), across(l))) || 1, n = { x: across(l).x * s, y: across(l).y * s };
        c.cuts.push({ on: along(l.a, n, hl), keep: n });
        const past = (hl + 2 * half) / length;
        if (e === 0) c.u0 = -past; else c.u1 = 1 + past;
        const touch = curveOutline(c).filter((q) => Math.abs(dot(sub(q, l.a), n) - hl) < 0.01).map((q) => dot(sub(q, l.a), l.d));
        const start = t < hl + l.ext + TOL, end = t > l.len - hl - l.ext - TOL, corner = start || end;
        if (start && !l.fixed0) { l.t0 = Math.min(l.t0, ...touch); l.stem0 = Math.min(l.stem0, t); }
        if (end && !l.fixed1) { l.t1 = Math.max(l.t1, ...touch); l.stem1 = Math.max(l.stem1, t); }
        joints.push({ kind: corner ? "corner" : "tee", between: [c.id, l.id], through: l.id, stepMm: 0 });
        sines.set(`${c.id}|${l.id}`, sin);
      }
      for (const o of curves.slice(i + 1)) for (const f of [0, 1] as const) {
        const b = arcPoint(o.arc, f), k = arcHeading(o.arc, f);
        if (Math.hypot(b.x - at.x, b.y - at.y) > TOL || Math.abs(cross(out, k)) > SQUARE || (dot(out, k) > 0) !== (f === 0)) continue;
        if (f === 0) o.u0 = 0; else o.u1 = 1;
        run(o.id, o.label, o.size);
      }
    }
    // A straight strip that ends on the curve stops at the curve's edge.
    for (const l of lines) for (const e of [0, 1] as const) {
      const at = e === 0 ? l.a : along(l.a, l.d, l.len), v = sub(at, c.arc.center), rho = Math.hypot(v.x, v.y);
      if (rho < TOL || Math.abs(rho - c.arc.radiusMm) > half + l.ext + TOL) continue;
      const turn = (((Math.atan2(v.y, v.x) - c.arc.a0) * Math.sign(c.arc.sweep)) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) / Math.abs(c.arc.sweep), clear = (l.size.widthMm / 2 + half) / length;
      if (turn < clear || turn > 1 - clear) continue;
      const sin = Math.abs(dot(v, l.d)) / rho;
      if (sin < SHARPEST) { add("error", "too-sharp", [l.id, c.id], `${l.label} and ${c.label} meet at less than 30 degrees. Draw one footing for both.`); continue; }
      if (Math.abs(l.size.topMm - c.size.topMm) > TOL) { add("error", "top-differs", [l.id, c.id], `The strips under ${l.label} and ${c.label} meet with tops ${say(Math.abs(l.size.topMm - c.size.topMm))} apart. Give them one top here.`); continue; }
      const middle = sub(along(l.a, l.d, l.len / 2), c.arc.center), inside = Math.hypot(middle.x, middle.y) < c.arc.radiusMm;
      const cut = endAgainst(l.a, l.d, l.len, l.size.widthMm / 2, e, outlineChords(curveSides(c)[inside ? 0 : 1]));
      if (!cut) { add("error", "curve-meets", [l.id, c.id], `The end of ${l.label} doesn't land squarely on ${c.label}.`); continue; }
      if (e === 0) { l.cut0 = cut.points; l.t0 = cut.t; l.fixed0 = true; } else { l.cut1 = cut.points; l.t1 = cut.t; l.fixed1 = true; }
      joints.push({ kind: "tee", between: [l.id, c.id], through: c.id, stepMm: 0 });
      sines.set(`${l.id}|${c.id}`, sin);
    }
  });

  const outlines = new Map([...lines.map((l) => [l.id, lineOutline(l)] as const), ...curves.map((c) => [c.id, curveOutline(c)] as const)]);
  const footed: readonly { readonly id: string; readonly label: string; readonly size: StripSize }[] = [...lines, ...curves];
  // Pads, and what runs into them.
  const pads: PlannedPad[] = [];
  const pedestals: PlannedPedestal[] = [];
  const standing: { readonly columnId: string; readonly line: Line; readonly t: number }[] = [];
  const layPad = (hostId: string, label: string, carries: readonly string[], pad: PadSize, at: Vec2, rotationDeg: number) => {
    const own = pad.outline ? shapeAt(pad.outline, at, rotationDeg) : null;
    if (pad.outline && !own) { add("error", "pad-shape", [hostId], `The outline of the pad under ${label} crosses itself or has no area.`); return; }
    const outline = own ?? rect(at, pad.widthMm, pad.depthMm, rotationDeg);
    if (own && overlap(own, rect(at, 2, 2, 0)) < 3.9) add("error", "off-pad", [hostId], `${label} is off its own pad.`);
    const hit = pads.find((o) => overlap(outline, o.outline) > AREA);
    if (hit) add("error", "pads-overlap", [hit.hostId, hostId], `The pads under ${name(hit.hostId)} and ${label} overlap. Give both columns one combined pad.`);
    for (const l of footed) {
      const strip = outlines.get(l.id) ?? [];
      if (overlap(strip, outline) < AREA) continue;
      const step = pad.topMm - l.size.topMm;
      if (Math.abs(step) > TOL) {
        const [lowTop, highBottom] = step > 0 ? [l.size.topMm, pad.topMm - pad.thicknessMm] : [pad.topMm, l.size.topMm - l.size.thicknessMm];
        if (highBottom < lowTop - TOL) { add("error", "top-differs", [l.id, hostId], `The pad under ${label} and the strip under ${l.label} overlap with tops ${say(Math.abs(step))} apart. Give them one top.`); continue; }
        add("warning", "passes-over", [l.id, hostId], `The pad under ${label} and the strip under ${l.label} cross at different heights without touching.`);
        continue;
      }
      if (curves.some((c) => c.id === l.id)) { add("error", "pad-on-curve", [l.id, hostId], `The pad under ${label} is on the curved strip under ${l.label}. End the curved wall at the pad.`); continue; }
      joints.push({ kind: "pad", between: [l.id, hostId], through: hostId, stepMm: 0 });
      edges.push({ a: l.id, b: hostId });
    }
    const { outline: _, ...size } = pad;
    pads.push({ ...tidySize(size), shaped: !!own, hostId, carries, at: tidyPoint(at), rotationDeg, outline, volumeMm3: areaOf(outline) * pad.thicknessMm });
  };
  const standOn = (c: FoundationColumn, topMm: number, pedestal: PedestalSize | undefined, pad: { readonly outline: readonly Vec2[]; readonly turnDeg: number } | null) => {
    const gap = c.baseMm - topMm;
    if (gap < -TOL) add("error", "base-low", [c.id], `${c.label} starts ${say(-gap)} below the top of its footing.`);
    else if (pedestal && gap <= TOL) add("error", "no-room", [c.id], `${c.label} already stands on its footing, so there is no room for a pedestal.`);
    else if (!pedestal && gap > TOL) add("error", "gap", [c.id], `${c.label} starts ${say(gap)} above its footing. State a pedestal, or raise the footing.`);
    else if (pedestal) {
      const plan = pedestal.round ? (Math.PI * pedestal.widthMm ** 2) / 4 : pedestal.widthMm * pedestal.depthMm;
      const foot = rect(c.at, pedestal.widthMm, pedestal.depthMm, c.rotationDeg);
      if (pad && overlap(foot, pad.outline) < areaOf(foot) - AREA) add("error", "pedestal-wide", [c.id], `The pedestal under ${c.label} is wider than its pad, or runs off it.`);
      pedestals.push({ ...tidySize(pedestal), hostId: c.id, at: c.at, rotationDeg: c.rotationDeg, baseMm: tidy(topMm), heightMm: tidy(gap), volumeMm3: plan * gap });
    }
  };
  for (const { column: c, pad, pedestal } of input.columns) {
    if (pad) {
      layPad(c.id, c.label, [c.id], pad, c.at, c.rotationDeg);
      standOn(c, pad.topMm, pedestal, { outline: pads.find((p) => p.hostId === c.id)?.outline ?? rect(c.at, pad.widthMm, pad.depthMm, c.rotationDeg), turnDeg: c.rotationDeg });
      continue;
    }
    const on = footed.find((l) => overlap(outlines.get(l.id) ?? [], rect(c.at, 2, 2, 0)) > 3);
    if (!on) { add("error", "no-strip", [c.id], `${c.label} is said to stand on a strip, and none is laid under it.`); continue; }
    add("warning", "on-strip", [c.id, on.id], `${c.label} stands on the strip under ${on.label}. Its concentrated load is checked only when the soil's stiffness is stated.`);
    standOn(c, on.size.topMm, pedestal, null);
    const line = lines.find((l) => l.id === on.id);
    if (line) standing.push({ columnId: c.id, line, t: dot(sub(c.at, line.a), line.d) });
  }
  for (const g of combined) {
    const [first, ...rest] = g.columns.map((c) => c.column), last = rest[rest.length - 1];
    if (!first || !last) { add("error", "combined-one", g.columns.map((c) => c.column.id), "A combined pad carries two or more columns."); continue; }
    const v = sub(last.at, first.at), len = Math.hypot(v.x, v.y), label = [first, ...rest].map((c) => c.label).join(" and ");
    if (g.pad.outline) { add("error", "pad-shape", [first.id], `The pad under ${label} is combined, and a combined pad is laid as a rectangle.`); continue; }
    if (len <= TOL) { add("error", "combined-line", [first.id, last.id], `${label} stand at one point.`); continue; }
    const d = { x: v.x / len, y: v.y / len }, off = rest.find((c) => Math.abs(cross(sub(c.at, first.at), d)) > TOL || dot(sub(c.at, first.at), d) > len + TOL || dot(sub(c.at, first.at), d) < -TOL);
    if (off) { add("error", "combined-line", [first.id, off.id], `${off.label} isn't in line between ${first.label} and ${last.label}. A combined pad carries columns in one line, named in order.`); continue; }
    const turn = turnOf(d), at = along(first.at, d, len / 2 + (g.shiftMm ?? 0)), outline = rect(at, g.pad.widthMm, g.pad.depthMm, turn);
    layPad(first.id, label, [first.id, ...rest.map((c) => c.id)], g.pad, at, turn);
    for (const { column, pedestal } of g.columns) {
      if (overlap(outline, rect(column.at, 2, 2, 0)) < 3.9) add("error", "off-pad", [column.id], `${column.label} is off the combined pad.`);
      standOn(column, g.pad.topMm, pedestal, { outline, turnDeg: turn });
    }
  }

  // A corner that lies wholly inside a pad: both strips butt to the pad, and there is nothing left between them.
  const inPad = new Map<string, string>();
  for (const e of edges) {
    const [a, b] = [outlines.get(e.a), outlines.get(e.b)];
    if (!a || !b) continue;
    const both = clipPolygonToConvex(a, b);
    const pad = pads.find((p) => both.length >= 3 && overlap(both, p.outline) >= areaOf(both) - AREA && edges.some((x) => x.a === e.a && x.b === p.hostId) && edges.some((x) => x.a === e.b && x.b === p.hostId));
    if (pad) inPad.set(`${e.a}|${e.b}`, pad.hostId);
  }
  const live = edges.filter((e) => !inPad.has(`${e.a}|${e.b}`));

  // At every junction one footing runs through. Pads always do; the longest strip of each group leads.
  const through = new Map<string, boolean>(pads.map((p) => [p.hostId, true]));
  const next = new Map<string, string[]>();
  for (const e of live) { next.set(e.a, [...(next.get(e.a) ?? []), e.b]); next.set(e.b, [...(next.get(e.b) ?? []), e.a]); }
  const spread = (from: readonly string[]) => {
    const queue = [...from];
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) for (const o of next.get(id) ?? []) if (!through.has(o)) { through.set(o, !through.get(id)); queue.push(o); }
  };
  spread(pads.map((p) => p.hostId));
  for (const l of [...lines].sort((p, q) => q.t1 - q.t0 - (p.t1 - p.t0) || (p.id < q.id ? -1 : 1))) if (next.has(l.id) && !through.has(l.id)) { through.set(l.id, true); spread([l.id]); }
  // Where no choice of through strips works, or a strip arrives too skewed to butt, it ends at the other's edge instead.
  const ended = new Map<string, string>();
  const endAt = (e: { readonly a: string; readonly b: string }, forced?: string): boolean => {
    const x = crossings.get(`${e.a}|${e.b}`);
    if (!x) return false;
    const [p, q] = x.of, long = (l: Line) => l.t1 - l.t0;
    const stops = forced ?? (x.end[0] === "mid" ? q.id : x.end[1] === "mid" ? p.id : long(p) >= long(q) ? q.id : p.id);
    const [l, o, w] = stops === p.id ? [p, q, x.end[0]] : [q, p, x.end[1]];
    if (w === "mid" || (w === "start" ? l.fixed0 : l.fixed1)) return false;
    const n = across(o), s = Math.sign(dot(sub(along(l.a, l.d, l.len / 2), o.a), n)) || 1, on = along(o.a, n, (s * o.size.widthMm) / 2);
    const cut = endAgainst(l.a, l.d, l.len, l.size.widthMm / 2, w === "start" ? 0 : 1, [along(on, o.d, o.t0 - 1e5), along(on, o.d, o.t1 + 1e5)]);
    if (!cut) return false;
    const points = Math.abs(dot(l.d, o.d)) <= 1e-9 ? null : cut.points;
    if (w === "start") { l.t0 = cut.t; l.cut0 = points; l.fixed0 = true; } else { l.t1 = cut.t; l.cut1 = points; l.fixed1 = true; }
    outlines.set(l.id, lineOutline(l));
    ended.set(`${e.a}|${e.b}`, o.id);
    return true;
  };
  /** Two strips that both butt to a third where all three meet: both end inside the third, when nothing they share is left outside it. */
  const endInside = (e: { readonly a: string; readonly b: string }): boolean => {
    const x = crossings.get(`${e.a}|${e.b}`);
    if (!x || x.end[0] === "mid" || x.end[1] === "mid" || through.get(e.a)) return false;
    const crossed = (l: Line, w: "start" | "end" | "mid", id: string) => {
      const c = crossings.get(`${l.id}|${id}`) ?? crossings.get(`${id}|${l.id}`), i = c?.of[0].id === l.id ? 0 : 1;
      return c && c.end[i] === w ? c.t[i] : null;
    };
    for (const id of next.get(e.a) ?? []) {
      const under = outlines.get(id);
      if (!through.get(id) || !next.get(e.b)?.includes(id) || !under) continue;
      const cuts = x.of.map((l, i) => { const w = x.end[i] ?? "mid", t = crossed(l, w, id); return t === null || (w === "start" ? l.fixed0 : l.fixed1) ? null : { l, w, t }; });
      const [p, q] = cuts;
      if (!p || !q) continue;
      const trial = ({ l, w, t }: { l: Line; w: string; t: number }): Line => (w === "start" ? { ...l, t0: t } : { ...l, t1: t });
      if (sharedArea(lineOutline(trial(p)), lineOutline(trial(q)), [under]) > AREA) continue;
      for (const { l, w, t } of [p, q]) { if (w === "start") { l.t0 = t; l.fixed0 = true; } else { l.t1 = t; l.fixed1 = true; } outlines.set(l.id, lineOutline(l)); }
      return true;
    }
    return false;
  };
  for (const e of live) {
    if (through.get(e.a) === through.get(e.b)) {
      if (!endInside(e) && !endAt(e)) add("error", "no-through", [e.a, e.b], `The footings under ${name(e.a)} and ${name(e.b)} can't be butted: around this junction no choice of through strips works. Join them with building.joinFootings, or draw one outline.`);
      continue;
    }
    const x = crossings.get(`${e.a}|${e.b}`);
    if (!x || x.sin > 1 - 1e-9) continue;
    // Skewed: the one that butts ends on the other's center line, where its whole end is inside the other.
    const [i, k] = through.get(e.a) ? [1, 0] as const : [0, 1] as const, l = x.of[i], o = x.of[k], w = x.end[i];
    if (w !== "mid" && l.size.widthMm * Math.sqrt(1 - x.sin ** 2) > o.size.widthMm && endAt(e, l.id)) continue;
    if (w === "start" && !l.fixed0) l.t0 = x.t[i];
    if (w === "end" && !l.fixed1) l.t1 = x.t[i];
    outlines.set(l.id, lineOutline(l));
  }

  const padOf = new Map(pads.map((p) => [p.hostId, p]));
  const butting = (id: string) => (through.get(id) === false ? [...new Set((next.get(id) ?? []).filter((o) => through.get(o) && !ended.has(`${id}|${o}`) && !ended.has(`${o}|${id}`)))].sort() : []);
  const strips = lines.map((l): PlannedStrip => {
    const outline = outlines.get(l.id) ?? [];
    const wanted = butting(l.id);
    const cut = computeButt({
      strip: { outline, thicknessMm: l.size.thicknessMm, topMm: l.size.topMm, stepped: false }, tolMm: TOL,
      pads: wanted.map((id) => { const p = padOf.get(id); const o = lines.find((x) => x.id === id); return { id, outline: p?.outline ?? outlines.get(id) ?? null, thicknessMm: p?.thicknessMm ?? o?.size.thicknessMm ?? null, topMm: p?.topMm ?? o?.size.topMm ?? null, stepped: false, exists: true }; }),
    });
    for (const x of cut.inactive) if (x.reason !== "it doesn't overlap the strip") add("error", "no-butt", [l.id, x.id], `The strip under ${l.label} can't butt to the footing under ${name(x.id)}: ${x.reason}.`);
    return { ...tidySize(l.size), hostId: l.id, wallThicknessMm: l.wallMm, start: tidyPoint(along(l.a, l.d, l.t0)), end: tidyPoint(along(l.a, l.d, l.t1)), rotationDeg: turnOf(l.d), lengthMm: tidy(l.t1 - l.t0), wallAtMm: tidy(-l.t0), outline, shaped: l.cut0 !== null || l.cut1 !== null, buttsTo: [...cut.active], volumeMm3: cut.volumeMm3 };
  });
  for (const c of curves) {
    const outline = outlines.get(c.id) ?? [], area = areaOf(outline);
    strips.push({ ...tidySize(c.size), hostId: c.id, wallThicknessMm: c.wallMm, start: tidyPoint(arcPoint(c.arc, 0)), end: tidyPoint(arcPoint(c.arc, 1)), arc: c.arc, rotationDeg: 0, lengthMm: tidy(area / c.size.widthMm), wallAtMm: 0, outline, corners: curveCorners(c), shaped: true, buttsTo: [], volumeMm3: area * c.size.thicknessMm });
  }

  // Whatever the junctions above made, no two footings may hold the same concrete.
  const solids = [
    ...strips.map((x) => ({ id: x.hostId, outline: x.outline, top: x.topMm, bottom: x.topMm - x.thicknessMm, to: x.buttsTo })),
    ...pads.map((x) => ({ id: x.hostId, outline: x.outline, top: x.topMm, bottom: x.topMm - x.thicknessMm, to: [] as readonly string[] })),
    ...legs.map((x) => ({ id: x.hostId, outline: x.outline, top: x.topMm, bottom: x.topMm - x.thicknessMm, to: [] as readonly string[] })),
  ];
  const solidOf = new Map(solids.slice(0, strips.length + pads.length).map((x) => [x.id, x]));
  const told = new Set(findings.filter((f) => f.severity === "error").map((f) => [...f.ids].sort().join("|")));
  solids.forEach((x, i) => solids.slice(i + 1).forEach((y) => {
    if (x.top <= y.bottom + TOL || y.top <= x.bottom + TOL || x.to.includes(y.id) || y.to.includes(x.id) || told.has([x.id, y.id].sort().join("|"))) return;
    const less = [...new Set([...x.to, ...y.to])].flatMap((id) => { const o = solidOf.get(id)?.outline; return o ? [o] : []; });
    if (sharedArea(x.outline, y.outline, less) > AREA) { told.add([x.id, y.id].sort().join("|")); add("error", "overlap", [x.id, y.id], `The footings under ${name(x.id)} and ${name(y.id)} overlap where they meet, and this layout can't part them. Draw one footing for both.`); }
  }));

  // Stem walls fill from the strip to the wall, on the wall's own line, and meet where the walls do.
  const stems: PlannedStem[] = [];
  for (const { wall, strip, stem } of input.walls) {
    const l = lines.find((x) => x.id === wall.id), c = curves.find((x) => x.id === wall.id);
    if (!l && !c) continue;
    const gap = wall.baseMm - strip.topMm;
    if (gap < -TOL) add("error", "base-low", [wall.id], `${wall.label} starts ${say(-gap)} below the top of its footing.`);
    else if (!stem && gap > TOL) add("error", "gap", [wall.id], `${wall.label} starts ${say(gap)} above its footing. State a stem wall, or raise the footing.`);
    else if (stem && gap <= TOL) add("info", "no-stem", [wall.id], `${wall.label} already stands on its footing, so no stem wall is laid under it.`);
    else if (stem) {
      if (stem.thicknessMm > strip.widthMm + 0.5) add("error", "stem-wide", [wall.id], `The stem wall under ${wall.label} is wider than its strip.`);
      if (stem.thicknessMm < wall.thicknessMm - 0.5) add("warning", "stem-thin", [wall.id], `The stem wall under ${wall.label} is thinner than the wall it carries.`);
      const run = l ? { start: tidyPoint(along(l.a, l.d, l.stem0)), end: tidyPoint(along(l.a, l.d, l.stem1)), long: l.stem1 - l.stem0 } : { start: wall.start, end: wall.end, long: c ? arcLength(c.arc) : 0 };
      stems.push({ hostId: wall.id, runMm: tidy(l?.len ?? (c ? arcLength(c.arc) : 0)), start: run.start, end: run.end, ...(c ? { arc: c.arc } : {}), thicknessMm: tidy(stem.thicknessMm), heightMm: tidy(gap), baseMm: tidy(strip.topMm), volumeMm3: run.long * stem.thicknessMm * gap });
    }
  }
  // A tee's stem runs to the other's center line, and a crossing passes through it: counted once.
  const stemOf = new Map(stems.map((s) => [s.hostId, s]));
  let shared = 0;
  for (const j of joints) {
    const [a, b] = [stemOf.get(j.between[0]), stemOf.get(j.between[1])];
    if (!a || !b || (j.kind !== "tee" && j.kind !== "cross")) continue;
    shared += a.thicknessMm * b.thicknessMm * Math.min(a.heightMm, b.heightMm) * (j.kind === "tee" ? 0.5 : 1) / (sines.get(j.between.join("|")) ?? 1);
  }
  // At grade-separated crossings the lower stem can run through both the upper
  // footing and the upper stem. Give the upper solids priority. Sweep their
  // actual outlines by height so several crossings never debit one stem twice.
  const above = new Map<PlannedStem, { outline: readonly Vec2[]; bottom: number; top: number }[]>();
  const stemBand = (s: PlannedStem) => {
    const v = sub(s.end, s.start), len = Math.hypot(v.x, v.y);
    return len > 0 ? band(s.start, { x: v.x / len, y: v.y / len }, 0, len, s.thicknessMm / 2) : [];
  };
  for (const j of joints) {
    if (j.kind !== "over") continue;
    const [lo, hi] = j.stepMm > 0 ? j.between : [j.between[1], j.between[0]] as const;
    const lower = stemOf.get(lo), upper = stemOf.get(hi), strip = solidOf.get(hi);
    if (!lower || !strip) continue;
    const cuts = above.get(lower) ?? [];
    cuts.push(strip);
    if (upper) cuts.push({ outline: stemBand(upper), bottom: upper.baseMm, top: upper.baseMm + upper.heightMm });
    above.set(lower, cuts);
  }
  for (const [stem, cuts] of above) {
    const outline = stemBand(stem);
    const z0 = stem.baseMm, z1 = z0 + stem.heightMm;
    const levels = [z0, ...new Set(cuts.flatMap(c => [c.top, c.bottom]).filter(z => z > z0 && z < z1)), z1].sort((a, b) => a - b);
    let previous = z0;
    for (const top of levels.slice(1)) {
      const bot = previous;
      previous = top;
      const active = cuts.filter(c => c.top > bot && c.bottom < top);
      if (!active.length) continue;
      const area = planAreaCoverage({ outline }, [], active);
      if (typeof area === "string") {
        add("error", "stem-overlap", [stem.hostId], `Can't measure the crossed stem under ${name(stem.hostId)}. ${area}`);
        break;
      }
      shared += measureIn(area.coveredArea, "mm2") * (top - bot);
    }
  }
  for (const p of pedestals) for (const s of stems) {
    const v = sub(s.end, s.start), len = Math.hypot(v.x, v.y);
    if (!s.arc && len > TOL && overlap(rect(p.at, p.widthMm, p.depthMm, p.rotationDeg), band(s.start, { x: v.x / len, y: v.y / len }, 0, len, s.thicknessMm / 2)) > AREA) add("warning", "pedestal-stem", [p.hostId, s.hostId], `The pedestal under ${name(p.hostId)} and the stem wall under ${name(s.hostId)} overlap, and that concrete is counted in both. Detail them as one.`);
  }

  const sum = (xs: readonly { readonly volumeMm3: number }[]) => xs.reduce((n, x) => n + x.volumeMm3, 0);
  const mm3 = { strips: sum(strips), legs: sum(legs), stems: sum(stems) - shared, pads: sum(pads), pedestals: sum(pedestals) };
  return {
    strips, stems, legs, pads, pedestals, findings, columnsAt: Object.fromEntries(columns.map((c) => [c.id, c.at])), onStrips: standing.map((x) => ({ columnId: x.columnId, stripId: x.line.id, atMm: tidy(x.t - x.line.t0) })), complete: !findings.some((f) => f.severity === "error"),
    joints: joints.map((j) => (j.through || j.kind === "in_line" || j.kind === "over" ? j : { ...j, through: inPad.get(j.between.join("|")) ?? ended.get(j.between.join("|")) ?? (through.get(j.between[0]) ? j.between[0] : j.between[1]) })),
    concreteMm3: { ...mm3, total: mm3.strips + mm3.legs + mm3.stems + mm3.pads + mm3.pedestals },
  };
}

/** A planned footing's outline as an element keeps it: corners about its own point, before its turn, and the size they span. */
export function footingInItsFrame(f: { readonly at: Vec2; readonly rotationDeg: number; readonly outline: readonly Vec2[]; readonly corners?: readonly OutlineCorner[] }): { readonly corners: readonly OutlineCorner[]; readonly widthMm: number; readonly depthMm: number } {
  const r = (-f.rotationDeg * Math.PI) / 180;
  const corners = (f.corners ?? f.outline).map((q: OutlineCorner): OutlineCorner => { const [x, y] = [q.x - f.at.x, q.y - f.at.y]; return { x: tidy(x * Math.cos(r) - y * Math.sin(r)), y: tidy(x * Math.sin(r) + y * Math.cos(r)), ...(q.bulge ? { bulge: q.bulge } : {}) }; });
  const chords = outlineChords(corners), span = (v: readonly number[]) => Math.max(...v) - Math.min(...v);
  return { corners, widthMm: span(chords.map((c) => c.x)), depthMm: span(chords.map((c) => c.y)) };
}

/** The straight pieces a stem wall is drawn in: one, or along a curve as many as keep each within 6 mm of it. Walls here are drawn straight. */
export function stemPieces(s: PlannedStem): readonly (readonly [Vec2, Vec2])[] {
  const { arc } = s;
  if (!arc) return [[s.start, s.end]];
  const n = Math.max(2, Math.ceil(Math.abs(arc.sweep) / (2 * Math.acos(1 - 6 / arc.radiusMm)))), at = (i: number) => (i === 0 ? s.start : i === n ? s.end : arcPoint(arc, i / n));
  return Array.from({ length: n }, (_, i) => [at(i), at(i + 1)] as const);
}
