import { asCeiling } from "../ceilings/read";
import { elementSolid, kindHasBody, solidOfShape } from "../drawing/solids";
import { beamDimensions } from "../elements/read";
import { flatSlabTopOffsetMm } from "../placement/slab-top";
import { levelOf } from "../fields/providers/level-room";
import { classSolidsOf, hasClassSolids } from "../kinds/class-solids-point";
import { kindRowOf } from "../kinds/rows";
import type { KindSolidShape } from "../registry/kind-row-faces";
import { activeClassRegistry } from "../registry";
import { fittingBody, fittingMesh } from "../routing/fittings/geometry";
import { samePoint } from "../routing/geometry";
import { levelElevationOf, portInfoIn } from "../routing/levels-across";
import { sizeWidth, sizeHeight } from "../routing/rules";
import { AIR_RUN_DOMAIN, runSizeSchema, type RunFitting } from "../routing/types";
import { elementValues } from "../store";
import type { BimElement, ModelState, Profile, Vec2 } from "../types";
import type { TravelQuery } from "./travel-instances";

// The blocks are a union. A single enclosing box around all the pieces of
// a sloped surface would fill empty air between different elevations.
function wholeSolids(id: string, shape: KindSolidShape) {
  return shape.form === "prisms"
    ? shape.blocks.map(block => solidOfShape(id, { ...shape, blocks: [block] }))
    : [solidOfShape(id, shape)];
}

// Some legacy bodies get their height from view rules. Their plan extents
// can exclude them without assuming a particular ceiling or storey height.
function planEnvelope(el: BimElement, elements: ModelState["elements"]): { points: readonly Vec2[]; pad: number } | undefined {
  switch (el.kind) {
    case "component": return { points: [el.position], pad: Math.hypot(el.size.x, el.size.y) / 2 };
    case "mounting_plane": return { points: [el.min, el.max], pad: 0 };
    case "slab": return { points: el.outline, pad: 0 };
    case "ceiling": return { points: asCeiling(el)?.outline ?? [], pad: 75 };
    case "grid": return undefined; // A datum has no solid.
    case "column": return undefined; // Use the placed prism below, including its rotation.
    case "beam": return { points: [el.start, el.end], pad: Math.max(400, beamDimensions(elements, el).widthMm / 2) };
    case "wall": return { points: [el.start, el.end], pad: Math.max(55, el.thickness / 2) };
  }
  // A pack's physical kind: read its plan extent from the fields it stores, never from its name.
  if (kindRowOf(el.kind)?.nature !== "physical") return undefined;
  const f = el as { position?: Vec2; start?: Vec2; end?: Vec2; size?: { x?: unknown; y?: unknown }; profile?: Profile };
  const at = f.start && f.end ? [f.start, f.end] : f.position ? [f.position] : undefined;
  if (!at) return undefined;
  if (f.profile) return { points: at, pad: f.profile.shape === "rect" ? Math.max(f.profile.width, f.profile.height) : f.profile.diameter };
  if (typeof f.size?.x === "number" && typeof f.size.y === "number") return { points: at, pad: Math.hypot(f.size.x, f.size.y) / 2 };
  return { points: at, pad: 300 };
}

/** How far from its centre a fitting with no shape is taken to reach, in times its largest opening. Its bend radius isn't
 * stored, so with a loose end it counts as reaching ten times: a usual elbow ends about 1.5 times its size away, the
 * widest usual bends about 8 times. Runs it is joined to fill its legs, which leaves the inside of the bend: one
 * opening covers that up to a radius of about 3.9 times the size, more than an air run's elbow has, and three up to
 * about 9 times. NaN when its size or insulation can't be right: a comparison with it is false, so such a fitting is
 * never ruled out. */
function shapelessReach(el: RunFitting, elements: ModelState["elements"]): number {
  if (!((el.insulation?.thicknessMm ?? 0) >= 0) || !el.ports.every(p => runSizeSchema.safeParse(p.size).success)) return NaN;
  if (el.fittingType === "transition") return 1;
  // A stale or one-way link leaves a loose leg. Compare both endpoints in
  // the fitting's level frame, using the routing layer's port resolution.
  if (!el.ports.every(p => {
    if (!p.link) return false;
    const run = elements[p.link.elementId];
    if (run?.kind !== "run_segment" || run.domain !== el.domain || ("deleted" in run && run.deleted)) return false;
    const end = portInfoIn(elements, p.link, el.levelId);
    return end?.link?.elementId === el.id && end.link.port === p.id && samePoint(end.position, p.position, 0.001);
  })) return 10;
  return el.domain === AIR_RUN_DOMAIN ? 1 : 3;
}

/** Candidate native solids. A rectangular column provides a contact witness.
 * Other native bodies provide exclusion only, including every component of
 * a multi-mesh class solid. IFC references are outside this native query. */
export function nonpartTravelObstacles(model: ModelState, queries: readonly TravelQuery[]) {
  for (const el of elementValues(model.elements)) {
    if (el.kind === "part" || ("deleted" in el && el.deleted)) continue;
    const floor = levelOf(model.elements, el)?.elevationMm ?? 0;
    const plan = planEnvelope(el, model.elements);
    const slabTop = el.kind === "slab" && !(el.placement?.kind === "area" && el.placement.slope) ? floor + flatSlabTopOffsetMm(el) : undefined;
    if (plan) {
      for (const { reach, obstacles } of queries) {
        if (el.kind === "slab" && slabTop !== undefined &&
            (slabTop < reach.min[2] - 0.001 || slabTop - el.thickness > reach.max[2] + 0.001)) continue;
        if (!plan.points.length || !([0, 1] as const).some(axis => {
          const values = plan.points.map(p => axis === 0 ? p.x : p.y);
          return values.every(v => v + plan.pad < reach.min[axis] - 0.001) ||
            values.every(v => v - plan.pad > reach.max[axis] + 0.001);
        })) obstacles.push({ id: el.id });
      }
      // A class can add geometry beyond the default body.
    }
    const context = { elements: model.elements, floorMm: floor, whole: true };
    const cls = hasClassSolids() && classSolidsOf(el, context, activeClassRegistry());
    // A plan envelope can only reject kinds whose registered body is known to
    // stay inside that envelope. Row solids are checked through elementSolid.
    if (!cls && plan && !kindHasBody(el.kind)) continue;
    const face = kindRowOf(el.kind)?.solid;
    const shape = !cls && face ? face(el, context) : null;
    const solids = cls ? cls.flatMap(p => wholeSolids(el.id, p.shape))
      : shape ? wholeSolids(el.id, shape)
      : [face ? null : elementSolid(model, el, floor)];
    for (const solid of solids) {
      if (!solid) {
        if (cls || kindHasBody(el.kind) || el.kind === "column") {
          for (const q of queries) q.obstacles.push({ id: el.id });
        }
        continue;
      }
      const lo: [number, number, number] = [Infinity, Infinity, Infinity], hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      const grow = (x: number, y: number, z: number) => {
        lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], y); lo[2] = Math.min(lo[2], z);
        hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], y); hi[2] = Math.max(hi[2], z);
      };
      for (const p of solid.pieces) for (const ring of [p.r0, p.r1]) for (const v of ring) grow(v.x, v.y, v.z);
      // A coordinate that isn't there makes the box NaN, and a solid without a finite box is never ruled out below.
      const xyz = solid.mesh?.positions;
      if (xyz) for (let i = 0; i < xyz.length; i += 3) grow(xyz[i] ?? NaN, xyz[i + 1] ?? NaN, xyz[i + 2] ?? NaN);
      // Include the whole curved section and the external insulation. Nominal
      // drawing rings are faceted and cannot supply an exact round witness.
      let pad = solid.sizeMm ?? 0;
      if (el.kind === "run_segment" || el.kind === "run_fitting") {
        const sizes = el.kind === "run_segment" ? [el.size] : el.ports.map(p => p.size);
        for (const size of sizes) pad = Math.max(pad, sizeWidth(size), sizeHeight(size));
        // A fitting with coincident ports and no library body, as an import
        // lands an elbow or a transition, has no loft rings. Its centre lines
        // still bound the modeled junction when padded by how far such a
        // fitting reaches, and insulation. One with no port has no known size.
        // Never infer contact from that envelope or ignore a nearby one.
        const shapeless = !cls && el.kind === "run_fitting" && !el.family && el.ports.length > 0 &&
          solid.pieces.length === 0 && !solid.mesh && solid.centerline?.length === el.ports.length;
        if (shapeless) pad *= shapelessReach(el, model.elements);
        pad += el.insulation?.thicknessMm ?? 0;
        if (shapeless && solid.centerline) {
          for (const ends of solid.centerline) for (const point of ends) grow(point.x, point.y, point.z);
        }
        // Drawing sections only carry the tubes. The live fitting can also
        // have turning vanes, cap discs and plugs outside those rings.
        if (el.kind === "run_fitting" && el.family) {
          const body = fittingBody(model.elements, el);
          if (body.plates.length) {
            const points = fittingMesh(body).positions;
            const z = levelElevationOf(model.elements, el.levelId);
            for (let i = 0; i < points.length; i += 3) grow(points[i] ?? NaN, points[i + 1] ?? NaN, (points[i + 2] ?? NaN) + z);
          }
        }
      }
      for (const { reach, obstacles } of queries) {
        if (lo.every(Number.isFinite) && hi.every(Number.isFinite) && ([0, 1, 2] as const).some(k =>
          hi[k] + pad < reach.min[k] - 0.001 || lo[k] - pad > reach.max[k] + 0.001)) continue;
        const piece = solid.pieces[0];
        if (!cls && el.kind === "column" && piece?.r0.length === 4 && piece.r1.length === 4 && solid.pieces.length === 1 && !solid.mesh) {
          obstacles.push({ id: el.id, vertices: [...piece.r0, ...piece.r1].map(p => [p.x, p.y, p.z]) });
        } else obstacles.push({ id: el.id });
      }
    }
  }
}
