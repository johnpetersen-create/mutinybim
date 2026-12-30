// SPDX-License-Identifier: Apache-2.0
import { isConvexRing, planHostHoles, polygonBounds, recordsOfKinds, signedPolygonArea, tiltedZ, type BimElement, type Vec2 } from "@permitzip/bim-kernel";
import { asRoof, outsideRings, ROOF_KIND, roofFacets, type RoofFacet, type RoofRecord } from "./kinds";

/**
 * Ridge, hip, valley, eave and rake lengths of a roof, read from the faces its body is drawn as. Each roof is
 * measured alone: where two roofs meet, the model holds no line, so none is reported.
 */

type Elements = Readonly<Record<string, BimElement>>;

export type RoofEdgeKind =
  /** Level line where both faces rise to it. */
  | "ridge"
  /** Sloping line where both faces rise to it. */
  | "hip"
  /** Line where both faces fall to it. */
  | "valley"
  /** Level outside edge at the foot of a slope. */
  | "eave"
  /** Outside edge that runs straight up the slope. */
  | "rake"
  /** Level outside edge at the head of a slope: a shed roof's high side. */
  | "high_edge"
  /** Outside edge of a face with no slope. */
  | "flat_edge";

export type RoofEdgeUnclassifiedReason =
  /** The slope changes across the line, but water crosses it: neither a ridge nor a valley. */
  | "pitch_change"
  /** The two faces are at different heights along the line. */
  | "step"
  /** An outside edge at an angle to the slope: neither an eave nor a rake. */
  | "skew_edge";

export interface RoofEdge {
  /** Null when the edge fits none of the kinds: see `reason`. */
  readonly kind: RoofEdgeKind | null;
  readonly reason?: RoofEdgeUnclassifiedReason;
  /** Length along the slope, less openings, mm. Null at a step: its two faces can slope differently along it, so it has no one length up the slope. */
  readonly lengthMm: number | null;
  /** The same edge in plan, less openings, mm. */
  readonly planLengthMm: number;
  /** Slope length the roof's openings take out, mm. Null at a step. */
  readonly openingsMm: number | null;
  /** The edge's ends in plan, before openings. */
  readonly start: Vec2;
  readonly end: Vec2;
}

export type RoofNotMeasuredReason =
  | "not_found"
  | "not_a_roof"
  /** Its record has no outline or thickness that can be read. */
  | "unreadable"
  /** Its faces don't cover its outline exactly (a gable or hip on an L-shaped outline, zones that overlap or leave a gap). */
  | "faces_miss_outline"
  /** Set as a gable or hip, with no slope to draw it from. */
  | "no_slope";

export interface RoofEdgeSet {
  readonly roofId: string;
  readonly edges: readonly RoofEdge[];
  /** Total slope length by kind, less openings, mm. Kinds the roof has none of are 0. */
  readonly totalsMm: Readonly<Record<RoofEdgeKind, number>>;
  /** Slope length of the edges with no kind, less openings, mm. Steps aren't in it. */
  readonly unclassifiedMm: number;
  /** Plan length of the steps, less openings, mm. */
  readonly stepPlanMm: number;
  /** Other roofs over the same part of the plan, at any height. Where they meet this one, lines between them are not measured. */
  readonly roofsNearby: readonly string[];
}

export interface RoofEdgeTakeoff {
  readonly roofs: readonly RoofEdgeSet[];
  readonly notMeasured: readonly { readonly roofId: string; readonly reason: RoofNotMeasuredReason }[];
}

const isRoof = (el: BimElement): boolean => (el.kind as string) === ROOF_KIND;

/** Points this close are one, mm. */
const SAME_MM = 1;
/** A slope below this is level (1 in 10,000). */
const LEVEL = 1e-4;
/** An edge within 1° of level, or of straight up the slope, is taken as that. */
const SIN_1_DEG = Math.sin(Math.PI / 180);

interface FaceEdge {
  readonly face: number;
  readonly facet: RoofFacet;
  readonly a: Vec2;
  readonly len: number;
  /** Along the edge, face on its left. */
  readonly u: Vec2;
}

const heightAt = (f: RoofFacet, p: Vec2): number => tiltedZ(f.aboveMm ?? 0, { at: f.low, rise: f.rise }, p);
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const pointAt = (e: FaceEdge, s: number): Vec2 => ({ x: e.a.x + e.u.x * s, y: e.a.y + e.u.y * s });

function faceEdges(facets: readonly RoofFacet[]): FaceEdge[] {
  return facets.flatMap((facet, face) => {
    const ring = signedPolygonArea(facet.outline) < 0 ? [...facet.outline].reverse() : facet.outline;
    return ring.flatMap((a, i) => {
      const b = ring[(i + 1) % ring.length] ?? a;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      return len < SAME_MM ? [] : [{ face, facet, a, len, u: { x: (b.x - a.x) / len, y: (b.y - a.y) / len } }];
    });
  });
}

/** The stretch of `e`, in mm along it, that runs back along `o`. Null when they don't share one. */
function sharedStretch(e: FaceEdge, o: FaceEdge): readonly [number, number] | null {
  if (dot(e.u, o.u) > 0) return null;
  const local = (p: Vec2): Vec2 => {
    const d = { x: p.x - e.a.x, y: p.y - e.a.y };
    return { x: dot(d, e.u), y: e.u.x * d.y - e.u.y * d.x };
  };
  const [p, q] = [local(o.a), local(pointAt(o, o.len))];
  if (Math.abs(p.y) > SAME_MM || Math.abs(q.y) > SAME_MM) return null;
  const from = Math.max(0, Math.min(p.x, q.x));
  const to = Math.min(e.len, Math.max(p.x, q.x));
  return to - from < SAME_MM ? null : [from, to];
}

type Label = Pick<RoofEdge, "kind" | "reason">;

/** How steeply a face rises toward one of its edges, going out across it. */
const riseToEdge = (e: FaceEdge): number => dot(e.facet.rise, { x: e.u.y, y: -e.u.x });

/** A line between two faces. Null when they are one plane, so there is no line. */
function seamLabel(e: FaceEdge, o: FaceEdge, from: Vec2, to: Vec2, riseAlong: number): Label | null {
  const apart = Math.max(Math.abs(heightAt(e.facet, from) - heightAt(o.facet, from)), Math.abs(heightAt(e.facet, to) - heightAt(o.facet, to)));
  if (apart > SAME_MM) return { kind: null, reason: "step" };
  const [here, there] = [riseToEdge(e), riseToEdge(o)];
  if (Math.abs(here + there) <= LEVEL) return null;
  if (here > LEVEL && there > LEVEL) return { kind: Math.abs(riseAlong) <= LEVEL ? "ridge" : "hip" };
  if (here < -LEVEL && there < -LEVEL) return { kind: "valley" };
  return { kind: null, reason: "pitch_change" };
}

function outsideLabel(e: FaceEdge): Label {
  const slope = Math.hypot(e.facet.rise.x, e.facet.rise.y);
  if (slope <= LEVEL) return { kind: "flat_edge" };
  const [along, across] = [Math.abs(dot(e.facet.rise, e.u)) / slope, riseToEdge(e) / slope];
  if (along <= SIN_1_DEG) return { kind: across < 0 ? "eave" : "high_edge" };
  if (Math.abs(across) <= SIN_1_DEG) return { kind: "rake" };
  return { kind: null, reason: "skew_edge" };
}

/** The parts of an edge no stretch covers. */
function uncovered(len: number, stretches: readonly (readonly [number, number])[]): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  for (const [a, b] of [...[...stretches].sort((x, y) => x[0] - y[0]), [len, len] as const]) {
    if (a - from >= SAME_MM) out.push([from, a]);
    from = Math.max(from, b);
  }
  return out;
}

function edgesOf(facets: readonly RoofFacet[], holes: readonly (readonly Vec2[])[]): RoofEdge[] {
  const all = faceEdges(facets);
  const out: RoofEdge[] = [];
  const add = (e: FaceEdge, [from, to]: readonly [number, number], label: Label, riseAlong = dot(e.facet.rise, e.u)): void => {
    const [start, end] = [pointAt(e, from), pointAt(e, to)];
    const planLengthMm = outsideRings(start, end, holes).reduce((sum, [p, q]) => sum + Math.hypot(q.x - p.x, q.y - p.y), 0);
    // Two faces that meet slope alike along their line. At a step they need not, and neither one's slope is the edge's.
    const perPlan = label.reason === "step" ? null : Math.hypot(1, riseAlong);
    const alongSlope = (planMm: number): number | null => (perPlan === null ? null : planMm * perPlan);
    out.push({ ...label, lengthMm: alongSlope(planLengthMm), planLengthMm, openingsMm: alongSlope(Math.max(0, to - from - planLengthMm)), start, end });
  };
  all.forEach((e, i) => {
    const shared: (readonly [number, number])[] = [];
    all.forEach((o, j) => {
      const stretch = o.face === e.face ? null : sharedStretch(e, o);
      if (!stretch) return;
      shared.push(stretch);
      if (j < i) return;
      // Joined planes can differ slightly within the zone tolerance. Use the mean
      // slope along their common line for both its classification and its length.
      const riseAlong = (dot(e.facet.rise, e.u) + dot(o.facet.rise, e.u)) / 2;
      const label = seamLabel(e, o, pointAt(e, stretch[0]), pointAt(e, stretch[1]), riseAlong);
      if (label) add(e, stretch, label, riseAlong);
    });
    for (const stretch of uncovered(e.len, shared)) add(e, stretch, outsideLabel(e));
  });
  return out;
}

/** The faces of a roof, or why they can't stand for it. */
function facesOf(roof: RoofRecord): readonly RoofFacet[] | RoofNotMeasuredReason {
  if (!roof.zones && (roof.form === "gable" || roof.form === "hip")) {
    if (!roof.slope || roof.slope.rise === 0) return "no_slope";
    // The gable uses the hull and the hip uses the bounding box. A narrow notch
    // can lose long edges even if its area is below the comparison tolerance.
    if (!isConvexRing(roof.outline)) return "faces_miss_outline";
  }
  const facets = roofFacets(roof).filter((f) => f.outline.length >= 3);
  const outline = Math.abs(signedPolygonArea(roof.outline));
  const faces = facets.reduce((sum, f) => sum + Math.abs(signedPolygonArea(f.outline)), 0);
  return outline > 0 && Math.abs(faces - outline) <= outline * 1e-4 ? facets : "faces_miss_outline";
}

/** The edges of the given roofs, or of every roof, in id order. */
export function roofEdgeTakeoff(elements: Elements, roofIds?: readonly string[]): RoofEdgeTakeoff {
  const records = recordsOfKinds(elements, [ROOF_KIND]);
  const everyRoof = records.flatMap((el) => {
    const roof = asRoof(el);
    const box = roof && roof.outline.length >= 3 ? polygonBounds(roof.outline) : null;
    return roof && box ? [{ id: String(el.id), roof, box }] : [];
  });
  const byId = new Map(everyRoof.map((r) => [r.id, r]));
  const ids = roofIds ? [...new Set(roofIds)] : records.map((el) => String(el.id));
  const roofs: RoofEdgeSet[] = [];
  const notMeasured: { roofId: string; reason: RoofNotMeasuredReason }[] = [];
  for (const roofId of ids.sort()) {
    const el = elements[roofId];
    if (!el || !isRoof(el)) {
      notMeasured.push({ roofId, reason: el ? "not_a_roof" : "not_found" });
      continue;
    }
    const entry = byId.get(roofId);
    const faces = entry ? facesOf(entry.roof) : "unreadable";
    if (!entry || typeof faces === "string") {
      notMeasured.push({ roofId, reason: typeof faces === "string" ? faces : "unreadable" });
      continue;
    }
    const edges = edgesOf(faces, planHostHoles(elements, el));
    const totalsMm: Record<RoofEdgeKind, number> = { ridge: 0, hip: 0, valley: 0, eave: 0, rake: 0, high_edge: 0, flat_edge: 0 };
    let unclassifiedMm = 0;
    let stepPlanMm = 0;
    for (const edge of edges) {
      if (edge.lengthMm === null) stepPlanMm += edge.planLengthMm;
      else if (edge.kind) totalsMm[edge.kind] += edge.lengthMm;
      else unclassifiedMm += edge.lengthMm;
    }
    const { min, max } = entry.box;
    const roofsNearby = everyRoof.filter(({ id, box }) => id !== roofId && box.min.x <= max.x && box.max.x >= min.x && box.min.y <= max.y && box.max.y >= min.y).map((r) => r.id).sort();
    roofs.push({ roofId, edges, totalsMm, unclassifiedMm, stepPlanMm, roofsNearby });
  }
  return { roofs, notMeasured };
}
