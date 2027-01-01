// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { addForces, forceSum, gravityTransferOf, NO_FORCE, scaleForces, type CaseForces, type GravityTransferRead } from "../gravity-transfer";

/**
 * What a gravity transfer brings to each named wall and column, for its
 * footing: a line load where joists and rafters land close together, and a
 * point load under a post, a beam or an opening's jamb. Every load names the
 * member it came from. Live load is left off any span where that makes the
 * footing's load heavier. What the transfer doesn't carry (the walls' own weight,
 * wind, seismic) is said, never taken as zero.
 */
const LB = 4.4482216152605;
/** Joists farther apart than this don't share one line load. */
const GAP_MM = 1219.2;

export interface HostLoad {
  readonly hostId: string;
  /** Pounds a foot along a wall; pounds on a column. */
  readonly line: { readonly dead: number; readonly live: number; readonly roofLive: number; readonly snow: number };
  readonly points: readonly { readonly atFt: number; readonly dead: number; readonly live: number; readonly roofLive: number; readonly snow: number; readonly from: readonly string[] }[];
  readonly from: readonly string[];
}
const pounds = (f: CaseForces, k = 1) => ({ dead: (f.dead * k) / LB, live: (f.floor_live * k) / LB, roofLive: (f.roof_live * k) / LB, snow: (f.snow * k) / LB });

export interface FoundationLoads { readonly transferId: string; readonly loads: ReadonlyMap<string, HostLoad>; readonly problems: readonly string[]; readonly source: string }

export function foundationLoadsFrom(elements: Readonly<Record<string, BimElement>>, transferId: string, hosts: { readonly walls: readonly string[]; readonly columns: readonly string[] }): FoundationLoads | string {
  const el = elements[transferId], read = el ? gravityTransferOf(elements, el) : null;
  if (!read) return `${transferId} is not a gravity transfer`;
  const loads = new Map<string, HostLoad>();
  for (const id of hosts.walls) { const l = wallLoad(read, elements, id); if (l) loads.set(id, l); }
  for (const id of hosts.columns) {
    const on = read.heaviest.handoffs.find((h) => h.id === id);
    if (on && forceSum(on.load) !== 0) loads.set(id, { hostId: id, line: pounds(on.load), points: [], from: on.from });
  }
  // A load the transfer lost above a footing would make every footing read light. One lost only for want of this footing isn't lost.
  const named = new Set([...hosts.walls, ...hosts.columns]);
  const problems = [
    ...read.result.missing.filter((m) => !named.has(m.from)).map((m) => `${read.result.walls.find((w) => w.id === m.from)?.label ?? read.result.spans.find((s) => s.id === m.from)?.label ?? m.from} loses its load on the way down: ${m.why}`),
    ...read.findings.filter((f) => f.severity === "error" && !["missing-support", "discontinuous-wall"].includes(f.code)).map((f) => f.message),
  ];
  return { transferId, loads, problems: [...new Set(problems)], source: [...new Set(read.loads.map((l) => l.source))].join("; ") };
}

function wallLoad(read: GravityTransferRead, elements: Readonly<Record<string, BimElement>>, id: string): HostLoad | null {
  const walls = new Map(read.heaviest.walls.map((w) => [w.id, w])), w = walls.get(id), wall = elements[id];
  if (!w || wall?.kind !== "wall" || !w.leaving.length) return null;
  const nodes = new Map(read.nodes.map((n) => [n.id, n]));
  /** Where a wall takes a load at one spot: under a post or beam, or at a jamb. */
  const spots = new Map<string, { readonly at: number; readonly from: string }[]>();
  const spotsOf = (wallId: string) => {
    const had = spots.get(wallId);
    if (had) return had;
    const on = walls.get(wallId), out: { at: number; from: string }[] = [];
    spots.set(wallId, out);
    for (const p of on?.pointLoads ?? []) { const n = nodes.get(p.from); if (n?.kind === "post" || (n?.kind === "span" && n.concentrated)) out.push({ at: p.station, from: p.from }); }
    for (const h of on?.headers ?? []) {
      const rel = h.pointLoads[0], abs = rel && on?.pointLoads.find((p) => p.from === rel.from && Math.abs(forceSum(p.load) - forceSum(rel.load)) < 1e-6);
      if (!rel || !abs) continue;
      const u0 = abs.station - rel.station;
      for (const at of [u0, u0 + h.spanMm]) out.push({ at, from: h.openingId });
    }
    return out;
  };
  const spotAt = (wallId: string, station: number) => spotsOf(wallId).filter((s) => Math.abs(s.at - station) < 1);
  const sums = new Map<number, { load: CaseForces; from: Set<string> }>(), spread = new Map<number, CaseForces>();
  for (const l of w.leaving) {
    const why = [...spotAt(id, l.station), ...l.through.flatMap((t) => spotAt(t.wallId, t.station))], key = Math.round(l.station);
    if (!why.length) { spread.set(key, addForces(spread.get(key) ?? NO_FORCE, l.load)); continue; }
    const had = sums.get(key) ?? { load: NO_FORCE, from: new Set<string>() };
    had.load = addForces(had.load, l.load);
    for (const x of why) had.from.add(x.from);
    sums.set(key, had);
  }
  const length = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y), at = [...spread.keys()].sort((a, b) => a - b);
  /** Each load over half the way to the next on either side; the heaviest 4 ft of wall sets the line load. */
  const share = at.map((s, i) => { const [a, b] = [at[i - 1], at[i + 1]]; const left = a === undefined ? Math.min(s, GAP_MM / 4) : Math.min((s - a) / 2, GAP_MM / 2), right = b === undefined ? Math.min(length - s, GAP_MM / 4) : Math.min((b - s) / 2, GAP_MM / 2); return Math.max(1, left + right); });
  let line = NO_FORCE;
  at.forEach((_, i) => {
    let load = NO_FORCE, over = 0;
    for (let j = i; j < at.length && over < GAP_MM; j++) { load = addForces(load, spread.get(at[j] ?? 0) ?? NO_FORCE); over += share[j] ?? 0; }
    const per = scaleForces(load, 304.8 / Math.max(over, Math.min(GAP_MM, length)));
    if (forceSum(per) > forceSum(line)) line = per;
  });
  return {
    hostId: id, line: pounds(line), from: [...new Set(w.pointLoads.map((p) => p.from))],
    points: [...sums].sort(([a], [b]) => a - b).map(([s, v]) => ({ atFt: s / 304.8, ...pounds(v.load), from: [...v.from] })),
  };
}
