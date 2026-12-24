import type { RunPoint } from "../routing/types";
import { walkDistanceMm } from "./place";

const TOUCH_MM = 1;
/** How far off an aisle a person reaches for a thing, so a counter is reached from whichever side is the shorter walk. */
export const WALK_REACH_MM = 1500;
/** A step off the aisle counts for this many on it: people leave it only at the end. */
const OFF_AISLE = 3;

const along = (a: RunPoint, b: RunPoint, t: number): RunPoint => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });

function nearestOn(a: RunPoint, b: RunPoint, p: RunPoint): { t: number; at: RunPoint; mm: number } {
  const d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const length2 = d.x * d.x + d.y * d.y + d.z * d.z;
  const t = length2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * d.x + (p.y - a.y) * d.y + (p.z - a.z) * d.z) / length2)) : 0;
  const at = along(a, b, t);
  return { t, at, mm: walkDistanceMm(at, p) };
}

/** Where two lines cross in plan at one height, as the share along the first; null when they don't. */
function crossing(a: RunPoint, b: RunPoint, c: RunPoint, d: RunPoint): number | null {
  const [ux, uy, vx, vy] = [b.x - a.x, b.y - a.y, d.x - c.x, d.y - c.y];
  const cross = ux * vy - uy * vx;
  if (Math.abs(cross) < 1e-9) return null;
  const t = ((c.x - a.x) * vy - (c.y - a.y) * vx) / cross;
  const s = ((c.x - a.x) * uy - (c.y - a.y) * ux) / cross;
  if (t < 0 || t > 1 || s < 0 || s > 1) return null;
  return walkDistanceMm(along(a, b, t), along(c, d, s)) <= TOUCH_MM ? t : null;
}

interface Edge { readonly a: number; readonly b: number }
interface Ramp { readonly edge: Edge; readonly at: RunPoint; readonly mm: number }

/**
 * The lines NPCs walk along, joined wherever they meet or cross. Built once
 * per play. `route` then costs the points in the aisles, never the model.
 */
export class WalkAisles {
  private readonly nodes: RunPoint[] = [];
  private readonly edges: Edge[] = [];
  private readonly from: number[][] = [];

  constructor(lines: readonly (readonly RunPoint[])[]) {
    const parts = lines.flatMap((line) => line.slice(1).flatMap((b, i) => {
      const a = line[i];
      return a && walkDistanceMm(a, b) > TOUCH_MM ? [[a, b] as const] : [];
    }));
    const byPlace = new Map<string, number>();
    const node = (p: RunPoint) => {
      const key = [p.x, p.y, p.z].map((v) => Math.round(v / TOUCH_MM)).join();
      let n = byPlace.get(key);
      if (n === undefined) {
        byPlace.set(key, (n = this.nodes.length));
        this.nodes.push(p);
        this.from.push([]);
      }
      return n;
    };
    for (const [a, b] of parts) {
      const cuts = new Set([0, 1]);
      for (const [c, d] of parts) {
        if (c === a && d === b) continue;
        const t = crossing(a, b, c, d);
        if (t !== null) cuts.add(t);
        for (const end of [c, d]) {
          const touch = nearestOn(a, b, end);
          if (touch.mm <= TOUCH_MM) cuts.add(touch.t);
        }
      }
      const stops = [...cuts].sort((s, t) => s - t).map((t) => node(along(a, b, t)));
      stops.slice(1).forEach((to, i) => {
        const at = stops[i];
        if (at === undefined || at === to) return;
        this.from[at]?.push(to);
        this.from[to]?.push(at);
        this.edges.push({ a: at, b: to });
      });
    }
  }

  private point(n: number): RunPoint {
    return this.nodes[n] ?? { x: 0, y: 0, z: 0 };
  }

  /** The nearest place on the aisles, and every one within reach. */
  private ramps(p: RunPoint): { readonly nearest: Ramp | null; readonly near: readonly Ramp[] } {
    let nearest: Ramp | null = null;
    const near: Ramp[] = [];
    for (const edge of this.edges) {
      const { at, mm } = nearestOn(this.point(edge.a), this.point(edge.b), p);
      const ramp = { edge, at, mm };
      if (!nearest || mm < nearest.mm) nearest = ramp;
      if (mm <= WALK_REACH_MM) near.push(ramp);
    }
    return { nearest, near: near.length > 0 || !nearest ? near : [nearest] };
  }

  /**
   * The points to walk through from one place to another, ending there. It is
   * straight when the aisles are farther off than the place itself, or don't
   * lead there.
   */
  route(from: RunPoint, to: RunPoint): readonly RunPoint[] {
    const on = this.ramps(from).nearest;
    const { nearest: closest, near: exits } = this.ramps(to);
    if (!on || !closest || on.mm + closest.mm >= walkDistanceMm(from, to)) return [to];
    // The shortest way off so far, and the last node before it (-1: straight along the first aisle).
    let best: { readonly mm: number; readonly exit: Ramp; readonly before: number } | null = null;
    const leaving = new Map<number, Ramp[]>();
    for (const exit of exits) {
      for (const n of [exit.edge.a, exit.edge.b]) leaving.set(n, [...(leaving.get(n) ?? []), exit]);
      const mm = walkDistanceMm(on.at, exit.at) + OFF_AISLE * exit.mm;
      if (exit.edge === on.edge && (!best || mm < best.mm)) best = { mm, exit, before: -1 };
    }
    // Dijkstra by a plain scan: a saved game's aisles are few (`WALK_GAME_MAX_AISLE_POINTS`).
    const cost = this.nodes.map(() => Infinity);
    const back = this.nodes.map(() => -1);
    const open = new Set<number>();
    for (const n of [on.edge.a, on.edge.b]) {
      cost[n] = walkDistanceMm(on.at, this.point(n));
      open.add(n);
    }
    const costOf = (n: number) => cost[n] ?? Infinity;
    while (open.size > 0) {
      let n = -1;
      for (const o of open) if (n < 0 || costOf(o) < costOf(n)) n = o;
      if (best && costOf(n) >= best.mm) break;
      open.delete(n);
      for (const exit of leaving.get(n) ?? []) {
        const mm = costOf(n) + walkDistanceMm(this.point(n), exit.at) + OFF_AISLE * exit.mm;
        if (!best || mm < best.mm) best = { mm, exit, before: n };
      }
      for (const next of this.from[n] ?? []) {
        const c = costOf(n) + walkDistanceMm(this.point(n), this.point(next));
        if (c >= costOf(next)) continue;
        cost[next] = c;
        back[next] = n;
        open.add(next);
      }
    }
    if (!best) return [to];
    const path: RunPoint[] = [];
    for (let n = best.before; n >= 0; n = back[n] ?? -1) path.unshift(this.point(n));
    return [on.at, ...path, best.exit.at, to];
  }
}

/** The same route ending `shortMm` before its end, so a person stops at a counter and not in it. */
export function stopShort(from: RunPoint, route: readonly RunPoint[], shortMm: number): readonly RunPoint[] {
  const out = [...route];
  let left = shortMm;
  for (let end = out.pop(); end; end = out.pop()) {
    const before = out[out.length - 1] ?? from;
    const mm = walkDistanceMm(before, end);
    if (mm > left) return [...out, along(before, end, 1 - left / mm)];
    left -= mm;
  }
  return out;
}
