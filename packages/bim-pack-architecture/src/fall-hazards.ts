// SPDX-License-Identifier: Apache-2.0
import { elementLevel, faceExtent, partIsSlab, planAreaCoverage, recordsOfKinds, type BimElement, type MeshLineReader, type ModelState, type Slab, type Vec2 } from "@permitzip/bim-kernel";
import { convexHull2, pointsInBand, pointInPolygon, type Aabb } from "@permitzip/bim-lint";
import { scanEdgeStations, type EdgeStation } from "./building-code";
import { modelScene, ringEdges, slabRings, slabTop, type CodeScene, type RingEdge } from "./building-code-geometry";
import { asRoof, ROOF_KIND, ROOF_SURFACE_FACE_ROW } from "./kinds";

/**
 * A fall-hazard design review: the open edges and openings of slabs and roofs
 * where the surface below is further down than a drop the person supplies,
 * and nothing modelled stands at the edge as high as a guard height the
 * person supplies. No height is bundled.
 *
 * It walks each edge with the building-code guard scan (`scanEdgeStations`),
 * so this read and the guard rule agree on what a drop is and what counts as
 * a guard: a wall, parapet or railing within `bandMm` of the edge, stacked
 * from the walking surface up. It is a design review read, not a code check
 * or a safety certification.
 */

export interface FallHazardSpec {
  /** Lowest guard top that counts, above the walking surface, mm. */
  readonly guardHeightMm: number;
  /** Report an edge only where the surface below is further down than this, mm. */
  readonly minDropMm: number;
  /** Only slabs and roofs on these levels (ids). */
  readonly levelIds?: readonly string[];
  /** Only these slabs and roofs. */
  readonly ids?: readonly string[];
  /** List parts and openings of the same surface within this distance of an unguarded run, mm. Absent: none listed. */
  readonly nearMm?: number;
  /** Openings whose smaller plan side is under this are counted, not listed, mm. Default 0. */
  readonly minOpeningMm?: number;
  /** How far out from the edge the drop is measured, mm. Default 1000. */
  readonly reachMm?: number;
  /** How far either side of the edge a guard may stand, mm. Default 300. */
  readonly bandMm?: number;
  /** Largest vertical gap below or between pieces that still reads as one guard, mm. Default 150. */
  readonly maxGapMm?: number;
  /** Most edge runs and openings to list each (default 200, at most 1000). The summary counts all of them. */
  readonly maxItems?: number;
}

export interface FallHazardNearby {
  readonly id: string;
  /** `part`, or `opening` (another opening in the same surface). */
  readonly kind: string;
  readonly distanceMm: number;
}

/** One unguarded run of a surface's outer edge: consecutive stations with the same guard state. Openings are reported as openings. */
export interface FallHazardEdge {
  /** `FH-1`, `FH-2`, … in report order, for a tag on a plan. */
  readonly tag: string;
  readonly surfaceId: string;
  readonly surfaceKind: "slab" | "roof";
  readonly levelId: string | null;
  /** The outline edge's number, from 1. */
  readonly edge: number;
  readonly from: Vec2;
  readonly to: Vec2;
  readonly lengthMm: number;
  /** Largest drop along the run, mm. */
  readonly dropMm: number;
  /** Walking surface height at the run's middle, mm above project zero. */
  readonly elevationMm: number;
  /** `none`: nothing over 25 mm stands at the edge. `low`: something does, lower than the guard height. */
  readonly guard: "none" | "low";
  /** The lowest guard found along a `low` run, above the walking surface, mm. */
  readonly guardMm?: number;
  readonly guardIds: readonly string[];
  readonly nearby: readonly FallHazardNearby[];
}

export interface FallHazardOpening {
  readonly tag: string;
  readonly surfaceId: string;
  readonly surfaceKind: "slab" | "roof";
  readonly levelId: string | null;
  /** Its number in the surface, from 1. */
  readonly opening: number;
  readonly center: Vec2;
  /** Plan size of its bounding box, mm. */
  readonly widthMm: number;
  readonly depthMm: number;
  readonly areaM2: number;
  /** Largest drop found from its edges, mm. */
  readonly dropMm: number;
  /** Something modelled fills it at the walking surface (a cover, a curb, a unit over it). */
  readonly covered: boolean;
  readonly coverIds: readonly string[];
  /** Along the part of its edge where the drop is over the limit: a guard all round, part of the way, none, or no drop over the limit. */
  readonly guarded: "all" | "partly" | "none" | "not_needed";
  /** Length of its edge with a drop over the limit and no guard as high as the guard height, mm. */
  readonly unguardedMm: number;
  /** A drop over the limit, not covered and not guarded all round. */
  readonly hazard: boolean;
}

/** One walked slab or roof: how much of its edge has a drop over the limit, and how much of that is guarded. */
export interface FallHazardSurface {
  readonly id: string;
  readonly kind: "slab" | "roof";
  readonly levelId: string | null;
  /** Length of its edges (outline and openings) with a drop over the limit, mm. */
  readonly dropEdgeMm: number;
  readonly guardedMm: number;
  readonly unguardedMm: number;
  /** What guards it where it is guarded. */
  readonly guardIds: readonly string[];
}

export interface FallHazardReport {
  readonly basis: {
    readonly guardHeightMm: number;
    readonly minDropMm: number;
    readonly reachMm: number;
    readonly bandMm: number;
    readonly maxGapMm: number;
    readonly minOpeningMm: number;
    readonly nearMm?: number;
  };
  /** Slabs and roofs whose edges were walked. */
  readonly checked: readonly string[];
  readonly surfaces: readonly FallHazardSurface[];
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
  readonly summary: {
    readonly runs: number;
    readonly unguardedMm: number;
    readonly noGuardMm: number;
    readonly lowGuardMm: number;
    readonly openings: number;
    readonly openingHazards: number;
    readonly smallOpenings: number;
  };
  readonly edges: readonly FallHazardEdge[];
  readonly openings: readonly FallHazardOpening[];
  /** True when `maxItems` cut either list. */
  readonly truncated: boolean;
  readonly note: string;
}

export const FALL_HAZARD_NOTE = "A design review of what is modelled: edges and openings with a drop over the one supplied and no wall, parapet or railing as high as the guard height supplied. It is not a code compliance check, a site safety plan or a safety certification.";

const STAND_MM = 50;
const MAX_NEARBY = 8;

interface Surface {
  readonly el: BimElement;
  readonly kind: "slab" | "roof";
  readonly levelId: string | null;
  readonly rings: { readonly outline: readonly Vec2[]; readonly holes: readonly (readonly Vec2[])[] };
  readonly minTop: number;
  readonly maxTop: number;
  walk(p: Vec2): number;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const pt = (p: Vec2): Vec2 => ({ x: r1(p.x), y: r1(p.y) });
const along = (e: RingEdge, s: number): Vec2 => {
  const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
  return { x: e.a.x + ((e.b.x - e.a.x) * s) / len, y: e.a.y + ((e.b.y - e.a.y) * s) / len };
};

function bounds(ring: readonly Vec2[]): { readonly min: Vec2; readonly max: Vec2 } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of ring) {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  }
  return { min: { x: x0, y: y0 }, max: { x: x1, y: y1 } };
}

function ringArea(ring: readonly Vec2[]): number {
  let s = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length] ?? a;
    s += a.x * b.y - b.x * a.y;
  });
  return Math.abs(s / 2);
}

/** Plan distance from a segment to a box. */
function segmentBoxDistance(a: Vec2, b: Vec2, box: { readonly min: Vec2; readonly max: Vec2 }): number {
  const pointBox = (p: Vec2) => Math.hypot(Math.max(box.min.x - p.x, 0, p.x - box.max.x), Math.max(box.min.y - p.y, 0, p.y - box.max.y));
  // A segment against a box: the closest of the sampled points is within a few millimetres of the true distance.
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(1, Math.min(200, Math.ceil(len / 50)));
  let best = Infinity;
  for (let i = 0; i <= n; i++) best = Math.min(best, pointBox({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }));
  return best;
}

/** Ids of the solids that cover the whole of `hole` with their pieces clipped to the walking band; none when any of it is open. */
function wholeCover(hole: readonly Vec2[], pieces: readonly { outline: Vec2[] }[], contributors: ReadonlySet<string>): string[] {
  const coverage = pieces.length ? planAreaCoverage({ outline: [...hole] }, [], pieces.map(({ outline }) => ({ outline }))) : null;
  return coverage && typeof coverage !== "string" && !coverage.regions.length ? [...contributors].sort() : [];
}

/** How far apart, at most, the points are where a cover read along vertical lines is asked, mm. */
const COVER_STEP_MM = 100;
/** How far inside an opening's edge the points along it are asked, mm. */
const COVER_EDGE_INSET_MM = 5;
/** The most points one opening is asked at; an opening that would need more, at that spacing, is not covered. */
const COVER_MAX_POINTS = 10_000;

/**
 * The points an opening is asked at: a grid at most `COVER_STEP_MM` apart, and points that far apart along each edge,
 * just inside it. Null when that would be more than `COVER_MAX_POINTS`.
 */
function coverPoints(hole: readonly Vec2[]): Vec2[] | null {
  const b = bounds(hole);
  const w = b.max.x - b.min.x, d = b.max.y - b.min.y;
  const nx = Math.max(1, Math.ceil(w / COVER_STEP_MM)), ny = Math.max(1, Math.ceil(d / COVER_STEP_MM));
  let along = 0;
  for (let i = 0; i < hole.length; i++) {
    const p = hole[i], q = hole[(i + 1) % hole.length];
    if (p && q) along += Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / COVER_STEP_MM)) + 1;
  }
  if (nx * ny + along > COVER_MAX_POINTS) return null;
  const out: Vec2[] = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const x = b.min.x + ((i + 0.5) * w) / nx, y = b.min.y + ((j + 0.5) * d) / ny;
    if (pointInPolygon(x, y, hole)) out.push({ x, y });
  }
  for (let i = 0; i < hole.length; i++) {
    const p = hole[i], q = hole[(i + 1) % hole.length];
    if (!p || !q) continue;
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (len <= 2 * COVER_EDGE_INSET_MM) continue;
    const n = Math.max(1, Math.ceil(len / COVER_STEP_MM));
    const nxv = (-(q.y - p.y) / len) * COVER_EDGE_INSET_MM, nyv = ((q.x - p.x) / len) * COVER_EDGE_INSET_MM;
    for (let k = 0; k <= n; k++) {
      const t = Math.min(Math.max(k / n, COVER_EDGE_INSET_MM / len), 1 - COVER_EDGE_INSET_MM / len);
      const x = p.x + (q.x - p.x) * t, y = p.y + (q.y - p.y) * t;
      // Just inside the edge, whichever way the ring runs.
      if (pointInPolygon(x + nxv, y + nyv, hole)) out.push({ x: x + nxv, y: y + nyv });
      else if (pointInPolygon(x - nxv, y - nyv, hole)) out.push({ x: x - nxv, y: y - nyv });
    }
  }
  return out;
}

/**
 * As `wholeCover`, where some solids are read along vertical lines (`exact`): the opening is asked at points (`coverPoints`),
 * and each must have material in the walking band there, from any solid, by its piece clipped to the band or by its line.
 * When in doubt, it is not covered: too many points to ask, or a line that gives no clear answer at one.
 */
function sampledCover(hole: readonly Vec2[], z: number, pieces: readonly { outline: Vec2[]; id: string }[], exact: readonly { id: string; line: MeshLineReader }[]): string[] {
  const points = coverPoints(hole);
  if (!points?.length) return [];
  const used = new Set<string>();
  for (const { x, y } of points) {
    const piece = pieces.find(({ outline }) => pointInPolygon(x, y, outline));
    if (piece) {
      used.add(piece.id);
      continue;
    }
    const by = exact.find(({ line }) => (line(x, y) ?? []).some((s) => s.hi > z - STAND_MM && s.lo < z + STAND_MM));
    if (!by) return [];
    used.add(by.id);
  }
  return [...used].sort();
}

/** Why a slab brought in from IFC as a part is left out: listed, so the review never says nothing of it. */
export const SLAB_PART_NOT_WALKED = "An imported slab kept as a generic model: its edges are not walked.";

/** The slabs and roofs to walk, each with why it was left out when it was. */
function surfaces(model: ModelState, spec: FallHazardSpec): { readonly list: Surface[]; readonly skipped: { id: string; reason: string }[] } {
  const elements = model.elements;
  const skipped: { id: string; reason: string }[] = [];
  const wanted = spec.ids ? new Set(spec.ids) : null;
  const levels = spec.levelIds ? new Set(spec.levelIds) : null;
  if (wanted) {
    for (const id of [...wanted].sort()) {
      const el = Object.hasOwn(elements, id) ? elements[id] : undefined;
      if (!el) skipped.push({ id, reason: "No element has this id." });
      else if (el.kind === "part" && partIsSlab(elements, el)) continue; // listed with its reason below, on the same terms as the others
      else if (el.kind !== "slab" && String(el.kind) !== ROOF_KIND) skipped.push({ id, reason: `A ${String(el.kind)}: only slabs and roofs are walked.` });
    }
  }
  const roofs: { surface: Surface; box: ReturnType<typeof bounds>; maxUnderside: number }[] = [];
  const list: Surface[] = [];
  const records = recordsOfKinds(elements, ["slab", ROOF_KIND, "part"])
    .filter((el) => (el.kind !== "part" || partIsSlab(elements, el)) && (!wanted || wanted.has(el.id)))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const el of records) {
    if (el.kind === "part") {
      const levelId = elementLevel(elements, el)?.id ?? null;
      if (levels && (!levelId || !levels.has(levelId))) continue;
      skipped.push({ id: el.id, reason: SLAB_PART_NOT_WALKED });
      continue;
    }
    if (el.kind === "slab") {
      const slab = el as Slab;
      const levelId = elementLevel(elements, slab)?.id ?? null;
      if (levels && (!levelId || !levels.has(levelId))) continue;
      const top = slabTop(elements, slab);
      if (top === null) {
        skipped.push({ id: el.id, reason: "Not a flat slab placed on a level (a ramp is not walked in this read)." });
        continue;
      }
      const rings = slabRings(slab);
      if (rings.outline.length < 3) {
        skipped.push({ id: el.id, reason: "Its outline can't be read." });
        continue;
      }
      list.push({ el, kind: "slab", levelId, rings, minTop: top, maxTop: top, walk: () => top });
      continue;
    }
    const roof = asRoof(el);
    if (!roof) {
      skipped.push({ id: el.id, reason: "Its outline or level can't be read as a roof." });
      continue;
    }
    const levelId = elements[roof.levelId]?.kind === "level" ? roof.levelId : null;
    if (levels && (!levelId || !levels.has(levelId))) continue;
    if (!levelId) {
      skipped.push({ id: el.id, reason: "Its level is missing." });
      continue;
    }
    // Include interior ridges as well as the eaves, using the same cached facets as surface bindings.
    const extent = faceExtent(ROOF_SURFACE_FACE_ROW, el, elements);
    if (!extent) {
      skipped.push({ id: el.id, reason: "Its roof elevations could not be read." });
      continue;
    }
    const surface: Surface = {
      el, kind: "roof", levelId, rings: { outline: roof.outline, holes: roof.holes ?? [] },
      minTop: extent.underside + roof.thicknessMm, maxTop: extent.top,
      walk: (p) => ROOF_SURFACE_FACE_ROW.faceAt(el, elements, p)?.top ?? NaN,
    };
    roofs.push({ surface, box: bounds(roof.outline), maxUnderside: extent.top - roof.thicknessMm });
    list.push(surface);
  }
  // Only a roof we will actually walk can replace a deck. Require contact and complete
  // coverage of the deck material. Partial, perforated or unproven coverage keeps the deck.
  const walked = list.filter(deck => {
    if (deck.kind !== "slab" || !roofs.length) return true;
    const { min, max } = bounds(deck.rings.outline);
    const over = roofs.find(({ surface, box, maxUnderside }) => {
      if (maxUnderside > deck.maxTop + STAND_MM || surface.minTop <= deck.maxTop) return false;
      if (box.min.x > min.x || box.min.y > min.y || box.max.x < max.x || box.max.y < max.y) return false;
      const coverage = planAreaCoverage(deck.rings, [], [surface.rings]);
      return typeof coverage !== "string" && coverage.regions.length === 0;
    });
    if (!over) return true;
    skipped.push({ id: deck.el.id, reason: `Roof ${over.surface.el.id} is laid on it: the roof's edges are walked.` });
    return false;
  });
  return { list: walked, skipped };
}

/** Consecutive stations needing a guard that lack one, split where the state changes. */
function runsOf(stations: readonly EdgeStation[]): EdgeStation[][] {
  const runs: EdgeStation[][] = [];
  let cur: EdgeStation[] = [];
  for (const st of stations) {
    const bad = st.state === "low" || st.state === "missing";
    if (bad && cur[0]?.state === st.state) {
      cur.push(st);
      continue;
    }
    if (cur.length > 0) runs.push(cur);
    cur = bad ? [st] : [];
  }
  if (cur.length > 0) runs.push(cur);
  return runs;
}

function nearbyOf(scene: CodeScene, surface: Surface, from: Vec2, to: Vec2, nearMm: number): FallHazardNearby[] {
  const box: Aabb = {
    min: { x: Math.min(from.x, to.x) - nearMm, y: Math.min(from.y, to.y) - nearMm, z: surface.minTop - 300 },
    max: { x: Math.max(from.x, to.x) + nearMm, y: Math.max(from.y, to.y) + nearMm, z: surface.maxTop + 600 },
  };
  const out: FallHazardNearby[] = [];
  for (const solid of scene.near(box)) {
    if (solid.kind !== "part") continue;
    // Standing at the walking surface: not a footing under it, not a unit hung far above, not on another floor beside it.
    const c = { x: (solid.box.min.x + solid.box.max.x) / 2, y: (solid.box.min.y + solid.box.max.y) / 2 };
    if (!pointInPolygon(c.x, c.y, surface.rings.outline)) continue;
    const z = surface.walk(c);
    if (!Number.isFinite(z) || solid.box.max.z < z - 300 || solid.box.min.z > z + 600) continue;
    const d = segmentBoxDistance(from, to, solid.box);
    if (d <= nearMm) out.push({ id: solid.id, kind: solid.kind, distanceMm: Math.round(d) });
  }
  surface.rings.holes.forEach((hole, i) => {
    const d = segmentBoxDistance(from, to, bounds(hole));
    if (d > 0 && d <= nearMm) out.push({ id: `${surface.el.id}#opening-${i + 1}`, kind: "opening", distanceMm: Math.round(d) });
  });
  return out.sort((a, b) => a.distanceMm - b.distanceMm || (a.id < b.id ? -1 : 1)).slice(0, MAX_NEARBY);
}

function positive(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** Walk the chosen slabs and roofs and report their unguarded edges and their openings. */
export function fallHazards(model: ModelState, spec: FallHazardSpec, provided?: CodeScene): FallHazardReport {
  if (!Number.isFinite(spec.guardHeightMm) || spec.guardHeightMm <= 0) throw new Error("Supply a guard height above zero.");
  if (!Number.isFinite(spec.minDropMm) || spec.minDropMm < 0) throw new Error("Supply a drop of zero or more.");
  const basis = {
    guardHeightMm: spec.guardHeightMm,
    minDropMm: spec.minDropMm,
    reachMm: positive(spec.reachMm, 1000),
    bandMm: positive(spec.bandMm, 300),
    maxGapMm: positive(spec.maxGapMm, 150),
    minOpeningMm: positive(spec.minOpeningMm, 0),
    ...(spec.nearMm !== undefined && Number.isFinite(spec.nearMm) && spec.nearMm > 0 ? { nearMm: spec.nearMm } : {}),
  };
  const maxItems = Math.max(1, Math.min(1000, Math.round(spec.maxItems ?? 200)));
  const { scene, unread } = provided ? { scene: provided, unread: [] } : modelScene(model);
  const { list, skipped } = surfaces(model, spec);
  for (const { el } of unread) {
    if (!skipped.some(s => s.id === el.id)) skipped.push({ id: el.id, reason: "Geometry unavailable. Review nearby guards and supporting surfaces manually." });
  }
  const edges: FallHazardEdge[] = [];
  const openings: FallHazardOpening[] = [];
  const rows: FallHazardSurface[] = [];
  let noGuardMm = 0, lowGuardMm = 0, smallOpenings = 0;
  for (const surface of list) {
    const self = new Set<string>([surface.el.id]);
    const smallHoles = new Set<number>();
    surface.rings.holes.forEach((h, i) => {
      const b = bounds(h);
      if (Math.min(b.max.x - b.min.x, b.max.y - b.min.y) < basis.minOpeningMm) smallHoles.add(i);
    });
    smallOpenings += smallHoles.size;
    const holeStations = new Map<number, EdgeStation[]>();
    let dropEdgeMm = 0, guardedMm = 0;
    const guardIds = new Set<string>();
    for (const e of ringEdges(surface.rings)) {
      if (e.hole !== undefined && smallHoles.has(e.hole)) continue;
      const stations = scanEdgeStations(scene, {
        a: e.a, b: e.b, out: e.out, walk: (s) => surface.walk(along(e, s)), walkRange: surface, self,
        requiredMm: basis.guardHeightMm, dropMm: basis.minDropMm, reachMm: basis.reachMm, bandMm: basis.bandMm, maxGapMm: basis.maxGapMm,
      }).filter((st) => Number.isFinite(st.z));
      for (const st of stations) {
        if (st.state === "clear") continue;
        dropEdgeMm += 2 * st.halfMm;
        if (st.state !== "ok") continue;
        guardedMm += 2 * st.halfMm;
        for (const id of st.guardIds) guardIds.add(id);
      }
      if (e.hole !== undefined) {
        holeStations.set(e.hole, [...(holeStations.get(e.hole) ?? []), ...stations]);
        continue;
      }
      for (const run of runsOf(stations)) {
        const first = run[0], last = run[run.length - 1];
        if (!first || !last) continue;
        const from = along(e, first.s - first.halfMm), to = along(e, last.s + last.halfMm);
        const lengthMm = last.s + last.halfMm - (first.s - first.halfMm);
        const mid = along(e, (first.s - first.halfMm + last.s + last.halfMm) / 2);
        const z = surface.walk(mid);
        const low = first.state === "low";
        if (low) lowGuardMm += lengthMm;
        else noGuardMm += lengthMm;
        edges.push({
          tag: "",
          surfaceId: surface.el.id, surfaceKind: surface.kind, levelId: surface.levelId,
          edge: e.index + 1, from: pt(from), to: pt(to), lengthMm: Math.round(lengthMm),
          dropMm: Math.round(Math.max(...run.map((st) => st.dropMm))),
          elevationMm: Math.round(z),
          guard: low ? "low" : "none",
          ...(low ? { guardMm: Math.round(Math.min(...run.map((st) => st.guardMm))) } : {}),
          guardIds: [...new Set(run.flatMap((st) => st.guardIds))].sort(),
          nearby: basis.nearMm !== undefined ? nearbyOf(scene, surface, from, to, basis.nearMm) : [],
        });
      }
    }
    rows.push({
      id: surface.el.id, kind: surface.kind, levelId: surface.levelId,
      dropEdgeMm: Math.round(dropEdgeMm), guardedMm: Math.round(guardedMm), unguardedMm: Math.round(dropEdgeMm - guardedMm), guardIds: [...guardIds].sort(),
    });
    surface.rings.holes.forEach((hole, i) => {
      if (smallHoles.has(i)) return;
      const stations = holeStations.get(i) ?? [];
      const b = bounds(hole);
      const center = { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2 };
      const z = surface.walk(center);
      const needed = stations.filter((st) => st.state !== "clear");
      const ok = needed.filter((st) => st.state === "ok");
      const unguardedMm = needed.filter((st) => st.state !== "ok").reduce((s, st) => s + 2 * st.halfMm, 0);
      // A beam or post through the centre is not a cover. Clip each convex piece
      // to the walking band and require the union to cover the entire opening.
      const pieces: { outline: Vec2[]; id: string }[] = [];
      const contributors = new Set<string>();
      // A slab part kept as a mesh file is read from its own triangles: its hulls would cover a hole it has there too.
      const exact: { id: string; line: MeshLineReader }[] = [];
      if (Number.isFinite(z)) {
        for (const solid of scene.near({ min: { ...b.min, z: z - STAND_MM }, max: { ...b.max, z: z + STAND_MM } })) {
          if (self.has(solid.id) || solid.airy || solid.wall?.holes.length) continue;
          const line = solid.line?.();
          if (line) {
            exact.push({ id: solid.id, line });
            continue;
          }
          for (const piece of solid.pieces()) {
            if (!piece.topology) continue;
            const outline = convexHull2(pointsInBand(piece, p => p.z - z, STAND_MM, 0));
            if (outline.length < 3) continue;
            const area = planAreaCoverage({ outline: hole }, [], [{ outline }]);
            if (typeof area === "string" || !area.coveredArea.value) continue;
            pieces.push({ outline, id: solid.id });
            contributors.add(solid.id);
          }
        }
      }
      const coverIds = exact.length ? sampledCover(hole, z, pieces, exact) : wholeCover(hole, pieces, contributors);
      const guarded = needed.length === 0 ? "not_needed" : ok.length === needed.length ? "all" : ok.length > 0 ? "partly" : "none";
      openings.push({
        tag: "",
        surfaceId: surface.el.id, surfaceKind: surface.kind, levelId: surface.levelId, opening: i + 1,
        center: pt(center), widthMm: Math.round(b.max.x - b.min.x), depthMm: Math.round(b.max.y - b.min.y),
        areaM2: Math.round(ringArea(hole) / 1e3) / 1e3,
        dropMm: Math.round(Math.max(0, ...stations.map((st) => st.dropMm))),
        covered: coverIds.length > 0, coverIds,
        guarded, unguardedMm: Math.round(unguardedMm),
        hazard: needed.length > 0 && coverIds.length === 0 && guarded !== "all",
      });
    });
  }
  const shownEdges = edges.slice(0, maxItems).map((e, i) => ({ ...e, tag: `FH-${i + 1}` }));
  const shownOpenings = openings.slice(0, maxItems).map((o, i) => ({ ...o, tag: `FO-${i + 1}` }));
  return {
    basis,
    checked: list.map((s) => s.el.id),
    surfaces: rows,
    skipped,
    summary: {
      runs: edges.length,
      unguardedMm: Math.round(noGuardMm + lowGuardMm),
      noGuardMm: Math.round(noGuardMm),
      lowGuardMm: Math.round(lowGuardMm),
      openings: openings.length,
      openingHazards: openings.filter((o) => o.hazard).length,
      smallOpenings,
    },
    edges: shownEdges,
    openings: shownOpenings,
    truncated: edges.length > maxItems || openings.length > maxItems,
    note: FALL_HAZARD_NOTE,
  };
}
