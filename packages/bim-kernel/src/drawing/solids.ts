import type { DetailLevel, ViewCategory } from "../documents";
import { gridCurveExtremes, gridCurveOf } from "../datums/grid-curve";
import { statedBeamDimensions } from "../elements/read";
import { rectangularBeamPrism, rolledBeamMesh } from "../elements/beam-prism";
import { perp, sub, tiltedZ, unit, type Tilt } from "../geometry";
import { kindRowOf } from "../kinds/rows";
import { sampleSweptDiskCenterline, tessellateSweptDisk } from "../math/swept-disk";
import type { KindSolidContext, KindSolidShape } from "../registry/kind-row-faces";
import type { PhaseStanding } from "../organization/standing";
import { activeClassRegistry } from "../registry";
import { classSolidsFace, classSolidsOf, hasClassSolids, type ClassSolidPart, type ClassSolidPurpose } from "../kinds/class-solids-point";
import { localBounds, partToWorld, resolveGeometry, type Vec3 } from "../parts";
import { lyingConvexPieces, lyingIsConvex, lyingMesh } from "../part-lying";
import { placedGeometry, placedIntakePrimitives } from "../part-placed";
import { mountBox, mountedPositions } from "../part-mount";
import { isFaceConnection } from "../routing/topology";
import { flexRings } from "../routing/flex-path";
import { faceOpeningMesh, interruptedPipeSpans } from "../routing/fittings/face-openings";
import { cutsStraightEnd, drawsLibraryBody, fittingBody, openSectionTubes, loftRim, segmentRings, straightPiece, widthAxisFor, type Ring } from "../routing/fittings/geometry";
import { add3, len3, p3, scale3, sub3, unit3 } from "../routing/geometry";
import { drawnWidth } from "../routing/pipe/geometry";
import { surfaceGroupOfPart, shapeMaterial, surfaceGroupOfClassPart, surfaceGroupOfShape, type SurfacePiece } from "../materials/surface";
import { elementDrawsJoints, elementViewCategory } from "../categories/element";
import { sizeHeight, sizeWidth } from "../routing/rules";
import type { RunPoint, RunSize } from "../routing/types";
import type { BimElement, ModelState, Vec2 } from "../types";
import { modelFinishes, partMaterialMeshes, partMesh, partModelReady, partRoughSize, singleDrawingPrism } from "../part-model/engine";
import { fileShapesLoaded } from "../part-model/bodies";
import { meshEdges, type WorldMesh } from "./mesh-projection";
import { areaConvexPieces, isConvexRing } from "../placement/area-pieces";
import { wholePlates, type UprightBlock } from "../placement/join-pieces";
import { convexPrismMesh, prismMesh } from "./prism-mesh";
import { loadPointPosition } from "../load-points/model";
import { hostSolidBlocks } from "../hosting/voids";
import { wallBodyProfile } from "../placement/surface-bind";
import { columnVerticalSpan } from "../placement/top-tie";
import { beamSectionMesh, columnSectionHolePlan, columnSectionPlan, uprightSectionMesh } from "../elements/member-section";
import { asCeiling } from "../ceilings/read";
import { cleanRing2, mergeHolesIntoRing, signedArea2, triangulatePolygon2 } from "./cap-triangles";
import { outlineEdges, type OutlineEdge } from "./outline-edges";
import { OUTLINE_SAME_BACK_MM, wallCutsOf } from "../hosting/wall-cuts";
import { modelInForce, withModelInForce } from "../packs/scope";
import { ceilingBody, slabBody, slabEdgeBodies, type LayerBody } from "./layer-bodies";

/**
 * Elements as 3D solids for sections, 3D views and plan hiding. A solid is a
 * list of convex pieces; each piece is a loft between two rings with the same
 * number of points (a straight duct is one piece, a radius elbow one piece per
 * pair of consecutive rings, a box one piece with four-point rings). World
 * millimetres: plan x/y, z above project zero (level elevation added).
 */

export interface Piece {
  readonly r0: readonly RunPoint[];
  readonly r1: readonly RunPoint[];
  /** Round or oval: the ring is a sampled curve, so lengthwise edges are only drawn where they are a silhouette. */
  readonly smooth: boolean;
  /** Draw the r0 / r1 ring outline (an open end, a joint, a box face). Interior rings of a smooth bend are not drawn. */
  readonly edge0: boolean;
  readonly edge1: boolean;
  /** Its own material and look, when a body has more than one (a frame beside its glass). Pieces that differ keep the line where they meet flush. */
  readonly finish?: string;
  /** What this piece says of its own surface, for shaded drawings. Absent: as the whole solid. */
  readonly surface?: SurfacePiece;
  /** This upright piece is the hull of an outline with a notch or a hole, which it fills: the outline itself. Drawings use the piece; what measures the body reads this. */
  readonly notched?: readonly Vec2[];
}

const EQUIPMENT_CATEGORY = "equipment" as const;
export type SolidRole = "mep" | "architecture" | typeof EQUIPMENT_CATEGORY;

export interface ElementSolid {
  readonly owner: string;
  /** Fixed view category for legacy pen settings; null leaves category styling to the element's class overrides. */
  readonly category: ViewCategory | null;
  readonly role: SolidRole;
  readonly pieces: readonly Piece[];
  /** Duct and pipe centreline, for single-line (coarse) drawing. */
  readonly centerline?: ReadonlyArray<readonly [RunPoint, RunPoint]>;
  /** Duct and pipe: nominal width (single-line cut markers size from it). */
  readonly sizeMm?: number;
  /** Modeled parts: their triangles in world millimetres (drawn instead of pieces). */
  readonly mesh?: WorldMesh;
  /** Its pieces are separate things (`ObjectClass.drawsJoints`): keep the lines where two of them meet flush. */
  readonly joints?: boolean;
  /** Its own lines, drawn instead of the pieces' edges: pieces that also meet in depth, as a wall with a recess is. */
  readonly outline?: readonly OutlineEdge[];
  /** What the body says of its surface, for shaded drawings. Absent: its element's kind says. */
  readonly surface?: SurfacePiece;
  /**
   * A modeled part in more than one finish: its triangles one finish at a
   * time, for the faces a shaded drawing fills. `mesh` is the same body as one
   * piece, which the lines and cuts come from. Made when asked for.
   */
  readonly painted?: () => WorldMesh;
  /** Its pieces are plates split round their openings: `drawnSolid` joins them, and checks read the exact pieces. */
  readonly divided?: readonly UprightBlock[];
}

/** A solid whose faces carry their own finishes, for a drawing that fills them. */
export function solidInFinishes(solid: ElementSolid): ElementSolid {
  return solid.painted ? { ...solid, mesh: solid.painted() } : solid;
}

const ROUND_SAMPLES = 16;
const DEFAULT_WALL_HEIGHT_MM = 10 * 304.8;
/** The role building elements (walls, slabs, linked-model context) draw with: halftone, receding. */
export const BUILDING_ROLE: SolidRole = "architecture";

const cross3 = (a: RunPoint, b: RunPoint): RunPoint => p3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const lift = (p: RunPoint, dz: number): RunPoint => p3(p.x, p.y, p.z + dz);

/** A ring's outline: a rectangle's four corners, or a round / oval sampled evenly. */
export function ringPoints(r: Ring): RunPoint[] {
  return loftRim(r, r, ROUND_SAMPLES);
}

function sizeRing(center: RunPoint, along: RunPoint, size: RunSize): Ring {
  const t = unit3(along);
  const wAxis = widthAxisFor(t, p3(1, 0, 0));
  let hAxis = unit3(cross3(t, wAxis));
  if (hAxis.z < 0 || (Math.abs(hAxis.z) < 1e-9 && hAxis.y < 0)) hAxis = scale3(hAxis, -1);
  const shape = size.shape === "rect" ? "rect" : size.shape === "oval" ? "oval" : "round";
  const w = drawnWidth(size);
  return { center, a: scale3(wAxis, w / 2), b: scale3(hAxis, (size.shape === "rect" || size.shape === "oval" ? sizeHeight(size) : w) / 2), shape };
}

export function loft(a: Ring, b: Ring, edge0: boolean, edge1: boolean): Piece {
  return { r0: loftRim(a, b, ROUND_SAMPLES), r1: loftRim(b, a, ROUND_SAMPLES), smooth: a.shape !== "rect" && b.shape !== "rect", edge0, edge1 };
}

/** An upright prism over a convex plan outline, from z0 to z1; a tilted end is a sloped plane through that height (`Tilt`). */
function prism(outline: readonly Vec2[], z0: number, z1: number, tilt0?: Tilt, tilt1?: Tilt): Piece {
  return { r0: outline.map((q) => p3(q.x, q.y, tiltedZ(z0, tilt0, q))), r1: outline.map((q) => p3(q.x, q.y, tiltedZ(z1, tilt1, q))), smooth: false, edge0: true, edge1: true };
}

function levelElevation(model: ModelState, levelId: string): number {
  const level = model.elements[levelId];
  return level?.kind === "level" ? level.elevationMm : 0;
}

const PART_CATEGORY: Readonly<Record<string, ViewCategory>> = { air_terminal: "air_terminal", duct_accessory: "duct_fitting", pipe_accessory: "pipe" };

/** Convex hull of plan points (counter-clockwise). */
export function hull2(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2] as Vec2, lower[lower.length - 1] as Vec2, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i] as Vec2;
    while (upper.length >= 2 && cross(upper[upper.length - 2] as Vec2, upper[upper.length - 1] as Vec2, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}


/** Allow for rounding in the mesh engine and its stored coordinates. */
const ROUGH_HEIGHT_MM = 0.05;

/** Where a modeled part stands (absolute mm), as far as it can be told without its solid. */
export interface RoughHeights {
  /** All of it is between these. */
  readonly bottomMm: number;
  readonly topMm: number;
  /** Its top is no lower than `topOverMm`, and its bottom no higher than `bottomUnderMm`. */
  readonly topOverMm: number;
  readonly bottomUnderMm: number;
}

/**
 * A modeled part's rough heights, read without building its solid. Null when only the solid can say: any other element,
 * or a part drawn with more than its model (a curb, a hood, a class's own body).
 */
export function roughPartHeights(model: ModelState, el: BimElement): RoughHeights | null {
  if (el.kind !== "part" || el.planned !== undefined || el.curbMm || el.intakes) return null;
  const type = model.elements[el.typeId];
  if (type?.kind !== "part_type") return null;
  if (model.modelId && model.modelId !== modelInForce()) return withModelInForce(model.modelId, () => roughPartHeights(model, el));
  if (hasClassSolids() && classSolidsFace(el, model.elements, activeClassRegistry())) return null;
  const size = partRoughSize(type.definition, el.values);
  if (!size) return null;
  const box = mountBox(el.mount, size.outer);
  const z = levelElevation(model, el.levelId) + el.offsetMm;
  // Its own point too: a part whose voids leave nothing of it is read as standing there.
  const bottomMm = z + Math.min(0, box.min[2]) - ROUGH_HEIGHT_MM;
  const topMm = z + Math.max(0, box.max[2]) + ROUGH_HEIGHT_MM;
  // What is sure is told along the part's own height, so it says nothing of one stood on its side.
  if (el.mount || !size.sure) return { bottomMm, topMm, topOverMm: bottomMm, bottomUnderMm: topMm };
  return { bottomMm, topMm, topOverMm: z + size.sure.topOver - ROUGH_HEIGHT_MM, bottomUnderMm: z + size.sure.bottomUnder + ROUGH_HEIGHT_MM };
}

/**
 * The element as a solid, or null when it has no body (annotations,
 * documents, systems). `floorMm` places legacy elements that carry no level
 * elevation (the drawing view's level). `standing`: the body in that view's
 * phase, joined and cut only by what stands in it. `detail`: the detail level
 * that view shows the element at, fine when nothing says (a clash, a route).
 */
export function elementSolid(model: ModelState, el: BimElement, floorMm: number, purpose: ClassSolidPurpose = "display", standing?: PhaseStanding, detail?: DetailLevel): ElementSolid | null {
  // A part may be drawn from a mesh file this host holds for its model.
  if (el.kind === "part" && model.modelId && model.modelId !== modelInForce()) return withModelInForce(model.modelId, () => elementSolid(model, el, floorMm, purpose, standing, detail));
  const ctx: KindSolidContext = { elements: model.elements, floorMm, ...(standing ? { standing } : {}), ...(detail ? { detail } : {}) };
  const byClass = hasClassSolids() ? classSolidsOf(el, ctx, activeClassRegistry(), purpose) : null;
  if (byClass) return solidOfParts(el.id, byClass);
  const row = kindRowOf(el.kind);
  if (row?.solid) {
    const shape = row.solid(el, ctx);
    const solid = shape ? solidOfShape(el.id, shape) : null;
    return row.surfaceQuery && solid?.mesh ? { ...solid, mesh: { ...solid.mesh, surface: true } } : solid;
  }
  switch (el.kind) {
    case "run_segment": {
      const z = levelElevation(model, el.levelId);
      const category: ViewCategory = el.domain === "duct" ? "duct" : el.domain === "profile" ? EQUIPMENT_CATEGORY : "pipe";
      if (el.flex) {
        const rings = flexRings(el).map((r) => ({ ...r, center: lift(r.center, z) }));
        const pieces: Piece[] = [];
        const centerline: Array<readonly [RunPoint, RunPoint]> = [];
        for (let i = 1; i < rings.length; i++) {
          const a = rings[i - 1];
          const b = rings[i];
          if (!a || !b) continue;
          pieces.push(loft(a, b, i === 1, i === rings.length - 1));
          centerline.push([a.center, b.center]);
        }
        return { owner: el.id, category, role: "mep", pieces, centerline, sizeMm: sizeWidth(el.size) };
      }
      const a = lift(el.start, z);
      const b = lift(el.end, z);
      const along = sub3(b, a);
      if (len3(along) < 1e-6) return null;
      const fromLibrary = [el.links.start, el.links.end].some((l) => {
        const f = l ? model.elements[l.elementId] : undefined;
        return f?.kind === "run_fitting" && cutsStraightEnd(f);
      });
      const piece = fromLibrary ? straightPiece(model.elements, el) : null;
      const s = piece ? lift(piece.start, z) : a;
      const e = piece ? lift(piece.end, z) : b;
      // A riser is turned the way the elbows into it turn it.
      const rings = el.domain === "duct" ? segmentRings(model.elements, el) : null;
      const end0 = rings ? { ...rings.start, center: s } : sizeRing(s, along, el.size);
      const end1 = rings ? { ...rings.end, center: e } : sizeRing(e, along, el.size);
      const spans = purpose === "display" ? interruptedPipeSpans(model.elements, el) : null;
      const pieces = piece && piece.lengthMm <= 0 ? []
        : spans ? spans.map(([start, end]) => {
          const axis = unit3(along);
          return loft({ ...end0, center: add3(a, scale3(axis, start)) }, { ...end1, center: add3(a, scale3(axis, end)) }, true, true);
        })
        : el.domain === "profile" && el.size.shape === "rect" && el.size.openWallMm !== undefined
          ? openSectionTubes([{ rings: [end0, end1], faceted: true }], el.size).flatMap(({ rings: [from, to] }) =>
            from && to ? [loft(from, to, true, true)] : [])
          : [loft(end0, end1, true, true)];
      return { owner: el.id, category, role: "mep", pieces, centerline: [[a, b]], sizeMm: sizeWidth(el.size) };
    }
    case "run_fitting": {
      const z = levelElevation(model, el.levelId);
      const category: ViewCategory = el.domain === "duct" ? "duct_fitting" : el.domain === "profile" ? EQUIPMENT_CATEGORY : "pipe";
      const center = lift(el.position, z);
      const centerline = el.ports.map((port) => [lift(port.position, z), center] as const);
      const size = el.ports[0]?.size;
      const pieces: Piece[] = [];
      if (drawsLibraryBody(el)) {
        for (const tube of fittingBody(model.elements, el).tubes) {
          const rings = tube.rings.map((r) => ({ ...r, center: lift(r.center, z) }));
          for (let i = 0; i + 1 < rings.length; i++) {
            const r0 = rings[i];
            const r1 = rings[i + 1];
            if (r0 && r1) pieces.push(loft(r0, r1, i === 0 || tube.faceted, i + 2 === rings.length || tube.faceted));
          }
        }
      }
      if (pieces.length === 0) {
        // No library body: each port's size carried to the fitting's centre.
        for (const port of el.ports) {
          const p = lift(port.position, z);
          const along = sub3(center, p);
          if (len3(along) < 1) continue;
          pieces.push(loft(sizeRing(p, along, port.size), sizeRing(center, along, port.size), true, false));
        }
      }
      return { owner: el.id, category, role: "mep", pieces, centerline, ...(size ? { sizeMm: sizeWidth(size) } : {}) };
    }
    case "part": {
      if (el.planned !== undefined) return null;
      const type = model.elements[el.typeId];
      if (type?.kind !== "part_type") return null;
      const z = levelElevation(model, el.levelId) + el.offsetMm;
      const drawnAs = PART_CATEGORY[type.definition.category] ?? EQUIPMENT_CATEGORY;
      const role: SolidRole = drawnAs === "air_terminal" || drawnAs === EQUIPMENT_CATEGORY ? EQUIPMENT_CATEGORY : "mep";
      // Clash roles describe the body. Drawing categories follow the same class
      // precedence as Visibility/Graphics, including explicit classifications.
      const category = elementViewCategory(model.elements, el);
      // A curb is real: drawn from the host up to the base under the part's footprint, so 3D, sections and elevations show what it stands on.
      const curb: Piece[] = [];
      if (el.curbMm && el.curbMm > 0) {
        const b = localBounds(resolveGeometry(type.definition, el.values));
        const outline = [partToWorld(el, { x: b.min[0], y: b.min[1] }), partToWorld(el, { x: b.max[0], y: b.min[1] }), partToWorld(el, { x: b.max[0], y: b.max[1] }), partToWorld(el, { x: b.min[0], y: b.max[1] })];
        curb.push(prism(outline, z + b.min[2] - el.curbMm, z + b.min[2]));
      }
      const ready = partModelReady(type.definition);
      const prismRings = ready ? null : singleDrawingPrism(type.definition, el.values);
      const modeled = ready || prismRings !== null;
      const pieces: Piece[] = [...curb];
      const world = (x: number, y: number) => partToWorld(el, { x, y });
      let mesh: { readonly positions: Float64Array; readonly indices: Uint32Array } | null = null;
      // A modeled part is its mesh; its hoods, louvers and screens are drawn beside it as primitives.
      const group = surfaceGroupOfPart(type.definition.category);
      let meshSurface: SurfacePiece | undefined;
      for (const prim of modeled ? placedIntakePrimitives(type, el) : placedGeometry(type, el)) {
        const surface: { readonly surface?: SurfacePiece } = prim.material ? { surface: { group, materialId: prim.material } } : {};
        if (prim.kind === "box") {
          const [cx, cy, cz] = prim.center;
          const [sx, sy, sz] = prim.size;
          const outline = [world(cx - sx / 2, cy - sy / 2), world(cx + sx / 2, cy - sy / 2), world(cx + sx / 2, cy + sy / 2), world(cx - sx / 2, cy + sy / 2)];
          pieces.push({ ...prism(outline, z + cz - sz / 2, z + cz + sz / 2), ...surface });
        } else if (prim.kind === "cylinder") {
          const [cx, cy, cz] = prim.center;
          const h = prim.height / 2;
          const local = (x: number, y: number, zz: number) => {
            const q = world(x, y);
            return p3(q.x, q.y, z + zz);
          };
          const axis = prim.axis === "z" ? p3(0, 0, 1) : prim.axis === "x" ? p3(1, 0, 0) : p3(0, 1, 0);
          const c0 = local(cx - axis.x * h, cy - axis.y * h, cz - axis.z * h);
          const c1 = local(cx + axis.x * h, cy + axis.y * h, cz + axis.z * h);
          const ring = (c: RunPoint): Ring => {
            const t = unit3(sub3(c1, c0));
            const wa = widthAxisFor(t, p3(1, 0, 0));
            return { center: c, a: scale3(wa, prim.radius), b: scale3(unit3(cross3(t, wa)), prim.radius), shape: "round" };
          };
          pieces.push({ ...loft(ring(c0), ring(c1), true, true), ...surface });
        } else if (prim.kind === "lying_extrusion") {
          // Stood on its side: a notched cross-section is a mesh of itself (the first one), else its convex pieces.
          const at = (q: Vec3): RunPoint => {
            const w = world(q[0], q[1]);
            return p3(w.x, w.y, z + q[2]);
          };
          const shape: ReturnType<typeof lyingMesh> | null = modeled || mesh || lyingIsConvex(prim) ? null : lyingMesh(prim);
          if (shape?.exact) {
            const positions: Float64Array = new Float64Array(shape.positions.length);
            for (let i = 0; i + 2 < positions.length; i += 3) {
              const q = at([coordinate(shape.positions, i), coordinate(shape.positions, i + 1), coordinate(shape.positions, i + 2)]);
              positions.set([q.x, q.y, q.z], i);
            }
            mesh = { positions, indices: shape.indices };
            meshSurface = surface.surface;
          } else {
            for (const [r0, r1] of lyingConvexPieces(prim)) pieces.push({ r0: r0.map(at), r1: r1.map(at), smooth: false, edge0: true, edge1: true, ...surface });
          }
        } else {
          const outline = prim.profile.map((q) => world(q.x, q.y));
          // An outline with a notch (an L, a T) is a mesh of itself; a piece is convex, so it would fill the notch.
          const shape: ReturnType<typeof prismMesh> = modeled || mesh || isConvexRing(outline) ? null : prismMesh(outline, z + prim.z, z + prim.z + prim.height);
          if (shape) {
            mesh = shape;
            meshSurface = surface.surface;
          } else pieces.push({ ...prism(hull2(outline), z + prim.z, z + prim.z + prim.height), ...(isConvexRing(outline) ? {} : { notched: outline }), ...surface });
        }
      }
      const joints = pieces.length > 1 && elementDrawsJoints(model.elements, el) ? { joints: true } : {};
      if (mesh) return { owner: el.id, category, role, pieces, ...joints, mesh: { ...mesh, edges: meshEdges(mesh.positions, mesh.indices), ...(meshSurface ? { surfaces: { list: [meshSurface] } } : {}) } };
      // A part that takes a shape from a file this host hasn't loaded draws nothing, never a box in its place.
      if (ready && !fileShapesLoaded(type.definition.model?.features)) return { owner: el.id, category, role, pieces };
      if (modeled) {
        const local = prismRings ? convexPrismMesh(prismRings) : partMesh(type.definition, el.values, detail);
        const placed = (own: { readonly positions: Float32Array | Float64Array }) => {
          const mounted = mountedPositions(own.positions, el.mount);
          const positions = new Float64Array(mounted.length);
          for (let i = 0; i < mounted.length; i += 3) {
            const w = partToWorld(el, { x: mounted[i] ?? 0, y: mounted[i + 1] ?? 0 });
            positions[i] = w.x;
            positions[i + 1] = w.y;
            positions[i + 2] = z + (mounted[i + 2] ?? 0);
          }
          return { mounted, positions };
        };
        const { mounted, positions } = placed(local);
        const finishes = modelFinishes(type.definition);
        const named = (material: string | undefined): SurfacePiece => ({ group, ...(material ? { materialId: material } : {}) });
        const whole: ElementSolid = { owner: el.id, category, role, pieces, mesh: { positions, indices: local.indices, edges: meshEdges(mounted, local.indices), ...(finishes.length === 1 ? { surfaces: { list: [named(finishes[0])] } } : {}) } };
        if (finishes.length < 2) return whole;
        return { ...whole, painted: () => joinedInFinishes(partMaterialMeshes(type.definition, el.values, detail).map((m) => ({ surface: named(m.material), positions: placed(m.mesh).positions, indices: m.mesh.indices }))) };
      }
      return { owner: el.id, category, role, pieces, ...joints };
    }
    case "wall": {
      const d = sub(el.end, el.start);
      if (Math.hypot(d.x, d.y) < 1e-6) return null;
      const n = perp(unit(d));
      const half = el.thickness / 2;
      const height = el.height > 0 ? el.height : DEFAULT_WALL_HEIGHT_MM;
      const outline = [
        { x: el.start.x + n.x * half, y: el.start.y + n.y * half },
        { x: el.end.x + n.x * half, y: el.end.y + n.y * half },
        { x: el.end.x - n.x * half, y: el.end.y - n.y * half },
        { x: el.start.x - n.x * half, y: el.start.y - n.y * half },
      ];
      // A wall whose top or base follows a surface (or stands off its level) is drawn from its body profile: sloped under a pitched roof, stepped under two floors.
      const profile = wallBodyProfile(el);
      const blocks = hostSolidBlocks(model.elements, el, height, profile, standing);
      const piecesOf = (from: NonNullable<typeof blocks>) => from.map((b) => prism(b.outline, floorMm + b.z0, floorMm + b.z1, b.tilt0, b.tilt1));
      const pieces = blocks ? piecesOf(blocks) : [prism(outline, floorMm, floorMm + height)];
      if (wallCutsOf(model.elements, el).recesses.length === 0) return { owner: el.id, category: "walls", role: BUILDING_ROLE, pieces };
      const lines = outlineEdges(piecesOf(hostSolidBlocks(model.elements, el, height, profile, standing, OUTLINE_SAME_BACK_MM) ?? []));
      return { owner: el.id, category: "walls", role: BUILDING_ROLE, pieces, outline: lines };
    }
    case "column": {
      // A column with its own section (an imported I or H) is that outline, upright over its span.
      const plan = columnSectionPlan(el);
      if (plan) {
        const span = columnVerticalSpan(model.elements, el, floorMm, DEFAULT_WALL_HEIGHT_MM);
        const mesh = uprightSectionMesh(plan, span.baseZMm, span.topZMm, columnSectionHolePlan(el));
        const solid = mesh && solidOfShape(el.id, { form: "mesh", ...mesh, category: "structure", role: BUILDING_ROLE });
        if (solid) return solid;
      }
      const hx = el.size.x / 2;
      const hy = el.size.y / 2;
      const c = el.position;
      const span = columnVerticalSpan(model.elements, el, floorMm, DEFAULT_WALL_HEIGHT_MM);
      const rad = el.placement?.kind === "point" && el.placement.rotationDeg ? (el.placement.rotationDeg * Math.PI) / 180 : 0;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rot = (dx: number, dy: number): Vec2 => ({ x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos });
      return {
        owner: el.id,
        category: "structure",
        role: BUILDING_ROLE,
        pieces: [prism([rot(-hx, -hy), rot(hx, -hy), rot(hx, hy), rot(-hx, hy)], span.baseZMm, span.topZMm)],
      };
    }
    case "beam": {
      // A beam with its own section (an imported I, L or angle) is that outline swept along its line.
      const own = beamSectionMesh(el, floorMm);
      if (!own && purpose === "check" && !statedBeamDimensions(model.elements, el)) return null;
      const swept = own ?? rolledBeamMesh(el, { elements: model.elements, floorMm });
      const sweptSolid = swept && solidOfShape(el.id, { form: "mesh", ...swept, category: "structure", role: BUILDING_ROLE });
      if (sweptSolid) return sweptSolid;
      const block = rectangularBeamPrism(el, { elements: model.elements, floorMm });
      if (!block) return null;
      const piece = prism(block.outline, block.z0, block.z1, block.tilt0, block.tilt1);
      return { owner: el.id, category: "structure", role: BUILDING_ROLE, pieces: [piece] };
    }
    case "load_point": {
      // A short octagonal stub at its pipe end ("nub"), so it shows and can be picked in 3D.
      const at = loadPointPosition(model.elements, el);
      if (!at) return null;
      const z = levelElevation(model, at.levelId) + at.point.z;
      const r = 60;
      const outline = Array.from({ length: 8 }, (_, i) => ({ x: at.point.x + r * Math.cos((i * Math.PI) / 4), y: at.point.y + r * Math.sin((i * Math.PI) / 4) }));
      return { owner: el.id, category: "pipe", role: "mep", pieces: [prism(outline, z - r, z + r)] };
    }
    default:
      return null;
  }
}

/** Meshes in one, remembering what each one's triangles show. Its lines are the whole body's, so it has none. */
function joinedInFinishes(meshes: ReadonlyArray<{ readonly surface: SurfacePiece; readonly positions: Float64Array; readonly indices: Uint32Array }>): WorldMesh {
  const positions = new Float64Array(meshes.reduce((n, m) => n + m.positions.length, 0));
  const indices = new Uint32Array(meshes.reduce((n, m) => n + m.indices.length, 0));
  const of = new Uint16Array(indices.length / 3);
  let v = 0;
  let k = 0;
  meshes.forEach((m, which) => {
    positions.set(m.positions, v);
    of.fill(which, k / 3, (k + m.indices.length) / 3);
    for (const i of m.indices) indices[k++] = v / 3 + i;
    v += m.positions.length;
  });
  return { positions, indices, edges: [], surfaces: { list: meshes.map((m) => m.surface), of } };
}

/** A row's solid shape as pieces: a run lofted end to end, a prism as one box piece, or an indexed world triangle mesh. */
export function solidOfShape(owner: string, shape: KindSolidShape): ElementSolid | null {
  const material = shapeMaterial(shape);
  const surface: SurfacePiece = { group: surfaceGroupOfShape(shape), ...(material ? { materialId: material } : {}) };
  if (shape.form === "prism") return { owner, surface, category: shape.category, role: shape.role, pieces: [prism(shape.outline, shape.z0, shape.z1)] };
  if (shape.form === "prisms") return { owner, surface, category: shape.category, role: shape.role, pieces: shape.blocks.map((b) => prism(b.outline, b.z0, b.z1, b.tilt0, b.tilt1)), ...(shape.divided ? { divided: shape.blocks } : {}) };
  if (shape.form === "mesh") {
    const vertexCount = Math.floor(shape.positionsMm.length / 3);
    const triCount = Math.floor(shape.indices.length / 3);
    if (vertexCount < 3 || triCount < 1) return null;
    const posLen = vertexCount * 3;
    const idxLen = triCount * 3;
    const positions = new Float64Array(posLen);
    for (let i = 0; i < posLen; i++) positions[i] = shape.positionsMm[i] ?? 0;
    const indices = new Uint32Array(idxLen);
    for (let i = 0; i < idxLen; i++) indices[i] = shape.indices[i] ?? 0;
    return { owner, surface, category: shape.category, role: shape.role, pieces: [], mesh: { positions, indices, edges: meshEdges(positions, indices) } };
  }
  if (shape.form === "swept_disk") {
    const built = tessellateSweptDisk(shape.paths, { radialSegments: shape.radialSegments ?? 8 });
    if (built.positionsMm.length < 9 || built.indices.length < 3) return null;
    const centerline: Array<[RunPoint, RunPoint]> = [];
    let maxDia = 0;
    for (const p of shape.paths) {
      if (p.radiusMm * 2 > maxDia) maxDia = p.radiusMm * 2;
      const pts = sampleSweptDiskCenterline(p, 3);
      let previous: RunPoint | undefined;
      for (const point of pts) {
        if (previous) centerline.push([previous, point]);
        previous = point;
      }
    }
    return {
      owner,
      surface,
      category: shape.category,
      role: shape.role,
      pieces: [],
      mesh: { positions: built.positionsMm, indices: built.indices, edges: meshEdges(built.positionsMm, built.indices) },
      // A nonempty tessellation guarantees at least one valid segment.
      centerline, sizeMm: maxDia,
    };
  }
  const along = sub3(shape.b, shape.a);
  if (len3(along) < 1e-6) return null;
  return { owner, surface, category: shape.category, role: shape.role, pieces: [loft(sizeRing(shape.a, along, shape.size), sizeRing(shape.b, along, shape.size), true, true)], centerline: [[shape.a, shape.b]], sizeMm: shape.sizeMm };
}

/** A solid as views draw its outside: a body divided round its openings is whole plates, as a floor with openings is. */
export function drawnSolid(solid: ElementSolid): ElementSolid {
  if (!solid.divided) return solid;
  const pieces: Piece[] = [];
  const positions: number[] = [];
  const indices: number[] = [];
  for (const plate of wholePlates(solid.divided)) {
    const { outline, holes = [], z0, z1, tilt0, tilt1 } = plate;
    if (!holes.length && isConvexRing(outline)) {
      pieces.push(prism(outline, z0, z1, tilt0, tilt1));
      continue;
    }
    const body = layerSolid(solid.owner, { outline, holes, z0, z1, ...(tilt0 ? { tilt: tilt0 } : {}) });
    pieces.push(...(body?.pieces ?? []));
    if (!body?.mesh) continue;
    const first = positions.length / 3;
    for (const v of body.mesh.positions) positions.push(v);
    for (const i of body.mesh.indices) indices.push(first + i);
  }
  const mesh = { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
  return { owner: solid.owner, ...(solid.surface ? { surface: solid.surface } : {}), category: solid.category, role: solid.role, pieces, ...(indices.length ? { mesh: { ...mesh, closed: true, edges: meshEdges(mesh.positions, mesh.indices) } } : {}) };
}

/** Whether a solid has anything to draw. A wall a door fills, or a part whose mesh file isn't loaded, has a solid with nothing in it. */
export function hasSolidBody(solid: ElementSolid | null | undefined): boolean {
  return !!solid && (solid.pieces.length > 0 || (solid.mesh?.indices.length ?? 0) > 0);
}

/** A class body's parts as one solid: every part's pieces, cut alike in sections; category and role from the first part. */
function solidOfParts(owner: string, parts: readonly ClassSolidPart[]): ElementSolid | null {
  const first = parts[0];
  if (!first) return null;
  // A closure differs from what is round it in colour alone, which a drawing of lines doesn't show.
  const finishOf = (part: ClassSolidPart) => `${part.look === "glazing" ? "glazing" : "solid"}:${part.materialId ?? ""}`;
  const several = parts.some((part) => finishOf(part) !== finishOf(first));
  const pieces: Piece[] = [];
  const meshes: Array<{ surface: SurfacePiece; positions: Float64Array; indices: Uint32Array }> = [];
  for (const part of parts) {
    const s = solidOfShape(owner, part.shape);
    if (!s) continue;
    const finish = finishOf(part);
    const material = shapeMaterial(part.shape) ?? part.materialId;
    const surface: SurfacePiece = { group: surfaceGroupOfClassPart(part), ...(material ? { materialId: material } : {}) };
    for (const p of s.pieces) pieces.push({ ...p, surface, ...(several ? { finish } : {}) });
    if (s.mesh) meshes.push({ surface, positions: s.mesh.positions, indices: s.mesh.indices });
  }
  if (pieces.length === 0 && meshes.length === 0) return null;
  const joined = meshes.length > 0 ? joinedInFinishes(meshes) : null;
  return { owner, category: first.shape.category, role: first.shape.role, pieces, ...(joined ? { mesh: { ...joined, edges: meshEdges(joined.positions, joined.indices) } } : {}) };
}

// ── Floors and ceilings in 3D views ─────────────────────────────────────────

/**
 * The element as a 3D view draws it: its solid (`elementSolid`), and for a
 * floor slab or a ceiling, which have none there, its body
 * (`layer-bodies.ts`, the one the mesh export writes). Plans, sections, clash
 * and routing read slabs and ceilings through their own tops and faces, so
 * they keep `elementSolid`; a printed 3D view needs the body to draw the
 * floor and to hide what is behind it.
 */
export function viewSolid3d(model: ModelState, el: BimElement, floorMm: number, standing?: PhaseStanding, detail?: DetailLevel): ElementSolid | null {
  if (el.kind === "run_fitting" && isFaceConnection(model.elements, el)) return null;
  const own = elementSolid(model, el, floorMm, "display", standing, detail);
  const solid = own && drawnSolid(own);
  if (solid && el.kind === "run_segment") {
    const cut = faceOpeningMesh(model.elements, el, { floorMm: levelElevation(model, el.levelId) });
    if (cut) {
      const positions = Float64Array.from(cut.positions);
      const indices = Uint32Array.from(cut.indices);
      return { ...solid, pieces: [], mesh: { positions, indices, edges: meshEdges(positions, indices) } };
    }
  }
  if (solid) return solid;
  if (el.kind === "slab") {
    const body = slabBody(el, floorMm);
    const floor = body ? layerSolid(el.id, body) : null;
    const edges = slabEdgeBodies(el, floorMm);
    if (edges.length === 0) return floor;
    // Turned-down edges: one loft per slab edge, from its underside width to its bottom width, beside the slab's own body.
    const pieces: Piece[] = edges.flatMap((e) =>
      e.segments.map((s): Piece => {
        const at = (q: Vec2, z: number) => p3(q.x, q.y, tiltedZ(z, e.tilt, q));
        return {
          r0: [s.outerA, s.outerB, s.innerTopB, s.innerTopA].map((q) => at(q, e.underZ)),
          r1: [s.outerA, s.outerB, s.innerBotB, s.innerBotA].map((q) => at(q, e.bottomZ)),
          smooth: false,
          edge0: true,
          edge1: true,
        };
      }),
    );
    const base = floor ?? { owner: el.id, category: "structure" as const, role: BUILDING_ROLE, pieces: [] };
    return { ...base, pieces: [...base.pieces, ...pieces] };
  }
  const c = asCeiling(el);
  if (!c) return null;
  const level = model.elements[c.levelId];
  const body = ceilingBody(c, level?.kind === "level" ? level.elevationMm : floorMm);
  return body ? layerSolid(el.id, body) : null;
}

/**
 * A floor or ceiling body as a solid. A convex outline with no holes is one
 * piece, so a 3D crop box through it caps it as it caps a wall. Anything else
 * (an L, a floor with a stair hole) is one closed mesh whose caps are the
 * outline with its holes bridged in and ear-clipped, every corner shared with
 * the sides: only its creases and silhouette draw, never the triangles'
 * seams. If the triangles don't cover it exactly, it falls back to convex
 * pieces (right, with their seams drawn).
 */
export function layerSolid(owner: string, body: LayerBody): ElementSolid | null {
  const outline = cleanRing2(body.outline);
  if (outline.length < 3 || !(body.z1 > body.z0)) return null;
  const holes = body.holes.map((h) => cleanRing2(h)).filter((h) => h.length >= 3);
  const base = { owner, category: "structure" as const, role: BUILDING_ROLE };
  if (holes.length === 0 && isConvexRing(outline)) return { ...base, pieces: [prism(outline, body.z0, body.z1, body.tilt, body.topTilt ?? body.tilt)] };
  const mesh = layerMesh(outline, holes, body);
  if (mesh) return { ...base, pieces: [], mesh: { ...mesh, closed: true, edges: meshEdges(mesh.positions, mesh.indices) } };
  return { ...base, pieces: areaConvexPieces(outline, holes).map((piece) => prism(piece, body.z0, body.z1, body.tilt, body.topTilt ?? body.tilt)) };
}

/** A layer body as a closed mesh (one vertex per corner and face height), or null when its caps can't be triangulated exactly. */
function layerMesh(outlineRaw: readonly Vec2[], holesRaw: readonly (readonly Vec2[])[], body: LayerBody): { positions: Float64Array; indices: Uint32Array } | null {
  const outline = signedArea2(outlineRaw) < 0 ? [...outlineRaw].reverse() : [...outlineRaw];
  const holes = holesRaw.map((h) => (signedArea2(h) > 0 ? [...h].reverse() : [...h]));
  const ring = holes.length > 0 ? mergeHolesIntoRing(outline, holes) : outline;
  const tris = triangulatePolygon2(ring);
  const ids = new Map<string, number>();
  const corners: Vec2[] = [];
  const idOf = (q: Vec2): number => {
    const key = `${q.x},${q.y}`;
    let i = ids.get(key);
    if (i === undefined) {
      i = corners.length;
      ids.set(key, i);
      corners.push(q);
    }
    return i;
  };
  const rings = [outline, ...holes].map((r) => r.map(idOf));
  const caps: number[] = [];
  let covered = 0;
  for (let t = 0; t + 2 < tris.length; t += 3) {
    const a = ring[tris[t] ?? 0] as Vec2;
    const b = ring[tris[t + 1] ?? 0] as Vec2;
    const c = ring[tris[t + 2] ?? 0] as Vec2;
    const area = ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
    if (Math.abs(area) < 1e-9) continue;
    covered += Math.abs(area);
    caps.push(idOf(a), idOf(b), idOf(c));
  }
  // A hole the bridging skipped, or an outline the ear clipping gave up on (its fallback fan overlaps), leaves the caps short or over.
  const net = signedArea2(outline) - holes.reduce((sum, h) => sum + Math.abs(signedArea2(h)), 0);
  if (!(net > 0) || Math.abs(covered - net) > 1e-6 * Math.max(1, net)) return null;
  const n = corners.length;
  const positions = new Float64Array(n * 6);
  corners.forEach((q, i) => {
    positions.set([q.x, q.y, tiltedZ(body.z0, body.tilt, q)], i * 3);
    positions.set([q.x, q.y, tiltedZ(body.z1, body.topTilt ?? body.tilt, q)], (n + i) * 3);
  });
  const indices: number[] = [];
  // Top counter-clockwise seen from above, the underside the other way round.
  for (let t = 0; t + 2 < caps.length; t += 3) {
    const a = caps[t] as number;
    const b = caps[t + 1] as number;
    const c = caps[t + 2] as number;
    indices.push(n + a, n + b, n + c, a, c, b);
  }
  // Sides face out of the material: the outline runs counter-clockwise, each hole clockwise.
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i] as number;
      const b = r[(i + 1) % r.length] as number;
      indices.push(a, b, n + b, a, n + b, n + a);
    }
  }
  return { positions, indices: Uint32Array.from(indices) };
}

/**
 * True when records of `kind` have a body (the kernel's runs, fittings and parts, or a row with a `solid` face).
 * A class body (`kernel.class_solids`) fills its host's void: plans keep drawing it as its class plan graphics in the host's gap, never hidden under the host.
 */
export function kindHasBody(kind: string): boolean {
  return KERNEL_BODY_KINDS.has(kind) || kindRowOf(kind)?.solid !== undefined;
}

/** The space a kind row's whole body fills, plan and height above project zero. Null when it gives none. */
export function kindBodyBox(elements: ModelState["elements"], el: BimElement, floorMm: number): { readonly min: RunPoint; readonly max: RunPoint } | null {
  const shape = kindRowOf(el.kind)?.solid?.(el, { elements, floorMm, whole: true });
  if (!shape) return null;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  const grow = (x: number, y: number, z: number) => {
    min.x = Math.min(min.x, x); min.y = Math.min(min.y, y); min.z = Math.min(min.z, z);
    max.x = Math.max(max.x, x); max.y = Math.max(max.y, y); max.z = Math.max(max.z, z);
  };
  for (const part of shape.form === "prisms" ? shape.blocks.map((block) => ({ ...shape, blocks: [block] })) : [shape]) {
    const solid = solidOfShape(el.id, part);
    if (!solid) return null;
    for (const piece of solid.pieces) for (const q of [...piece.r0, ...piece.r1]) grow(q.x, q.y, q.z);
    const at = solid.mesh?.positions ?? [];
    for (let i = 0; i + 2 < at.length; i += 3) grow(at[i] as number, at[i + 1] as number, at[i + 2] as number);
  }
  return [min.x, min.y, min.z, max.x, max.y, max.z].every(Number.isFinite) ? { min, max } : null;
}

const KERNEL_BODY_KINDS: ReadonlySet<string> = new Set(["run_segment", "run_fitting", "part"]);

/** The points an element was placed by. How far it reaches from them is `reachesPlanBox` (plan-bounds.ts). */
export function planPointsOf(el: BimElement): Vec2[] {
  if (el.kind === "grid") return gridCurveExtremes(gridCurveOf(el));
  if ("start" in el && "end" in el) return [el.start, el.end];
  if (el.kind === "run_fitting") return [el.position, ...el.ports.map((p) => p.position)];
  if ("position" in el) return [el.position];
  if ("outline" in el) return [...el.outline];
  const row = kindRowOf(el.kind);
  const pts = row?.shape?.points?.(el);
  if (pts && pts.length > 0) return [...pts];
  const anchor = row?.anchor?.(el);
  return anchor ? [anchor] : [];
}

/** One number of a mesh's position list, at a place the caller's loop has already bounded. */
function coordinate(positions: ArrayLike<number>, at: number): number {
  const value = positions[at];
  if (value === undefined) throw new RangeError(`The mesh has no coordinate at ${at}.`);
  return value;
}

/** Eight corners of a mesh's axis-aligned world box for 2D and 3D views. */
export function meshAabbCorners(positions: ArrayLike<number>): RunPoint[] {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x !== undefined && x < minX) minX = x;
    if (y !== undefined && y < minY) minY = y;
    if (z !== undefined && z < minZ) minZ = z;
    if (x !== undefined && x > maxX) maxX = x;
    if (y !== undefined && y > maxY) maxY = y;
    if (z !== undefined && z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return [];
  const out: RunPoint[] = [];
  for (const x of [minX, maxX]) for (const y of [minY, maxY]) for (const z of [minZ, maxZ]) out.push({ x, y, z });
  return out;
}
