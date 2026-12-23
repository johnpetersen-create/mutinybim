import { pointInOutline, roundVec } from "../geometry";
import { areaHolesProblem, segmentsTouch } from "./area-holes";
import { polygonAreaAndCentroid } from "./geometric-math";
import type { BimElement, Vec2 } from "../types";

/** An element's plan outline and the holes cut through it, mm. */
export interface PlanRings {
  readonly outline: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
}

const isPoint = (v: unknown): v is Vec2 =>
  typeof v === "object" && v !== null && Number.isFinite((v as Vec2).x) && Number.isFinite((v as Vec2).y);

/** True only when the whole segment is strictly inside material. Starting
 * inside is sufficient if no edge is crossed or touched, even for concave
 * outlines and holes of either winding. One pass over the rings, no mesh. */
export function segmentInsidePlanRings(rings: PlanRings, a: Vec2, b: Vec2): boolean {
  if (!isPoint(a) || !isPoint(b)) return false;
  const touches = (ring: readonly Vec2[]) => ring.some((p, i) => {
    const next = ring[(i + 1) % ring.length];
    return !next || segmentsTouch(a, b, p, next);
  });
  if (!pointInOutline(a, rings.outline) || touches(rings.outline)) return false;
  return !rings.holes.some((hole) => pointInOutline(a, hole) || touches(hole));
}

/** An area placement can keep more precision than its mirrored outline. Never
 * combine a stale placement's openings or height with a different outline. */
export function areaPlacementMatchesOutline(outline: readonly Vec2[], placement: { readonly outline: readonly Vec2[] }): boolean {
  return Array.isArray(outline) && Array.isArray(placement.outline) && placement.outline.length === outline.length &&
    placement.outline.every((v, i) => {
      const flat: unknown = outline[i];
      if (!isPoint(v) || !isPoint(flat)) return false;
      const point = roundVec(v);
      return point.x === flat.x && point.y === flat.y;
    });
}

function ringOf(value: unknown): readonly Vec2[] | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  // Indexed reads also catch missing entries in sparse arrays.
  for (let i = 0; i < value.length; i++) if (!isPoint(value[i])) return null;
  return value as readonly Vec2[];
}

/**
 * An element's plan outline and its holes, wherever its record keeps them. A
 * slab, a floor opening cut into it and any kind drawn as an area keep holes
 * in `placement.holes`, beside the flat `outline`; a ceiling keeps them in
 * its own `holes`. A slab uses its placement even if a stale flat field is
 * present. Other records prefer their own flat field. Null when the element has no plan outline (a wall, a part).
 * Inspection retains readable openings beside a malformed one so the lint
 * index can still test those openings and report the damaged record. Only
 * structural readability is checked here, not containment or intersections.
 * For quantities and scripts use the strict planRings or measuredPlanRings.
 */
export function inspectPlanRings(el: BimElement): (PlanRings & { readonly problem?: string }) | null {
  const r = el as unknown as { readonly outline?: unknown; readonly holes?: unknown; readonly placement?: unknown };
  const p = typeof r.placement === "object" && r.placement !== null && (r.placement as { kind?: unknown }).kind === "area" ? (r.placement as { outline?: unknown; holes?: unknown }) : null;
  const outline = ringOf(r.outline) ?? (p ? ringOf(p.outline) : null);
  if (!outline) return null;
  const raw = el.kind === "slab" ? p?.holes : r.holes ?? p?.holes;
  if (raw === undefined) return { outline, holes: [] };
  if (!Array.isArray(raw)) return { outline, holes: [], problem: "openings aren't a list of rings, so they can't be checked" };
  const bad = raw.findIndex((hole: unknown) => ringOf(hole) === null);
  if (bad < 0) return { outline, holes: raw };
  return {
    outline,
    holes: raw.filter((hole: unknown): hole is readonly Vec2[] => ringOf(hole) !== null),
    problem: `hole ${bad + 1} isn't a list of at least three corner points`,
  };
}

/** Never discard a malformed opening and silently report the gross area. */
export function planRings(el: BimElement): PlanRings | null {
  const rings = inspectPlanRings(el);
  return rings?.problem ? null : rings;
}

/** The same measured rings for takeoff, schedules and script reads. */
export function measuredPlanRings(el: BimElement): (PlanRings & { readonly netAreaMm2: number }) | null {
  const rings = planRings(el);
  if (!rings || areaHolesProblem(rings.outline, rings.holes)) return null;
  const netAreaMm2 = polygonAreaAndCentroid(rings.outline, rings.holes).areaMm2;
  return Number.isFinite(netAreaMm2) && netAreaMm2 > 0 ? { ...rings, netAreaMm2 } : null;
}
