import {
  clipPolygonToConvex, componentBaseMm, componentHeightMm, componentPlanOutline, convexHull2D, distanceToOutline, elementValues,
  expectsBody, keepsOwnHeight, levelOf, outlineGeometry, pointInOutline, querySurfaceElevation, roundBore, runSizeSchema, sightBodyOf, sizeHeight, sizeWidth, storedComponentHeightMm,
  type BimElement, type ModelState, type Point3, type SightBody, type Vec2,
} from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, standardPlantCategory } from "./site-layout";
import { GRADING_SURFACE_KIND } from "./surfaces";

/**
 * What stands in a clear-vision triangle at a corner. The caller gives the triangle, the height band and where they
 * come from: this knows no ordinance, no driver's eye and no stopping distance. Bodies are the ones the sightlines
 * read. A plant's stored height and mature spread are tried too. They can only say it may intrude, since a crown
 * isn't a solid cylinder.
 */

const FT_MM = 304.8;
/** A body this close to the triangle's edge, or to the band's, only touches it, mm. */
const TOUCH_MM = 1;
/** The ground is read at this many steps along each edge, and each way across an overlap. */
const GROUND_STEPS = 12;

const mmValue = z.number().finite().min(-1e9).max(1e9);
const point = z.strictObject({ xMm: mmValue, yMm: mmValue });
const clearVisionInput = z.strictObject({
  corner: point,
  ends: z.tuple([point, point]),
  band: z.strictObject({ bottomMm: mmValue, topMm: mmValue }),
  above: z.union([z.strictObject({ elevationMm: mmValue }), z.strictObject({ surfaceId: z.string().min(1) })]),
  basis: z.string().trim().min(1, "say where the triangle and the band come from").max(500),
  ignore: z.array(z.string().min(1)).max(5000).optional(),
});
export type ClearVisionQuery = z.infer<typeof clearVisionInput>;

export interface ClearVisionFinding {
  readonly id: string;
  readonly kind: string;
  readonly mark: string | null;
  /** `intrudes`: its modeled body is in the band inside the triangle. `may_intrude`: a plant's stored size is. */
  readonly status: "intrudes" | "may_intrude";
  readonly from: "body" | "plant_size" | "ground";
  /** The lowest and highest of it found in the band, mm above the ground there. */
  readonly inBandMm: { readonly bottom: number; readonly top: number };
  /** True when it also stands partly outside the triangle. */
  readonly crossesEdge: boolean;
  /** A place inside the triangle where it is in the band, or the nearest one looked at. */
  readonly at: { readonly xMm: number; readonly yMm: number };
  /** A phase in the model takes it out. */
  readonly demolished: boolean;
}

export type ClearVisionGap =
  /** Its height isn't modeled or stored. */
  | "no_height"
  /** A plant tall enough to reach the band with no stored mature spread. */
  | "no_spread"
  /** One element stands for several plants tall enough to reach the band, and where each stands isn't known. */
  | "several_plants"
  /** The surface doesn't cover all of the ground under it. */
  | "no_ground";

export interface ClearVisionReview {
  /** `clear` only when nothing was found in the band and nothing over the triangle was left undecided. */
  readonly status: "clear" | "intrusions" | "unresolved";
  readonly basis: string;
  readonly triangleMm: readonly { readonly xMm: number; readonly yMm: number }[];
  readonly bandMm: { readonly bottom: number; readonly top: number };
  readonly findings: readonly ClearVisionFinding[];
  readonly unassessed: readonly { readonly id: string; readonly kind: string; readonly mark: string | null; readonly reason: ClearVisionGap }[];
  /** Elements whose body couldn't be read, wherever they stand, except a fitting with no shape too far from the triangle for its size to reach it. */
  readonly unread: readonly string[];
  /** Standard trees and shrubs standing outside the triangle with no stored spread, so whether they reach in isn't known. They don't change the status. */
  readonly outsideNoSpread: readonly string[];
  readonly ignored: readonly string[];
}

interface Hit { readonly at: Vec2; readonly bottom: number; readonly top: number }
interface Seen { readonly over: boolean; readonly hit: Hit | null; readonly noGround: boolean }
const NOTHING: Seen = { over: false, hit: null, noGround: false };

const markOf = (el: BimElement): string | null => ("mark" in el && typeof el.mark === "string" && el.mark !== "" ? el.mark : null);
const mm = (v: number): number => Math.round(v * 10) / 10;
const join = (a: Seen, b: Seen): Seen => ({
  over: a.over || b.over, noGround: a.noGround || b.noGround,
  hit: a.hit && b.hit ? { at: a.hit.at, bottom: Math.min(a.hit.bottom, b.hit.bottom), top: Math.max(a.hit.top, b.hit.top) } : a.hit ?? b.hit,
});

/** Points along a ring's edges, corners included. */
function alongEdges<P extends Vec2>(ring: readonly P[], between: (a: P, b: P, t: number) => P): P[] {
  return ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length] ?? a;
    return Array.from({ length: GROUND_STEPS }, (_, k) => between(a, b, k / GROUND_STEPS));
  });
}
const between2 = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const between3 = (a: Point3, b: Point3, t: number): Point3 => ({ ...between2(a, b, t), z: a.z + (b.z - a.z) * t });

/** Points over a plan overlap: its edges, its middle and a grid across it. */
function pointsOver(ring: readonly Vec2[]): Vec2[] {
  const xs = ring.map((p) => p.x);
  const ys = ring.map((p) => p.y);
  const lo = { x: Math.min(...xs), y: Math.min(...ys) };
  const hi = { x: Math.max(...xs), y: Math.max(...ys) };
  const out = alongEdges(ring, between2);
  out.push({ x: xs.reduce((a, b) => a + b, 0) / xs.length, y: ys.reduce((a, b) => a + b, 0) / ys.length });
  for (let i = 1; i < GROUND_STEPS; i++) for (let j = 1; j < GROUND_STEPS; j++) {
    const p = { x: lo.x + ((hi.x - lo.x) * i) / GROUND_STEPS, y: lo.y + ((hi.y - lo.y) * j) / GROUND_STEPS };
    if (pointInOutline(p, ring)) out.push(p);
  }
  return out;
}

/** Whether a plan point is in or on a prism that may be concave or have holes. */
function onPrism(p: Vec2, prism: Pick<SightBody["prisms"][number], "outline" | "holes">): boolean {
  if (!pointInOutline(p, prism.outline) && distanceToOutline(p, prism.outline) > TOUCH_MM) return false;
  return !prism.holes.some((h) => pointInOutline(p, h) && distanceToOutline(p, h) > TOUCH_MM);
}

/** The part of a triangle in space that is over a convex counter-clockwise outline, moved in by the touch distance. */
function clipOver(corners: readonly Point3[], outline: readonly Vec2[]): Point3[] {
  let ring = [...corners];
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length] ?? a;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const inside = (p: Vec2): number => ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / length - TOUCH_MM;
    ring = ring.flatMap((p, k) => {
      const q = ring[(k + 1) % ring.length] ?? p;
      const dp = inside(p);
      const dq = inside(q);
      const cut = (dp >= 0) !== (dq >= 0) ? [between3(p, q, dp / (dp - dq))] : [];
      return dp >= 0 ? [p, ...cut] : cut;
    });
  });
  return ring;
}

/**
 * How far from its centre a fitting with no shape is taken to reach, in times its largest opening. A real bend's ends
 * are well beyond its own width: 1.5 times it for a usual duct or pipe elbow, about 6 to 8 times it for a conduit bend.
 */
const SHAPELESS_REACH = 10;

/**
 * A fitting with no library body and its openings at its centre, as an import lands an elbow, has no shape, and nothing
 * stored says how far the real one reaches. One farther from the triangle's box than any usual bend reaches is outside
 * it. A nearer one stays unread.
 */
function fittingClearOf(el: BimElement, box: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }): boolean {
  if (el.kind !== "run_fitting" || el.family || el.ports.length === 0) return false;
  const insulation = el.insulation ? el.insulation.thicknessMm : 0;
  // A size that is missing or isn't above 0 says nothing about its reach.
  if (!Number.isFinite(insulation) || insulation < 0 || !el.ports.every((port) => runSizeSchema.safeParse(port.size).success)) return false;
  const reach = SHAPELESS_REACH * Math.max(...el.ports.map((port) => Math.max(sizeWidth(port.size), sizeHeight(port.size)))) + insulation;
  const points = [el.position, ...el.ports.map((port) => port.position)];
  // A valid coordinate on one axis can otherwise mask an unreadable one on the other.
  if (!points.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))) return false;
  return points.every((p) => p.x + reach < box.x0) || points.every((p) => p.x - reach > box.x1)
    || points.every((p) => p.y + reach < box.y0) || points.every((p) => p.y - reach > box.y1);
}

export function reviewClearVision(model: ModelState, query: ClearVisionQuery): ClearVisionReview | { readonly refused: string } {
  const { corner, ends, band, above, basis } = query;
  const given: Vec2[] = [corner, ...ends].map((p) => ({ x: p.xMm, y: p.yMm }));
  const signed = outlineGeometry.signedArea(given);
  if (Math.abs(signed) < 1e4) return { refused: "The corner and the two ends lie on one line, so there is no triangle." };
  if (!(band.topMm - band.bottomMm > 2 * TOUCH_MM)) return { refused: "The band's top must be above its bottom." };
  const triangle = signed > 0 ? given : [...given].reverse();
  const bounds = { x0: Math.min(...given.map((p) => p.x)), y0: Math.min(...given.map((p) => p.y)), x1: Math.max(...given.map((p) => p.x)), y1: Math.max(...given.map((p) => p.y)) };
  const surface = "surfaceId" in above ? model.elements[above.surfaceId] : undefined;
  if ("surfaceId" in above && String(surface?.kind) !== GRADING_SURFACE_KIND) return { refused: `"${above.surfaceId}" isn't a grading surface in this model.` };
  const elevationOn = (id: BimElement["id"], p: Vec2): number | null =>
    querySurfaceElevation(model.elements, p.x, p.y, { elementId: id, kinds: [GRADING_SURFACE_KIND], includeSlope: false })?.elevationMm ?? null;
  const groundAt = (p: Vec2): number | null => (surface ? elevationOn(surface.id, p) : "elevationMm" in above ? above.elevationMm : null);

  /** Upright spans at plan points against the band. */
  const spans = (points: readonly Vec2[], lo: (p: Vec2) => number, hi: (p: Vec2) => number): Seen => {
    let seen: Seen = { ...NOTHING, over: points.length > 0 };
    for (const at of points) {
      const ground = groundAt(at);
      if (ground === null) { seen = { ...seen, noGround: true }; continue; }
      const bottom = Math.max(lo(at) - ground, band.bottomMm);
      const top = Math.min(hi(at) - ground, band.topMm);
      if (top - bottom > TOUCH_MM) seen = join(seen, { ...NOTHING, hit: { at, bottom, top } });
    }
    return seen;
  };
  /** One piece of a surface: it passes through the band when some of it is above the bottom and some below the top. */
  const facet = (corners: readonly Point3[]): Seen => {
    const ring = clipOver(corners, triangle);
    if (ring.length === 0) return NOTHING;
    let low = Infinity, high = -Infinity, noGround = false;
    let at: Vec2 | null = null;
    let nearest = Infinity;
    for (const p of alongEdges(ring, between3)) {
      const ground = groundAt(p);
      if (ground === null) { noGround = true; continue; }
      const h = p.z - ground;
      low = Math.min(low, h);
      high = Math.max(high, h);
      const off = Math.max(band.bottomMm - h, h - band.topMm, 0);
      if (off < nearest) { nearest = off; at = { x: p.x, y: p.y }; }
    }
    const hits = at !== null && high > band.bottomMm + TOUCH_MM && low < band.topMm - TOUCH_MM;
    return { over: true, noGround, hit: hits && at ? { at, bottom: Math.max(low, band.bottomMm), top: Math.min(high, band.topMm) } : null };
  };
  const outside = (p: Vec2): boolean => !pointInOutline(p, triangle) && distanceToOutline(p, triangle) > TOUCH_MM;
  const lookAt = (body: SightBody): Seen => {
    if (body.max.x < bounds.x0 || body.min.x > bounds.x1 || body.max.y < bounds.y0 || body.min.y > bounds.y1) return NOTHING;
    let seen = NOTHING;
    for (const prism of body.prisms) {
      const overlap = clipPolygonToConvex(prism.outline, triangle, TOUCH_MM);
      if (overlap.length >= 3 && Math.abs(outlineGeometry.signedArea(overlap)) > TOUCH_MM) seen = join(seen, spans(pointsOver(overlap).filter((p) => onPrism(p, prism)), prism.bottomAt, prism.topAt));
    }
    const t = body.triangles;
    const corner3 = (i: number): Point3 => ({ x: t[i] ?? 0, y: t[i + 1] ?? 0, z: t[i + 2] ?? 0 });
    for (let i = 0; i + 8 < t.length; i += 9) seen = join(seen, facet([corner3(i), corner3(i + 3), corner3(i + 6)]));
    return seen;
  };
  const crosses = (body: SightBody): boolean => {
    if (body.prisms.some((p) => p.outline.some(outside))) return true;
    for (let i = 0; i + 2 < body.triangles.length; i += 3) if (outside({ x: body.triangles[i] ?? 0, y: body.triangles[i + 1] ?? 0 })) return true;
    return false;
  };

  const findings: ClearVisionFinding[] = [];
  const unassessed: ClearVisionReview["unassessed"][number][] = [];
  const unread: string[] = [];
  const outsideNoSpread: string[] = [];
  const ignored: string[] = [];
  const ignore = new Set(query.ignore ?? []);
  for (const el of elementValues(model.elements)) {
    // An opening's gap is already cut in its wall's body.
    if (("deleted" in el && el.deleted === true) || el.kind === "level" || el.kind === "opening" || el.id === surface?.id) continue;
    if (ignore.has(el.id)) { ignored.push(el.id); continue; }
    const found = (status: ClearVisionFinding["status"], from: ClearVisionFinding["from"], hit: Hit, crossesEdge: boolean): void => {
      findings.push({
        id: el.id, kind: el.kind, mark: markOf(el), status, from, inBandMm: { bottom: mm(hit.bottom), top: mm(hit.top) }, crossesEdge,
        at: { xMm: mm(hit.at.x), yMm: mm(hit.at.y) }, demolished: el.phaseDemolished !== undefined,
      });
    };
    const gap = (reason: ClearVisionGap): void => { unassessed.push({ id: el.id, kind: el.kind, mark: markOf(el), reason }); };

    if (String(el.kind) === GRADING_SURFACE_KIND) {
      // Ground is a sheet, not a body: it is in the way where it rises above the bottom of the band.
      const over = pointsOver(triangle).filter((p) => elevationOn(el.id, p) !== null);
      const seen = spans(over, () => -Infinity, (p) => elevationOn(el.id, p) ?? -Infinity);
      if (seen.hit) found("intrudes", "ground", seen.hit, true);
      if (seen.noGround) gap("no_ground");
      continue;
    }

    const plant = plantSizes(el);
    const body = sightBodyOf(model, el.id);
    // A standard tree or shrub is drawn at one size whatever it is. Only its stored size says how big it is.
    if (body && !plant?.drawnAsSymbol) {
      const seen = lookAt(body);
      if (seen.hit) { found("intrudes", "body", seen.hit, crosses(body)); continue; }
      if (seen.noGround) { gap("no_ground"); continue; }
      if (!plant) continue;
    }
    if (plant) {
      const base = body ? body.min.z : levelOf(model.elements, el)?.elevationMm ?? 0;
      const inside = !outside(plant.at);
      const reach = plant.spreadMm !== null ? clipPolygonToConvex(roundBore(plant.at, plant.spreadMm), triangle, TOUCH_MM) : [];
      if (!inside && reach.length < 3) { if (plant.drawnAsSymbol && plant.spreadMm === null) outsideNoSpread.push(el.id); continue; }
      if (plant.heightMm === null) { if (plant.drawnAsSymbol) gap("no_height"); continue; }
      const top = base + plant.heightMm;
      // Anywhere in the triangle: when even that stays under the band, neither its spread nor its place matters.
      const anywhere = spans(pointsOver(triangle), () => base, () => top);
      if (!anywhere.hit && !anywhere.noGround) continue;
      if (plant.several) { gap("several_plants"); continue; }
      if (plant.spreadMm === null) { gap("no_spread"); continue; }
      const seen = reach.length >= 3 ? spans(pointsOver(reach), () => base, () => top) : NOTHING;
      if (seen.hit) found("may_intrude", "plant_size", seen.hit, roundBore(plant.at, plant.spreadMm).some(outside));
      else if (seen.noGround) gap("no_ground");
      continue;
    }
    if (el.kind === "component") {
      const outline = convexHull2D(componentPlanOutline(el));
      if (outline.length < 3) { unread.push(el.id); continue; }
      const overlap = clipPolygonToConvex(outline, triangle, TOUCH_MM);
      if (overlap.length < 3) continue;
      // Furniture and casework with no height of their own are drawn at a usual one, which isn't theirs.
      const height = keepsOwnHeight(el.category) ? storedComponentHeightMm(el) : componentHeightMm(el);
      if (height === null) { gap("no_height"); continue; }
      const base = (levelOf(model.elements, el)?.elevationMm ?? 0) + componentBaseMm(el);
      const seen = spans(pointsOver(overlap), () => base, () => base + height);
      if (seen.hit) found("intrudes", "body", seen.hit, outline.some(outside));
      else if (seen.noGround) gap("no_ground");
    } else if (expectsBody(el) && !fittingClearOf(el, bounds)) unread.push(el.id);
  }

  const byId = (a: { readonly id: string }, b: { readonly id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    status: findings.length > 0 ? "intrusions" : unassessed.length > 0 || unread.length > 0 ? "unresolved" : "clear",
    basis,
    triangleMm: given.map((p) => ({ xMm: p.x, yMm: p.y })),
    bandMm: { bottom: band.bottomMm, top: band.topMm },
    findings: findings.sort((a, b) => (a.status === b.status ? byId(a, b) : a.status === "intrudes" ? -1 : 1)),
    unassessed: unassessed.sort(byId),
    unread: unread.sort(),
    outsideNoSpread: outsideNoSpread.sort(),
    ignored: ignored.sort(),
  };
}

export interface PlantSizes {
  readonly at: Vec2;
  readonly heightMm: number | null;
  readonly spreadMm: number | null;
  readonly several: boolean;
  /** One of the standard tree or shrub parts, drawn at a fixed size. */
  readonly drawnAsSymbol: boolean;
}

/** A plant's stored sizes, or null for anything that isn't a site plant. */
export function plantSizes(el: BimElement): PlantSizes | null {
  if (el.kind !== "part") return null;
  const drawnAsSymbol = standardPlantCategory(el.typeId) !== null;
  if (el.classId !== SITE_LAYOUT_CLASS.plant && !drawnAsSymbol) return null;
  const feet = (key: string): number | null => {
    const v = el.values?.[key];
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v * FT_MM : null;
  };
  const quantity = el.values?.[SITE_LAYOUT_PARAM.plantQuantity];
  return { at: el.position, heightMm: feet(SITE_LAYOUT_PARAM.plantHeightFt), spreadMm: feet(SITE_LAYOUT_PARAM.plantSpreadFt), several: typeof quantity === "number" && quantity > 1, drawnAsSymbol };
}

export const CIVIL_CLEAR_VISION_READ: PackReadDef = {
  id: "civil.clear_vision",
  label: "What stands in a clear-vision triangle at a corner, for a triangle, height band and basis the caller gives",
  run(model, input, scope) {
    const parsed = clearVisionInput.safeParse(input);
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      return { refused: issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "Give corner, ends, band, above and basis." };
    }
    // An object the script didn't read would look like clear ground.
    if (!scope?.complete) return { refused: "This needs the whole model. Set reads: { all: true }." };
    return reviewClearVision(model, parsed.data);
  },
};
