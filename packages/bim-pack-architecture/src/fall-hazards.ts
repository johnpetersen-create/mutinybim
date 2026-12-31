// SPDX-License-Identifier: Apache-2.0
import { constructionStageIdOf, constructionStages, elementLevel, faceExtent, partIsSlab, planAreaCoverage, recordsOfKinds, stageMembersOf, type BimElement, type MeshLineReader, type ModelState, type Slab, type Vec2 } from "@permitzip/bim-kernel";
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
 *
 * Where the model has construction stages, each run and opening also says
 * whether it is open in the finished model (`permanent`) or only while it
 * is built (`construction_only`): the finished model guards it, but with a
 * piece in a later stage than the surface's own, such as a curtain wall or
 * a railing put up after the slab, or an infill floor or cover plate laid
 * later. Stages are compared by their sequence order. A piece in no stage is
 * taken as there all along.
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
  /** Read construction stages to find edges open only while the surface is built. Default true; no effect on a model without stages. */
  readonly stages?: boolean;
  /** Also evaluate every construction stage in chronological order, returning a per-stage timeline in `stages`. Mutually exclusive with `atStage`. */
  readonly byStage?: boolean;
  /** Evaluate the model as built up through this construction stage id (only elements in stages at or before it, plus unstaged elements). Mutually exclusive with `byStage`. */
  readonly atStage?: string;
}

/** A construction stage, by id and name. */
export interface FallHazardStage {
  readonly id: string;
  readonly name: string;
}

/** A construction stage with its sequence order and optional planned dates. */
export interface FallHazardStageInfo extends FallHazardStage {
  readonly order: number;
  readonly plannedStart?: string;
  readonly plannedFinish?: string;
}

/** Fall hazards open at one construction stage (the model as built up through that stage). */
export interface FallHazardStageSnapshot {
  readonly stage: FallHazardStageInfo;
  /** Slabs and roofs present at this stage whose edges were walked. */
  readonly checked: readonly string[];
  readonly surfaces: readonly FallHazardSurface[];
  readonly summary: {
    readonly runs: number;
    /** Total unguarded outer-edge length open at this stage (`noGuardMm + lowGuardMm`). */
    readonly unguardedMm: number;
    readonly noGuardMm: number;
    readonly lowGuardMm: number;
    /** Runs open at this stage that a later stage guards. */
    readonly constructionOnlyRuns: number;
    readonly constructionOnlyMm: number;
    readonly openings: number;
    /** Openings that are unguarded and uncovered hazards at this stage. */
    readonly openingHazards: number;
    /** Opening hazards at this stage that a later stage covers or guards. */
    readonly constructionOnlyOpenings: number;
    readonly smallOpenings: number;
  };
  readonly edges: readonly FallHazardEdge[];
  readonly openings: readonly FallHazardOpening[];
  readonly truncated: boolean;
}

/** `permanent`: open in the finished model. `construction_only`: guarded in the finished model, but only once a later construction stage is built. */
export type FallHazardTiming = "permanent" | "construction_only";

/** Why a construction-only run or opening is open, and for how long. */
export interface FallHazardOpenWhile {
  /** The surface's own stage: open from when it is built. */
  readonly from: FallHazardStage;
  /** The first stage with adequate protection at every station of the run or opening. */
  readonly until: FallHazardStage;
  /** The guards, covers or supporting surfaces in later stages. */
  readonly laterIds: readonly string[];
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
  /** `none`: nothing over 25 mm stands at the edge. `low`: something does, lower than the guard height. For a construction-only run, what stands there while it is built. */
  readonly guard: "none" | "low";
  /** The lowest guard found along a `low` run, above the walking surface, mm. */
  readonly guardMm?: number;
  readonly guardIds: readonly string[];
  readonly nearby: readonly FallHazardNearby[];
  /** Open in the finished model, or only while it is built. */
  readonly timing: FallHazardTiming;
  /** A construction-only run: the stages it is open between and the later pieces that guard it. */
  readonly openWhile?: FallHazardOpenWhile;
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
  /** Set when it is a hazard at some time: in the finished model (`permanent`), or only until a later stage covers or guards it (`construction_only`). */
  readonly timing?: FallHazardTiming;
  readonly openWhile?: FallHazardOpenWhile;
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
  /** Length of its outline guarded in the finished model but open while it is built, mm. */
  readonly constructionOnlyMm: number;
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
    /** Construction stages were read (the model has some and `stages` was not false). */
    readonly stages: boolean;
    /** Present when `atStage` was supplied: the stage at which the model was evaluated. */
    readonly atStage?: FallHazardStageInfo;
  };
  /** Slabs and roofs whose edges were walked. */
  readonly checked: readonly string[];
  readonly surfaces: readonly FallHazardSurface[];
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
  /** Walked surfaces in no construction stage, when stages were read: their construction-only edges can't be told. */
  readonly unstaged: readonly string[];
  readonly summary: {
    /** All runs, permanent and construction-only, listed or not. */
    readonly runs: number;
    /** Unguarded length in the finished model (permanent runs), or total open length when `atStage` is set, and its parts with no guard and with a low one. */
    readonly unguardedMm: number;
    readonly noGuardMm: number;
    readonly lowGuardMm: number;
    readonly constructionOnlyRuns: number;
    readonly constructionOnlyMm: number;
    readonly openings: number;
    /** Openings that are a hazard in the finished model (or at `atStage`). */
    readonly openingHazards: number;
    readonly constructionOnlyOpenings: number;
    readonly smallOpenings: number;
  };
  readonly edges: readonly FallHazardEdge[];
  readonly openings: readonly FallHazardOpening[];
  /** Present when `byStage: true`: unguarded edges and openings at each construction stage in chronological order. */
  readonly stages?: readonly FallHazardStageSnapshot[];
  /** True when `maxItems` cut either list. */
  readonly truncated: boolean;
  readonly note: string;
}

export const FALL_HAZARD_NOTE = "A design review of what is modelled: edges and openings with a drop over the one supplied and no wall, parapet or railing as high as the guard height supplied. Construction-only edges come from the order of the construction stages, not from site records. It is not a code compliance check, a site safety plan or a safety certification.";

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
function surfaces(model: ModelState, spec: FallHazardSpec, clock: StageClock | null, notYet?: ReadonlySet<string>): { readonly list: Surface[]; readonly earlyDecks: ReadonlySet<string>; readonly skipped: { id: string; reason: string }[] } {
  const elements = model.elements;
  const skipped: { id: string; reason: string }[] = [];
  const wanted = spec.ids ? new Set(spec.ids) : null;
  const levels = spec.levelIds ? new Set(spec.levelIds) : null;
  if (wanted) {
    for (const id of [...wanted].sort()) {
      const el = Object.hasOwn(elements, id) ? elements[id] : undefined;
      if (!el) skipped.push({ id, reason: "No element has this id." });
      else if (notYet?.has(id)) continue;
      else if (el.kind === "part" && partIsSlab(elements, el)) continue; // listed with its reason below, on the same terms as the others
      else if (el.kind !== "slab" && String(el.kind) !== ROOF_KIND) skipped.push({ id, reason: `A ${String(el.kind)}: only slabs and roofs are walked.` });
    }
  }
  const roofs: { surface: Surface; box: ReturnType<typeof bounds>; maxUnderside: number }[] = [];
  const list: Surface[] = [];
  const records = recordsOfKinds(elements, ["slab", ROOF_KIND, "part"])
    .filter((el) => !notYet?.has(el.id) && (el.kind !== "part" || partIsSlab(elements, el)) && (!wanted || wanted.has(el.id)))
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
  // The first complete covering owns the finished walk. Keep the deck for
  // construction comparison only if it predates that covering.
  const earlyDecks = new Set<string>();
  const builtAt = (s: Surface) => clock?.stageOf(s.el.id)?.order ?? -Infinity;
  if (clock) roofs.sort((a, b) => builtAt(a.surface) - builtAt(b.surface));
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
    if (!notYet && clock?.stageOf(deck.el.id) && builtAt(deck) < builtAt(over.surface)) {
      earlyDecks.add(deck.el.id);
      return true;
    }
    skipped.push({ id: deck.el.id, reason: `Roof ${over.surface.el.id} is laid on it: the roof's edges are walked.` });
    return false;
  });
  return { list: walked, skipped, earlyDecks };
}

const isBad = (st: EdgeStation) => st.state === "low" || st.state === "missing";

/** A station that lacks a guard at some time: in the finished model, or only while the surface is built (then `st` is what stands there then). */
interface Open {
  readonly st: EdgeStation;
  readonly untilOrder?: number;
  readonly timing: FallHazardTiming;
  readonly laterIds: readonly string[];
}

/** Consecutive open stations, split where the timing or the guard state changes. */
function runsOf(stations: readonly (Open | null)[]): Open[][] {
  const runs: Open[][] = [];
  let cur: Open[] = [];
  for (const o of stations) {
    if (o && cur[0]?.timing === o.timing && cur[0].st.state === o.st.state && cur[0].untilOrder === o.untilOrder) {
      cur.push(o);
      continue;
    }
    if (cur.length > 0) runs.push(cur);
    cur = o ? [o] : [];
  }
  if (cur.length > 0) runs.push(cur);
  return runs;
}

/** Stages only add pieces. Find the first adequate protection, rather than
 * the last stage contributing to the tallest finished guard. */
function firstProtection(clock: StageClock, built: StageAt, at: (order: number) => readonly string[]): { order: number; ids: readonly string[] } | undefined {
  let low = 0, high = clock.orders.length - 1;
  let found;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const order = clock.orders[mid];
    if (order === undefined) break;
    const ids = order > built.order ? at(order) : [];
    if (ids.length) {
      found = { order, ids };
      high = mid - 1;
    } else low = mid + 1;
  }
  return found;
}

const protection = (st: EdgeStation) => st.state === "ok" ? st.guardIds : st.standIds ?? [];

/** All stages share station boundaries. Cache each intermediate walk once
 * per edge, even where different stations close at different times. */
function openStations(final: readonly EdgeStation[], clock: StageClock | null, built: StageAt | null, later: ReadonlySet<string>,
  scan: (notYet: ReadonlySet<string>) => readonly EdgeStation[], earlyDeck: boolean): (Open | null)[] {
  const walks = new Map<number, readonly EdgeStation[]>();
  const at = (order: number, stages: StageClock) => {
    if (order === stages.orders.at(-1)) return final;
    const cached = walks.get(order);
    if (cached) return cached;
    const stations = scan(stages.laterThan(order));
    walks.set(order, stations);
    return stations;
  };
  return final.map((st, i): Open | null => {
    if (isBad(st)) return earlyDeck ? null : { st, timing: "permanent", laterIds: [] };
    if (!clock || !built || !protection(st).some(id => later.has(id))) return null;
    const then = at(built.order, clock)[i];
    if (!then || !isBad(then)) return null;
    const closed = firstProtection(clock, built, order => {
      const probe = at(order, clock)[i];
      return probe ? protection(probe).filter(id => later.has(id)) : [];
    });
    return closed ? { st: then, timing: "construction_only", laterIds: closed.ids, untilOrder: closed.order } : null;
  });
}

type StageAt = FallHazardStageInfo;

interface StageClock {
  readonly stages: readonly StageAt[];
  readonly orders: readonly number[];
  /** Look up a construction stage by id. */
  stageById(id: string): StageAt | null;
  /** The stage an element is built in, or null. */
  stageOf(id: string): StageAt | null;
  /** Ids of every element in a stage ordered after `order`. */
  laterThan(order: number): ReadonlySet<string>;
}

function stageClock(model: ModelState): StageClock | null {
  const list = constructionStages(model.elements);
  if (list.length === 0) return null;
  const stages: StageAt[] = list.map((s) => ({
    id: String(s.id),
    name: s.stage.name,
    order: s.stage.order,
    ...(s.stage.plannedStart ? { plannedStart: s.stage.plannedStart } : {}),
    ...(s.stage.plannedFinish ? { plannedFinish: s.stage.plannedFinish } : {}),
  }));
  const byId = new Map<string, StageAt>(stages.map((s) => [s.id, s]));
  const members = stageMembersOf(model.elements);
  const cache = new Map<number, ReadonlySet<string>>();
  return {
    stages,
    orders: [...new Set(list.map(s => s.stage.order))].sort((a, b) => a - b),
    stageById: (id) => byId.get(id) ?? null,
    stageOf(id) {
      const el = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
      const stageId = el ? constructionStageIdOf(el) : null;
      return stageId === null ? null : (byId.get(stageId) ?? null);
    },
    laterThan(order) {
      const hit = cache.get(order);
      if (hit) return hit;
      const out = new Set<string>();
      for (const s of list) if (s.stage.order > order) for (const id of members.byStage.get(String(s.id)) ?? []) out.add(id);
      cache.set(order, out);
      return out;
    },
  };
}

/** The stages a construction-only run or opening is open between. */
function openWhile(clock: StageClock, from: StageAt, laterIds: readonly string[]): FallHazardOpenWhile | undefined {
  let until: StageAt | null = null;
  for (const id of laterIds) {
    const st = clock.stageOf(id);
    if (st && (!until || st.order > until.order)) until = st;
  }
  if (!until) return undefined;
  return { from: { id: from.id, name: from.name }, until: { id: until.id, name: until.name }, laterIds: [...new Set(laterIds)].sort() };
}

function nearbyOf(scene: CodeScene, surface: Surface, from: Vec2, to: Vec2, nearMm: number, notYet?: ReadonlySet<string>): FallHazardNearby[] {
  const box: Aabb = {
    min: { x: Math.min(from.x, to.x) - nearMm, y: Math.min(from.y, to.y) - nearMm, z: surface.minTop - 300 },
    max: { x: Math.max(from.x, to.x) + nearMm, y: Math.max(from.y, to.y) + nearMm, z: surface.maxTop + 600 },
  };
  const out: FallHazardNearby[] = [];
  for (const solid of scene.near(box)) {
    if (solid.kind !== "part" || notYet?.has(solid.id)) continue;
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

/**
 * What fills an opening at the walking surface, all the way across: a beam or
 * post through the centre is not a cover. Each convex piece is clipped to the
 * walking band and the union must cover the whole opening. `notYet` pieces
 * are left out.
 */
function coverOf(scene: CodeScene, self: ReadonlySet<string>, hole: readonly Vec2[], z: number, notYet: ReadonlySet<string>): string[] {
  if (!Number.isFinite(z)) return [];
  const b = bounds(hole);
  const pieces: { outline: Vec2[]; id: string }[] = [];
  const exact: { id: string; line: MeshLineReader }[] = [];
  const contributors = new Set<string>();
  for (const solid of scene.near({ min: { ...b.min, z: z - STAND_MM }, max: { ...b.max, z: z + STAND_MM } })) {
    if (self.has(solid.id) || notYet.has(solid.id) || solid.airy || solid.wall?.holes.length) continue;
    // Use the triangles of stored mesh parts, since a hull can bridge another opening.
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
  return exact.length ? sampledCover(hole, z, pieces, exact) : wholeCover(hole, pieces, contributors);
}

function positive(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isFinite(v) && v >= 0 ? v : fallback;
}

interface NormalizedBasis {
  readonly guardHeightMm: number;
  readonly minDropMm: number;
  readonly reachMm: number;
  readonly bandMm: number;
  readonly maxGapMm: number;
  readonly minOpeningMm: number;
  readonly nearMm?: number;
}

/**
 * Evaluate the model as built up through one construction stage: only surfaces, guards,
 * covers, parts and lower floors in stages at or before `target.order` (plus unstaged elements)
 * are present. Each open run or opening also reports whether a later stage eventually closes it.
 */
function evaluateAtStage(
  model: ModelState,
  spec: FallHazardSpec,
  basis: NormalizedBasis,
  maxItems: number,
  scene: CodeScene,
  clock: StageClock,
  target: StageAt,
  unread: readonly { readonly el: BimElement }[],
): { readonly snapshot: FallHazardStageSnapshot; readonly skipped: readonly { readonly id: string; readonly reason: string }[]; readonly unstaged: readonly string[] } {
  const notYet = clock.laterThan(target.order);
  const { list, skipped } = surfaces(model, spec, clock, notYet);
  for (const { el } of unread) {
    if (!notYet.has(el.id) && !skipped.some((s) => s.id === el.id)) {
      skipped.push({ id: el.id, reason: "Geometry unavailable. Review nearby guards and supporting surfaces manually." });
    }
  }
  const unstaged: string[] = [];
  const edges: FallHazardEdge[] = [];
  const openings: FallHazardOpening[] = [];
  const rows: FallHazardSurface[] = [];
  let noGuardMm = 0, lowGuardMm = 0, constructionOnlyMm = 0, constructionOnlyOpenings = 0, smallOpenings = 0;

  for (const surface of list) {
    const self = new Set<string>([surface.el.id]);
    const built = clock.stageOf(surface.el.id);
    if (!built) unstaged.push(surface.el.id);
    const fromStage = built ?? target;
    const smallHoles = new Set<number>();
    surface.rings.holes.forEach((h, i) => {
      const b = bounds(h);
      if (Math.min(b.max.x - b.min.x, b.max.y - b.min.y) < basis.minOpeningMm) smallHoles.add(i);
    });
    smallOpenings += smallHoles.size;
    const holeStations = new Map<number, EdgeStation[]>();
    const holeOpen = new Map<number, Open[]>();
    let dropEdgeMm = 0, guardedMm = 0, surfaceEarlyMm = 0;
    const guardIds = new Set<string>();

    for (const e of ringEdges(surface.rings)) {
      if (e.hole !== undefined && smallHoles.has(e.hole)) continue;
      const walkSpec = {
        a: e.a, b: e.b, out: e.out, walk: (s: number) => surface.walk(along(e, s)), walkRange: surface, self,
        requiredMm: basis.guardHeightMm, dropMm: basis.minDropMm, reachMm: basis.reachMm, bandMm: basis.bandMm, maxGapMm: basis.maxGapMm,
      };
      const stationsAt = scanEdgeStations(scene, { ...walkSpec, notYet }).filter((st) => Number.isFinite(st.z));
      let finalStations: readonly EdgeStation[] | null = null;
      const walks = new Map<number, readonly EdgeStation[]>();
      const atOrder = (order: number) => {
        if (order === clock.orders.at(-1)) {
          if (!finalStations) finalStations = scanEdgeStations(scene, walkSpec).filter((st) => Number.isFinite(st.z));
          return finalStations;
        }
        const hit = walks.get(order);
        if (hit) return hit;
        const scanned = scanEdgeStations(scene, { ...walkSpec, notYet: clock.laterThan(order) }).filter((st) => Number.isFinite(st.z));
        walks.set(order, scanned);
        return scanned;
      };
      const open: (Open | null)[] = stationsAt.map((st, i): Open | null => {
        if (!isBad(st)) return null;
        if (notYet.size === 0) return { st, timing: "permanent", laterIds: [] };
        if (!finalStations) finalStations = scanEdgeStations(scene, walkSpec).filter((st2) => Number.isFinite(st2.z));
        const stFinal = finalStations[i];
        if (!stFinal || isBad(stFinal)) return { st, timing: "permanent", laterIds: [] };
        const closed = firstProtection(clock, target, (order) => {
          const probe = atOrder(order)[i];
          return probe ? protection(probe).filter((id) => notYet.has(id)) : [];
        });
        return closed ? { st, timing: "construction_only", laterIds: closed.ids, untilOrder: closed.order } : { st, timing: "permanent", laterIds: [] };
      });

      for (const st of stationsAt) {
        if (st.state === "clear") continue;
        dropEdgeMm += 2 * st.halfMm;
        if (st.state !== "ok") continue;
        guardedMm += 2 * st.halfMm;
        for (const id of st.guardIds) guardIds.add(id);
      }
      if (e.hole !== undefined) {
        holeStations.set(e.hole, [...(holeStations.get(e.hole) ?? []), ...stationsAt]);
        holeOpen.set(e.hole, [...(holeOpen.get(e.hole) ?? []), ...open.filter((o): o is Open => o !== null)]);
        continue;
      }
      for (const run of runsOf(open)) {
        const first = run[0]?.st, last = run[run.length - 1]?.st;
        if (!first || !last) continue;
        const from = along(e, first.s - first.halfMm), to = along(e, last.s + last.halfMm);
        const lengthMm = last.s + last.halfMm - (first.s - first.halfMm);
        const mid = along(e, (first.s - first.halfMm + last.s + last.halfMm) / 2);
        const z = surface.walk(mid);
        const low = first.state === "low";
        const timing = run[0]?.timing ?? "permanent";
        const during = timing === "construction_only" ? openWhile(clock, fromStage, run.flatMap((o) => o.laterIds)) : undefined;
        if (low) lowGuardMm += lengthMm;
        else noGuardMm += lengthMm;
        if (timing === "construction_only") {
          constructionOnlyMm += lengthMm;
          surfaceEarlyMm += lengthMm;
        }
        edges.push({
          tag: "",
          surfaceId: surface.el.id, surfaceKind: surface.kind, levelId: surface.levelId,
          edge: e.index + 1, from: pt(from), to: pt(to), lengthMm: Math.round(lengthMm),
          dropMm: Math.round(Math.max(...run.map((o) => o.st.dropMm))),
          elevationMm: Math.round(z),
          guard: low ? "low" : "none",
          ...(low ? { guardMm: Math.round(Math.min(...run.map((o) => o.st.guardMm))) } : {}),
          guardIds: [...new Set(run.flatMap((o) => o.st.guardIds))].sort(),
          nearby: basis.nearMm !== undefined ? nearbyOf(scene, surface, from, to, basis.nearMm, notYet) : [],
          timing,
          ...(during ? { openWhile: during } : {}),
        });
      }
    }

    rows.push({
      id: surface.el.id, kind: surface.kind, levelId: surface.levelId,
      dropEdgeMm: Math.round(dropEdgeMm), guardedMm: Math.round(guardedMm), unguardedMm: Math.round(dropEdgeMm - guardedMm),
      constructionOnlyMm: Math.round(surfaceEarlyMm), guardIds: [...guardIds].sort(),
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
      const coverIds = coverOf(scene, self, hole, z, notYet);
      const guarded = needed.length === 0 ? "not_needed" : ok.length === needed.length ? "all" : ok.length > 0 ? "partly" : "none";
      const hazard = needed.length > 0 && coverIds.length === 0 && guarded !== "all";
      let during: FallHazardOpenWhile | undefined;
      if (hazard && notYet.size > 0) {
        const finalCover = coverOf(scene, self, hole, z, new Set());
        const openAt = holeOpen.get(i) ?? [];
        const allClosedByGuard = openAt.length > 0 && openAt.every((o) => o.timing === "construction_only");
        const cover = finalCover.length > 0
          ? firstProtection(clock, target, (order) => coverOf(scene, self, hole, z, clock.laterThan(order)).filter((id) => notYet.has(id)))
          : undefined;
        const guardedAt = allClosedByGuard ? Math.max(...openAt.map((o) => o.untilOrder ?? -Infinity)) : Infinity;
        if (cover || allClosedByGuard) {
          const ids = cover && cover.order <= guardedAt ? cover.ids : openAt.flatMap((o) => o.laterIds);
          during = openWhile(clock, fromStage, ids);
        }
      }
      if (during) constructionOnlyOpenings++;
      openings.push({
        tag: "",
        surfaceId: surface.el.id, surfaceKind: surface.kind, levelId: surface.levelId, opening: i + 1,
        center: pt(center), widthMm: Math.round(b.max.x - b.min.x), depthMm: Math.round(b.max.y - b.min.y),
        areaM2: Math.round(ringArea(hole) / 1e3) / 1e3,
        dropMm: Math.round(Math.max(0, ...stations.map((st) => st.dropMm))),
        covered: coverIds.length > 0, coverIds,
        guarded, unguardedMm: Math.round(unguardedMm),
        hazard,
        ...(hazard ? (during ? { timing: "construction_only" as const, openWhile: during } : { timing: "permanent" as const }) : {}),
      });
    });
  }

  const shownEdges = edges.slice(0, maxItems).map((e, i) => ({ ...e, tag: `FH-${i + 1}` }));
  const shownOpenings = openings.slice(0, maxItems).map((o, i) => ({ ...o, tag: `FO-${i + 1}` }));
  return {
    snapshot: {
      stage: target,
      checked: list.map((s) => s.el.id),
      surfaces: rows,
      summary: {
        runs: edges.length,
        unguardedMm: Math.round(noGuardMm + lowGuardMm),
        noGuardMm: Math.round(noGuardMm),
        lowGuardMm: Math.round(lowGuardMm),
        constructionOnlyRuns: edges.filter((e) => e.timing === "construction_only").length,
        constructionOnlyMm: Math.round(constructionOnlyMm),
        openings: openings.length,
        openingHazards: openings.filter((o) => o.hazard).length,
        constructionOnlyOpenings,
        smallOpenings,
      },
      edges: shownEdges,
      openings: shownOpenings,
      truncated: edges.length > maxItems || openings.length > maxItems,
    },
    skipped,
    unstaged,
  };
}

/** Walk the chosen slabs and roofs and report their unguarded edges and their openings. */
export function fallHazards(model: ModelState, spec: FallHazardSpec, provided?: CodeScene): FallHazardReport {
  if (!Number.isFinite(spec.guardHeightMm) || spec.guardHeightMm <= 0) throw new Error("Supply a guard height above zero.");
  if (!Number.isFinite(spec.minDropMm) || spec.minDropMm < 0) throw new Error("Supply a drop of zero or more.");
  if (spec.byStage && spec.atStage !== undefined) throw new Error("Supply either byStage or atStage, not both.");
  if (spec.stages === false && (spec.byStage || spec.atStage !== undefined)) throw new Error("byStage and atStage require construction stages (do not set stages: false).");
  const basis: NormalizedBasis = {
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
  const clock = spec.stages === false ? null : stageClock(model);
  if (spec.atStage !== undefined) {
    const target = clock?.stageById(spec.atStage) ?? null;
    if (!clock || !target) {
      const names = clock?.stages.map((s) => `${s.name} (${s.id})`).join(", ");
      throw new Error(names ? `No construction stage has id "${spec.atStage}". Stages: ${names}.` : `No construction stages exist in this model (requested "${spec.atStage}").`);
    }
    const { snapshot, skipped, unstaged } = evaluateAtStage(model, spec, basis, maxItems, scene, clock, target, unread);
    return {
      basis: { ...basis, stages: true, atStage: target },
      checked: snapshot.checked,
      surfaces: snapshot.surfaces,
      skipped,
      unstaged,
      summary: snapshot.summary,
      edges: snapshot.edges,
      openings: snapshot.openings,
      truncated: snapshot.truncated,
      note: FALL_HAZARD_NOTE,
    };
  }
  const { list, skipped, earlyDecks } = surfaces(model, spec, clock);
  for (const { el } of unread) {
    if (!skipped.some(s => s.id === el.id)) skipped.push({ id: el.id, reason: "Geometry unavailable. Review nearby guards and supporting surfaces manually." });
  }
  const unstaged: string[] = [];
  const edges: FallHazardEdge[] = [];
  const openings: FallHazardOpening[] = [];
  const rows: FallHazardSurface[] = [];
  let noGuardMm = 0, lowGuardMm = 0, constructionOnlyMm = 0, constructionOnlyOpenings = 0, smallOpenings = 0;
  for (const surface of list) {
    const self = new Set<string>([surface.el.id]);
    const built = clock?.stageOf(surface.el.id) ?? null;
    if (clock && !built) unstaged.push(surface.el.id);
    const later: ReadonlySet<string> = clock && built ? clock.laterThan(built.order) : new Set();
    const smallHoles = new Set<number>();
    surface.rings.holes.forEach((h, i) => {
      const b = bounds(h);
      if (Math.min(b.max.x - b.min.x, b.max.y - b.min.y) < basis.minOpeningMm) smallHoles.add(i);
    });
    const earlyDeck = earlyDecks.has(surface.el.id);
    if (!earlyDeck) smallOpenings += smallHoles.size;
    const holeStations = new Map<number, EdgeStation[]>();
    // The same, walked as the hole stands while the surface is built; absent when no later piece guards it.
    const holeEarly = new Map<number, Open[]>();
    let dropEdgeMm = 0, guardedMm = 0, surfaceEarlyMm = 0;
    const guardIds = new Set<string>();
    for (const e of ringEdges(surface.rings)) {
      if (e.hole !== undefined && smallHoles.has(e.hole)) continue;
      const walkSpec = {
        a: e.a, b: e.b, out: e.out, walk: (s: number) => surface.walk(along(e, s)), walkRange: surface, self,
        requiredMm: basis.guardHeightMm, dropMm: basis.minDropMm, reachMm: basis.reachMm, bandMm: basis.bandMm, maxGapMm: basis.maxGapMm,
      };
      const stations = scanEdgeStations(scene, walkSpec).filter((st) => Number.isFinite(st.z));
      const open = openStations(stations, clock, built, later, notYet =>
        scanEdgeStations(scene, { ...walkSpec, notYet }).filter(st => Number.isFinite(st.z)), earlyDeck);
      if (!earlyDeck) for (const st of stations) {
        if (st.state === "clear") continue;
        dropEdgeMm += 2 * st.halfMm;
        if (st.state !== "ok") continue;
        guardedMm += 2 * st.halfMm;
        for (const id of st.guardIds) guardIds.add(id);
      }
      if (e.hole !== undefined) {
        holeStations.set(e.hole, [...(holeStations.get(e.hole) ?? []), ...stations]);
        holeEarly.set(e.hole, [...(holeEarly.get(e.hole) ?? []), ...open.filter((o): o is Open => o?.timing === "construction_only")]);
        continue;
      }
      for (const run of runsOf(open)) {
        const first = run[0]?.st, last = run[run.length - 1]?.st;
        if (!first || !last) continue;
        const from = along(e, first.s - first.halfMm), to = along(e, last.s + last.halfMm);
        const lengthMm = last.s + last.halfMm - (first.s - first.halfMm);
        const mid = along(e, (first.s - first.halfMm + last.s + last.halfMm) / 2);
        const z = surface.walk(mid);
        const low = first.state === "low";
        const timing = run[0]?.timing ?? "permanent";
        const during = timing === "construction_only" && clock && built ? openWhile(clock, built, run.flatMap((o) => o.laterIds)) : undefined;
        if (timing === "construction_only") {
          constructionOnlyMm += lengthMm;
          surfaceEarlyMm += lengthMm;
        } else if (low) lowGuardMm += lengthMm;
        else noGuardMm += lengthMm;
        edges.push({
          tag: "",
          surfaceId: surface.el.id, surfaceKind: surface.kind, levelId: surface.levelId,
          edge: e.index + 1, from: pt(from), to: pt(to), lengthMm: Math.round(lengthMm),
          dropMm: Math.round(Math.max(...run.map((o) => o.st.dropMm))),
          elevationMm: Math.round(z),
          guard: low ? "low" : "none",
          ...(low ? { guardMm: Math.round(Math.min(...run.map((o) => o.st.guardMm))) } : {}),
          guardIds: [...new Set(run.flatMap((o) => o.st.guardIds))].sort(),
          nearby: basis.nearMm !== undefined ? nearbyOf(scene, surface, from, to, basis.nearMm) : [],
          timing,
          ...(during ? { openWhile: during } : {}),
        });
      }
    }
    rows.push({
      id: surface.el.id, kind: surface.kind, levelId: surface.levelId,
      dropEdgeMm: Math.round(dropEdgeMm), guardedMm: Math.round(guardedMm), unguardedMm: Math.round(dropEdgeMm - guardedMm),
      constructionOnlyMm: Math.round(surfaceEarlyMm), guardIds: [...guardIds].sort(),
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
      const coverIds = coverOf(scene, self, hole, z, new Set());
      const guarded = needed.length === 0 ? "not_needed" : ok.length === needed.length ? "all" : ok.length > 0 ? "partly" : "none";
      const hazard = needed.length > 0 && coverIds.length === 0 && guarded !== "all";
      // Not a hazard when finished: is it one while the surface is built, before a later cover, floor or guard?
      let during: FallHazardOpenWhile | undefined;
      const openedThen = holeEarly.get(i) ?? [];
      if (!hazard && clock && built && (needed.length > 0 || openedThen.length > 0)) {
        const coveredThen = coverIds.length > 0 && coverOf(scene, self, hole, z, later).length > 0;
        const perimeterSafe = guarded === "all" || guarded === "not_needed";
        if (!coveredThen && !(perimeterSafe && openedThen.length === 0)) {
          // Either a complete cover or protection at every station closes
          // an opening. A later redundant plate must not extend the exposure.
          const cover = coverIds.length ? firstProtection(clock, built, order =>
            coverOf(scene, self, hole, z, clock.laterThan(order)).filter(id => later.has(id))) : undefined;
          const guardedAt = perimeterSafe ? Math.max(...openedThen.map(o => o.untilOrder ?? -Infinity)) : Infinity;
          const ids = cover && cover.order <= guardedAt ? cover.ids : openedThen.flatMap(o => o.laterIds);
          during = openWhile(clock, built, ids);
        }
      }
      if (earlyDeck && !during) return;
      if (during) constructionOnlyOpenings++;
      openings.push({
        tag: "",
        surfaceId: surface.el.id, surfaceKind: surface.kind, levelId: surface.levelId, opening: i + 1,
        center: pt(center), widthMm: Math.round(b.max.x - b.min.x), depthMm: Math.round(b.max.y - b.min.y),
        areaM2: Math.round(ringArea(hole) / 1e3) / 1e3,
        dropMm: Math.round(Math.max(0, ...stations.map((st) => st.dropMm))),
        covered: coverIds.length > 0, coverIds,
        guarded, unguardedMm: Math.round(unguardedMm),
        hazard,
        ...(hazard ? { timing: "permanent" as const } : during ? { timing: "construction_only" as const, openWhile: during } : {}),
      });
    });
  }
  const shownEdges = edges.slice(0, maxItems).map((e, i) => ({ ...e, tag: `FH-${i + 1}` }));
  const shownOpenings = openings.slice(0, maxItems).map((o, i) => ({ ...o, tag: `FO-${i + 1}` }));
  const stageSnapshots = spec.byStage
    ? (clock ? clock.stages.map((st) => evaluateAtStage(model, spec, basis, maxItems, scene, clock, st, unread).snapshot) : [])
    : undefined;
  return {
    basis: { ...basis, stages: clock !== null },
    checked: list.map((s) => s.el.id),
    surfaces: rows,
    skipped,
    unstaged,
    summary: {
      runs: edges.length,
      unguardedMm: Math.round(noGuardMm + lowGuardMm),
      noGuardMm: Math.round(noGuardMm),
      lowGuardMm: Math.round(lowGuardMm),
      constructionOnlyRuns: edges.filter((e) => e.timing === "construction_only").length,
      constructionOnlyMm: Math.round(constructionOnlyMm),
      openings: openings.length,
      openingHazards: openings.filter((o) => o.hazard).length,
      constructionOnlyOpenings,
      smallOpenings,
    },
    edges: shownEdges,
    openings: shownOpenings,
    ...(stageSnapshots !== undefined ? { stages: stageSnapshots } : {}),
    truncated: edges.length > maxItems || openings.length > maxItems,
    note: FALL_HAZARD_NOTE,
  };
}
