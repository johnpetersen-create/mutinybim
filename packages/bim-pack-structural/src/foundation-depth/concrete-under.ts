// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, inSlabOpening, levelOf, readSlabEdgeThickenings, slabTopAt, wallBodyProfile, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { drawnFootingThicknessMm, footingPlanOutline, footingTopMm } from "../bodies";
import { readFootingSteps, toLocal } from "../footing-outline";
import { masonryWallIndex } from "../masonry/masonry-wall-settings";
import { concreteMaterial } from "../slab-types";
import { isStructuralWall, isWallFooting, overFooting } from "../stem-walls";

/** The concrete a sill bolt can go into: walls, footings and slabs, each with its plan, top and depth. Masonry is told apart. */

type Elements = Readonly<Record<string, BimElement>>;
/** A plate this near a surface sits on it: a shim or a sill seal, not a gap. */
const SEAT_MM = 13;

export interface ConcreteBody {
  readonly id: string; readonly kind: "wall" | "footing" | "slab"; readonly masonry: boolean;
  readonly has: (p: Vec2) => boolean;
  readonly topAt: (p: Vec2) => number;
  /** Straight down through it at a point, mm. */
  readonly depthAt: (p: Vec2) => number;
  readonly near: readonly [minX: number, minY: number, maxX: number, maxY: number];
}

const boxOf = (o: readonly Vec2[]): ConcreteBody["near"] => [Math.min(...o.map((p) => p.x)), Math.min(...o.map((p) => p.y)), Math.max(...o.map((p) => p.x)), Math.max(...o.map((p) => p.y))];

/** A footing's thickness at a point: the deepest of its steps there. */
export function footingDepthAt(elements: Elements, f: BimElement, p: Vec2): number | null {
  const steps = f.kind === "component" ? readFootingSteps(f.values) : null;
  if (steps?.kind !== "ok" || f.kind !== "component") return drawnFootingThicknessMm(elements, f);
  const rotation = f.placement?.kind === "point" ? f.placement.rotationDeg ?? 0 : 0, local = toLocal(p, f.position, rotation);
  let deep: number | null = steps.steps[0]?.thicknessMm ?? null;
  for (const s of steps.steps) if (s.outlines.some((o) => overFooting(o, local, 0.5))) deep = s.thicknessMm;
  return deep;
}

const cache = new WeakMap<Elements, readonly ConcreteBody[]>();
export function concreteBodies(elements: Elements): readonly ConcreteBody[] {
  const hit = cache.get(elements);
  if (hit) return hit;
  const block = masonryWallIndex(elements);
  const out: ConcreteBody[] = [];
  for (const w of elementsOfKind(elements, "wall")) {
    const masonry = block.has(w.id);
    if (!masonry && !isStructuralWall(w)) continue;
    const l = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y), floor = levelOf(elements, w)?.elevationMm;
    if (l < 1e-6 || floor === undefined) continue;
    const d = { x: (w.end.x - w.start.x) / l, y: (w.end.y - w.start.y) / l }, n = { x: (-d.y * w.thickness) / 2, y: (d.x * w.thickness) / 2 };
    const profile = wallBodyProfile(w), top = floor + (profile ? Math.min(...profile.map((q) => q.topMm)) : w.height), base = floor + (profile ? Math.max(...profile.map((q) => q.baseMm)) : 0);
    out.push({
      id: w.id, kind: "wall", masonry, topAt: () => top, depthAt: () => top - base,
      has: (p) => { const s = (p.x - w.start.x) * d.x + (p.y - w.start.y) * d.y; return s > -0.5 && s < l + 0.5 && Math.abs((p.y - w.start.y) * d.x - (p.x - w.start.x) * d.y) < w.thickness / 2 + 0.5; },
      near: boxOf([w.start, w.end].flatMap((p) => [{ x: p.x + n.x, y: p.y + n.y }, { x: p.x - n.x, y: p.y - n.y }])),
    });
  }
  for (const f of elementsOfKind(elements, "component")) {
    if (!isWallFooting(f)) continue;
    const top = footingTopMm(elements, f), outline = footingPlanOutline(f);
    if (top === null || !outline) continue;
    out.push({ id: f.id, kind: "footing", masonry: false, has: (p) => overFooting(outline, p, 0.5), topAt: () => top, depthAt: (p) => footingDepthAt(elements, f, p) ?? 0, near: boxOf(outline) });
  }
  for (const s of elementsOfKind(elements, "slab")) {
    const floor = levelOf(elements, s)?.elevationMm;
    if (floor === undefined || concreteMaterial(elements, s) === null) continue;
    const edges = readSlabEdgeThickenings(s).resolved;
    out.push({
      id: s.id, kind: "slab", masonry: false, topAt: (p) => floor + slabTopAt(s, p), near: boxOf(s.outline),
      // A turned-down edge is one pour with the slab, so it is depth for a bolt over it. A tapered one is counted at its bottom.
      depthAt: (p) => s.thickness + Math.max(0, ...edges.filter((e) => overFooting(e.bottomPlan, p, 0)).map((e) => e.thickening.depthMm)),
      has: (p) => overFooting(s.outline, p, 0.5) && !inSlabOpening(s, p),
    });
  }
  cache.set(elements, out);
  return out;
}

/** Bodies whose top is right under a plate at `z`, near a point. */
export const seatedNear = (bodies: readonly ConcreteBody[], p: Vec2, z: number, withinMm: number): readonly ConcreteBody[] =>
  bodies.filter((b) => p.x > b.near[0] - withinMm && p.x < b.near[2] + withinMm && p.y > b.near[1] - withinMm && p.y < b.near[3] + withinMm && Math.abs(b.topAt(p) - z) <= SEAT_MM);

/** From a point out to where the concrete under the plate stops, through every piece at that height. Infinity past `reachMm`. */
export function toEdgeMm(bodies: readonly ConcreteBody[], p: Vec2, d: Vec2, reachMm: number): number {
  const inside = (s: number) => bodies.some((b) => b.has({ x: p.x + d.x * s, y: p.y + d.y * s }));
  const STEP = 10;
  for (let s = STEP; s <= reachMm; s += STEP) {
    if (inside(s)) continue;
    let [lo, hi] = [s - STEP, s];
    while (hi - lo > 0.05) { const m = (lo + hi) / 2; if (inside(m)) lo = m; else hi = m; }
    // `has` counts half a millimeter past an edge.
    return Math.max(0, lo - 0.5);
  }
  return Infinity;
}

/** What is right under a bolt. `through`: a slab may be poured in one with what is under it. */
export function concreteUnder(bodies: readonly ConcreteBody[], p: Vec2, plateBottomMm: number, embedMm: number, through: boolean): { readonly id: string; readonly deep: boolean; readonly masonry: boolean; readonly depthMm: number } | null {
  const seated = bodies.filter((b) => p.x >= b.near[0] - 1 && p.x <= b.near[2] + 1 && p.y >= b.near[1] - 1 && p.y <= b.near[3] + 1 && b.has(p));
  const best = seated.filter((b) => Math.abs(b.topAt(p) - plateBottomMm) <= SEAT_MM).map((b) => {
    const own = b.depthAt(p), below = through && b.kind === "slab" ? seated.find((o) => o.id !== b.id && !o.masonry && Math.abs(o.topAt(p) - (b.topAt(p) - own)) <= 1) : undefined;
    const depth = own + (below?.depthAt(p) ?? 0);
    return { id: b.id, masonry: b.masonry, depthMm: depth, deep: depth >= embedMm - 0.5 };
  }).sort((a, b) => b.depthMm - a.depthMm)[0];
  return best ?? null;
}
