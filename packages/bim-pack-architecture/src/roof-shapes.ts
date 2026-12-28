import { lengthText, signedPolygonArea, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import type { RoofSlopeZone } from "./roof-zones";

/**
 * The planes of the roof shapes that are more than one gable or hip, as slope zones (`roof-zones.ts`): the roof stores
 * the planes, never the recipe, so every reader keeps reading planes.
 *
 * Every shape but the Dutch hip is a set of planes of which the lowest at each point is the roof. That one rule gives a
 * gambrel (two pitches a side), a mansard (two pitches off every edge, or a flat top), a hip over any convex outline
 * with its own pitch on each edge (an edge with none is a gable end) and an arched roof in flat facets. A Dutch hip has
 * an upright gablet where its end planes stop, which the zones mark as a step.
 *
 * An outline with an inside corner is two roofs that meet in valleys: draw one for each ridge.
 */
export type RoofShape =
  /** Two pitches on each side of a ridge: `lowerRise` from the eaves to `breakMm` in (in plan), then `upperRise`. */
  | { readonly form: "gambrel"; readonly directionDeg: number; readonly lowerRise: number; readonly upperRise: number; readonly breakMm: number }
  /** Two pitches in from every edge; an `upperRise` of 0 is a flat top. */
  | { readonly form: "mansard"; readonly lowerRise: number; readonly upperRise: number; readonly breakMm: number }
  /** A hip cut off by an upright gablet at each end of the ridge, `gabletMm` in from the end eaves. A rectangle. */
  | { readonly form: "dutch_hip"; readonly directionDeg: number; readonly rise: number; readonly gabletMm: number }
  /** One plane up from each edge of a convex outline, in the outline's order; null is a gable end or rake. */
  | { readonly form: "hip"; readonly rises: readonly (number | null)[] }
  /** An arch `riseMm` high from eave to eave, in `segments` flat facets of equal angle. */
  | { readonly form: "arched"; readonly directionDeg: number; readonly riseMm: number; readonly segments: number };

interface Plane { readonly u: Vec2; readonly rise: number; /** Height at the origin. */ readonly c: number }
const heightAt = (pl: Plane, p: Vec2) => pl.c + pl.rise * (p.x * pl.u.x + p.y * pl.u.y);
const through = (u: Vec2, rise: number, at: Vec2, z: number): Plane => ({ u, rise, c: z - rise * (at.x * u.x + at.y * u.y) });
const deg = (u: Vec2) => Math.round((Math.atan2(u.y, u.x) * 180) / Math.PI * 1e6) / 1e6;

function clip(poly: readonly Vec2[], keep: (p: Vec2) => number): Vec2[] {
  const out: Vec2[] = [];
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length] as Vec2;
    const [da, db] = [keep(a), keep(b)];
    if (da >= -1e-6) out.push(a);
    if ((da > 1e-6 && db < -1e-6) || (da < -1e-6 && db > 1e-6)) { const t = da / (da - db); out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }); }
  });
  return out.filter((p, i) => { const q = out[(i + 1) % out.length] as Vec2; return Math.hypot(p.x - q.x, p.y - q.y) > 1e-3; });
}

const zone = (outline: readonly Vec2[], pl: Plane, extra: Partial<RoofSlopeZone> = {}): RoofSlopeZone => {
  const low = Math.min(...outline.map((p) => heightAt(pl, p)));
  return { outline, directionDeg: deg(pl.u), rise: pl.rise, ...(low > 1e-6 ? { aboveMm: low } : {}), ...extra };
};

/** The part of the outline where each plane is the lowest. */
function lowest(outline: readonly Vec2[], planes: readonly Plane[]): RoofSlopeZone[] {
  return planes.flatMap((pl, i) => {
    const part = planes.reduce<Vec2[]>((poly, other, j) => (i === j || poly.length < 3 ? poly : clip(poly, (p) => heightAt(other, p) - heightAt(pl, p))), [...outline]);
    return part.length >= 3 && Math.abs(signedPolygonArea(part)) > 1 ? [zone(part, pl)] : [];
  });
}

function convex(outline: readonly Vec2[]): boolean {
  const side = Math.sign(signedPolygonArea(outline));
  return side !== 0 && outline.every((a, i) => {
    const b = outline[(i + 1) % outline.length] as Vec2; const c = outline[(i + 2) % outline.length] as Vec2;
    return side * ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) >= -1e-3;
  });
}

const positive = (v: number) => Number.isFinite(v) && v > 0;

/** The shape's planes over `outline`, lowest at 0, or why it can't be made. */
export function roofShapeZones(outline: readonly Vec2[], shape: RoofShape, units?: UnitSystem): { readonly zones: readonly RoofSlopeZone[] } | { readonly refused: string } {
  if (outline.length < 3 || !convex(outline)) return { refused: `A ${shape.form.replace("_", " ")} roof is drawn on an outline with no inside corner. Draw one roof for each ridge and let them meet in valleys.` };
  const inward = signedPolygonArea(outline) > 0 ? 1 : -1;
  const edges = outline.map((a, i) => {
    const b = outline[(i + 1) % outline.length] as Vec2; const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { a, u: { x: (-(b.y - a.y) / l) * inward, y: ((b.x - a.x) / l) * inward } };
  });
  if (shape.form === "hip") {
    if (shape.rises.length !== outline.length) return { refused: `Give one rise for each of the outline's ${outline.length} edges, in order (null for a gable end); this has ${shape.rises.length}.` };
    if (shape.rises.some((r) => r !== null && !positive(r))) return { refused: "Each edge's rise is above 0, or null for a gable end." };
    if (shape.rises.every((r) => r === null)) return { refused: "At least one edge needs a rise." };
    return { zones: lowest(outline, edges.flatMap((e, i) => { const r = shape.rises[i]; return r === null || r === undefined ? [] : [through(e.u, r, e.a, 0)]; })) };
  }
  if (shape.form === "mansard") {
    if (!positive(shape.lowerRise) || !(shape.upperRise >= 0) || !(shape.upperRise < shape.lowerRise)) return { refused: "A mansard's lower rise is above its upper rise, and its upper rise is 0 (a flat top) or more." };
    if (!positive(shape.breakMm)) return { refused: "Give the break's distance in from the eaves." };
    const h = shape.lowerRise * shape.breakMm;
    const planes = [...edges.map((e) => through(e.u, shape.lowerRise, e.a, 0)), ...(shape.upperRise === 0 ? [through({ x: 1, y: 0 }, 0, { x: 0, y: 0 }, h)] : edges.map((e) => through(e.u, shape.upperRise, e.a, h - shape.upperRise * shape.breakMm)))];
    const zones = lowest(outline, planes);
    return zones.length > outline.length ? { zones } : { refused: "The break is past the middle of the roof, so its upper pitch never shows. Bring the break closer to the eaves." };
  }
  const a = (shape.directionDeg * Math.PI) / 180;
  const u = { x: Math.cos(a), y: Math.sin(a) };
  const s = outline.map((p) => p.x * u.x + p.y * u.y);
  const [s0, s1] = [Math.min(...s), Math.max(...s)];
  const run = (s1 - s0) / 2;
  const back = { x: -u.x, y: -u.y };
  const at = (k: number): Vec2 => ({ x: u.x * k, y: u.y * k });
  if (shape.form === "gambrel") {
    if (!positive(shape.upperRise) || !(shape.lowerRise > shape.upperRise)) return { refused: "A gambrel's lower rise is above its upper rise, and both are above 0." };
    if (!positive(shape.breakMm) || shape.breakMm >= run) return { refused: `The break must be between the eave and the ridge, less than ${lengthText(run, units)} from the eave.` };
    const base = (shape.lowerRise - shape.upperRise) * shape.breakMm;
    return { zones: lowest(outline, [through(u, shape.lowerRise, at(s0), 0), through(u, shape.upperRise, at(s0), base), through(back, shape.upperRise, at(s1), base), through(back, shape.lowerRise, at(s1), 0)]) };
  }
  if (shape.form === "arched") {
    if (!positive(shape.riseMm) || shape.riseMm > run) return { refused: `An arched roof rises more than 0 and at most half its span (${lengthText(run, units)}).` };
    if (!Number.isInteger(shape.segments) || shape.segments < 3 || shape.segments > 24) return { refused: "Give 3 to 24 facets for an arched roof." };
    const R = (run * run + shape.riseMm * shape.riseMm) / (2 * shape.riseMm);
    const half = Math.asin(Math.min(1, run / R));
    const mid = (s0 + s1) / 2;
    const pts = Array.from({ length: shape.segments + 1 }, (_, i) => { const t = -half + (2 * half * i) / shape.segments; return { s: mid + R * Math.sin(t), z: R * Math.cos(t) - (R - shape.riseMm) }; });
    return { zones: lowest(outline, pts.slice(1).map((q, i) => {
      const p = pts[i] as (typeof pts)[number]; const k = (q.z - p.z) / (q.s - p.s);
      return Math.abs(k) < 1e-9 ? through({ x: 1, y: 0 }, 0, at(p.s), p.z) : k > 0 ? through(u, k, at(p.s), p.z) : through(back, -k, at(q.s), q.z);
    })) };
  }
  // Dutch hip.
  if (outline.length !== 4 || edges.some((e) => Math.min(Math.abs(e.u.x * u.x + e.u.y * u.y), Math.abs(e.u.x * u.y - e.u.y * u.x)) > 1e-6)) return { refused: "A Dutch hip is drawn on a rectangle, with its slope square to two of its sides." };
  if (!positive(shape.rise)) return { refused: "A Dutch hip's rise is above 0." };
  const n = { x: -u.y, y: u.x };
  const t = outline.map((p) => p.x * n.x + p.y * n.y);
  const [t0, t1] = [Math.min(...t), Math.max(...t)];
  const g = shape.gabletMm;
  if (!positive(g) || g >= run || 2 * g >= t1 - t0) return { refused: `The gablet must be between the end eave and the ridge, less than ${lengthText(Math.min(run, (t1 - t0) / 2), units)} from the end eave.` };
  const pt = (x: number, y: number): Vec2 => ({ x: u.x * x + n.x * y, y: u.y * x + n.y * y });
  const mid = (s0 + s1) / 2;
  const side = (e: number, k: number) => [pt(e, t0), pt(e + k * g, t0 + g), pt(mid, t0 + g), pt(mid, t1 - g), pt(e + k * g, t1 - g), pt(e, t1)];
  const end = (e: number, k: number) => [pt(s0, e), pt(s0 + g, e + k * g), pt(s1 - g, e + k * g), pt(s1, e)];
  return { zones: [
    zone(side(s0, 1), through(u, shape.rise, pt(s0, t0), 0)),
    zone(side(s1, -1), through(back, shape.rise, pt(s1, t0), 0)),
    zone(end(t0, 1), through(n, shape.rise, pt(s0, t0), 0), { step: true }),
    zone(end(t1, -1), through({ x: -n.x, y: -n.y }, shape.rise, pt(s0, t1), 0), { step: true }),
  ] };
}
