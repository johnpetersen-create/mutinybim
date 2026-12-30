import { clipPolygonToConvex, type CutRecess } from "@permitzip/bim-kernel";
import { loftConvex, type Convex, type P3 } from "./convex";

/** A corner in the wall's elevation: `s` along it from its start, `z` above its level. */
export interface WallCorner {
  readonly s: number;
  readonly z: number;
}

/** A box in the wall's own axes: along it, up from its level, and across it from its centre line (positive to its left). */
interface Box {
  readonly s0: number;
  readonly s1: number;
  readonly z0: number;
  readonly z1: number;
  readonly d0: number;
  readonly d1: number;
}

/** The part of one of the wall's own solids inside a box. */
interface Slab {
  readonly outline: readonly WallCorner[];
  readonly box: Box;
}

/**
 * Overlap is measured by its thickness, and the default tolerance is 12.7 mm. So wall that recesses leave thinner than
 * that is taken as this thick, or a pipe straight through it would pass as a touch, mm. What fills a recess then
 * overlaps by up to 9.6 mm, and beside wall left at the wall's own edge by almost 12.7 mm. Both are within the tolerance.
 */
const LEFT_AT_LEAST_MM = 12.8;
/** Two recesses this close leave nothing between them, mm. */
const SLIVER_MM = 0.1;
/**
 * How far a solid runs on past its edge where a recess in each face meets and no wall is left behind both, mm. A pipe
 * through such a seam hits half of it on each side. With this, one side measures at least 12.8 mm of any pipe that wide.
 */
export const PAST_SEAM_MM = 6.5;
/** Most solids one wall is made of. A recess that would take it past this counts as wall: a clash too many, never one too few. */
const SLABS_MAX = 256;
const EPS_MM = 1e-3;

/** What a recess takes out. */
const boxOf = (r: CutRecess, half: number): Box => {
  const back = r.side * (half - r.depthMm);
  return { s0: r.a, s1: r.b, z0: r.footMm + r.lo, z1: r.footMm + r.hi, d0: r.side === 1 ? back : -half, d1: r.side === 1 ? half : back };
};

/** The part of an outline inside a box. No corner comes twice: a solid finds the direction of its face from its first corners. */
const clip = (outline: readonly WallCorner[], { s0, s1, z0, z1 }: Box): readonly WallCorner[] =>
  clipPolygonToConvex(outline.map((p) => ({ x: p.s, y: p.z })), [{ x: s0, y: z0 }, { x: s1, y: z0 }, { x: s1, y: z1 }, { x: s0, y: z1 }])
    .filter((p, i, all) => { const q = all[(i + 1) % all.length] ?? p; return Math.abs(p.x - q.x) > EPS_MM || Math.abs(p.y - q.y) > EPS_MM; })
    .map((p) => ({ s: p.x, z: p.y }));

/** What a box holds of a solid, the box drawn in to fit it. Null for next to nothing. */
function slabIn(outline: readonly WallCorner[], box: Box): Slab | null {
  const kept = clip(outline, box);
  if (kept.length < 3) return null;
  const s = kept.map((p) => p.s), z = kept.map((p) => p.z);
  const fitted = { ...box, s0: Math.min(...s), s1: Math.max(...s), z0: Math.min(...z), z1: Math.max(...z) };
  return fitted.s1 - fitted.s0 > SLIVER_MM && fitted.z1 - fitted.z0 > SLIVER_MM && fitted.d1 - fitted.d0 > SLIVER_MM ? { outline, box: fitted } : null;
}

const within = (a: Slab, b: Slab): boolean => a.outline === b.outline
  && a.box.s0 >= b.box.s0 - EPS_MM && a.box.s1 <= b.box.s1 + EPS_MM && a.box.z0 >= b.box.z0 - EPS_MM && a.box.z1 <= b.box.z1 + EPS_MM
  && a.box.d0 >= b.box.d0 - EPS_MM && a.box.d1 <= b.box.d1 + EPS_MM;

/** What a recess leaves of one solid: the wall before, past, under and over it, and behind it. Null when it doesn't reach the solid. */
function around({ outline, box }: Slab, r: Box): readonly Slab[] | null {
  const shared = { s0: Math.max(box.s0, r.s0), s1: Math.min(box.s1, r.s1), z0: Math.max(box.z0, r.z0), z1: Math.min(box.z1, r.z1), d0: Math.max(box.d0, r.d0), d1: Math.min(box.d1, r.d1) };
  if (shared.s1 - shared.s0 <= EPS_MM || shared.z1 - shared.z0 <= EPS_MM || shared.d1 - shared.d0 <= EPS_MM || clip(outline, shared).length < 3) return null;
  return [
    { ...box, s1: Math.min(box.s1, r.s0) }, { ...box, s0: Math.max(box.s0, r.s1) },
    { ...box, z1: Math.min(box.z1, r.z0) }, { ...box, z0: Math.max(box.z0, r.z1) },
    { ...box, d1: Math.min(box.d1, r.d0) }, { ...box, d0: Math.max(box.d0, r.d1) },
  ].flatMap((left) => (left.s1 > left.s0 && left.z1 > left.z0 && left.d1 > left.d0 ? slabIn(outline, left) ?? [] : []));
}

/** The recesses that meet one in the other face, or stop just short of it, with no wall behind both. */
function atSeams(recesses: readonly Box[], half: number): readonly Box[] {
  const near = (a0: number, a1: number, b0: number, b1: number) => Math.max(a0, b0) - Math.min(a1, b1) < LEFT_AT_LEAST_MM;
  return recesses.filter((r) => recesses.some((q) => (r.d1 === half) !== (q.d1 === half) && r.d1 - r.d0 + q.d1 - q.d0 > 2 * half - SLIVER_MM
    && near(r.s0, r.s1, q.s0, q.s1) && near(r.z0, r.z1, q.z0, q.z1)));
}

/** A solid as it is tested: run on past a seam it ends at, and no thinner than the tolerance. */
function grown({ outline, box }: Slab, seams: readonly Box[], half: number): Box {
  let { s0, s1, z0, z1, d0, d1 } = box;
  const at = (p: number, q: number) => Math.abs(p - q) <= SLIVER_MM;
  for (const r of seams) {
    if (at(box.s1, r.s0)) s1 = box.s1 + PAST_SEAM_MM;
    if (at(box.s0, r.s1)) s0 = box.s0 - PAST_SEAM_MM;
    if (at(box.z1, r.z0)) z1 = box.z1 + PAST_SEAM_MM;
    if (at(box.z0, r.z1)) z0 = box.z0 - PAST_SEAM_MM;
  }
  const short = (from: number, to: number) => Math.max(0, LEFT_AT_LEAST_MM - (to - from));
  const [s, z, d] = [short(s0, s1) / 2, short(z0, z1) / 2, short(d0, d1) / 2];
  // Wall left at a face can only grow inward.
  [d0, d1] = d0 - d < -half ? [-half, Math.min(half, d1 + 2 * d)] : d1 + d > half ? [Math.max(-half, d0 - 2 * d), half] : [d0 - d, d1 + d];
  const to = { s0: s0 - s, s1: s1 + s, z0: z0 - z, z1: z1 + z, d0, d1 };
  // So can wall left at the wall's own end, top or foot: add what the outline cuts off again. The outer part is cut off too.
  const fitted = slabIn(outline, to)?.box ?? to;
  const [ds, dz] = [short(fitted.s0, fitted.s1), short(fitted.z0, fitted.z1)];
  return { ...to, s0: to.s0 - ds, s1: to.s1 + ds, z0: to.z0 - dz, z1: to.z1 + dz };
}

type At = (station: number, offset: number) => { readonly x: number; readonly y: number };

/** The wall's solids less its recesses, and the recesses taken out: all of them, unless that would make too many solids. */
function lessRecesses(outlines: readonly (readonly WallCorner[])[], half: number, recesses: readonly CutRecess[]): { readonly slabs: readonly Slab[]; readonly cut: readonly Box[] } {
  const everywhere: Box = { s0: -1e9, s1: 1e9, z0: -1e9, z1: 1e9, d0: -half, d1: half };
  let slabs: readonly Slab[] = outlines.flatMap((outline) => slabIn(outline, everywhere) ?? []);
  const cut: Box[] = [];
  for (const recess of recesses) {
    const r = boxOf(recess, half);
    const kept: Slab[] = [];
    const left: Slab[] = [];
    for (const slab of slabs) {
      const rest = around(slab, r);
      if (rest) left.push(...rest);
      else kept.push(slab);
    }
    for (const slab of left) if (!kept.some((k) => within(slab, k))) kept.push(slab);
    if (kept.length > SLABS_MAX) continue;
    slabs = kept;
    cut.push(r);
  }
  return { slabs, cut };
}

/** The part of an outline inside a box, as thick as the box. */
function solidOf(outline: readonly WallCorner[], box: Box, floorMm: number, at: At): Convex | null {
  const kept = clip(outline, box);
  const face = (offset: number): P3[] => kept.map(({ s, z }) => ({ ...at(s, offset), z: floorMm + z }));
  return kept.length < 3 ? null : loftConvex(face(box.d0), face(box.d1));
}

/**
 * The convex solids of a wall with recesses. `outlines` are the wall's own solids in elevation, `at` the plan point at a
 * station and an offset from the centre line, and the recesses are the ones the kernel cuts (`wallCutsOf`).
 *
 * As in `profiledWallPieces`, the solids overlap: each runs as far as the wall does. At a seam between two, a pipe
 * would measure only the part of it on one side, and a real clash could pass as a touch. Where a recess in each face
 * meets, the solids on the two sides have no depth in common to run on in, so they run a little way into the recesses.
 */
export function recessedWallPieces(outlines: readonly (readonly WallCorner[])[], half: number, recesses: readonly CutRecess[], floorMm: number, at: At): Convex[] {
  const { slabs, cut } = lessRecesses(outlines, half, recesses);
  const seams = atSeams(cut, half);
  return slabs.flatMap(({ outline, box }) => solidOf(outline, grown({ outline, box }, seams, half), floorMm, at) ?? []);
}

/** The same solids with none made thicker or run on, for the real distance to the wall. Null when a recess had to count as wall. */
export function recessedWallAsItIs(outlines: readonly (readonly WallCorner[])[], half: number, recesses: readonly CutRecess[], floorMm: number, at: At): Convex[] | null {
  const { slabs, cut } = lessRecesses(outlines, half, recesses);
  return cut.length < recesses.length ? null : slabs.flatMap(({ outline, box }) => solidOf(outline, box, floorMm, at) ?? []);
}
