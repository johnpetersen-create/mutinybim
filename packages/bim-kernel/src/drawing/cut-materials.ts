import { hatchSegments, type HatchPattern } from "../annotation/detailing";
import { layerSetOf, layerStackMm, layerBandsMm } from "../elements/material-layers";
import { LAYER_JOINT_MAX_SCALE, LAYER_JOINT_MIN_GAP_PAPER_MM } from "../joins/layer-joints";
import { lineJoinsOf } from "../joins/solve";
import { assignedMaterialId, materialCutGrey, materialIn, type MaterialDef, type MaterialPattern } from "../materials";
import type { PhaseStanding } from "../organization/standing";
import { rotatePlanVector } from "../geometry";
import { surfaceFaceRow } from "../surfaces/faces";
import type { BimElement, MaterialLayer, Vec2 } from "../types";

/**
 * Cut fills by material (`ViewProps.cutFill: "material"`): the parts of a section's cut that are each one material,
 * and how that material draws where it is cut. A wall's layers run across it, a slab's and a roof's down from the top,
 * and an element with no layers is its own material throughout. The patterns are the drafting regions' (`hatchSegments`).
 *
 * Nothing is guessed. Layers that don't add up to the element, a wall that doesn't say which face its first layer is
 * on, and a material the model doesn't have all leave the plain grey cut fill.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** How a material draws where it is cut. */
export interface CutLook {
  /** Paper shade behind the pattern: 0 black, 1 white. */
  readonly grey: number;
  readonly hatch: HatchPattern;
}

/** The drafting pattern of a material that states no `planCutHatch` of its own, by what it is made of. Insulation is a plain cross hatch: the lines rigid board adds along a layer would read as more joints. */
const PATTERN_HATCH: Readonly<Record<MaterialPattern, HatchPattern>> = {
  solid: "solid", tile: "solid", glass: "solid", fabric: "solid", foliage: "solid", water: "solid",
  concrete: "concrete", brick: "diagonal", gypsum: "gypsum", wood: "wood_grain", metal: "steel_section",
  insulation: "crosshatch", earth: "earth", stone: "diagonal_reverse",
};
const EMPTY: CutLook = { grey: 1, hatch: "solid" };

/** A material's cut look: its own `planCutFill` and `planCutHatch`, else its surface colour's shade and its pattern's drafting hatch. `"none"` leaves the paper white, as in plans. Behind a pattern the shade prints at half strength, so the strokes read on dark brick and metal too. */
export function materialCutLook(mat: MaterialDef): CutLook {
  if (mat.planCutHatch === "none") return EMPTY;
  const hatch = mat.planCutHatch === undefined ? PATTERN_HATCH[mat.pattern ?? "solid"] : mat.planCutHatch === "cross" ? "crosshatch" : mat.planCutHatch;
  const grey = materialCutGrey(mat, materialCutGrey({ ...mat, planCutFill: mat.color }));
  return hatch === undefined || hatch === "solid" ? { grey, hatch: "solid" } : { grey: (1 + grey) / 2, hatch };
}

/** One material's part of a cut, in the section's frame (u along the cut, v up). */
export interface CutRegion {
  /** Convex and counter-clockwise; it may run past the body and is clipped to it. Null: the whole cut. */
  readonly area: readonly Vec2[] | null;
  readonly look: CutLook;
  /** The way the layer runs, degrees: patterns are laid along it. */
  readonly alongDeg: number;
  /** The joint with the layer over it, where the region draws one: a slab's or roof's. */
  readonly joint?: readonly [Vec2, Vec2];
}

export interface SectionCutLine {
  readonly start: Vec2;
  /** Unit vector along the cut. */
  readonly axis: Vec2;
  /** The drawn stretch of it, mm from `start`. */
  readonly from: number;
  readonly to: number;
}

/** Farther than any building reaches from its own section, mm. */
const PAST = 1e6;
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const minus = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });

function layerLook(elements: Elements, layer: MaterialLayer): CutLook | null {
  if (layer.function === "air_gap") return EMPTY;
  const mat = materialIn(elements, layer.materialId);
  return mat && materialCutLook(mat);
}

/** Across a wall: a plumb strip for each layer, the first and last run on past the faces so a rounding of the layers leaves no gap. */
function wallRegions(elements: Elements, wall: BimElement, cut: SectionCutLine, standing: PhaseStanding): CutRegion[] {
  const j = lineJoinsOf(elements, wall.id, undefined, standing);
  const placed = j && layerBandsMm(elements, wall, j.widthMm);
  if (!placed) return [];
  const { bands, sided } = placed;
  // As thick from both faces is not the same from both faces.
  if (!sided && bands.some(({ layer }, i) => { const other = bands[bands.length - 1 - i]?.layer; return layer.materialId !== other?.materialId || layer.function !== other.function; })) return [];
  const across = dot(cut.axis, j.n);
  if (Math.abs(across) < 0.05) return [];
  const uAt = (offsetMm: number): number => (offsetMm - dot(minus(cut.start, j.start), j.n)) / across;
  return bands.flatMap(({ layer, outerMm, innerMm }, i) => {
    const look = layerLook(elements, layer);
    if (!look) return [];
    const inward = Math.sign(innerMm - outerMm);
    const outer = uAt(i === 0 ? outerMm - inward * PAST : outerMm);
    const inner = uAt(i === bands.length - 1 ? innerMm + inward * PAST : innerMm);
    const [a, b] = [Math.min(outer, inner), Math.max(outer, inner)];
    return [{ look, alongDeg: 90, area: [{ x: a, y: -PAST }, { x: b, y: -PAST }, { x: b, y: PAST }, { x: a, y: PAST }] }];
  });
}

/** Down from the top of a slab, a roof or an add-on's deck: a strip for each layer under each plane of its top (`kernel.surface_face`). */
function surfaceRegions(elements: Elements, el: BimElement, cut: SectionCutLine, gapMm: number): CutRegion[] {
  const row = surfaceFaceRow(el.kind);
  const facets = row?.planarFacets ? row.planarFacets(el, elements, true) : [];
  if (!row || !facets) return [];
  const n = { x: -cut.axis.y, y: cut.axis.x };
  const breaks = [cut.from, cut.to];
  for (const facet of facets) facet.forEach((a, i) => {
    const b = facet[(i + 1) % facet.length] ?? a;
    const [sa, sb] = [dot(minus(a, cut.start), n), dot(minus(b, cut.start), n)];
    if (sa < 0 === sb < 0) return;
    const [ua, ub] = [dot(minus(a, cut.start), cut.axis), dot(minus(b, cut.start), cut.axis)];
    const u = ua + ((ub - ua) * sa) / (sa - sb);
    if (u > cut.from && u < cut.to) breaks.push(u);
  });
  breaks.sort((a, b) => a - b);
  const out: CutRegion[] = [];
  for (let k = 1; k < breaks.length; k++) {
    const [u0, u1] = [breaks[k - 1] ?? 0, breaks[k] ?? 0];
    if (u1 - u0 < 1) continue;
    // Read inside the plane, not on its seam, and carry it on to both ends.
    const [ua, ub] = [u0 + (u1 - u0) / 4, u1 - (u1 - u0) / 4];
    const [fa, fb] = [ua, ub].map((u) => row.faceAt(el, elements, { x: cut.start.x + cut.axis.x * u, y: cut.start.y + cut.axis.y * u }));
    if (!fa || !fb) return [];
    const slope = (fb.top - fa.top) / (ub - ua);
    const thicknessMm = fa.top - fa.underside;
    const layers = layerStackMm(elements, el, thicknessMm);
    if (!layers) return [];
    const alongDeg = (Math.atan(slope) * 180) / Math.PI;
    const at = (u: number, depthMm: number): Vec2 => ({ x: u, y: fa.top + slope * (u - ua) - depthMm });
    const strip = (from: number, to: number): Vec2[] => [at(u0, to), at(u1, to), at(u1, from), at(u0, from)];
    let depth = 0;
    let lastJoint = 0;
    layers.forEach((layer, i) => {
      const from = depth;
      depth += layer.thicknessMm;
      const look = layerLook(elements, layer);
      if (!look) return;
      // A joint too close on paper to the face or the last one would print on top of it, as across a wall.
      const joint = from - lastJoint >= gapMm && thicknessMm - from >= gapMm;
      if (joint) lastJoint = from;
      out.push({ look, alongDeg, area: strip(i === 0 ? -PAST : from, i === layers.length - 1 ? Math.max(depth, thicknessMm) : depth), ...(joint ? { joint: [at(u0, from), at(u1, from)] as const } : {}) });
    });
    // A slab's turned-down edge is more of its structure, wherever that lies in the build-up.
    const structure = layers.filter((l) => l.function === "structure");
    const below = structure.length === 1 && structure[0] ? layerLook(elements, structure[0]) : null;
    if (below) out.push({ look: below, alongDeg, area: strip(thicknessMm, PAST) });
  }
  return out;
}

/** What each part of an element's cut is made of. Empty: nothing says, so it keeps the plain cut fill. Drawn where layer joints are: fine detail at 1:50 or larger. */
export function cutRegionsOf(elements: Elements, el: BimElement, cut: SectionCutLine, view: { readonly detail: string; readonly scale: number; readonly standing: PhaseStanding }): readonly CutRegion[] {
  if (view.detail !== "fine" || !(view.scale <= LAYER_JOINT_MAX_SCALE)) return [];
  if (layerSetOf(elements, el)) return el.kind === "wall" ? wallRegions(elements, el, cut, view.standing) : surfaceRegions(elements, el, cut, LAYER_JOINT_MIN_GAP_PAPER_MM * view.scale);
  const id = assignedMaterialId(elements, el);
  const mat = id === null ? null : materialIn(elements, id);
  return mat ? [{ area: null, look: materialCutLook(mat), alongDeg: 0 }] : [];
}

/** Thinner than this on paper, a layer prints its shade alone: a pattern would fill in, or read as more joints (1/2 in. plywood at 1 1/2 in. = 1 ft is 1.6 mm). */
const HATCH_MIN_PAPER_MM = 2;

/** The pattern's strokes over a cut shape in model mm, laid along the layer at paper size. */
export function cutHatchLines(ring: readonly Vec2[], region: CutRegion, scale: number): Array<readonly [Vec2, Vec2, readonly number[] | undefined]> {
  const laid = ring.map((q) => rotatePlanVector({ x: q.x / scale, y: q.y / scale }, -region.alongDeg));
  const ys = laid.map((q) => q.y);
  if (Math.max(...ys) - Math.min(...ys) < HATCH_MIN_PAPER_MM) return [];
  const back = (q: Vec2): Vec2 => { const r = rotatePlanVector(q, region.alongDeg); return { x: r.x * scale, y: r.y * scale }; };
  return hatchSegments(laid, region.look.hatch).map(([a, b, dash]) => [back(a), back(b), dash]);
}
