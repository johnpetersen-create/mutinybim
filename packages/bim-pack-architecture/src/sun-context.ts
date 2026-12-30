// SPDX-License-Identifier: Apache-2.0
import { elementKindTable, isLiveElement, planOutlineProblem, pointInPolygon2D, siteOf, type ModelState, type SurfaceEvaluator, type Vec2 } from "@permitzip/bim-kernel";

/**
 * Shade from round the building, for `sunHours` (#265): ground, neighbouring buildings and trees. All of it is off
 * until asked for, and each thing counted is named with its source.
 */

/** Something upright that casts shade: an outline standing from `bottomMm` to `topMm`, taken as solid. */
export interface SunShadeBody {
  readonly id: string;
  readonly name: string;
  readonly kind: "neighbor" | "tree";
  /** Where its size comes from. */
  readonly source: string;
  readonly outline: readonly Vec2[];
  readonly bottomMm: number;
  readonly topMm: number;
}

export interface SunContextOptions {
  /** Count the surrounding buildings kept with the site. */
  readonly neighbors?: boolean;
  /** Count one ground surface, by its element id. */
  readonly groundId?: string;
  /** Upright bodies the caller read or was given. */
  readonly bodies?: readonly SunShadeBody[];
  /** What the caller looked at and couldn't use. Passed through to the answer. */
  readonly notAssessed?: readonly SunNotAssessed[];
}

export interface SunNotAssessed { readonly id: string; readonly why: string }
export interface SunCounted { readonly kind: "neighbor" | "tree" | "ground"; readonly id: string; readonly name: string; readonly source: string }
export interface SunContext {
  readonly counted: readonly SunCounted[];
  readonly notAssessed: readonly SunNotAssessed[];
}

type Ray = { readonly x: number; readonly y: number; readonly z: number };
export interface SunContextShade extends SunContext {
  readonly hasGround: boolean;
  /** Whether anything counted stands between the point and the sun. `d` points at the sun, upward. */
  blocks(from: Ray, d: Ray): boolean;
  /** Looks at the ground one point and one sun takes at most. */
  readonly looks: number;
}

/** The first look along a ray, and how much farther apart each later one is. A ridge thinner than that can be missed. */
const FIRST_LOOK_MM = 500, LOOK_GROWTH = 0.03;
/** Ground this close under a ray is the surface it left from, not something in its way, mm. */
const GROUND_SLACK_MM = 1;

function crosses(body: SunShadeBody & { readonly box: { x0: number; y0: number; x1: number; y1: number } }, p: Ray, d: Ray): boolean {
  if (p.z >= body.topMm) return false;
  // The ray only climbs, so it is inside the body's height for one stretch of its length.
  const lo = Math.max(0, (body.bottomMm - p.z) / d.z), hi = (body.topMm - p.z) / d.z;
  let a = lo, b = hi;
  for (const [o, s, min, max] of [[p.x, d.x, body.box.x0, body.box.x1], [p.y, d.y, body.box.y0, body.box.y1]] as const) {
    if (Math.abs(s) < 1e-12) { if (o <= min || o >= max) return false; continue; }
    a = Math.max(a, Math.min((min - o) / s, (max - o) / s));
    b = Math.min(b, Math.max((min - o) / s, (max - o) / s));
  }
  if (!(b > a)) return false;
  const cuts = [lo, hi];
  body.outline.forEach((u, i) => {
    const v = body.outline[(i + 1) % body.outline.length] ?? u, ex = v.x - u.x, ey = v.y - u.y, det = ex * d.y - ey * d.x;
    if (Math.abs(det) < 1e-12) return;
    const t = (ex * (u.y - p.y) - ey * (u.x - p.x)) / det, s = (d.x * (u.y - p.y) - d.y * (u.x - p.x)) / det;
    if (s >= 0 && s <= 1 && t > lo && t < hi) cuts.push(t);
  });
  cuts.sort((m, n) => m - n);
  return cuts.some((t, i) => {
    const next = cuts[i + 1];
    if (next === undefined || next - t < 1e-6) return false;
    const mid = (t + next) / 2;
    return pointInPolygon2D(p.x + d.x * mid, p.y + d.y * mid, body.outline);
  });
}

function evaluatorOf(model: ModelState, id: string): SurfaceEvaluator | null {
  const el = model.elements[id];
  if (!el || !isLiveElement(el)) return null;
  return elementKindTable().row(el.kind)?.surfaceQuery?.(el, model.elements) ?? null;
}

export function sunContext(model: ModelState, options: SunContextOptions): SunContextShade | { readonly refused: string } {
  const counted: SunCounted[] = [], notAssessed: SunNotAssessed[] = [...(options.notAssessed ?? [])];
  const bodies: SunShadeBody[] = [];
  let ground: SurfaceEvaluator | null = null;
  if (options.groundId !== undefined) {
    ground = evaluatorOf(model, options.groundId);
    if (!ground) return { refused: `${options.groundId} isn't a ground surface in this model.` };
    const el = model.elements[options.groundId], name = el && "name" in el && typeof el.name === "string" && el.name !== "" ? el.name : options.groundId;
    counted.push({ kind: "ground", id: options.groundId, name, source: "the surface in this model, to its edge" });
  }
  if (options.neighbors) {
    const massing = siteOf(model).visualContext?.surroundingMassing ?? [];
    if (massing.length === 0) notAssessed.push({ id: "neighbors", why: "The site has no surrounding buildings, so none were counted." });
    for (const m of massing) {
      if (m.baseElevationMm === undefined) { notAssessed.push({ id: m.id, why: "Its base elevation isn't given, so its height isn't known." }); continue; }
      bodies.push({ id: m.id, name: m.label ?? m.id, kind: "neighbor", source: "the site's surrounding buildings, which keep no source of their own", outline: m.outline, bottomMm: m.baseElevationMm, topMm: m.baseElevationMm + m.heightMm });
    }
  }
  const seen = new Set(bodies.map((b) => b.id));
  for (const b of options.bodies ?? []) {
    if (seen.has(b.id)) return { refused: `Two things that cast shade are called ${b.id}. Give each its own name.` };
    seen.add(b.id);
    if (b.source.trim() === "") return { refused: `${b.name}: say where its size comes from.` };
    if (b.outline.length < 3 || !b.outline.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return { refused: `${b.name}: give an outline of at least 3 points.` };
    const problem = planOutlineProblem(b.outline);
    if (problem) return { refused: `${b.name}: ${problem}.` };
    if (!(Number.isFinite(b.bottomMm) && Number.isFinite(b.topMm) && b.topMm > b.bottomMm)) return { refused: `${b.name}: its top must be above its bottom.` };
    bodies.push(b);
  }
  counted.push(...bodies.map(({ kind, id, name, source }) => ({ kind, id, name, source })));
  const boxed = bodies.map((b) => {
    const xs = b.outline.map((p) => p.x), ys = b.outline.map((p) => p.y);
    return { ...b, box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
  });
  const edge = ground?.boundsMm() ?? null, wide = edge ? Math.hypot(edge.maxX - edge.minX, edge.maxY - edge.minY) : 0;
  if (ground && !edge) return { refused: `${options.groundId} has no ground extent to check for shade.` };
  const underGround = (p: Ray, d: Ray): boolean => {
    if (!ground || !edge) return false;
    const flat = Math.hypot(d.x, d.y);
    if (flat < 1e-9) return false;
    // Start sampling at the entrance to the surface bounds. A distant surface
    // can still block this ray even when the gap is longer than its diagonal.
    const ux = d.x / flat, uy = d.y / flat;
    let first = 0, last = Infinity;
    for (const [o, v, min, max] of [[p.x, ux, edge.minX, edge.maxX], [p.y, uy, edge.minY, edge.maxY]] as const) {
      if (Math.abs(v) < 1e-12) { if (o < min || o > max) return false; continue; }
      first = Math.max(first, Math.min((min - o) / v, (max - o) / v));
      last = Math.min(last, Math.max((min - o) / v, (max - o) / v));
    }
    if (!(last > first)) return false;
    const span = last - first;
    for (let along = Math.min(FIRST_LOOK_MM, span / 2), step = FIRST_LOOK_MM; along <= span; along += step) {
      const far = first + along, z = ground.elevationAt(p.x + ux * far, p.y + uy * far);
      if (z !== null && z > p.z + (d.z / flat) * far + GROUND_SLACK_MM) return true;
      step = Math.max(FIRST_LOOK_MM, along * LOOK_GROWTH);
    }
    return false;
  };
  return {
    counted, notAssessed, hasGround: ground !== null,
    looks: ground ? Math.ceil(Math.log(Math.max(1, (wide * LOOK_GROWTH) / FIRST_LOOK_MM)) / Math.log(1 + LOOK_GROWTH) + 1 / LOOK_GROWTH) : 0,
    blocks: (p, d) => boxed.some((b) => crosses(b, p, d)) || underGround(p, d),
  };
}
