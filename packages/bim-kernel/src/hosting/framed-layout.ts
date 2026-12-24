import { lineJoinsOf } from "../joins/solve";
import type { PhaseStanding } from "../organization/standing";
import type { Tilt } from "../geometry";
import { sampleWallProfileMm, wallBaseAtMm, wallBodyProfile } from "../placement/wall-span";
import type { BimElement, Vec2 } from "../types";
import { hostVoidsOf, type HostBlock } from "./voids";

/**
 * Where the bars and glass of a framed host (a storefront) go: uprights at both ends, both jambs of every hosted
 * opening and evenly between, a track along the bottom and top, a rail above the doors, and a bar at each opening's
 * head and raised sill. Nothing crosses an opening. Plans, elevations, sections and 3D all draw this layout, so they agree.
 */

/** An upright's face width, mm. */
const FRAMED_UPRIGHT_MM = 55;
/** The bays' target width, mm. */
const FRAMED_BAY_MM = 1200;
const TRACK_MM = 70;
const RAIL_AT_MM = 2400;
const RAIL_MM = 60;
/** A host taller than this has the rail. */
const RAIL_HOST_MM = 2700;
/** Over an opening, a rail this close to the bar at its head is left out: the bar replaces it. */
const MIN_LITE_MM = 300;
/** Glass thinner than this is framed over, mm. */
const MIN_GLASS_MM = 20;

/** How one host is framed where that differs from the usual frame. Each is optional; without it nothing changes. Lengths in mm. */
export interface FramedSettings {
  /** The face width of every bar. The uprights at the host's two ends then show it whole. */
  readonly faceMm?: number;
  /** The widest a bay may be. */
  readonly bayMm?: number;
  /** The centre of each upright from the host's start, in place of even bays. One that would run into an opening, its jamb or the host's end is left out. */
  readonly uprightsAtMm?: readonly number[];
  /** The centre of each rail above the host's base, in place of the usual one. Empty: no rail. */
  readonly railsAtMm?: readonly number[];
}

type Elements = Readonly<Record<string, BimElement>>;
type Range = readonly [number, number];

/** A stretch along the host from its start, mm. */
export interface FramedSpan {
  readonly a: number;
  readonly b: number;
}

/** A rectangle in the host's face: `a..b` along it, `lo..hi` up from its base at mid-length, mm. */
export interface FramedPiece extends FramedSpan {
  readonly lo: number;
  readonly hi: number;
}

export interface FramedLayout {
  /** The framed stretch, between the faces it joins. */
  readonly start: number;
  readonly end: number;
  /** Every upright, in order. */
  readonly uprights: readonly FramedSpan[];
  readonly frame: readonly FramedPiece[];
  readonly glass: readonly FramedPiece[];
}

function merged(ranges: readonly Range[]): Range[] {
  const out: Range[] = [];
  for (const [lo, hi] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1e-6) out[out.length - 1] = [last[0], Math.max(last[1], hi)];
    else out.push([lo, hi]);
  }
  return out;
}

/** What `cuts` (merged) leave of `ranges` (merged). */
function without(ranges: readonly Range[], cuts: readonly Range[]): Range[] {
  let left: Range[] = [...ranges];
  for (const [lo, hi] of cuts) left = left.flatMap(([a, b]): Range[] => (hi <= a || lo >= b ? [[a, b]] : [[a, lo], [hi, b]]));
  return left.filter(([a, b]) => b - a > 1e-6);
}

/** The rectangular openings hosted on it. A round bore (a pipe sleeve) gets no frame of its own. */
function openingsOf(elements: Elements, host: BimElement, length: number, standing: PhaseStanding | null): FramedPiece[] {
  const base = wallBaseAtMm(host, length / 2);
  return hostVoidsOf(elements, host.id, standing).flatMap((v) => {
    if (v.profile.length !== 4) return [];
    const x = v.profile.map((p) => p.x);
    const y = v.profile.map((p) => p.y);
    const a = Math.min(...x);
    const b = Math.max(...x);
    const up = wallBaseAtMm(host, (a + b) / 2) - base;
    return [{ a, b, lo: Math.min(...y) + up, hi: Math.max(...y) + up }];
  });
}

function uprightsOf(start: number, end: number, openings: readonly FramedPiece[], settings: FramedSettings): FramedSpan[] {
  const w = settings.faceMm ?? FRAMED_UPRIGHT_MM;
  const wholeEnds = settings.faceMm !== undefined;
  const taken = merged(openings.map((o): Range => [o.a, o.b]));
  const spans: Range[] = openings.flatMap((o): Range[] => [[o.a - w, o.a], [o.b, o.b + w]]);
  for (const [p, q] of without([[start, end]], taken)) {
    // From centre to centre of the uprights at its two ends: a wall end's is centred on the end, a jamb's stands beside it.
    const from = p > start || wholeEnds ? p + w / 2 : p;
    const to = q < end || wholeEnds ? q - w / 2 : q;
    if (settings.uprightsAtMm) {
      const kept = settings.uprightsAtMm.filter((at) => at >= from + w - 1e-6 && at <= to - w + 1e-6);
      for (const at of [from, ...kept, to]) spans.push([at - w / 2, at + w / 2]);
      continue;
    }
    const bays = (to - from) / (settings.bayMm ?? FRAMED_BAY_MM);
    // A host with no opening keeps the nearest whole number of the usual bays; beside an opening, or with a bay of its own, none is over it.
    const count = Math.max(1, openings.length === 0 && settings.bayMm === undefined ? Math.round(bays) : Math.ceil(bays - 1e-6));
    for (let k = 0; k <= count; k++) {
      const at = from + ((to - from) * k) / count;
      spans.push([at - w / 2, at + w / 2]);
    }
  }
  const inside = spans.map(([a, b]): Range => [Math.max(start, a), Math.min(end, b)]).filter(([a, b]) => b - a > 1e-6);
  return merged(inside).map(([a, b]) => ({ a, b }));
}

/**
 * The layout of one line-placed host of this height, or null when it has no length to frame. With `standing`, framed
 * round only the openings cut in that view's phase.
 */
export function framedLayoutOf(elements: Elements, host: BimElement, heightMm: number, standing: PhaseStanding | null = null, settings: FramedSettings = {}): FramedLayout | null {
  const joins = lineJoinsOf(elements, host.id, undefined, standing);
  if (!joins) return null;
  const start = Math.max(joins.faces.startLeft, joins.faces.startRight);
  const end = Math.min(joins.faces.endLeft, joins.faces.endRight);
  if (end <= start + 10) return null;
  const openings = openingsOf(elements, host, joins.length, standing).filter((o) => o.b > start && o.a < end);
  const uprights = uprightsOf(start, end, openings, settings);
  const bar = settings.faceMm ?? FRAMED_UPRIGHT_MM;
  const track = settings.faceMm ?? TRACK_MM;
  const rail = settings.faceMm ?? RAIL_MM;
  const cuts = [...new Set([start, end, ...uprights.flatMap((u) => [u.a, u.b]), ...openings.flatMap((o) => [o.a, o.b])])]
    .filter((s) => s >= start && s <= end)
    .sort((x, y) => x - y);
  const frame: FramedPiece[] = [];
  const glass: FramedPiece[] = [];
  const clamp = (v: number) => Math.min(heightMm, Math.max(0, v));
  let a = start;
  for (const b of cuts) {
    if (b - a < 1e-6) continue;
    const mid = (a + b) / 2;
    const over = openings.filter((o) => o.a < mid && o.b > mid);
    const open = merged(over.map((o): Range => [clamp(o.lo), clamp(o.hi)]));
    const upright = uprights.some((u) => u.a < mid && u.b > mid);
    const heads = over.map((o): Range => [o.hi, o.hi + bar]);
    const sills = over.filter((o) => o.lo > track).map((o): Range => [o.lo - bar, o.lo]);
    const bars: Range[] = upright ? [[0, heightMm]] : [[0, track], [heightMm - track, heightMm], ...heads, ...sills];
    const rails = settings.railsAtMm;
    const railNear = [...heads, ...sills].some(([lo, hi]) => Math.abs((lo + hi) / 2 - RAIL_AT_MM) < MIN_LITE_MM);
    if (!upright && rails) for (const at of rails) bars.push([at - rail / 2, at + rail / 2]);
    else if (!upright && heightMm > RAIL_HOST_MM && !railNear) bars.push([RAIL_AT_MM - rail / 2, RAIL_AT_MM + rail / 2]);
    let solid = merged(bars.map(([lo, hi]): Range => [clamp(lo), clamp(hi)]));
    const panes = without(without([[0, heightMm]], open), solid);
    solid = merged([...solid, ...panes.filter(([lo, hi]) => hi - lo < MIN_GLASS_MM)]);
    for (const [lo, hi] of without(solid, open)) frame.push({ a, b, lo, hi });
    for (const [lo, hi] of panes) if (hi - lo >= MIN_GLASS_MM) glass.push({ a, b, lo, hi });
    a = b;
  }
  return { start, end, uprights, frame, glass };
}

/** The framed host's bars and glass as blocks, their heights above the host's level (`HostBlock`). */
export interface FramedBlocks {
  readonly frame: readonly HostBlock[];
  readonly glass: readonly HostBlock[];
}

/** The bars' least depth and the glass's thickness across the host, mm. */
const FRAME_MIN_DEPTH_MM = 110;
const GLASS_MM = 18;

type Line = (s: number) => number;

/** The stations between `a` and `b` where one of these heights, straight between `knots`, crosses another. */
function crossings(lines: readonly Line[], a: number, b: number, knots: readonly number[]): number[] {
  const at = [a, ...knots.filter((s) => s > a + 1e-6 && s < b - 1e-6), b].sort((x, y) => x - y);
  const out = new Set(at);
  for (let i = 1; i < at.length; i++) {
    const [p, q] = [at[i - 1] ?? a, at[i] ?? b];
    // Just inside the stretch: a stepped profile has two heights at a knot.
    const [p1, q1] = [p + (q - p) * 1e-6, q - (q - p) * 1e-6];
    lines.forEach((f, k) => {
      for (const g of lines.slice(k + 1)) {
        const [d0, d1] = [f(p1) - g(p1), f(q1) - g(q1)];
        if (d0 * d1 < 0) out.add(p + ((q - p) * d0) / (d0 - d1));
      }
    });
  }
  return [...out].sort((x, y) => x - y);
}

/**
 * `framedLayoutOf` as blocks. The end uprights run to the corner the host's faces join at, and where the host's base
 * or top slopes, the bottom track, head track, uprights and end panes follow it.
 */
export function framedBlocksOf(elements: Elements, host: BimElement, heightMm: number, standing: PhaseStanding | null = null, settings: FramedSettings = {}): FramedBlocks | null {
  const layout = framedLayoutOf(elements, host, heightMm, standing, settings);
  const track = settings.faceMm ?? TRACK_MM;
  const j = layout && lineJoinsOf(elements, host.id, undefined, standing);
  if (!j) return null;
  // Where a joined end meets the line `off` to the left of the host's own.
  const endAt = (left: number, right: number, off: number) => (left + right) / 2 + ((left - right) * off) / Math.max(1, j.widthMm);
  const outline = (a: number, b: number, half: number): Vec2[] => {
    const pt = (s: number, off: number): Vec2 => {
      const d = s <= layout.start + 1e-6 ? endAt(j.faces.startLeft, j.faces.startRight, off) : s >= layout.end - 1e-6 ? endAt(j.faces.endLeft, j.faces.endRight, off) : s;
      return { x: j.start.x + j.u.x * d + j.n.x * off, y: j.start.y + j.u.y * d + j.n.y * off };
    };
    return [pt(a, half), pt(b, half), pt(b, -half), pt(a, -half)];
  };
  const profile = wallBodyProfile(host);
  const frameHalf = Math.max(j.widthMm, FRAME_MIN_DEPTH_MM) / 2;
  if (!profile) {
    const flat = (half: number) => (p: FramedPiece): HostBlock => ({ outline: outline(p.a, p.b, half), z0: p.lo, z1: p.hi });
    return { frame: layout.frame.map(flat(frameHalf)), glass: layout.glass.map(flat(GLASS_MM / 2)) };
  }
  const mid = wallBaseAtMm(host, j.length / 2);
  const base: Line = (s) => sampleWallProfileMm(host, s, heightMm).baseMm;
  const top: Line = (s) => sampleWallProfileMm(host, s, heightMm).topMm;
  const knots = profile.map((p) => p.atMm);
  const heightLine = (v: number): { readonly z: Line; readonly parts: readonly Line[] } => {
    const kept = (z: number, s: number) => Math.min(top(s), Math.max(base(s), z));
    if (v <= track) return { z: (s) => kept(base(s) + v, s), parts: [(s) => base(s) + v, top] };
    if (v >= heightMm - track) return { z: (s) => kept(top(s) - (heightMm - v), s), parts: [(s) => top(s) - (heightMm - v), base] };
    const low: Line = (s) => base(s) + track;
    const high: Line = (s) => top(s) - track;
    return { z: (s) => kept(Math.min(high(s), Math.max(low(s), mid + v)), s), parts: [() => mid + v, low, high, base, top] };
  };
  const sloped = (half: number) => (p: FramedPiece): HostBlock[] => {
    const [lo, hi] = [heightLine(p.lo), heightLine(p.hi)];
    const at = crossings([...lo.parts, ...hi.parts], p.a, p.b, knots);
    return at.slice(1).flatMap((b, i): HostBlock[] => {
      const a = at[i] ?? b;
      const run = b - a;
      if (run < 1e-6) return [];
      const ends = (z: Line) => [z(a + run * 1e-6), z(b - run * 1e-6)] as const;
      const [l0, l1] = ends(lo.z);
      const [h0, h1] = ends(hi.z);
      if (Math.max(h0 - l0, h1 - l1) < 1e-3) return [];
      const c = { x: j.start.x + (j.u.x * (a + b)) / 2, y: j.start.y + (j.u.y * (a + b)) / 2 };
      const tilt = (dz: number): Tilt | undefined => (Math.abs(dz) < 1e-6 ? undefined : { at: c, rise: { x: (j.u.x * dz) / run, y: (j.u.y * dz) / run } });
      const [t0, t1] = [tilt(l1 - l0), tilt(h1 - h0)];
      return [{ outline: outline(a, b, half), z0: (l0 + l1) / 2, z1: (h0 + h1) / 2, ...(t0 ? { tilt0: t0 } : {}), ...(t1 ? { tilt1: t1 } : {}) }];
    });
  };
  return { frame: layout.frame.flatMap(sloped(frameHalf)), glass: layout.glass.flatMap(sloped(GLASS_MM / 2)) };
}
