import type { Vec2 } from "../types";
import type { PlanAxis } from "./shape";
import type { ImportExtrusion, ImportGeometry, ImportTopCut } from "./types";

/**
 * A wall's top as the file cuts it (`ImportTopCut`): its height at stations along the wall's line, for the wall's
 * body profile, the same shape a wall bound to a sloped roof is given. A wall record keeps one top per station, so
 * the top must be the same all across the wall's thickness there; a top sloped across it, or a cut over part of it,
 * is refused in words. Between stations the top is straight (each cut is a plane); where it jumps (a cut bounded
 * part of the way along), two stations stand at the same place.
 */

/** Heights this close are the same, mm. */
const SAME_MM = 1;
/** Breakpoints this close are one, mm. */
const SAME_AT_MM = 0.05;
/**
 * A stretch this short between two breaks isn't read: the top steps across it. A cut's edge a fraction of a degree
 * off square to the wall leaves such a sliver, where the top is one height at one face and another at the other.
 */
const SLIVER_MM = 2;
/**
 * Where across the wall the top is probed, as fractions of its thickness from its line: near each face and off the
 * middle, at odd fractions, so a probe doesn't fall on the line between two layers or on a cut's edge.
 */
const ACROSS = [-0.4937, -0.1713, 0.1291, 0.4871];

export const TOP_NOT_SAME_ACROSS = "its top isn't the same across its thickness (sloped across it, or cut over part of it)";
export const TOP_NOT_PLANES = "its top isn't made of flat faces";
export const TOP_AT_FOOT = "a cut takes it down to its foot";

export interface CutTop {
  /** Its highest point, mm. */
  readonly top: number;
  /** The top at stations from the line's start (absolute heights, mm); null when it is flat at `top`. */
  readonly stations: readonly { readonly atMm: number; readonly z: number }[] | null;
}

function inside(p: Vec2, poly: readonly Vec2[]): boolean {
  let odd = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i] as Vec2;
    const b = poly[j] as Vec2;
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y)) odd = !odd;
  }
  return odd;
}

/** The plane's height over a plan point. */
const planeAt = (c: ImportTopCut, x: number, y: number): number => c.point.z - (c.normal.x * (x - c.point.x) + c.normal.y * (y - c.point.y)) / c.normal.z;

/** The top over `axis` of an extrusion from `bottom` to `top` that `cuts` cut, or why it can't be a wall's. */
export function cutTop(axis: PlanAxis, bottom: number, top: number, cuts: readonly ImportTopCut[]): CutTop | string {
  const length = Math.hypot(axis.end.x - axis.start.x, axis.end.y - axis.start.y);
  if (!(length > 0) || cuts.some((c) => !(c.normal.z > 0))) return TOP_NOT_PLANES;
  const u = { x: (axis.end.x - axis.start.x) / length, y: (axis.end.y - axis.start.y) / length };
  const v = { x: -u.y, y: u.x };
  const offsets = ACROSS.map((k) => k * axis.thickness);
  const at = (s: number, d: number): Vec2 => ({ x: axis.start.x + u.x * s + v.x * d, y: axis.start.y + u.y * s + v.y * d });
  const along = (p: Vec2): number => (p.x - axis.start.x) * u.x + (p.y - axis.start.y) * u.y;
  const across = (p: Vec2): number => (p.x - axis.start.x) * v.x + (p.y - axis.start.y) * v.y;
  const heightAt = (p: Vec2): number => cuts.reduce((z, c) => (c.within && !inside(p, c.within) ? z : Math.min(z, planeAt(c, p.x, p.y))), top);

  // Where the top may bend or jump: a cut's corner or edge crossing a probe line, two planes (or a plane and the
  // uncut top) meeting over one.
  const breaks = [0, length];
  for (const c of cuts) {
    for (const [i, p] of (c.within ?? []).entries()) {
      const q = (c.within as readonly Vec2[])[(i + 1) % (c.within as readonly Vec2[]).length] as Vec2;
      breaks.push(along(p));
      for (const d of offsets) {
        const dp = across(p) - d;
        const dq = across(q) - d;
        if (dp * dq < 0) breaks.push(along(p) + ((along(q) - along(p)) * dp) / (dp - dq));
      }
    }
  }
  const lines = offsets.map((d) => {
    const o = at(0, d);
    const e = at(1, d);
    return [...cuts.map((c) => ({ a: planeAt(c, o.x, o.y), b: planeAt(c, e.x, e.y) - planeAt(c, o.x, o.y) })), { a: top, b: 0 }];
  });
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      for (let j = i + 1; j < line.length; j++) {
        const p = line[i] as { a: number; b: number };
        const q = line[j] as { a: number; b: number };
        if (Math.abs(p.b - q.b) > 1e-9) breaks.push((q.a - p.a) / (p.b - q.b));
      }
    }
  }
  const stops = breaks.filter((s) => s >= 0 && s <= length).sort((a, b) => a - b).filter((s, i, all) => i === 0 || s - (all[i - 1] as number) > SAME_AT_MM);
  if ((stops[stops.length - 1] as number) < length) stops.push(length);

  // Between two breaks the top is one straight line, the same all across.
  const probe = (s: number): number | string => {
    const zs = offsets.map((d) => heightAt(at(s, d)));
    if (Math.max(...zs) - Math.min(...zs) > SAME_MM) return TOP_NOT_SAME_ACROSS;
    return zs.reduce((sum, z) => sum + z, 0) / zs.length;
  };
  const stations: { atMm: number; z: number }[] = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = stops[i] as number;
    const b = stops[i + 1] as number;
    if (b - a <= SLIVER_MM && stops.length > 2) continue;
    const eps = Math.min(1, (b - a) / 4);
    const [za, zm, zb] = [probe(a + eps), probe((a + b) / 2), probe(b - eps)];
    if (typeof za === "string") return za;
    if (typeof zm === "string") return zm;
    if (typeof zb === "string") return zb;
    if (Math.abs(zm - (za + zb) / 2) > SAME_MM) return TOP_NOT_PLANES;
    const slope = (zb - za) / (b - a - 2 * eps);
    // The stretch starts where the last one ended (past a sliver left out, the stretch is carried back over it), and
    // steps there when it doesn't meet it.
    const last = stations[stations.length - 1];
    const from = last?.atMm ?? 0;
    const z = za - slope * (eps + a - from);
    if (!last || Math.abs(last.z - z) > SAME_MM) stations.push({ atMm: from, z });
    stations.push({ atMm: b, z: zb + slope * eps });
  }
  if (stations.length === 0) return TOP_NOT_PLANES;
  const end = stations[stations.length - 1];
  if (end && end.atMm < length - SAME_AT_MM) stations.push({ atMm: length, z: end.z });
  if (stations.some((s) => s.z - bottom < 1)) return TOP_AT_FOOT;
  // Drop the stations a straight run passes through.
  const kept = stations.filter((s, i) => {
    const p = stations[i - 1];
    const q = stations[i + 1];
    if (!p || !q || s.atMm - p.atMm <= SAME_AT_MM || q.atMm - s.atMm <= SAME_AT_MM) return true;
    return Math.abs(p.z + ((q.z - p.z) * (s.atMm - p.atMm)) / (q.atMm - p.atMm) - s.z) > SAME_MM / 2;
  });
  const highest = Math.max(...kept.map((s) => s.z));
  if (kept.every((s) => highest - s.z <= SAME_MM)) return { top: highest, stations: null };
  return { top: highest, stations: kept };
}

/**
 * A shape whose planes cut its top, as the shape without them and the cuts: each upright solid made as tall as the
 * tallest, its own top kept as one more cut over its footprint, so layers cut to a roof at different heights read
 * as one stack (their tops then have to agree across the wall, as one solid's do).
 */
export function withoutTopCuts(geometry: ImportGeometry): { readonly geometry: ImportGeometry; readonly cuts: readonly ImportTopCut[] } {
  const upright = (x: ImportExtrusion): boolean => Math.hypot(x.along.x, x.along.y) <= 1e-6 * Math.abs(x.along.z) && x.along.z > 0;
  const tops = geometry.extrusions.map((x) => Math.max(...x.base.map((p) => p.z)) + x.along.z);
  const highest = Math.max(...tops);
  const cuts: ImportTopCut[] = [];
  const extrusions = geometry.extrusions.map(({ topCuts, ...x }, i) => {
    cuts.push(...(topCuts ?? []));
    const own = tops[i] as number;
    if (geometry.extrusions.length < 2 || !upright(x) || highest - own <= SAME_MM / 2) return x;
    cuts.push({ point: { x: 0, y: 0, z: own }, normal: { x: 0, y: 0, z: 1 }, within: x.base.map((p) => ({ x: p.x, y: p.y })) });
    return { ...x, along: { x: 0, y: 0, z: x.along.z + highest - own } };
  });
  return { geometry: { ...geometry, unread: null, extrusions }, cuts };
}
