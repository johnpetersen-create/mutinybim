import { pointInPolygon, signedPolygonArea } from "../drawing/polygon-clip";
import { planRings, type PlanRings } from "../placement/plan-rings";
import { areaConvexPieces } from "../placement/area-pieces";
import { joinPlanPieces } from "../placement/join-pieces";
import { joinsChangeNothing, lineJoinsOf, type LineJoins } from "../joins/solve";
import type { PhaseStanding } from "../organization/standing";
import { wallBaseAtMm, wallBodyProfile } from "../placement/wall-span";
import { geometryAt } from "../math/geometry-index";
import { hostedIds } from "../qto/hosted";
import type { Tilt } from "../geometry";
import type { BimElement, Opening, Vec2, Wall, WallBodyPoint } from "../types";
import { openingSillMm } from "./rows";
import { hostVoidRow, type HostVoid } from "./contract";
import { recessProfile, wallDepthLayers, type DepthLayer } from "./wall-cuts";

/**
 * Host voids read from the hosted index (`qto/hosted.ts`, carried per
 * revision): the voids the elements hosted on one host cut, and what a
 * line-placed host's body and plan look like with them cut out and its ends
 * joined.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** Bottom of the opening itself above the host level, excluding any extra reach of the rough cut. */
export function openingBottomOffsetMm(opening: Opening, elements: Elements): number {
  const host = elements[opening.hostId];
  return (host ? wallBaseAtMm(host, opening.offset) : 0) + openingSillMm(opening, elements);
}

/** Plans cut through hosts at this height above their base: a void that spans it is a gap in plan. */
export const PLAN_CUT_HEIGHT_MM = 1219;

/** Plan cuts through an area host, including both drawn rings and hosted
 * elements. Pass all profiles to areaConvexPieces so overlaps cut only once.
 * With `standing`, only what is cut in that view's phase. */
export function planHostHoles(elements: Elements, host: BimElement, standing: PhaseStanding | null = null): readonly (readonly Vec2[])[] {
  const native = planRings(host)?.holes ?? [];
  const hosted = hostVoidsOf(elements, host.id, standing);
  return hosted.length ? [...native, ...hosted.map(v => v.profile)] : native;
}

/** The voids cut in `hostId` by the elements hosted on it, in id order. With `standing`, only those cut in that view's phase. */
export function hostVoidsOf(elements: Elements, hostId: string, standing: PhaseStanding | null = null): HostVoid[] {
  const host = elements[hostId];
  if (!host) return [];
  const out: HostVoid[] = [];
  for (const id of [...hostedIds(elements, hostId)].sort()) {
    const el = elements[id];
    if (el && standing && !standing.cuts(host, el)) continue;
    const row = el ? hostVoidRow(el.kind) : null;
    const v = el && row ? row.voidOf(el, host, elements) : null;
    if (v) out.push(v);
  }
  return out;
}

/** A void's area in its host's face, m². */
export function voidAreaM2(v: Hole): number {
  let s = 0;
  for (let i = 0; i < v.profile.length; i++) {
    const a = v.profile[i] as Vec2;
    const b = v.profile[(i + 1) % v.profile.length] as Vec2;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s / 2) / 1e6;
}

interface Span {
  /** Along the host from its start, mm. */
  readonly a: number;
  readonly b: number;
  /** Up from the host's base, mm. */
  readonly lo: number;
  readonly hi: number;
}

/** A stretch of the host, from `a` to `b` along it, and the voids that cut all of it. */
interface Cut {
  readonly a: number;
  readonly b: number;
  readonly holes: readonly Span[];
}

/**
 * The stretches of the host that voids cut, start to end, each with every void over it, so openings over the same
 * stretch (a door with a window over it, a stack of windows) are cut together. A void that shares its stretch with
 * no other is one stretch of its own, as it always was; voids that overlap along the host are split where any of
 * them starts or ends. `spans` sorted by `a`. Sorting is the only cost for voids that don't overlap; overlapping
 * ones add one entry per void over each piece, which is what the blocks around them need anyway.
 */
function cutsOf(spans: readonly Span[]): Cut[] {
  const out: Cut[] = [];
  for (let i = 0; i < spans.length; ) {
    const first = spans[i] as Span;
    let end = first.b;
    let k = i + 1;
    while (k < spans.length && (spans[k] as Span).a < end) end = Math.max(end, (spans[k++] as Span).b);
    if (k === i + 1) out.push({ a: first.a, b: first.b, holes: [first] });
    else {
      const group = spans.slice(i, k);
      const cuts = [...new Set(group.flatMap((s) => [s.a, s.b]))].sort((x, y) => x - y);
      const ends = [...group].sort((x, y) => x.b - y.b);
      const active = new Set<Span>();
      let next = 0;
      let gone = 0;
      for (let c = 0; c + 1 < cuts.length; c++) {
        const a = cuts[c] as number;
        const b = cuts[c + 1] as number;
        while (next < group.length && (group[next] as Span).a <= a) active.add(group[next++] as Span);
        while (gone < ends.length && (ends[gone] as Span).b <= a) active.delete(ends[gone++] as Span);
        out.push({ a, b, holes: [...active] });
      }
    }
    i = k;
  }
  return out;
}

/** The heights a set of voids leaves open, lowest first, as merged `[lo, hi]` ranges (an overlap is one range). */
function mergedHeights(ranges: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const [only] = ranges;
  if (ranges.length === 1 && only) return [[only[0], only[1]]];
  const out: Array<[number, number]> = [];
  for (const [lo, hi] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && lo <= last[1]) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

/** The face a void or a recess takes out. */
type Hole = Pick<HostVoid, "profile">;

function spanOf(v: Hole): Span {
  let a = Infinity;
  let b = -Infinity;
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of v.profile) {
    a = Math.min(a, p.x);
    b = Math.max(b, p.x);
    lo = Math.min(lo, p.y);
    hi = Math.max(hi, p.y);
  }
  return { a, b, lo, hi };
}

/** The host's outline between `s0` and `s1` along it (open ends keep the joined faces). */
function outlineBetween(j: LineJoins, s0: number, s1: number): Vec2[] | null {
  const l0 = Math.max(j.faces.startLeft, s0);
  const l1 = Math.min(j.faces.endLeft, s1);
  const r0 = Math.max(j.faces.startRight, s0);
  const r1 = Math.min(j.faces.endRight, s1);
  if (l1 - l0 < 1e-6 && r1 - r0 < 1e-6) return null;
  const at = (d: number, side: 1 | -1): Vec2 => ({ x: j.start.x + j.u.x * d + j.n.x * side * (j.widthMm / 2), y: j.start.y + j.u.y * d + j.n.y * side * (j.widthMm / 2) });
  return [at(l0, 1), at(l1, 1), at(r1, -1), at(r0, -1)];
}

/** `outlineBetween`, also right where `s0` or `s1` falls within a mitred corner: the whole outline, clipped at both. */
function clippedOutline(j: LineJoins, s0: number, s1: number): Vec2[] | null {
  const half = j.widthMm / 2;
  // x along the line, y to its left.
  let ring: Vec2[] = [{ x: j.faces.startLeft, y: half }, { x: j.faces.endLeft, y: half }, { x: j.faces.endRight, y: -half }, { x: j.faces.startRight, y: -half }];
  for (const [at, keep] of [[s0, 1], [s1, -1]] as const) {
    if (!Number.isFinite(at)) continue;
    ring = ring.flatMap((p, i) => {
      const q = ring[(i + 1) % ring.length] as Vec2;
      const [a, b] = [(p.x - at) * keep, (q.x - at) * keep];
      return [...(a >= 0 ? [p] : []), ...(a * b < 0 ? [{ x: at, y: p.y + ((q.y - p.y) * a) / (a - b) }] : [])];
    });
  }
  ring = ring.filter((p, i) => { const q = ring[(i + 1) % ring.length] as Vec2; return Math.hypot(p.x - q.x, p.y - q.y) > 1e-6; });
  if (ring.length < 3) return null;
  return ring.map((p) => ({ x: j.start.x + j.u.x * p.x + j.n.x * p.y, y: j.start.y + j.u.y * p.x + j.n.y * p.y }));
}

/**
 * One upright block of a host's body: a plan outline from `z0` to `z1` above
 * its base (above its level, when built from a body profile). A tilted end is
 * a sloped plane through that height (`Tilt`).
 */
export interface HostBlock {
  readonly outline: readonly Vec2[];
  readonly z0: number;
  readonly z1: number;
  readonly tilt0?: Tilt;
  readonly tilt1?: Tilt;
}

/** The host's face from `min` to `max` along it, and its voids on it. The
 * section coordinates here are (height, station). */
function elevationRings(host: BimElement, voids: readonly Hole[], height: number, min: number, max: number, profile?: readonly WallBodyPoint[] | null): PlanRings {
  const holes = voids.map((v) => {
    const span = spanOf(v);
    const base = profile ? wallBaseAtMm(host, (span.a + span.b) / 2) : 0;
    return v.profile.map((p) => ({ x: base + p.y, y: p.x }));
  });
  const stretches = profile && profile.length >= 2 ? stretchesOf(profile) :
    [{ a: min, b: max, ref: min, base: 0, top: height, baseRise: 0, topRise: 0 }];
  const low: Vec2[] = [], high: Vec2[] = [];
  for (const st of stretches) {
    const a = Math.max(min, st.a), b = Math.min(max, st.b);
    if (a >= b) continue;
    for (const y of [a, b]) {
      low.push({ x: st.base + (y - st.ref) * st.baseRise, y });
      high.push({ x: st.top + (y - st.ref) * st.topRise, y });
    }
  }
  return { outline: [...low, ...high.reverse()], holes };
}

/** Decompose the elevation along station, keeping both edges of every chord.
 * Each convex piece is a pair of vertical ends joined by two planes along the host axis. */
function elevationPieces(host: BimElement, voids: readonly Hole[], height: number, min: number, max: number, profile?: readonly WallBodyPoint[] | null): Vec2[][] {
  const { outline, holes } = elevationRings(host, voids, height, min, max, profile);
  return areaConvexPieces(outline, holes);
}

/** Net centreline face, without the solid's extensions into joined corners.
 * Only material inside the wall is removed, and overlapping cuts count once. */
export function netWallFaceM2(wall: Wall, voids: readonly Hole[], grossM2: number, lengthMm: number): number {
  if (!voids.length) return grossM2;
  const profile = wallBodyProfile(wall);
  const length = profile && wall.bodyProfile === profile ? geometryAt(profile, profile.length - 1).atMm : lengthMm;
  // A single contained void on a flat wall needs no decomposition.
  const [only] = voids;
  if (!profile && voids.length === 1 && only && only.profile.every((p) => p.x >= 0 && p.x <= length && p.y >= 0 && p.y <= wall.height)) {
    return Math.max(0, grossM2 - voidAreaM2(only));
  }
  const pieces = elevationPieces(wall, voids, wall.height, 0, length, profile);
  return pieces.reduce((area, piece) => area + Math.abs(signedPolygonArea(piece)), 0) / 1e6;
}

/** The wall's own volume, m³: its net face through its thickness, less what its recesses take. Null without a thickness. */
export function wallVolumeM3(elements: Elements, wall: Wall, voids: readonly HostVoid[], grossM2: number, lengthMm: number): number | null {
  if (!(Number.isFinite(wall.thickness) && wall.thickness > 0)) return null;
  const layers = wallDepthLayers(elements, wall);
  if (!layers) return (netWallFaceM2(wall, voids, grossM2, lengthMm) * wall.thickness) / 1000;
  return layers.reduce((sum, { from, to, recesses }) => sum + (netWallFaceM2(wall, [...voids, ...recesses.map((r) => ({ profile: recessProfile(r) }))], grossM2, lengthMm) * (to - from)) / 1000, 0);
}

function polygonBlocks(j: LineJoins, host: BimElement, voids: readonly Hole[], height: number, profile: readonly WallBodyPoint[] | null | undefined, between: typeof outlineBetween): HostBlock[] {
  const min = Math.min(j.faces.startLeft, j.faces.startRight);
  const max = Math.max(j.faces.endLeft, j.faces.endRight);
  const blocks: HostBlock[] = [];
  for (const piece of elevationPieces(host, voids, height, min, max, profile)) {
    const a = Math.min(...piece.map(p => p.y)), b = Math.max(...piece.map(p => p.y));
    const outline = between(j, a, b);
    if (!outline) continue;
    const end = (s: number) => piece.filter(p => p.y === s).map(p => p.x);
    const left = end(a), right = end(b);
    const lo = [Math.min(...left), Math.min(...right)] as const;
    const hi = [Math.max(...left), Math.max(...right)] as const;
    const mid = (a + b) / 2;
    const at = { x: j.start.x + j.u.x * mid, y: j.start.y + j.u.y * mid };
    const plane = (dz: number): Tilt => ({ at, rise: { x: j.u.x * dz / (b-a), y: j.u.y * dz / (b-a) } });
    blocks.push({ outline, z0: (lo[0]+lo[1])/2, z1: (hi[0]+hi[1])/2,
      ...(lo[0] !== lo[1] ? { tilt0: plane(lo[1]-lo[0]) } : {}),
      ...(hi[0] !== hi[1] ? { tilt1: plane(hi[1]-hi[0]) } : {}) });
  }
  return blocks;
}

/** The part of a joined line between two offsets from its centre line, its ends still running along the same join. */
function depthSlice(j: LineJoins, layer: DepthLayer): LineJoins {
  const end = (left: number, right: number, offset: number): number => right + (left - right) * (offset / j.widthMm + 0.5);
  const { startLeft, startRight, endLeft, endRight } = j.faces;
  const mid = (layer.from + layer.to) / 2;
  return {
    ...j,
    start: { x: j.start.x + j.n.x * mid, y: j.start.y + j.n.y * mid },
    widthMm: layer.to - layer.from,
    faces: {
      startLeft: end(startLeft, startRight, layer.to), startRight: end(startLeft, startRight, layer.from),
      endLeft: end(endLeft, endRight, layer.to), endRight: end(endLeft, endRight, layer.from),
    },
  };
}

/**
 * Cut any number of rectangular strips with the same rectangular host voids.
 * Station runs along the host. Heights use the caller's datum, including
 * the host base at each opening's centre when it varies along the host.
 * Overlapping voids are merged once, independent of the order of records.
 */
export function rectangularHostCutter(voids: readonly Hole[], baseAt?: (station: number) => number) {
  const spans = voids.map(v => {
    const s = spanOf(v);
    const base = baseAt?.((s.a + s.b) / 2) ?? 0;
    return base ? { ...s, lo: s.lo + base, hi: s.hi + base } : s;
  }).filter(s => s.b > s.a && s.hi > s.lo).sort((x, y) => x.a - y.a);
  const cuts = cutsOf(spans).map(c => ({ a: c.a, b: c.b, heights: mergedHeights(c.holes.map(s => [s.lo, s.hi])) }));
  return (start: number, end: number, bottom: number, top: number,
    emit: (a: number, b: number, lo: number, hi: number) => void): void => {
    if (end <= start || top <= bottom) return;
    // A narrow strip only needs the cuts that cross its stations.
    let first = 0, last = cuts.length;
    while (first < last) {
      const mid = (first + last) >>> 1;
      if ((cuts[mid]?.b ?? Infinity) <= start) first = mid + 1;
      else last = mid;
    }
    let from = start;
    for (let i = first; i < cuts.length; i++) {
      const c = cuts[i];
      if (!c || c.a >= end) break;
      if (!c.heights.some(([lo, hi]) => hi > bottom && lo < top)) continue;
      const a = Math.max(c.a, start), b = Math.min(c.b, end);
      if (a > from) emit(from, a, bottom, top);
      let z = bottom;
      for (const [lo, hi] of c.heights) {
        if (hi <= z) continue;
        if (lo >= top) break;
        if (lo > z) emit(a, b, z, lo);
        z = hi;
      }
      if (top > z) emit(a, b, z, top);
      from = b;
    }
    if (end > from) emit(from, end, bottom, top);
  };
}

/**
 * A line-placed host's body with its ends joined and its voids cut out, as
 * blocks: full height between voids, under each sill and over each head.
 * Null when nothing joins it and nothing cuts it (draw it as it always was).
 *
 * With `profile` (a wall whose top or base follows a surface that isn't
 * level along it, `Wall.bodyProfile`) the blocks are measured from the host's
 * level and always returned: one run of blocks per stretch of the profile,
 * each with its base and top tilted along the host. A void's sill and head
 * stay measured from the base where the void is.
 *
 * With `standing`, joined and cut only by what stands in that view's phase.
 *
 * A wall with recesses is split into layers by depth, each cut by its openings and the recesses that reach it. So the
 * wall behind a recess stays one piece, and no joint of the front shows on the plain face. `sameBackMm` is only for
 * finding lines (`wallDepthLayers`).
 */
export function hostSolidBlocks(elements: Elements, host: BimElement, heightMm: number, profile?: readonly WallBodyPoint[] | null, standing: PhaseStanding | null = null, sameBackMm = 0): HostBlock[] | null {
  const j = lineJoinsOf(elements, host.id, undefined, standing);
  if (!j) return null;
  const voids = hostVoidsOf(elements, host.id, standing);
  const layers = host.kind === "wall" ? wallDepthLayers(elements, host, sameBackMm) : null;
  if (layers) return layers.flatMap((layer) => blocksOf(depthSlice(j, layer), host, [...voids, ...layer.recesses.map((r) => ({ profile: recessProfile(r) }))], heightMm, profile, clippedOutline));
  if (!(profile && profile.length >= 2) && voids.length === 0 && joinsChangeNothing(j)) return null;
  return blocksOf(j, host, voids, heightMm, profile, outlineBetween);
}

function blocksOf(j: LineJoins, host: BimElement, voids: readonly Hole[], heightMm: number, profile: readonly WallBodyPoint[] | null | undefined, between: typeof outlineBetween): HostBlock[] {
  if ((profile && profile.length >= 2) || voids.some(v => v.profile.length !== 4 || v.profile.some((p, i) => {
    const q = geometryAt(v.profile, (i + 1) % v.profile.length);
    return p.x !== q.x && p.y !== q.y;
  }))) return polygonBlocks(j, host, voids, heightMm, profile, between);
  const out: HostBlock[] = [];
  rectangularHostCutter(voids)(-Infinity, Infinity, 0, heightMm, (s0, s1, z0, z1) => {
    if (z1 - z0 < 1e-6) return;
    const outline = between(j, s0, s1);
    if (outline) out.push({ outline, z0, z1 });
  });
  return out;
}

/** A line-placed host's face, uncut: what `hostSolidBlocks` divides into blocks. */
export interface HostElevation {
  readonly joins: LineJoins;
  /** Areas of wall with the holes in them, x along the host and y up as the blocks measure it. Outlines are counter-clockwise, holes clockwise. */
  readonly areas: readonly PlanRings[];
}

/** A void this far from every other edge (mm) is a hole of its own, and needs no cutting. */
const CLEAR_MM = 0.1;

/**
 * The same body as `hostSolidBlocks`, as whole faces with holes, for a caller that draws its outside: blocks have a
 * side wherever two of them touch, inside the wall, and a round hole makes dozens. A void clear of every other edge is
 * a hole as drawn, so a wall of windows or sleeves costs its corners. Only voids that meet the outline (a door) or each
 * other are cut and joined again.
 *
 * Null where the blocks are the answer: nothing cuts or bends the host, the areas don't join, a cut or bend falls
 * within a mitred end, where the two faces differ, or the wall has a recess, where they differ too.
 */
export function hostElevation(elements: Elements, host: BimElement, heightMm: number, profile?: readonly WallBodyPoint[] | null, standing: PhaseStanding | null = null): HostElevation | null {
  const joins = lineJoinsOf(elements, host.id, undefined, standing);
  if (!joins) return null;
  if (host.kind === "wall" && wallDepthLayers(elements, host)) return null;
  const voids = hostVoidsOf(elements, host.id, standing);
  const bends = profile && profile.length > 2 ? profile.slice(1, -1).map((p) => p.atMm) : [];
  if (voids.length === 0 && bends.length === 0) return null;
  const { startLeft, startRight, endLeft, endRight } = joins.faces;
  const min = Math.min(startLeft, startRight), max = Math.max(endLeft, endRight);
  if (max - min < 1e-6) return null;
  const from = Math.max(startLeft, startRight), to = Math.min(endLeft, endRight);
  const inMitre = (a: number, b: number) => (from > min && a < from + 1 && b > min) || (to < max && b > to - 1 && a < max);
  // Heights from where the profile's are, as the rings have them.
  const spans = voids.map(spanOf).map((s) => {
    const base = profile ? wallBaseAtMm(host, (s.a + s.b) / 2) : 0;
    return { ...s, lo: base + s.lo, hi: base + s.hi };
  });
  if (from > to || spans.some((s) => inMitre(s.a, s.b)) || bends.some((at) => inMitre(at, at))) return null;

  const rings = elevationRings(host, voids, heightMm, min, max, profile);
  const stretches = profile && profile.length >= 2 ? stretchesOf(profile) : null;
  const heights = (y: number): readonly [number, number] => {
    const st = stretches?.find((r) => y >= r.a && y <= r.b);
    return st ? [st.base + (y - st.ref) * st.baseRise, st.top + (y - st.ref) * st.topRise] : [0, heightMm];
  };
  // Sorted by where they start, so only voids over one stretch of the host are compared.
  const order = spans.map((span, i) => ({ span, i })).sort((p, q) => p.span.a - q.span.a);
  const meets = new Set<number>();
  for (const [n, { span: s, i }] of order.entries()) {
    for (let k = n + 1; k < order.length; k++) {
      const other = order[k];
      if (!other || other.span.a > s.b + CLEAR_MM) break;
      if (s.lo <= other.span.hi + CLEAR_MM && other.span.lo <= s.hi + CLEAR_MM) meets.add(i).add(other.i);
    }
    const inside = s.a > min + CLEAR_MM && s.b < max - CLEAR_MM && !bends.some((at) => at > s.a - CLEAR_MM && at < s.b + CLEAR_MM) &&
      rings.holes[i]?.every((p) => { const [lo, hi] = heights(p.y); return p.x > lo + CLEAR_MM && p.x < hi - CLEAR_MM; });
    if (!inside) meets.add(i);
  }
  const joined = joinPlanPieces(areaConvexPieces(rings.outline, rings.holes.filter((_, i) => meets.has(i))));
  if (!joined) return null;
  const areas = joined.map((r) => ({ outline: r.outline, holes: [...r.holes] }));
  for (const [i, hole] of rings.holes.entries()) {
    if (meets.has(i)) continue;
    const [corner] = hole;
    const area = corner && areas.find((r) => pointInPolygon(corner, r.outline, 0));
    if (!area) return null;
    area.holes.push(hole);
  }
  // From (height, station) to (station, height). That mirrors a ring, so turn each to the winding promised.
  const faced = (ring: readonly Vec2[], ccw: boolean): Vec2[] => {
    const out = ring.map((p) => ({ x: p.y, y: p.x }));
    return signedPolygonArea(out) > 0 === ccw ? out : out.reverse();
  };
  return { joins, areas: areas.map((r) => ({ outline: faced(r.outline, true), holes: r.holes.map((h) => faced(h, false)) })) };
}

/** A straight stretch of a body profile, from `a` to `b` along the host: base and top at `ref`, rising linearly. */
interface Stretch {
  readonly a: number;
  readonly b: number;
  readonly ref: number;
  readonly base: number;
  readonly top: number;
  readonly baseRise: number;
  readonly topRise: number;
}

/** The profile's stretches, start to end; the first and last run on past the host's ends (a joined corner reaches beyond them). */
function stretchesOf(profile: readonly WallBodyPoint[]): Stretch[] {
  const out: Stretch[] = [];
  for (let i = 0; i + 1 < profile.length; i++) {
    const p = profile[i] as WallBodyPoint;
    const q = profile[i + 1] as WallBodyPoint;
    const run = q.atMm - p.atMm;
    if (run < 1e-6) continue;
    out.push({ a: p.atMm, b: q.atMm, ref: p.atMm, base: p.baseMm, top: p.topMm, baseRise: (q.baseMm - p.baseMm) / run, topRise: (q.topMm - p.topMm) / run });
  }
  const n = out.length;
  if (n === 0) return out;
  out[0] = { ...(out[0] as Stretch), a: -Infinity };
  out[n - 1] = { ...(out[n - 1] as Stretch), b: Infinity };
  return out;
}

/**
 * A level cut sits on the wall base at its midpoint, just as in elevationPieces.
 * Each cut edge and each stretch of wall top are straight, so checking both
 * ends of their common span catches low points even between the jambs.
 */
export function voidAboveWallTop(wall: Wall, hole: HostVoid): boolean {
  const profile = wallBodyProfile(wall);
  const span = spanOf(hole);
  if (!profile) return span.hi > wall.height + 0.5;
  const base = wallBaseAtMm(wall, (span.a + span.b) / 2);
  for (const st of stretchesOf(profile)) {
    if (st.b <= span.a || st.a >= span.b) continue;
    for (let i = 0; i < hole.profile.length; i++) {
      const p = geometryAt(hole.profile, i);
      const q = geometryAt(hole.profile, (i + 1) % hole.profile.length);
      // The two adjoining edges already test the ends of a vertical edge.
      if (p.x === q.x) continue;
      const left = Math.max(st.a, Math.min(p.x, q.x));
      const right = Math.min(st.b, Math.max(p.x, q.x));
      if (left > right) continue;
      for (const x of [left, right]) {
        const cut = base + p.y + (q.y - p.y) * (x - p.x) / (q.x - p.x);
        if (cut > st.top + (x - st.ref) * st.topRise + 0.5) return true;
      }
    }
  }
  return false;
}

/**
 * Distances along a wall where the plan cut passes below the base or above the top.
 * Retain the projected outline there, but omit details of the cut body. Like the
 * wall solid, extend the end slopes through any joined corner.
 */
export function outsideWallCut(wall: Wall, cutMm: number): Array<{ a: number; b: number }> {
  const profile = wallBodyProfile(wall);
  if (!profile) return cutMm < 0 || cutMm > wall.height ? [{ a: -Infinity, b: Infinity }] : [];
  const out: Array<{ a: number; b: number }> = [];
  for (const st of stretchesOf(profile)) {
    // The positive part of each linear excess is outside the cut.
    const outside = (excess: number, rise: number): void => {
      let { a, b } = st;
      if (rise > 0) a = Math.max(a, st.ref - excess / rise);
      else if (rise < 0) b = Math.min(b, st.ref - excess / rise);
      else if (excess <= 0) return;
      if (b > a) out.push({ a, b });
    };
    outside(st.base - cutMm, st.baseRise);
    outside(cutMm - st.top, -st.topRise);
  }
  return out;
}

/** Less wall than this over an opening is none: the opening reaches the wall's top. */
const HEADER_MIN_MM = 0.5;

/**
 * The stretches of a plan's `gaps` in a wall (`planGapsOf`, at the same `cutMm`) that have wall over them: what a
 * ceiling plan, looking up, sees between the jambs. Empty where the opening reaches the wall's top. May touch or overlap.
 */
export function wallOverGaps(elements: Elements, wall: Wall, cutMm: number, gaps: ReadonlyArray<{ readonly a: number; readonly b: number }>, standing: PhaseStanding | null = null): Array<{ readonly a: number; readonly b: number }> {
  if (gaps.length === 0) return [];
  const min = Math.min(...gaps.map((g) => g.a));
  const max = Math.max(...gaps.map((g) => g.b));
  const out: Array<{ a: number; b: number }> = [];
  // A piece is (height, station): keep what stands over the cut, as the stretch it covers.
  for (const piece of elevationPieces(wall, hostVoidsOf(elements, wall.id, standing), wall.height, min, max, wallBodyProfile(wall))) {
    const over = piece.flatMap((p, i) => {
      const q = piece[(i + 1) % piece.length] ?? p;
      const at = (p.x < cutMm) !== (q.x < cutMm) ? [{ x: cutMm, y: p.y + (q.y - p.y) * (cutMm - p.x) / (q.x - p.x) }] : [];
      return p.x < cutMm ? at : [p, ...at];
    });
    const heights = over.map((p) => p.x);
    if (over.length < 3 || Math.max(...heights) - Math.min(...heights) < HEADER_MIN_MM) continue;
    const from = Math.min(...over.map((p) => p.y));
    const to = Math.max(...over.map((p) => p.y));
    for (const g of gaps) {
      const a = Math.max(from, g.a);
      const b = Math.min(to, g.b);
      if (b > a) out.push({ a, b });
    }
  }
  return out;
}

/** Along-the-host ranges a plan shows as gaps: voids that span the cut height, in the view's phase when `standing` is given. */
export function planGapsOf(elements: Elements, hostId: string, cutMm: number = PLAN_CUT_HEIGHT_MM, standing: PhaseStanding | null = null): Array<{ readonly a: number; readonly b: number }> {
  const host = elements[hostId];
  return hostVoidsOf(elements, hostId, standing)
    .flatMap((v) => {
      const span = spanOf(v);
      const y = cutMm - (host ? wallBaseAtMm(host, (span.a + span.b) / 2) : 0);
      if (y < span.lo || y > span.hi) return [];
      const hits: number[] = [];
      const gaps: { a: number; b: number }[] = [];
      v.profile.forEach((p, i) => {
        const q = geometryAt(v.profile, (i + 1) % v.profile.length);
        if (p.y === q.y) return;
        // Include the top edge at an exact head cut, matching rectangular openings.
        const cross = y === span.hi ? (p.y < y) !== (q.y < y) : (p.y <= y) !== (q.y <= y);
        if (cross) hits.push(p.x + (q.x - p.x) * (y - p.y) / (q.y - p.y));
      });
      hits.sort((a, b) => a - b);
      for (let i = 1; i < hits.length; i += 2) {
        const a = geometryAt(hits, i - 1), b = geometryAt(hits, i);
        if (b > a) gaps.push({ a, b });
      }
      return gaps;
    })
    .sort((x, y) => x.a - y.a);
}
