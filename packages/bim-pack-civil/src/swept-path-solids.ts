// SPDX-License-Identifier: Apache-2.0
import {
  areaPlacementMatchesOutline, clipPolygonToConvex, convexHull2D, elementsOfKind, elementValues, inspectPlanRings, isLiveElement, isOrganized, measuredPlanRings, modelLevels, organizationOf, phaseDemolishedOf, phasesCoexist, phaseStatusAt, recordsOfKinds, resolveLevelRef, slabIsSloped, slabTopAt,
  type BimElement, type ModelState, type Slab, type Vec2,
} from "@permitzip/bim-kernel";
import { elementShape, verticalSpan, type Aabb, type Convex } from "@permitzip/bim-pack/runtime";
import { hasCoordinates, isSiteSlab, withSoundCorners } from "./building-floors";
import { groundLevelOf, pointInPolygon, polygonCentroid } from "./site-zoning";
import { gradingSurfaceQuery, GRADING_SURFACE_KIND } from "./surfaces";

/**
 * What a vehicle meets above the pavement it stands on: any modelled solid (a
 * curb drawn as a sweep, a site wall, a bollard) and any site slab whose edge
 * steps up. Heights are measured from the pavement under the vehicle, so a
 * flush band, the pavement itself and anything below grade are clear.
 */

/** A top up to this far above the pavement counts as flush. A screening limit, not a code or vehicle limit. */
export const SWEPT_PATH_FLUSH_MM = 50.8;
/** An underside this far up is overhead. The vehicle's height isn't an input, so overhead solids are counted, not checked. */
export const SWEPT_PATH_OVERHEAD_MM = 2133.6;
/** Read a surface this far toward the vehicle, so a curb the surface follows is measured from the gutter. */
const BESIDE_MM = 304.8;

/** Left front, right front, right rear, left rear. */
export type VehicleRect = readonly [Vec2, Vec2, Vec2, Vec2];
export type SolidsModel = Pick<ModelState, "elements"> & Partial<Pick<ModelState, "connections" | "settings">>;
export interface ModelSolid {
  readonly id: string;
  readonly box: Aabb;
  pieces(): readonly Convex[];
}

export interface SweptSolidHit {
  readonly id: string;
  readonly raisedMm: number;
  readonly at: Vec2;
}

export interface SweptSolidCounts {
  /** Solids standing above the pavement in the vehicle's way: each is a conflict. */
  readonly raised: number;
  /** Solids under the vehicle that are flush with the pavement or below it. */
  readonly flushOrBelow: number;
  /** Solids over the path, not checked. */
  readonly overhead: number;
  /** Solids whose shape could not be read, not checked. */
  readonly unread: number;
  /** Their ids, for the person who has to redraw them. Absent when there are none. */
  readonly unreadIds?: readonly string[];
  /** What the heights were measured from. A level is an assumption: no pavement or surface was found there. */
  readonly heightsFrom: readonly ("slab" | "surface" | "level")[];
}

function levelElevation(model: SolidsModel): (name: string) => number | null {
  const levels = modelLevels(model);
  return (name) => {
    const found = resolveLevelRef(levels, name);
    return found.ok ? found.level.elevationMm : null;
  };
}

// Several routes are usually checked against one model. Its elements are replaced on edit.
const solidsOf = new WeakMap<object, readonly ModelSolid[]>();

function modelSolids(model: SolidsModel): readonly ModelSolid[] {
  const known = solidsOf.get(model.elements);
  if (known) return known;
  const elevationOf = levelElevation(model);
  const out: ModelSolid[] = [];
  for (const el of elementValues(model.elements)) {
    const shape = elementShape(model.elements, el, elevationOf);
    if (shape) out.push({ id: el.id, box: shape.box, pieces: shape.pieces });
  }
  solidsOf.set(model.elements, out);
  return out;
}

const isProposed = (surface: BimElement) => "role" in surface && surface.role === "proposed";

export function planBounds(points: readonly Vec2[]) {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const p of points) {
    b.x0 = Math.min(b.x0, p.x); b.x1 = Math.max(b.x1, p.x);
    b.y0 = Math.min(b.y0, p.y); b.y1 = Math.max(b.y1, p.y);
  }
  return b;
}

type Height = { readonly z: number; readonly from: SweptSolidCounts["heightsFrom"][number] };

// A known opening leaves the lower pavement in play. An unreadable one cannot establish support.
function pavementOpenings(slab: Slab): readonly (readonly Vec2[])[] | null {
  const placement = slab.placement;
  if (placement?.kind !== "area" || placement.holes === undefined) return [];
  if (!areaPlacementMatchesOutline(slab.outline, placement)) return null;
  return measuredPlanRings(slab)?.holes ?? null;
}

/** The pavement height at a plan point, for a vehicle body standing at `rect`. */
function pavementReader(model: SolidsModel, stands: (el: BimElement) => boolean, options: { readonly surfaceId?: string | undefined; readonly pathId?: string | undefined }) {
  const elevationOf = levelElevation(model);
  const topOf = (slab: Slab) => {
    const level = slab.placement?.levelId ? model.elements[slab.placement.levelId] : undefined;
    const floor = level?.kind === "level" ? level.elevationMm : elevationOf(slab.partition?.level ?? "") ?? 0;
    return (p: Vec2) => floor + slabTopAt(slab, p);
  };
  const site = [...elementsOfKind(model.elements, "slab")]
    .filter((slab) => stands(slab) && isSiteSlab(model.elements, slab))
    .map((stored) => {
      const slab = withSoundCorners(stored);
      // Only edges between two stored corners: dropping a corner must not draw a new edge across the gap.
      const edges = Array.isArray(stored.outline) ? edgesOf(stored.outline).filter((edge) => edge.every(hasCoordinates)) : [];
      // A ramp's low corner sets the entire plane, even when only the placement retained it.
      const rings = slab !== stored && slabIsSloped(stored) ? inspectPlanRings(stored) : null;
      const plane = rings ? { ...stored, outline: rings.outline } : slab;
      const holes = pavementOpenings(stored);
      // A vehicle on the lower pavement can meet the raised rim of an opening.
      for (const hole of holes ?? []) {
        for (const edge of edgesOf(hole)) edges.push(edge);
      }
      return { slab, top: topOf(plane), edges, holes: holes ?? [], damaged: slab !== stored || holes === null };
    });
  const surfaces = recordsOfKinds(model.elements, [GRADING_SURFACE_KIND]).filter(stands)
    .sort((a, b) => Number(isProposed(b)) - Number(isProposed(a)))
    .flatMap((el) => {
      const query = gradingSurfaceQuery(el);
      return query ? [{ el, query }] : [];
    });
  const selected = options.surfaceId === undefined ? undefined : model.elements[options.surfaceId];
  const chosen = selected && String(selected.kind) === GRADING_SURFACE_KIND && stands(selected) ? gradingSurfaceQuery(selected) : null;
  const path = options.pathId === undefined ? undefined : model.elements[options.pathId];
  const datum = elevationOf(path?.partition?.level ?? "") ?? groundLevelOf(model.elements)?.elevationMm ?? 0;

  // Select the pavement before picking the highest slab along the vehicle centreline.
  // A retired upper layer must not obscure its replacement below.
  const forPhase = (present: (el: BimElement) => boolean) => {
    const slabs = site.filter((s) => present(s.slab));
    const grades = surfaces.filter((s) => present(s.el));
    const active = selected && present(selected) ? chosen : null;
    return (rect: VehicleRect) => {
      const mid = polygonCentroid(rect);
      const [fl, fr, rr, rl] = rect;
      // The slab on top at three points along the body's centreline is what it stands on.
      const standing = [0.2, 0.5, 0.8].flatMap((t) => {
        const p = { x: ((fl.x + fr.x) * (1 - t) + (rl.x + rr.x) * t) / 2, y: ((fl.y + fr.y) * (1 - t) + (rl.y + rr.y) * t) / 2 };
        let best: (typeof slabs)[number] | undefined;
        // A gap can leave real curb edges, but no closed pavement to raise the vehicle.
        for (const s of slabs) {
          if (s.damaged || !pointInPolygon(p, s.slab.outline) || s.holes.some((hole) => pointInPolygon(p, hole))) continue;
          if (!best || s.top(p) > best.top(p)) best = s;
        }
        return best ? [best] : [];
      });
      return (p: Vec2, self: string): Height => {
        const d = Math.hypot(mid.x - p.x, mid.y - p.y);
        const t = d > 0 ? Math.min(1, BESIDE_MM / d) : 0;
        const beside = { x: p.x + (mid.x - p.x) * t, y: p.y + (mid.y - p.y) * t };
        const on = (s: NonNullable<typeof chosen>) => s.elevationAt(beside.x, beside.y) ?? s.elevationAt(p.x, p.y);
        const graded = active && on(active);
        if (graded !== null) return { z: graded, from: "surface" };
        // Where the body spans two slabs, a solid has to stand above both. An earlier or later pose stands on one.
        const others = standing.filter((s) => s.slab.id !== self);
        const slabsHere = others.length ? others : standing;
        if (slabsHere.length) return { z: Math.max(...slabsHere.map((s) => s.top(p))), from: "slab" };
        for (const { query } of grades) {
          const z = on(query);
          if (z !== null) return { z, from: "surface" };
        }
        return { z: datum, from: "level" };
      };
    };
  };
  return { site, forPhase };
}

/** A ring's edges, the closing one included. */
function edgesOf(ring: readonly Vec2[]): (readonly [Vec2, Vec2])[] {
  return ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length];
    return q ? [[p, q] as const] : [];
  });
}

/** The part of a segment inside a convex, counter-clockwise ring, as its ends and middle. */
function insideRing(a: Vec2, b: Vec2, ring: readonly Vec2[]): Vec2[] {
  let from = 0, to = 1;
  for (const [p, q] of edgesOf(ring)) {
    const side = (v: Vec2) => (q.x - p.x) * (v.y - p.y) - (q.y - p.y) * (v.x - p.x);
    const da = side(a), db = side(b);
    if (da < 0 && db < 0) return [];
    if (da < 0) from = Math.max(from, da / (da - db));
    else if (db < 0) to = Math.min(to, da / (da - db));
  }
  if (to - from <= 1e-9) return [];
  return [from, (from + to) / 2, to].map((t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }));
}

/** Points of a convex plan outline under the vehicle: its corners, edge middles and centre, just inside the edge. */
function contactPoints(hull: readonly Vec2[], ring: readonly Vec2[]): Vec2[] {
  const area = clipPolygonToConvex(hull, ring);
  if (area.length < 3) return [];
  const c = polygonCentroid(area);
  const points = edgesOf(area).flatMap(([p, q]) => [p, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }]);
  return [c, ...points.map((p) => {
    const d = Math.hypot(c.x - p.x, c.y - p.y);
    const t = d > 0 ? Math.min(1, 0.5 / d) : 0;
    return { x: p.x + (c.x - p.x) * t, y: p.y + (c.y - p.y) * t };
  })];
}

export function solidsUnderVehicle(
  model: SolidsModel,
  rects: readonly VehicleRect[],
  options: {
    readonly surfaceId?: string | undefined;
    readonly pathId?: string | undefined;
    /** Solids reported another way, or not to be checked. */
    readonly skip: (id: string) => boolean;
    /** Plan outlines already reported as conflicts (a building): what stands in one is not reported again. */
    readonly reported: readonly (readonly Vec2[])[];
    /** Slabs with a damaged outline that the caller found no conflict with. */
    readonly damaged: readonly Slab[];
    /** An index of the model's solids, when the caller has one. */
    readonly solidsNear?: ((box: Aabb) => Iterable<ModelSolid>) | undefined;
  },
): { readonly hits: readonly SweptSolidHit[]; readonly counts: SweptSolidCounts } {
  const org = organizationOf({ elements: model.elements, connections: model.connections ?? [] });
  const path = options.pathId === undefined ? undefined : model.elements[options.pathId];
  // The ground and the obstacles must stand in the same phases as the route.
  const stands = (el: BimElement) => {
    if (!isLiveElement(el)) return false;
    if (el.phaseDemolished === undefined && path?.phaseDemolished === undefined) return true;
    return path ? phasesCoexist(org, path, el) : phaseDemolishedOf(org, el) === null;
  };

  const { site, forPhase } = pavementReader(model, stands, options);

  // Pairwise coexistence with the route is insufficient: old pavement and
  // a later obstacle can each overlap its life without ever meeting. Reuse
  // the solid geometry and keep one worst hit across the route's phases.
  // A drawn centreline without a named path still checks completion only.
  const presentAt = (at: number) => (el: BimElement) => {
    if (!isOrganized(el)) return true;
    const status = phaseStatusAt(org, el, at);
    return status === "new" || status === "existing" || status === "temporary";
  };
  const phases = path ? org.phases.map((_, index) => presentAt(index)).filter((present) => present(path)) : [];
  const readings = (phases.length ? phases : [stands]).map((present) => ({
    present, under: forPhase(present),
  }));

  // The corners run clockwise. Clipping wants the ring the other way.
  const bodies = rects.map((rect) => ({
    ring: [...rect].reverse(), ...planBounds(rect),
    heights: readings.map(({ present, under }) => ({ present, height: under(rect) })),
  }));
  const route = planBounds(rects.flat());
  const all: Aabb = { min: { x: route.x0, y: route.y0, z: -Infinity }, max: { x: route.x1, y: route.y1, z: Infinity } };
  const meets = (box: Aabb, b: { x0: number; x1: number; y0: number; y1: number }) => box.min.x <= b.x1 && box.max.x >= b.x0 && box.min.y <= b.y1 && box.max.y >= b.y0;
  const slabById = new Map(site.map((s) => [String(s.slab.id), s]));
  // Where a damaged slab ends isn't known, so it is near every route.
  const damaged = site.filter((s) => s.damaged).map(({ slab }) => ({ id: slab.id, box: all, pieces: () => [] }));
  const indexed = options.solidsNear?.(all) ?? modelSolids(model).filter((s) => meets(s.box, route));
  const near = damaged.length ? [...[...indexed].filter((s) => !slabById.get(s.id)?.damaged), ...damaged] : indexed;

  const hits: SweptSolidHit[] = [];
  const heightsFrom = new Set<Height["from"]>();
  const unread = new Set<string>();
  let flushOrBelow = 0, overhead = 0;
  for (const solid of near) {
    const el = model.elements[solid.id];
    if (!el || options.skip(solid.id) || !stands(el)) continue;
    const concurrent = new Set(readings.filter(({ present }) => present(el)).map(({ present }) => present));
    const found: { hit?: SweptSolidHit; low?: true; over?: true } = {};
    const see = (p: Vec2, top: number, bottom: number, height: Height) => {
      heightsFrom.add(height.from);
      const raisedMm = top - height.z;
      if (raisedMm <= SWEPT_PATH_FLUSH_MM) found.low = true;
      else if (bottom - height.z >= SWEPT_PATH_OVERHEAD_MM) found.over = true;
      else if (raisedMm > (found.hit?.raisedMm ?? 0) && !options.reported.some((ring) => pointInPolygon(p, ring))) found.hit = { id: solid.id, raisedMm, at: p };
    };

    const inspect = (body: typeof bodies[number], p: Vec2, top: number, bottom: number) => {
      for (const { present, height } of body.heights) {
        if (concurrent.has(present)) see(p, top, bottom, height(p, solid.id));
      }
    };

    const slab = slabById.get(solid.id);
    if (slab) {
      // A vehicle drives up a sloped slab from its flush edge. Only a step at an edge is in the way.
      for (const b of bodies) {
        if (!meets(solid.box, b)) continue;
        for (const [from, to] of slab.edges) {
          for (const p of insideRing(from, to, b.ring)) inspect(b, p, slab.top(p), -Infinity);
        }
      }
      if (found.hit) hits.push(found.hit);
      else if (slab.damaged) unread.add(solid.id); // the rest of it could be in the way
      continue;
    }

    let pieces: readonly { readonly piece: Convex; readonly hull: readonly Vec2[] }[];
    try {
      pieces = solid.pieces().map((piece) => ({ piece, hull: convexHull2D(piece.points) }));
    } catch {
      // A part whose geometry doesn't resolve. Say so: it can't count as clear.
      unread.add(solid.id);
      continue;
    }
    for (const b of bodies) {
      if (!meets(solid.box, b)) continue;
      for (const { piece, hull } of pieces) {
        for (const p of contactPoints(hull, b.ring)) {
          const span = verticalSpan(piece, p.x, p.y);
          if (span) inspect(b, p, span.hi, span.lo);
        }
      }
    }
    if (found.hit) hits.push(found.hit);
    else if (found.over) overhead++;
    else if (found.low) flushOrBelow++;
  }
  // Its lost corner could be anywhere, so it could be in the way wherever the route goes.
  const hit = new Set(hits.map((h) => h.id));
  for (const slab of options.damaged) if (stands(slab) && !hit.has(slab.id)) unread.add(slab.id);
  return { hits, counts: { raised: hits.length, flushOrBelow, overhead, unread: unread.size, ...(unread.size ? { unreadIds: [...unread] } : {}), heightsFrom: [...heightsFrom].sort() } };
}
