import { OUTLINE_WITH_HOLES, polygonAreaAndCentroid, type ImportExtrusion, type ImportPoint } from "@permitzip/bim-kernel";
import type { ReadEntity, StepFile, StepToken } from "../read";
import { notchedPrismFromFaces, type NotchedPrismFace } from "./notched-prism";
import { trimmedBox } from "./box-trims";
import { cappedPrism, clipFootCut, clipTopCut, withFootCut, withTopCut } from "./top-cuts";

/**
 * Placements and the solids the importer reads exactly (round 9 I9): local
 * placements, extruded area solids of rectangle, circle and polyline
 * profiles (and the bounding rectangle of a standard steel section), mapped
 * items, bounding boxes, the bounds of meshes, a wall's or a slab's brep
 * that is an upright prism (holes and all) and a beam's brep that is a prism
 * along its length (as that extrusion), and a space's footprint inside its
 * bounding box (as that outline pushed up the box). Everything else is
 * reported in words and kept on the linked model.
 */

/** What to read beyond the bounds of a mesh. */
export interface ReadShapeOptions {
  /** Product axes for bounding circular extrusions in placement coordinates as well as world coordinates. */
  readonly boundsFrame?: Frame;
  /**
   * Read a faceted brep that is one footprint pushed straight up as that extrusion (see `meshPrism`). For walls and
   * slabs only: a brep beam or a lying member is upright too, and reading it as a vertical prism would turn it on its end.
   */
  readonly meshPrisms?: boolean;
  /**
   * Read a faceted brep that is one section pushed straight along its longest edge as that extrusion (see
   * `meshPrismAlong`). For beams: a beam's length is its longest edge, whichever way it lies.
   */
  readonly meshPrismsAlong?: boolean;
  /**
   * Read a brep or a surface model whose corners all lie on its two square ends, the same section at each, as that
   * section pushed between them when the faces fully cover its sides (see `runPrism`), and a regular polygon on a circle as
   * that circle. For straight run pieces: Revit writes a pipe as a tube of flat faces (its sides split into triangles
   * or not), its ends polygons whose corners are on the pipe's outside.
   */
  readonly meshRuns?: boolean;
  /**
   * When the shape is only a bounding box, read its FootPrint (one closed polyline inside that box) as the outline
   * pushed up the box's height (see `footprintPrism`). For spaces: ArchiCAD writes zones as a box and a footprint.
   */
  readonly footprints?: boolean;
  /**
   * With `meshPrisms`: a brep that isn't such a prism only because thin horizontal slots are cut into it reads as the
   * prism without them (see `slottedPrism`). For walls: ArchiCAD writes some with 3 mm slots cut into them.
   */
  readonly slottedPrisms?: boolean;
  /**
   * With `meshPrisms`: a brep that isn't such a prism only because shallow notches, slots or rebates are cut into it
   * (each within `MESH_NOTCH_DEPTH_MM` and 20% of slab thickness, together at most `MESH_NOTCH_VOLUME` of it) reads as its
   * outline pushed up (see `notchedPrism`). For slabs: ArchiCAD cuts insulated flat roofs and floor fields so.
   */
  readonly notchedPrisms?: boolean;
  /**
   * Read planes cutting an upright solid's top (a half-space clipping it, or a brep's top faces) as its top cuts
   * (`ImportTopCut`, see `top-cuts.ts`), and planes cutting its foot as its foot cuts; and a half-space that takes a
   * slab right across a box off it as the smaller box left (see `box-trims.ts`). For walls: a wall's body profile
   * keeps a top and a foot that aren't level.
   */
  readonly topCuts?: boolean;
}

/** A footprint corner may stand this far outside its bounding box, mm. */
const FOOTPRINT_IN_BOX_MM = 1;

/** Corners at the same height, or on the same upright face, to this, mm. */
const MESH_PRISM_MM = 0.5;
/** Breps with more faces than this aren't searched for a prism (the outline search is quadratic). */
const MESH_PRISM_MAX_FACES = 256;
/** Shapes with more faces than this aren't read as a run piece (a tube of a few dozen faces is usual). */
const RUN_PRISM_MAX_FACES = 4096;
/** A slot `slottedPrism` leaves out is no higher than this, mm, from its floor to its ceiling. */
const MESH_SLOT_MM = 20;

export interface Frame {
  readonly o: ImportPoint;
  readonly x: ImportPoint;
  readonly y: ImportPoint;
  readonly z: ImportPoint;
}

export const IDENTITY: Frame = { o: { x: 0, y: 0, z: 0 }, x: { x: 1, y: 0, z: 0 }, y: { x: 0, y: 1, z: 0 }, z: { x: 0, y: 0, z: 1 } };

const add = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const mul = (a: ImportPoint, k: number): ImportPoint => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot = (a: ImportPoint, b: ImportPoint): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: ImportPoint, b: ImportPoint): ImportPoint => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const norm = (a: ImportPoint): ImportPoint => {
  const l = Math.hypot(a.x, a.y, a.z);
  return l > 0 ? mul(a, 1 / l) : a;
};

/** A vector through a frame's axes (no translation). */
export function rotate(f: Frame, v: ImportPoint): ImportPoint {
  return add(add(mul(f.x, v.x), mul(f.y, v.y)), mul(f.z, v.z));
}

export function apply(f: Frame, p: ImportPoint): ImportPoint {
  return add(f.o, rotate(f, p));
}

/** `outer` then `inner`: a point in `inner`'s frame, placed by `outer`. */
export function compose(outer: Frame, inner: Frame): Frame {
  return { o: apply(outer, inner.o), x: rotate(outer, inner.x), y: rotate(outer, inner.y), z: rotate(outer, inner.z) };
}

/** The host's turn about z and offset, applied after units. */
export function hostFrame(placement: { readonly dx: number; readonly dy: number; readonly dz: number; readonly rotationDeg: number } | undefined): Frame {
  if (!placement) return IDENTITY;
  const a = (placement.rotationDeg * Math.PI) / 180;
  return { o: { x: placement.dx, y: placement.dy, z: placement.dz }, x: { x: Math.cos(a), y: Math.sin(a), z: 0 }, y: { x: -Math.sin(a), y: Math.cos(a), z: 0 }, z: { x: 0, y: 0, z: 1 } };
}

export interface ShapeReading {
  readonly extrusions: ImportExtrusion[];
  readonly points: ImportPoint[];
  unread: string | null;
  /** An outline with holes was read, holes and all. Only that: `unread` says anything else that wasn't read. */
  holed?: boolean;
  /** Planes cutting a solid's top were read as its top cuts. Only that: `unread` says anything else that wasn't read. */
  topCut?: boolean;
  /** Planes cutting a solid's foot were read as its foot cuts. Only that: `unread` says anything else that wasn't read. */
  footCut?: boolean;
  /**
   * The edge lengths, mm, of a run piece read as a box from its flat faces (`runPrism`): such a box was pushed no way
   * of its own, so which edge is its length only a length the file states can say.
   */
  facedBoxEdges?: readonly [number, number, number];
}

export function numberList(token: StepToken | undefined, dimensions: 2 | 3): token is { readonly kind: "list"; readonly items: readonly Extract<StepToken, { kind: "number" }>[] } {
  return token?.kind === "list" && token.items.length === dimensions && token.items.every((v) => v.kind === "number" && Number.isFinite(v.value));
}

/** A planar loop's area as a vector: its normal times its area (right hand round the loop). */
function areaVector(loop: readonly ImportPoint[]): ImportPoint {
  let v = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < loop.length; i++) v = add(v, cross(loop[i] as ImportPoint, loop[(i + 1) % loop.length] as ImportPoint));
  return mul(v, 0.5);
}

/**
 * The volume a closed mesh holds, mm³, from its faces (each a loop, all wound the same way round): the sum of the
 * cones from one corner to each face. Null when it has fewer than four faces or holds nothing.
 */
function closedVolume(faces: readonly (readonly ImportPoint[])[]): number | null {
  const o = faces[0]?.[0];
  if (faces.length < 4 || !o) return null;
  // Cones from one of its own corners, not the file's origin, so far-off coordinates don't drown the sum.
  const at = (p: ImportPoint) => add(p, mul(o, -1));
  let six = 0;
  for (const face of faces) {
    const a = face[0];
    if (!a || face.length < 3) return null;
    for (let i = 1; i + 1 < face.length; i++) six += dot(at(a), cross(at(face[i] as ImportPoint), at(face[i + 1] as ImportPoint)));
  }
  const v = Math.abs(six) / 6;
  return v > 0 && Number.isFinite(v) ? v : null;
}

/** Reads entity graph geometry in file units times `scale` (mm per file unit). */
export class GeometryReader {
  private readonly placements = new Map<number, Frame>();
  private readonly measuredPlacements = new Map<number, boolean>();

  constructor(
    private readonly file: StepFile,
    private readonly scale: number,
  ) {}

  entity(t: StepToken | undefined): ReadEntity | null {
    return t?.kind === "ref" ? (this.file.entities.get(t.id) ?? null) : null;
  }

  num(t: StepToken | undefined): number | null {
    if (!t) return null;
    if (t.kind === "number") return t.value;
    if (t.kind === "typed") return this.num(t.value);
    return null;
  }

  point(t: StepToken | undefined): ImportPoint | null {
    const e = this.entity(t);
    if (!e || e.type !== "IFCCARTESIANPOINT") return null;
    const c = e.args[0];
    if (c?.kind !== "list") return null;
    const [x, y, z] = c.items.map((i) => this.num(i) ?? 0);
    return { x: (x ?? 0) * this.scale, y: (y ?? 0) * this.scale, z: (z ?? 0) * this.scale };
  }

  direction(t: StepToken | undefined, fallback: ImportPoint): ImportPoint {
    const e = this.entity(t);
    if (!e || e.type !== "IFCDIRECTION") return fallback;
    const c = e.args[0];
    if (c?.kind !== "list") return fallback;
    const [x, y, z] = c.items.map((i) => this.num(i) ?? 0);
    return norm({ x: x ?? 0, y: y ?? 0, z: z ?? 0 });
  }

  /** IfcAxis2Placement3D / 2D as a frame (absent: identity). */
  axis2(t: StepToken | undefined): Frame {
    const e = this.entity(t);
    if (!e) return IDENTITY;
    const o = this.point(e.args[0]) ?? { x: 0, y: 0, z: 0 };
    if (e.type === "IFCAXIS2PLACEMENT2D") {
      const x = this.direction(e.args[1], { x: 1, y: 0, z: 0 });
      return { o, x, y: { x: -x.y, y: x.x, z: 0 }, z: { x: 0, y: 0, z: 1 } };
    }
    const z = this.direction(e.args[1], { x: 0, y: 0, z: 1 });
    const ref = this.direction(e.args[2], Math.abs(z.x) > 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 });
    const x = norm(add(ref, mul(z, -dot(ref, z))));
    return { o, x, y: cross(z, x), z };
  }

  /** Transform a plane by its tangent axes. Reflections reverse the cross product. */
  planeNormal(local: Frame): ImportPoint | null {
    const n = cross(local.x, local.y);
    const side = dot(n, local.z);
    return Number.isFinite(side) && side !== 0 ? norm(side < 0 ? mul(n, -1) : n) : null;
  }

  /** An object placement in the file's world frame. Grid and linear placements read as identity (noted by the caller). */
  placement(t: StepToken | undefined): Frame {
    const e = this.entity(t);
    if (!e || e.type !== "IFCLOCALPLACEMENT") return IDENTITY;
    const memo = this.placements.get(e.id);
    if (memo) return memo;
    const rel = this.entity(e.args[0]) ? this.placement(e.args[0]) : IDENTITY;
    const world = compose(rel, this.axis2(e.args[1]));
    this.placements.set(e.id, world);
    return world;
  }

  /**
   * The volume of a shape that is one closed solid, mm³, in `frame`: one extrusion of a section with no holes, or one
   * closed mesh (a faceted brep, or a triangulated or polygonal face set the file says is closed), alone or as the one
   * item of a map. Null for anything else: several items (they may overlap), a cut, an open or holed surface.
   */
  solidVolume(representation: StepToken | undefined, frame: Frame): number | null {
    const shape = this.entity(representation);
    const reps = shape?.args[2]?.kind === "list" ? this.bodyFirst(shape.args[2].items) : [];
    const items = reps.flatMap((rep) => {
      const r = this.entity(rep);
      return r?.args[3]?.kind === "list" ? r.args[3].items : [];
    });
    return items.length === 1 ? this.itemVolume(items[0], frame, 0) : null;
  }

  private itemVolume(t: StepToken | undefined, frame: Frame, depth: number): number | null {
    const e = this.entity(t);
    if (!e || depth > 8) return null;
    switch (e.type) {
      case "IFCMAPPEDITEM": {
        const map = this.entity(e.args[0]);
        const rep = this.entity(map?.args[1]);
        const items = rep?.args[3]?.kind === "list" ? rep.args[3].items : [];
        if (!map || items.length !== 1) return null;
        return this.itemVolume(items[0], compose(compose(frame, this.operator(e.args[1])), this.axis2(map.args[0])), depth + 1);
      }
      case "IFCEXTRUDEDAREASOLID": {
        const profile = this.profile(e.args[0]);
        if (!profile || profile.unread || profile.holes || profile.outerBound) return null;
        const local = compose(frame, this.axis2(e.args[1]));
        const along = rotate(local, mul(this.direction(e.args[2], { x: 0, y: 0, z: 1 }), (this.num(e.args[3]) ?? 0) * this.scale));
        // A circle exactly; any other section by its outline. Through the frame, so a scaled map scales it.
        const loop = profile.circle
          ? Array.from({ length: 64 }, (_, i) => ({ x: profile.circle!.cx + profile.circle!.r * Math.cos((i * Math.PI) / 32), y: profile.circle!.cy + profile.circle!.r * Math.sin((i * Math.PI) / 32) }))
          : profile.points;
        const area = areaVector(loop.map((p) => apply(local, { x: p.x, y: p.y, z: 0 })));
        // A 64-gon has 1 - sin(2π/64)·32/π of the circle's area less: put it back.
        const exact = profile.circle ? Math.PI / (32 * Math.sin(Math.PI / 32)) : 1;
        return Math.abs(dot(area, along)) * exact;
      }
      case "IFCFACETEDBREP": {
        const shell = this.entity(e.args[0]);
        if (shell?.type !== "IFCCLOSEDSHELL") return null;
        const faces: ImportPoint[][] = [];
        for (const ref of shell.args[0]?.kind === "list" ? shell.args[0].items : []) {
          const face = this.entity(ref);
          const bounds = face?.args[0]?.kind === "list" ? face.args[0].items : [];
          if (face?.type !== "IFCFACE" || bounds.length === 0) return null;
          const loops: ImportPoint[][] = [];
          for (const b of bounds) {
            const bound = this.entity(b);
            const loop = this.entity(bound?.args[0]);
            if (loop?.type !== "IFCPOLYLOOP" || loop.args[0]?.kind !== "list") return null;
            const pts: ImportPoint[] = [];
            for (const p of loop.args[0].items) {
              const q = this.point(p);
              if (!q) return null;
              pts.push(apply(frame, q));
            }
            const flip = bound?.args[1]?.kind === "enum" && bound.args[1].value === "F";
            // The outer bound first; every other is a hole, so it is wound against the outer whatever its flag says.
            if (bound?.type === "IFCFACEOUTERBOUND") loops.unshift(flip ? pts.reverse() : pts);
            else loops.push(flip ? pts.reverse() : pts);
          }
          const [outer, ...holes] = loops as [ImportPoint[], ...ImportPoint[][]];
          const facing = areaVector(outer);
          faces.push(outer, ...holes.map((h) => (dot(areaVector(h), facing) > 0 ? [...h].reverse() : h)));
        }
        return closedVolume(faces);
      }
      case "IFCTRIANGULATEDFACESET":
      case "IFCPOLYGONALFACESET": {
        const triangles = e.type === "IFCTRIANGULATEDFACESET";
        const closed = e.args[triangles ? 2 : 1];
        if (closed?.kind !== "enum" || closed.value !== "T") return null;
        const coords = this.entity(e.args[0])?.args[0];
        const list = coords?.kind === "list" ? coords.items : [];
        const through = e.args[triangles ? 4 : 3];
        const at = (index: StepToken): ImportPoint | null => {
          if (index.kind !== "number") return null;
          const n = through?.kind === "list" ? this.num(through.items[index.value - 1]) : index.value;
          const c = n === null ? undefined : list[n - 1];
          if (!numberList(c, 3)) return null;
          const [x, y, z] = c.items.map((v) => v.value * this.scale);
          return apply(frame, { x: x ?? 0, y: y ?? 0, z: z ?? 0 });
        };
        const faces: ImportPoint[][] = [];
        for (const f of e.args[triangles ? 3 : 2]?.kind === "list" ? (e.args[triangles ? 3 : 2] as { items: readonly StepToken[] }).items : []) {
          const face = triangles ? null : this.entity(f);
          if (!triangles && face?.type !== "IFCINDEXEDPOLYGONALFACE") return null;
          const indices = triangles ? f : face?.args[0];
          if (indices?.kind !== "list") return null;
          const pts: ImportPoint[] = [];
          for (const i of indices.items) {
            const q = at(i);
            if (!q) return null;
            pts.push(q);
          }
          faces.push(pts);
        }
        return closedVolume(faces);
      }
      default:
        return null;
    }
  }

  /**
   * Why an object placement can't be read in the file's world frame, or null when it can: every placement up its chain
   * must be a local one (`placement` reads a grid or linear placement, and one under it, as if it were the origin).
   */
  placementUnread(t: StepToken | undefined): string | null {
    let at = t;
    for (let depth = 0; depth < 64; depth++) {
      const e = this.entity(at);
      if (!e) return at?.kind === "ref" ? "placed relative to a placement that is missing from the file" : null;
      if (e.type !== "IFCLOCALPLACEMENT") return depth === 0 ? "placed on a grid or alignment" : "placed relative to a grid or alignment";
      at = e.args[0];
      if (!at || at.kind === "null") return null;
    }
    return "placed in a chain of placements too deep to read";
  }

  /** Evidence only: do not attest a centre if reading the placement could have substituted an identity or default frame. */
  readsLocalPlacement(t: StepToken | undefined): boolean {
    const local = this.entity(t);
    if (local?.type !== "IFCLOCALPLACEMENT") return false;
    const measured = this.measuredPlacements.get(local.id);
    if (measured !== undefined) return measured;
    this.measuredPlacements.set(local.id, false);
    if (!this.readsAxisPlacement(local.args[1], 3)) return false;
    const placed = local.args[0]?.kind === "null" || this.readsLocalPlacement(local.args[0]);
    this.measuredPlacements.set(local.id, placed);
    return placed;
  }

  /** Whether a product's shape has a Body with something in it (not only an axis, a footprint or a box). */
  hasBody(t: StepToken | undefined): boolean {
    const reps = this.entity(t)?.args[2];
    return reps?.kind === "list" && reps.items.some((ref) => this.isBody(ref));
  }

  isBody(ref: StepToken | undefined): boolean {
    const rep = this.entity(ref);
    const [label, items] = [rep?.args[1], rep?.args[3]];
    return label?.kind === "string" && label.value.toLowerCase() === "body" && items?.kind === "list" && items.items.length > 0;
  }

  /** Direct items of a single Body representation, in the order readShape visits them. */
  bodyItems(t: StepToken | undefined): readonly StepToken[] {
    const shape = this.entity(t);
    if (shape?.type !== "IFCPRODUCTDEFINITIONSHAPE" || shape.args[2]?.kind !== "list") return [];
    const bodies = shape.args[2].items.map((rep) => this.entity(rep)).filter((rep) => {
      const label = rep?.args[1];
      return label?.kind === "string" && label.value.toLowerCase() === "body";
    });
    const [rep] = bodies;
    if (bodies.length !== 1 || rep?.type !== "IFCSHAPEREPRESENTATION") return [];
    const items = rep.args[3];
    return items?.kind === "list" ? items.items : [];
  }

  /** Evidence only: check that neither body frame nor profile frame needed a reading fallback. */
  readsRectangularBody(t: StepToken | undefined): boolean {
    const items = this.bodyItems(t);
    return items.length === 1 && this.readsRectangularSolid(items[0]);
  }

  private extrusionProfile(t: StepToken | undefined): ReadEntity | null {
    const solid = this.entity(t);
    if (solid?.type !== "IFCEXTRUDEDAREASOLID" || solid.args.length !== 4) return null;
    if (solid.args[1]?.kind !== "null" && !this.readsAxisPlacement(solid.args[1], 3)) return null;
    if (!this.readsDirection(solid.args[2], 3) || !this.positive(solid.args[3])) return null;
    return this.entity(solid.args[0]);
  }

  /** Validate the straight-edged extrusions the writer emits, including triangular facets. */
  readsPolygonalExtrusion(t: StepToken | undefined): boolean {
    return this.readsStraightProfile(t, "polygon");
  }

  /** A plain rectangle or a complete straight loop. Never a profile represented only by its envelope. */
  readsBoxProfile(t: StepToken | undefined): boolean {
    return this.readsStraightProfile(t, "box");
  }

  private readsStraightProfile(t: StepToken | undefined, shape: "polygon" | "box"): boolean {
    const profile = this.extrusionProfile(t);
    if (profile?.args[0]?.kind !== "enum" || profile.args[0].value !== "AREA") return false;
    if (profile.type === "IFCRECTANGLEPROFILEDEF") return this.rectangularProfile(profile);
    if (profile.type !== "IFCARBITRARYCLOSEDPROFILEDEF" || profile.args.length !== 3) return false;
    const curve = this.entity(profile.args[2]);
    if (curve?.type === "IFCPOLYLINE") {
      const refs = curve.args[0];
      if (refs?.kind !== "list" || refs.items.length < 4 || (shape === "box" && refs.items.length !== 5)) return false;
      for (const ref of refs.items) {
        const point = this.entity(ref);
        if (point?.type !== "IFCCARTESIANPOINT" || !numberList(point.args[0], 2)) return false;
      }
      // Box evidence checks corners in the kernel. A direct export needs its own closed, non-empty outline.
      if (shape === "box") return true;
      const points = this.curvePoints(curve);
      if (!points) return false;
      const first = points[0]!;
      const last = points[points.length - 1]!;
      if (first.x !== last.x || first.y !== last.y) return false;
      const { areaMm2 } = polygonAreaAndCentroid(points);
      return Number.isFinite(areaMm2) && areaMm2 > 0;
    }
    if (shape !== "box" || curve?.type !== "IFCINDEXEDPOLYCURVE") return false;
    const points = this.entity(curve.args[0]);
    const coords = points?.args[0];
    if (points?.type !== "IFCCARTESIANPOINTLIST2D" || coords?.kind !== "list" || !coords.items.every((c) => numberList(c, 2))) return false;
    // curvePoints validates every segment and drops only a closing index. Without segments
    // the kernel must also see the repeated closing point to distinguish an open outline.
    return curve.args[1]?.kind === "null" ? coords.items.length === 5 : segmentsClose(curve);
  }

  readsRectangularSolid(t: StepToken | undefined): boolean {
    return this.rectangularProfile(this.extrusionProfile(t));
  }

  private rectangularProfile(profile: ReadEntity | null): boolean {
    return profile?.type === "IFCRECTANGLEPROFILEDEF" && profile.args.length === 5
      && (profile.args[2]?.kind === "null" || this.readsAxisPlacement(profile.args[2], 2))
      && this.positive(profile.args[3]) && this.positive(profile.args[4]);
  }

  private positive(t: StepToken | undefined): boolean {
    const value = this.num(t);
    return value !== null && Number.isFinite(value) && value > 0;
  }

  private readsDirection(t: StepToken | undefined, dimensions: 2 | 3): boolean {
    const direction = this.entity(t);
    const ratios = direction?.args[0];
    return direction?.type === "IFCDIRECTION" && numberList(ratios, dimensions)
      && Number.isFinite(Math.hypot(...ratios.items.map((v) => v.value))) && ratios.items.some((v) => v.value !== 0);
  }

  readsAxisPlacement(t: StepToken | undefined, dimensions: 2 | 3): boolean {
    const axis = this.entity(t);
    if (axis?.type !== (dimensions === 3 ? "IFCAXIS2PLACEMENT3D" : "IFCAXIS2PLACEMENT2D") || axis.args.length !== dimensions) return false;
    const point = this.entity(axis.args[0]);
    if (point?.type !== "IFCCARTESIANPOINT" || !numberList(point.args[0], dimensions)) return false;
    if (axis.args.slice(1).some((dir) => dir.kind !== "null" && !this.readsDirection(dir, dimensions))) return false;
    if (dimensions === 2) return true;
    const z = this.direction(axis.args[1], { x: 0, y: 0, z: 1 });
    const x = this.direction(axis.args[2], Math.abs(z.x) > 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 });
    return Math.abs(dot(x, z)) <= 1 - 1e-12;
  }

  /** Read a product's (or a type's) representation items under `frame`. */
  readShape(representation: StepToken | undefined, frame: Frame, opts: ReadShapeOptions = {}): ShapeReading {
    const out: ShapeReading = { extrusions: [], points: [], unread: null };
    const shape = this.entity(representation);
    if (!shape) return out;
    const reps = shape.args[2]?.kind === "list" ? shape.args[2].items : [];
    for (const rep of this.bodyFirst(reps)) this.readRepresentation(rep, frame, out, opts);
    if (opts.footprints && out.extrusions.length === 0 && out.unread === "a box only") {
      const prism = this.footprintPrism(reps, frame);
      if (prism) {
        out.extrusions.push(prism);
        out.unread = null;
      }
    }
    return out;
  }

  /**
   * A shape written as one bounding box and a FootPrint of one closed straight-edged outline that lies inside that box
   * (within 1 mm): the outline pushed up from the box's bottom to its top. Null for anything else, so nothing is made up.
   */
  footprintPrism(reps: readonly StepToken[], frame: Frame): ImportExtrusion | null {
    const ident = (rep: StepToken) => {
      const v = this.entity(rep)?.args[1];
      return v?.kind === "string" ? v.value.toLowerCase() : "";
    };
    const itemsOf = (rep: StepToken | undefined) => {
      const r = this.entity(rep);
      return r?.args[3]?.kind === "list" ? r.args[3].items : [];
    };
    const boxes = reps.filter((r) => ident(r) === "box");
    const footprints = reps.filter((r) => ident(r) === "footprint");
    if (boxes.length !== 1 || footprints.length !== 1) return null;
    const boxItems = itemsOf(boxes[0]);
    const box = boxItems.length === 1 ? this.entity(boxItems[0]) : null;
    if (box?.type !== "IFCBOUNDINGBOX") return null;
    const corner = this.point(box.args[0]);
    const [dx = 0, dy = 0, dz = 0] = [1, 2, 3].map((i) => (this.num(box.args[i]) ?? 0) * this.scale);
    if (!corner || !(dx > 0 && dy > 0 && dz > 0)) return null;
    // One curve, alone or as the only member of a curve set.
    const footItems = itemsOf(footprints[0]);
    let curve = footItems.length === 1 ? this.entity(footItems[0]) : null;
    if (curve?.type === "IFCGEOMETRICCURVESET" || curve?.type === "IFCGEOMETRICSET") {
      const members = curve.args[0]?.kind === "list" ? curve.args[0].items : [];
      curve = members.length === 1 ? this.entity(members[0]) : null;
    }
    const pts = this.closedCurvePoints(curve);
    if (!pts) return null;
    const inside = (v: number, lo: number, size: number) => v >= lo - FOOTPRINT_IN_BOX_MM && v <= lo + size + FOOTPRINT_IN_BOX_MM;
    if (!pts.every((p) => inside(p.x, corner.x, dx) && inside(p.y, corner.y, dy))) return null;
    return { base: pts.map((p) => apply(frame, { x: p.x, y: p.y, z: corner.z })), along: rotate(frame, { x: 0, y: 0, z: dz }) };
  }

  /** A measurable boundary must actually close, including an indexed curve's last segment. */
  closedCurvePoints(curve: ReadEntity | null): { x: number; y: number }[] | null {
    const read = this.curvePoints(curve);
    // An indexed curve's explicit segments that end where they start close it; `curvePoints` leaves that last point off.
    const pts = read && read.length > 0 && segmentsClose(curve) ? [...read, read[0] as { x: number; y: number }] : read;
    const first = pts?.[0];
    const last = pts?.[pts.length - 1];
    if (!pts || !first || !last || Math.hypot(first.x - last.x, first.y - last.y) > MESH_PRISM_MM || pts.length < 4) return null;
    return pts;
  }

  /** One IfcShapeRepresentation's items under `frame`, into `out`. */
  readRepresentation(rep: StepToken | undefined, frame: Frame, out: ShapeReading, opts: ReadShapeOptions = {}): void {
    const r = this.entity(rep);
    const items = r?.args[3]?.kind === "list" ? r.args[3].items : [];
    for (const item of items) this.item(item, frame, out, 0, opts);
  }

  /** Representations to read: the Body ones (else Box, else every one). */
  bodyFirst(reps: readonly StepToken[]): readonly StepToken[] {
    const id = (rep: StepToken) => {
      const r = this.entity(rep);
      const v = r?.args[1];
      return v?.kind === "string" ? v.value.toLowerCase() : "";
    };
    const body = reps.filter((r) => id(r) === "body");
    if (body.length > 0) return body;
    const box = reps.filter((r) => id(r) === "box");
    return box.length > 0 ? box : reps.filter((r) => !["axis", "footprint", "annotation", "plan"].includes(id(r)));
  }

  private item(t: StepToken, frame: Frame, out: ShapeReading, depth: number, opts: ReadShapeOptions): void {
    const e = this.entity(t);
    if (!e || depth > 8) return;
    switch (e.type) {
      case "IFCEXTRUDEDAREASOLID": {
        const local = compose(frame, this.axis2(e.args[1]));
        const dir = this.direction(e.args[2], { x: 0, y: 0, z: 1 });
        const length = (this.num(e.args[3]) ?? 0) * this.scale;
        const profile = this.profile(e.args[0]);
        if (!profile) {
          out.unread ??= "a section that couldn't be read";
          return;
        }
        if (profile.unread) out.unread ??= profile.unread;
        if (profile.holes) out.holed = true;
        const base = profile.points.map((p) => apply(local, { x: p.x, y: p.y, z: 0 }));
        const along = rotate(local, mul(dir, length));
        // A mapped item can scale the section: by one factor (a circle stays a circle, a rectangle a rectangle), or
        // by different ones (a circle becomes an ellipse; a rectangle turned in its own plane becomes a rhombus, so its
        // corners, not the flag, say whether it is still a rectangle).
        const sx = Math.hypot(local.x.x, local.x.y, local.x.z), sy = Math.hypot(local.y.x, local.y.y, local.y.z);
        const square = Math.abs(dot(local.x, local.y)) <= 1e-9 * sx * sy;
        const even = square && Math.abs(sx - sy) <= 1e-9 * Math.max(sx, sy);
        if (profile.circle && !even) out.unread ??= "a circle scaled unevenly (an ellipse)";
        const circle = profile.circle && even ? { centre: apply(local, { x: profile.circle.cx, y: profile.circle.cy, z: 0 }), radius: profile.circle.r * sx } : null;
        const rectangle = profile.rectangle && even ? { x: profile.rectangle.x * sx, y: profile.rectangle.y * sx } : null;
        const extrusion: ImportExtrusion = {
          base,
          along,
          ...(circle ? { circle } : {}),
          ...(rectangle ? { rectangle } : {}),
          ...(profile.holes ? { holes: profile.holes.map((hole) => hole.map((p) => apply(local, { x: p.x, y: p.y, z: 0 }))) } : {}),
          ...(profile.outerBound ? { outerBound: true as const } : {}),
        };
        out.extrusions.push(extrusion);
        for (const p of base) out.points.push(p, add(p, along));
        // A sampled circle can miss its extrema. Project each bounds axis onto the two
        // transformed section axes to find the actual support points, including for mapped items.
        if (extrusion.circle && opts.boundsFrame) {
          const { centre, radius } = extrusion.circle;
          const f = opts.boundsFrame;
          // The section's own unit axes: the radius is already scaled.
          const ux = norm(local.x), uy = norm(local.y);
          for (const axis of [IDENTITY.x, IDENTITY.y, IDENTITY.z, norm(f.x), norm(f.y), norm(f.z)]) {
            const x = dot(axis, ux), y = dot(axis, uy);
            const projection = Math.hypot(x, y);
            if (!projection) continue;
            const offset = mul(add(mul(ux, x), mul(uy, y)), radius / projection);
            const high = add(centre, offset), low = add(centre, mul(offset, -1));
            out.points.push(high, low, add(high, along), add(low, along));
          }
        }
        return;
      }
      case "IFCBOOLEANCLIPPINGRESULT":
      case "IFCBOOLEANRESULT": {
        const first: ShapeReading = { extrusions: [], points: [], unread: null };
        this.item(e.args[1] ?? { kind: "null" }, frame, first, depth + 1, opts);
        // Revit often writes a cut whose plane lies on the wall's face: it removes nothing, so the wall reads as uncut.
        const cuts = !this.removesNothing(e, frame, first);
        const one = cuts && opts.topCuts && !first.unread && !first.holed && first.extrusions.length === 1 && !first.extrusions[0]?.circle ? (first.extrusions[0] as ImportExtrusion) : null;
        // A plane cutting the top off one upright extrusion: kept on it, for a wall to take as its top.
        const top = one ? clipTopCut(this, e, frame) : null;
        // A plane cutting the foot off (level or not): kept on it, for a wall to take as its foot, so the rule knows the
        // foot was cut wherever it now starts.
        const foot = one && !top ? clipFootCut(this, e, frame) : null;
        // A plane square to a box that takes a slab off it right across (an end, one face): the box left.
        const trimmed = one && !top && !foot ? trimmedBox(this, e, frame, one) : null;
        if (trimmed) {
          out.extrusions.push(trimmed);
          for (const p of trimmed.base) out.points.push(p, add(p, trimmed.along));
        } else {
          out.extrusions.push(...(top ? [withTopCut(one as ImportExtrusion, top)] : foot ? [withFootCut(one as ImportExtrusion, foot)] : first.extrusions));
          out.points.push(...first.points);
        }
        if (first.holed) out.holed = true;
        if (first.topCut || top) out.topCut = true;
        if (first.footCut || foot || trimmed?.footCuts) out.footCut = true;
        if (first.unread) out.unread ??= first.unread;
        if (cuts && !top && !trimmed && !foot) out.unread ??= "cut by another shape";
        return;
      }
      case "IFCMAPPEDITEM": {
        const map = this.entity(e.args[0]);
        if (!map) return;
        const target = this.operator(e.args[1]);
        const origin = this.axis2(map.args[0]);
        const placed = compose(compose(frame, target), origin);
        const rep = this.entity(map.args[1]);
        const items = rep?.args[3]?.kind === "list" ? rep.args[3].items : [];
        for (const item of items) this.item(item, placed, out, depth + 1, opts);
        return;
      }
      case "IFCBOUNDINGBOX": {
        const c = this.point(e.args[0]) ?? { x: 0, y: 0, z: 0 };
        const [dx, dy, dz] = [1, 2, 3].map((i) => (this.num(e.args[i]) ?? 0) * this.scale);
        for (const sx of [0, 1]) for (const sy of [0, 1]) for (const sz of [0, 1]) out.points.push(apply(frame, { x: c.x + sx * (dx ?? 0), y: c.y + sy * (dy ?? 0), z: c.z + sz * (dz ?? 0) }));
        out.unread ??= "a box only";
        return;
      }
      case "IFCTRIANGULATEDFACESET":
      case "IFCPOLYGONALFACESET": {
        const list = this.entity(e.args[0]);
        const coords = list?.args[0]?.kind === "list" ? list.args[0].items : [];
        for (const c of coords) {
          if (c.kind !== "list") continue;
          const [x, y, z] = c.items.map((i) => (this.num(i) ?? 0) * this.scale);
          out.points.push(apply(frame, { x: x ?? 0, y: y ?? 0, z: z ?? 0 }));
        }
        out.unread ??= "a mesh";
        return;
      }
      case "IFCFACETEDBREP": {
        // ArchiCAD writes many walls as a brep (its "elements with junctions" export): one that is a straight upright prism reads as one.
        const prism = opts.meshPrisms ? this.shellPrism(e.args[0], frame, opts)
          : opts.meshPrismsAlong ? this.meshPrismAlong(e.args[0], frame)
          : opts.meshRuns && e.args[0] && this.entity(e.args[0])?.type === "IFCCLOSEDSHELL" ? this.runPrism([e.args[0]], frame)
          : null;
        if (prism && typeof prism !== "string") {
          if (opts.meshRuns) facedBox(out, prism);
          out.extrusions.push(prism);
          if (prism.holes) out.holed = true;
          if (prism.topCuts) out.topCut = true;
          if (prism.footCuts) out.footCut = true;
          for (const p of prism.base) out.points.push(p, add(p, prism.along));
          return;
        }
        this.brepPoints(e.args[0], frame, out);
        out.unread ??= "a mesh";
        return;
      }
      // Sets of faces, open or closed (Revit writes many door and window families this way): their corners, like a brep's.
      case "IFCFACEBASEDSURFACEMODEL":
      case "IFCSHELLBASEDSURFACEMODEL": {
        const sets = e.args[0]?.kind === "list" ? e.args[0].items : [];
        // Revit may describe a pipe or duct as several sets of faces. Walls and ceilings need one closed shell.
        const prism = opts.meshRuns ? this.runPrism(sets, frame)
          : opts.meshPrisms && sets.length === 1 && this.closedFaces(sets[0]) ? this.shellPrism(sets[0], frame, opts)
          : null;
        if (prism && typeof prism !== "string") {
          if (opts.meshRuns) facedBox(out, prism);
          out.extrusions.push(prism);
          if (prism.holes) out.holed = true;
          if (prism.topCuts) out.topCut = true;
          if (prism.footCuts) out.footCut = true;
          for (const p of prism.base) out.points.push(p, add(p, prism.along));
          return;
        }
        for (const set of sets) this.brepPoints(set, frame, out);
        out.unread ??= "a mesh";
        return;
      }
      default:
        out.unread ??= `a ${e.type.replace(/^IFC/, "").toLowerCase()} shape`;
    }
  }

  /**
   * A closed shell read as an upright solid, by each reader `opts` asks for in turn: a prism (`meshPrism`), one with
   * thin slots cut into it (`slottedPrism`), one with shallow notches (`notchedPrism`), one with its top cut
   * (`cappedPrism`). Else, in words, why it isn't a prism.
   */
  private shellPrism(shellRef: StepToken | undefined, frame: Frame, opts: ReadShapeOptions): ImportExtrusion | string {
    let prism = this.meshPrism(shellRef, frame);
    if (typeof prism === "string" && opts.slottedPrisms) prism = this.slottedPrism(shellRef, frame) ?? prism;
    if (typeof prism === "string" && opts.notchedPrisms) {
      const notched = this.notchedPrism(shellRef, frame);
      if (typeof notched !== "string") prism = notched;
    }
    if (typeof prism === "string" && opts.topCuts) prism = cappedPrism(this, shellRef, frame, MESH_PRISM_MAX_FACES) ?? prism;
    return prism;
  }

  /**
   * A DIFFERENCE with a half-space that leaves every corner of the first solid on the kept side (within 1 mm).
   * Bounded half-spaces are tested as their whole plane: if the plane misses the solid, the bounded part does too.
   * Only exact corners count: extrusions of a polyline or rectangle, nothing curved or approximated.
   */
  private removesNothing(e: ReadEntity, frame: Frame, first: ShapeReading): boolean {
    if (e.args[0]?.kind !== "enum" || e.args[0].value !== "DIFFERENCE") return false;
    if (first.unread || first.extrusions.length === 0 || first.extrusions.some((x) => x.circle)) return false;
    const cut = this.entity(e.args[2]);
    if (!cut || !["IFCHALFSPACESOLID", "IFCPOLYGONALBOUNDEDHALFSPACE", "IFCBOXEDHALFSPACE"].includes(cut.type)) return false;
    const plane = this.entity(cut.args[0]);
    if (plane?.type !== "IFCPLANE") return false;
    const local = compose(frame, this.axis2(plane.args[0]));
    const flag = cut.args[1];
    if (flag?.kind !== "enum" || (flag.value !== "T" && flag.value !== "F")) return false;
    // AgreementFlag TRUE: the plane's normal points away from the half-space's material, the part that is removed.
    const removedSide = flag.value === "T" ? -1 : 1;
    const normal = this.planeNormal(local);
    if (!normal) return false;
    return first.points.every((p) => removedSide * dot(normal, add(p, mul(local.o, -1))) <= 1);
  }

  /**
   * Whether a set of faces closes round a solid: every edge of every loop shared by exactly two faces (corners matched
   * to 0.01 mm). A surface model needn't be closed, and an open one says nothing about a solid.
   */
  private closedFaces(setRef: StepToken | undefined): boolean {
    const faceRefs = this.entity(setRef)?.args[0];
    if (faceRefs?.kind !== "list" || faceRefs.items.length === 0) return false;
    const key = (p: ImportPoint): string => `${Math.round(p.x * 100)},${Math.round(p.y * 100)},${Math.round(p.z * 100)}`;
    const edges = new Map<string, number>();
    for (const f of faceRefs.items) {
      const bounds = this.entity(f)?.args[0];
      if (bounds?.kind !== "list") return false;
      for (const bound of bounds.items) {
        const loop = this.entity(this.entity(bound)?.args[0]);
        const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
        if (refs.length < 3) return false;
        const keys: string[] = [];
        for (const r of refs) {
          const q = this.point(r);
          if (!q) return false;
          keys.push(key(q));
        }
        keys.forEach((k, i) => {
          const next = keys[(i + 1) % keys.length] as string;
          if (k === next) return;
          const edge = k < next ? `${k}|${next}` : `${next}|${k}`;
          edges.set(edge, (edges.get(edge) ?? 0) + 1);
        });
      }
    }
    return edges.size > 0 && [...edges.values()].every((n) => n === 2);
  }

  /**
   * A closed shell that is one footprint pushed straight up, as that extrusion: every face either flat at its bottom
   * or its top (within 0.5 mm) or an upright rectangle, the upright faces on one side reaching from its bottom to its
   * top between them (ArchiCAD splits a face where a door's floor meets it), and the upright faces' feet closing round
   * one outline and any holes inside it (a hole is a loop the bottom and top have cut out of them, its sides running
   * the whole height), with every corner of the flat faces on one of those loops. Else, in words, why not (for reports
   * and research only: the shape stays "a mesh").
   */
  meshPrism(shellRef: StepToken | undefined, frame: Frame): ImportExtrusion | string {
    const shell = this.entity(shellRef);
    const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faceRefs.length < 5) return "fewer than five faces";
    if (faceRefs.length > MESH_PRISM_MAX_FACES) return "too many faces";
    // Each face's corners, its outer loop's and its holes' together.
    const faces: { pts: ImportPoint[]; holed: boolean }[] = [];
    let zMin = Infinity;
    let zMax = -Infinity;
    for (const f of faceRefs) {
      const bounds = this.entity(f)?.args[0];
      if (bounds?.kind !== "list" || bounds.items.length === 0) return "a face that couldn't be read";
      const pts: ImportPoint[] = [];
      for (const bound of bounds.items) {
        const loop = this.entity(this.entity(bound)?.args[0]);
        const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
        if (refs.length < 3) return "a face that couldn't be read";
        for (const r of refs) {
          const q = this.point(r);
          if (!q) return "a face that couldn't be read";
          const p = apply(frame, q);
          pts.push(p);
          zMin = Math.min(zMin, p.z);
          zMax = Math.max(zMax, p.z);
        }
      }
      faces.push({ pts, holed: bounds.items.length > 1 });
    }
    if (!(zMax - zMin > 1)) return "flat";
    const atTop = (z: number): boolean | null => (Math.abs(z - zMin) <= MESH_PRISM_MM ? false : Math.abs(z - zMax) <= MESH_PRISM_MM ? true : null);
    const parts: { a: ImportPoint; b: ImportPoint; lo: number; hi: number }[] = [];
    const capPoints: ImportPoint[] = [];
    let bottoms = 0;
    let tops = 0;
    for (const { pts, holed } of faces) {
      const up = pts.map((p) => atTop(p.z));
      if (!up.includes(null) && up.every((t) => t === up[0])) {
        if (up[0]) tops += 1;
        else bottoms += 1;
        capPoints.push(...pts);
        continue;
      }
      // Only a flat face may have holes in it: they are where holes run through the solid.
      if (holed) return "a face with a hole in it";
      // An upright face: an upright rectangle, its corners on one line in plan. ArchiCAD splits an end face where a
      // door's floor meets it, so a face may cover only part of the height; the parts must add up to the whole.
      const far = (from: ImportPoint): ImportPoint => pts.reduce((best, p) => (Math.hypot(p.x - from.x, p.y - from.y) > Math.hypot(best.x - from.x, best.y - from.y) ? p : best), from);
      const b = far(pts[0] as ImportPoint);
      const a = far(b);
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      if (l < MESH_PRISM_MM) return "a side face that isn't upright";
      const ux = (b.x - a.x) / l;
      const uy = (b.y - a.y) / l;
      const lo = Math.min(...pts.map((p) => p.z));
      const hi = Math.max(...pts.map((p) => p.z));
      if (!(hi - lo > MESH_PRISM_MM)) return "a flat face between its bottom and its top";
      const span = [[Infinity, -Infinity], [Infinity, -Infinity]] as [number, number][];
      for (const p of pts) {
        if (Math.abs((p.x - a.x) * uy - (p.y - a.y) * ux) > MESH_PRISM_MM) return "a side face that isn't upright";
        const t = (p.x - a.x) * ux + (p.y - a.y) * uy;
        const atLo = Math.abs(p.z - lo) <= MESH_PRISM_MM;
        const atHi = Math.abs(p.z - hi) <= MESH_PRISM_MM;
        if (!atLo && !atHi && Math.abs(t) > MESH_PRISM_MM && Math.abs(t - l) > MESH_PRISM_MM) return "corners between its bottom and its top";
        if (atLo || atHi) {
          const s = span[atHi ? 1 : 0] as [number, number];
          s[0] = Math.min(s[0], t);
          s[1] = Math.max(s[1], t);
        }
      }
      const [foot, head] = span as [[number, number], [number, number]];
      if (Math.abs(foot[0] - head[0]) > MESH_PRISM_MM || Math.abs(foot[1] - head[1]) > MESH_PRISM_MM) return "a side face wider at its head than at its foot, or narrower";
      if (foot[1] - foot[0] < MESH_PRISM_MM) continue;
      const at = (t: number): ImportPoint => ({ x: a.x + ux * t, y: a.y + uy * t, z: zMin });
      parts.push({ a: at(foot[0]), b: at(foot[1]), lo, hi });
    }
    const same = (p: ImportPoint, q: ImportPoint): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= MESH_PRISM_MM;
    // Parts of one upright side, put together: they must reach from the bottom to the top with no gap.
    const sides: [ImportPoint, ImportPoint][] = [];
    while (parts.length > 0) {
      const one = parts.pop() as (typeof parts)[number];
      const group = [one];
      for (let i = parts.length - 1; i >= 0; i--) {
        const q = parts[i] as (typeof parts)[number];
        if ((same(q.a, one.a) && same(q.b, one.b)) || (same(q.a, one.b) && same(q.b, one.a))) group.push(...parts.splice(i, 1));
      }
      group.sort((x, y) => x.lo - y.lo);
      let reach = zMin;
      for (const g of group) {
        if (g.lo > reach + MESH_PRISM_MM) return "corners between its bottom and its top";
        reach = Math.max(reach, g.hi);
      }
      if (reach < zMax - MESH_PRISM_MM) return "corners between its bottom and its top";
      sides.push([one.a, one.b]);
    }
    if (bottoms === 0 || tops === 0) return "no flat bottom or top";
    // The feet of the upright faces, end to end round closed loops.
    const loops: ImportPoint[][] = [];
    for (let first = sides.pop(); first; first = sides.pop()) {
      const loop: ImportPoint[] = [first[0]];
      let cur = first[1];
      while (!same(cur, first[0])) {
        const i = sides.findIndex(([p, q]) => same(p, cur) || same(q, cur));
        const next = sides[i];
        if (!next) return "upright sides that don't close round one outline";
        sides.splice(i, 1);
        loop.push(cur);
        cur = same(next[0], cur) ? next[1] : next[0];
      }
      if (loop.length < 3) return "upright sides that don't close round one outline";
      loops.push(loop);
    }
    if (loops.length === 0) return "no upright sides";
    // The widest loop is the outline; every other one a hole inside it.
    const area = (loop: readonly ImportPoint[]): number => Math.abs(loop.reduce((sum, p, i) => {
      const q = loop[(i + 1) % loop.length] as ImportPoint;
      return sum + p.x * q.y - q.x * p.y;
    }, 0)) / 2;
    loops.sort((p, q) => area(q) - area(p));
    const [outline, ...holes] = loops as [ImportPoint[], ...ImportPoint[][]];
    const inside = (p: ImportPoint): boolean => outline.reduce((odd, s, i) => {
      const e = outline[(i + 1) % outline.length] as ImportPoint;
      return (s.y > p.y) !== (e.y > p.y) && p.x < s.x + ((p.y - s.y) * (e.x - s.x)) / (e.y - s.y) ? !odd : odd;
    }, false);
    if (!holes.every((hole) => hole.every(inside))) return "more than one outline (pieces side by side)";
    // Every corner of the bottom and top on one of those loops: nothing else inside the outline, so it is the whole footprint.
    const onLoop = (p: ImportPoint, loop: readonly ImportPoint[]): boolean => loop.some((s, i) => {
      const e = loop[(i + 1) % loop.length] as ImportPoint;
      const l = Math.hypot(e.x - s.x, e.y - s.y);
      if (l < 1e-9) return same(p, s);
      const t = Math.max(0, Math.min(l, ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / l));
      return Math.hypot(s.x + ((e.x - s.x) * t) / l - p.x, s.y + ((e.y - s.y) * t) / l - p.y) <= MESH_PRISM_MM;
    });
    if (!capPoints.every((p) => loops.some((loop) => onLoop(p, loop)))) return "a bottom or top with a corner inside its outline";
    return { base: outline, along: { x: 0, y: 0, z: zMax - zMin }, ...(holes.length > 0 ? { holes } : {}) };
  }

  /**
   * A closed shell that is one footprint pushed straight up but for thin slots cut into it, as the prism without them:
   * one flat bottom and one flat top, each the same outline with no holes in it, every corner over that outline (on it
   * or inside it), and every corner between the bottom and the top in a band no higher than `MESH_SLOT_MM`. Every edge
   * is then on the outline at the bottom or the top, upright on the outline from the bottom or to the top, or inside
   * one band, so all the shell leaves out of the prism lies in those bands. A slot reaching the bottom or top, a hole or a step taller than a
   * band, or a shaft (a hole in the bottom and top) isn't read: null.
   */
  slottedPrism(shellRef: StepToken | undefined, frame: Frame): ImportExtrusion | null {
    const shell = this.entity(shellRef);
    const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faceRefs.length < 6 || faceRefs.length > MESH_PRISM_MAX_FACES) return null;
    // Each face's loops, its outer bound first.
    const faces: ImportPoint[][][] = [];
    for (const f of faceRefs) {
      const bounds = this.entity(f)?.args[0];
      if (bounds?.kind !== "list" || bounds.items.length === 0) return null;
      const loops: ImportPoint[][] = [];
      for (const bound of bounds.items) {
        const loop = this.entity(this.entity(bound)?.args[0]);
        const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
        const pts = refs.map((r) => this.point(r));
        if (pts.length < 3 || pts.some((p) => !p)) return null;
        loops.push(pts.map((p) => apply(frame, p as ImportPoint)));
      }
      faces.push(loops);
    }
    const all = faces.flat(2);
    const zMin = Math.min(...all.map((p) => p.z));
    const zMax = Math.max(...all.map((p) => p.z));
    if (!(zMax - zMin > MESH_SLOT_MM)) return null;
    const at = (z: number, level: number): boolean => Math.abs(z - level) <= MESH_PRISM_MM;
    const caps = (level: number) => faces.filter((loops) => loops.every((loop) => loop.every((p) => at(p.z, level))));
    const bottom = caps(zMin);
    const top = caps(zMax);
    if (bottom.length !== 1 || top.length !== 1 || bottom[0]?.length !== 1 || top[0]?.length !== 1) return null;
    const outline = bottom[0][0] as ImportPoint[];
    const roof = top[0][0] as ImportPoint[];
    const same = (p: ImportPoint, q: ImportPoint): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= MESH_PRISM_MM;
    const onOutline = (p: ImportPoint): boolean => outline.some((s, i) => {
      const e = outline[(i + 1) % outline.length] as ImportPoint;
      const l = Math.hypot(e.x - s.x, e.y - s.y);
      if (l < 1e-9) return same(p, s);
      const t = Math.max(0, Math.min(l, ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / l));
      return Math.hypot(s.x + ((e.x - s.x) * t) / l - p.x, s.y + ((e.y - s.y) * t) / l - p.y) <= MESH_PRISM_MM;
    });
    const inside = (p: ImportPoint): boolean => onOutline(p) || outline.reduce((odd, s, i) => {
      const e = outline[(i + 1) % outline.length] as ImportPoint;
      return (s.y > p.y) !== (e.y > p.y) && p.x < s.x + ((p.y - s.y) * (e.x - s.x)) / (e.y - s.y) ? !odd : odd;
    }, false);
    // The top is the bottom's outline: each one's corners on the other's edges, and its corners at the same places.
    const onRoof = (p: ImportPoint): boolean => roof.some((s, i) => {
      const e = roof[(i + 1) % roof.length] as ImportPoint;
      const l = Math.hypot(e.x - s.x, e.y - s.y);
      if (l < 1e-9) return same(p, s);
      const t = Math.max(0, Math.min(l, ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / l));
      return Math.hypot(s.x + ((e.x - s.x) * t) / l - p.x, s.y + ((e.y - s.y) * t) / l - p.y) <= MESH_PRISM_MM;
    });
    if (!roof.every(onOutline) || !outline.every(onRoof)) return null;
    if (!all.every(inside)) return null;
    // The heights between the bottom and the top, in bands no higher than a slot.
    const mids = [...new Set(all.filter((p) => p.z > zMin + MESH_PRISM_MM && p.z < zMax - MESH_PRISM_MM).map((p) => p.z))].sort((a, b) => a - b);
    if (mids.length === 0) return null;
    const bands: [number, number][] = [];
    for (const z of mids) {
      const band = bands[bands.length - 1];
      if (band && z - band[0] <= MESH_SLOT_MM) band[1] = z;
      else bands.push([z, z]);
    }
    if (bands.some(([lo, hi]) => lo - zMin <= MESH_PRISM_MM || zMax - hi <= MESH_PRISM_MM)) return null;
    const band = (z: number): number => bands.findIndex(([lo, hi]) => z >= lo - MESH_PRISM_MM && z <= hi + MESH_PRISM_MM);
    const mid = (p: ImportPoint, q: ImportPoint): ImportPoint => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2 });
    for (const loop of faces.flat()) {
      for (let i = 0; i < loop.length; i++) {
        const p = loop[i] as ImportPoint;
        const q = loop[(i + 1) % loop.length] as ImportPoint;
        const level = (at(p.z, zMin) && at(q.z, zMin)) || (at(p.z, zMax) && at(q.z, zMax));
        if (level && onOutline(p) && onOutline(q) && onOutline(mid(p, q))) continue;
        // Upright on the outline from the bottom or to the top: a side's edge, or where a slot splits a side.
        if (same(p, q) && onOutline(p) && [p.z, q.z].some((z) => at(z, zMin) || at(z, zMax))) continue;
        const b = band(p.z);
        if (b >= 0 && b === band(q.z)) continue;
        return null;
      }
    }
    return { base: outline.map((p) => ({ x: p.x, y: p.y, z: zMin })), along: { x: 0, y: 0, z: zMax - zMin } };
  }

  /**
   * A closed shell that is one flat footprint pushed straight up but for shallow notches, slots and rebates cut into
   * it, as the prism without them (see `notchedPrismFromFaces`). Else, in words, why not (for reports and research only).
   */
  notchedPrism(shellRef: StepToken | undefined, frame: Frame): ImportExtrusion | string {
    const shell = this.entity(shellRef);
    const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faceRefs.length < 6) return "fewer than six faces";
    if (faceRefs.length > MESH_PRISM_MAX_FACES) return "too many faces";
    // Each face's loops, its outer bound first, and the face's area vector (Newell's, the bounds' orientation applied).
    const faces: NotchedPrismFace[] = [];
    for (const f of faceRefs) {
      const bounds = this.entity(f)?.args[0];
      if (bounds?.kind !== "list" || bounds.items.length === 0) return "a face that couldn't be read";
      const loops: ImportPoint[][] = [];
      const normal = { x: 0, y: 0, z: 0 };
      for (const bound of bounds.items) {
        const b = this.entity(bound);
        const loop = this.entity(b?.args[0]);
        const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
        const pts = refs.map((r) => this.point(r));
        if (pts.length < 3 || pts.some((p) => !p)) return "a face that couldn't be read";
        const placed = pts.map((p) => apply(frame, p as ImportPoint));
        const sense = b?.args[1]?.kind === "enum" && b.args[1].value === "F" ? -1 : 1;
        placed.forEach((p, i) => {
          const q = placed[(i + 1) % placed.length] as ImportPoint;
          normal.x += (sense * (p.y - q.y) * (p.z + q.z)) / 2;
          normal.y += (sense * (p.z - q.z) * (p.x + q.x)) / 2;
          normal.z += (sense * (p.x - q.x) * (p.y + q.y)) / 2;
        });
        loops.push(placed);
      }
      faces.push({ loops, normal });
    }
    return notchedPrismFromFaces(faces);
  }

  /**
   * A closed shell that is one section pushed straight along its longest edge, as that extrusion: `meshPrism` read
   * with that edge as up, and the answer turned back. Else, in words, why not.
   */
  meshPrismAlong(shellRef: StepToken | undefined, frame: Frame): ImportExtrusion | string {
    const shell = this.entity(shellRef);
    const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faceRefs.length > MESH_PRISM_MAX_FACES) return "too many faces";
    let d: ImportPoint | null = null;
    let longest = 0;
    for (const f of faceRefs) {
      const bounds = this.entity(f)?.args[0];
      const loop = bounds?.kind === "list" ? this.entity(this.entity(bounds.items[0])?.args[0]) : undefined;
      const pts = (loop?.args[0]?.kind === "list" ? loop.args[0].items : []).map((r) => this.point(r));
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (!a || !b) continue;
        const v = rotate(frame, add(b, mul(a, -1)));
        const l = Math.hypot(v.x, v.y, v.z);
        if (l > longest) [longest, d] = [l, mul(v, 1 / l)];
      }
    }
    if (!d) return "a face that couldn't be read";
    // A turn that takes the longest edge to up: x level where it can be, y to make the set right-handed.
    const x = norm(Math.hypot(d.x, d.y) > 1e-6 ? cross({ x: 0, y: 0, z: 1 }, d) : { x: 1, y: 0, z: 0 });
    const turn: Frame = { o: { x: 0, y: 0, z: 0 }, x, y: cross(d, x), z: d };
    const back: Frame = { o: turn.o, x: { x: x.x, y: turn.y.x, z: d.x }, y: { x: x.y, y: turn.y.y, z: d.y }, z: { x: x.z, y: turn.y.z, z: d.z } };
    const prism = this.meshPrism(shellRef, compose(back, frame));
    if (typeof prism === "string") return prism;
    return { base: prism.base.map((p) => apply(turn, p)), along: rotate(turn, prism.along) };
  }

  /**
   * A tube of faces (the shells or face sets given) that is one section pushed straight along its length: every
   * corner on one of two end faces square to the line between their middles (within `MESH_PRISM_MM`), the same
   * convex section at each end, and complete faces connecting every pair of corresponding edges. The section is the start end's corners
   * in order round it; one whose corners lie on one circle is that circle (`roundSection`). Which way is along: the
   * longest edge, then the line between the middles of its two halves; it starts at its west end (south, bottom).
   * Else, in words, why not (for reports and research only: the shape stays "a mesh").
   */
  runPrism(shellRefs: readonly StepToken[], frame: Frame): ImportExtrusion | string {
    const pts: ImportPoint[] = [];
    const loops: ImportPoint[][] = [];
    let closed = false;
    // Corners at most, over all its faces (each read one by one, never spread into a call: a face of 200,000 corners
    // would overflow the stack).
    const RUN_PRISM_MAX_CORNERS = 4 * RUN_PRISM_MAX_FACES;
    let d: ImportPoint | null = null;
    let longest = 0;
    let faces = 0;
    for (const shellRef of shellRefs) {
      const shell = this.entity(shellRef);
      const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
      if (!shell || !["IFCCLOSEDSHELL", "IFCOPENSHELL", "IFCCONNECTEDFACESET"].includes(shell.type) || !faceRefs.length) return "an unreadable shell";
      if (shell.type === "IFCCLOSEDSHELL") {
        if (shellRefs.length !== 1) return "multiple shells";
        closed = true;
      }
      faces += faceRefs.length;
      if (faces > RUN_PRISM_MAX_FACES) return "too many faces";
      for (const f of faceRefs) {
        const face = this.entity(f);
        const bounds = face?.args[0];
        if (face?.type !== "IFCFACE" || bounds?.kind !== "list" || bounds.items.length !== 1) return "a face with holes or unreadable bounds";
        for (const bound of bounds.items) {
          const edge = this.entity(bound);
          if (edge?.type !== "IFCFACEOUTERBOUND" && edge?.type !== "IFCFACEBOUND") return "an unreadable face bound";
          const loop = this.entity(edge.args[0]);
          const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
          if (refs.length < 3) return "a face that couldn't be read";
          if (pts.length + refs.length > RUN_PRISM_MAX_CORNERS) return "too many corners";
          const loopPts: ImportPoint[] = [];
          for (const r of refs) {
            const q = this.point(r);
            if (!q) return "a face that couldn't be read";
            loopPts.push(apply(frame, q));
          }
          loopPts.forEach((a, i) => {
            const b = loopPts[(i + 1) % loopPts.length] as ImportPoint;
            const v = add(b, mul(a, -1));
            const l = Math.hypot(v.x, v.y, v.z);
            if (l > longest) [longest, d] = [l, mul(v, 1 / l)];
          });
          loops.push(loopPts);
          for (const q of loopPts) pts.push(q);
        }
      }
    }
    if (!d || faces < 3) return "fewer than three faces";
    // Each corner once (to 0.01 mm).
    const key = (p: ImportPoint): string => `${Math.round(p.x * 100)},${Math.round(p.y * 100)},${Math.round(p.z * 100)}`;
    const corners = [...new Map(pts.map((p) => [key(p), p])).values()];
    const middle = (end: readonly ImportPoint[]): ImportPoint => mul(end.reduce((sum, p) => add(sum, p), { x: 0, y: 0, z: 0 }), 1 / Math.max(end.length, 1));
    // Which way is along: first the longest edge, then (a side split into triangles has a diagonal longer than the
    // piece) the line between the middles of the corners in each half of its length.
    let dir: ImportPoint = d;
    let ends: [ImportPoint[], ImportPoint[]] = [[], []];
    let lo = 0;
    let hi = 0;
    for (let pass = 0; pass < 3; pass++) {
      const ts = corners.map((p) => dot(p, dir));
      [lo, hi] = spanOf(ts);
      if (!(hi - lo > 1)) return "flat";
      const half = (lo + hi) / 2;
      ends = [corners.filter((_, i) => (ts[i] as number) < half), corners.filter((_, i) => (ts[i] as number) >= half)];
      const next = norm(add(middle(ends[1]), mul(middle(ends[0]), -1)));
      if (Math.hypot(next.x, next.y, next.z) < 0.5) return "flat";
      dir = next;
    }
    const ts = corners.map((p) => dot(p, dir));
    [lo, hi] = spanOf(ts);
    if (ts.some((t) => Math.abs(t - lo) > MESH_PRISM_MM && Math.abs(t - hi) > MESH_PRISM_MM)) return "corners between its ends";
    ends = [corners.filter((_, i) => Math.abs((ts[i] as number) - lo) <= MESH_PRISM_MM), corners.filter((_, i) => Math.abs((ts[i] as number) - hi) <= MESH_PRISM_MM)];
    // A tube has no way of its own: it starts at its west end (its south end running north-south, its bottom upright).
    const way = hi - lo;
    const first = Math.abs(dir.x * way) > MESH_PRISM_MM ? dir.x : Math.abs(dir.y * way) > MESH_PRISM_MM ? dir.y : dir.z;
    const [from, to] = first < 0 ? [ends[1], ends[0]] : ends;
    if (from.length < 3 || from.length !== to.length) return "ends of different sections";
    const a = middle(from);
    const b = middle(to);
    const along = add(b, mul(a, -1));
    const axis = norm(along);
    // Square ends, and the far end the near one moved along the line.
    if (from.some((p) => Math.abs(dot(add(p, mul(a, -1)), axis)) > MESH_PRISM_MM) || to.some((p) => Math.abs(dot(add(p, mul(b, -1)), axis)) > MESH_PRISM_MM)) return "an end that isn't square to its length";
    // The section's corners in order round its middle; it must be convex, so that order is its outline.
    const u = norm(Math.abs(axis.z) < 0.9 ? cross({ x: 0, y: 0, z: 1 }, axis) : cross({ x: 1, y: 0, z: 0 }, axis));
    const v = cross(axis, u);
    const angle = (p: ImportPoint): number => Math.atan2(dot(add(p, mul(a, -1)), v), dot(add(p, mul(a, -1)), u));
    const base = [...from].sort((p, q) => angle(p) - angle(q));
    const turns = base.map((p, i) => {
      const q = base[(i + 1) % base.length] as ImportPoint;
      const r = base[(i + 2) % base.length] as ImportPoint;
      return dot(cross(add(q, mul(p, -1)), add(r, mul(q, -1))), axis);
    });
    if (turns.some((t) => t < -1e-6)) return "a section that isn't convex";
    // Pair the end rings in circular order. A one-to-one translation is required even when the first
    // point falls on the angle wrap. The face proof below also checks the actual edges, not just the vertices.
    const far = [...to].sort((p, q) => angle(p) - angle(q));
    const matches = (p: ImportPoint, q: ImportPoint) => Math.hypot(q.x - p.x - along.x, q.y - p.y - along.y, q.z - p.z - along.z) <= MESH_PRISM_MM;
    const offset = far.findIndex((q) => matches(base[0]!, q));
    if (offset < 0) return "ends of different sections";
    const indices = new Map<string, number>();
    for (const [i, p] of base.entries()) {
      const q = far[(i + offset) % far.length]!;
      if (!matches(p, q)) return "ends of different sections";
      indices.set(key(p), i);
      indices.set(key(q), i + base.length);
    }
    if (!completePrismFaces(loops.map((loop) => loop.map((p) => indices.get(key(p))!)), base.length, closed)) return "missing or inconsistent faces";
    return roundSection({ base, along });
  }

  private brepPoints(shellRef: StepToken | undefined, frame: Frame, out: ShapeReading): void {
    const shell = this.entity(shellRef);
    const faces = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    for (const f of faces) {
      const face = this.entity(f);
      const bounds = face?.args[0]?.kind === "list" ? face.args[0].items : [];
      for (const b of bounds) {
        const loop = this.entity(this.entity(b)?.args[0]);
        const pts = loop?.args[0]?.kind === "list" ? loop.args[0].items : [];
        for (const p of pts) {
          const q = this.point(p);
          if (q) out.points.push(apply(frame, q));
        }
      }
    }
  }

  /**
   * IfcCartesianTransformationOperator3D as a frame: its axes times its scale. The NONUNIFORM kind scales its y and z
   * axes by Scale2 and Scale3 (each the common Scale when unset).
   */
  operator(t: StepToken | undefined): Frame {
    const e = this.entity(t);
    if (!e) return IDENTITY;
    const o = this.point(e.args[2]) ?? { x: 0, y: 0, z: 0 };
    const k = this.num(e.args[3]) ?? 1;
    const uneven = e.type === "IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM";
    const k2 = uneven ? (this.num(e.args[5]) ?? k) : k;
    const k3 = uneven ? (this.num(e.args[6]) ?? k) : k;
    const x = this.direction(e.args[0], { x: 1, y: 0, z: 0 });
    const zGiven = this.direction(e.args[4], { x: 0, y: 0, z: 1 });
    const y = this.direction(e.args[1], cross(zGiven, x));
    const z = e.args[4] && e.args[4].kind !== "null" ? zGiven : cross(x, y);
    return { o, x: mul(x, k), y: mul(y, k2), z: mul(z, k3) };
  }

  /**
   * A profile in its own plane: points (closed, in order), and whether it is a rectangle or a circle. `holes`: the
   * outlines cut through it, when every one was read. `outerBound`: the points are only the profile's outer bound (a
   * hollow section, a rounded rectangle, a rolled shape as its box).
   */
  profile(t: StepToken | undefined): { points: { x: number; y: number }[]; rectangle?: { x: number; y: number }; circle?: { cx: number; cy: number; r: number }; holes?: { x: number; y: number }[][]; outerBound?: true; unread?: string } | null {
    const e = this.entity(t);
    if (!e) return null;
    const pos = this.axis2(e.args[2]);
    const at = (x: number, y: number) => {
      const p = apply(pos, { x, y, z: 0 });
      return { x: p.x, y: p.y };
    };
    const rect = (xd: number, yd: number) => ({ points: [at(-xd / 2, -yd / 2), at(xd / 2, -yd / 2), at(xd / 2, yd / 2), at(-xd / 2, yd / 2)], rectangle: { x: xd, y: yd } });
    switch (e.type) {
      case "IFCRECTANGLEPROFILEDEF": {
        const a = (this.num(e.args[3]) ?? 0) * this.scale;
        const b = (this.num(e.args[4]) ?? 0) * this.scale;
        return a > 0 && b > 0 ? rect(a, b) : null;
      }
      // The box around the section: its size, not its outline.
      case "IFCRECTANGLEHOLLOWPROFILEDEF":
      case "IFCROUNDEDRECTANGLEPROFILEDEF":
      case "IFCISHAPEPROFILEDEF":
      case "IFCLSHAPEPROFILEDEF":
      case "IFCTSHAPEPROFILEDEF":
      case "IFCUSHAPEPROFILEDEF":
      case "IFCCSHAPEPROFILEDEF":
      case "IFCZSHAPEPROFILEDEF": {
        const a = (this.num(e.args[3]) ?? 0) * this.scale;
        const b = (this.num(e.args[4]) ?? 0) * this.scale;
        return a > 0 && b > 0 ? { ...rect(a, b), outerBound: true } : null;
      }
      case "IFCCIRCLEPROFILEDEF":
      case "IFCCIRCLEHOLLOWPROFILEDEF": {
        const r = (this.num(e.args[3]) ?? 0) * this.scale;
        if (!(r > 0)) return null;
        const points = Array.from({ length: 16 }, (_, i) => at(r * Math.cos((i * Math.PI) / 8), r * Math.sin((i * Math.PI) / 8)));
        const c = at(0, 0);
        return { points, circle: { cx: c.x, cy: c.y, r }, ...(e.type === "IFCCIRCLEHOLLOWPROFILEDEF" ? { outerBound: true as const } : {}) };
      }
      case "IFCARBITRARYCLOSEDPROFILEDEF":
      case "IFCARBITRARYPROFILEDEFWITHVOIDS": {
        const curve = this.entity(e.args[2]);
        const points = this.curvePoints(curve);
        if (!points) return { points: [], unread: this.curveProblem(curve) };
        if (e.type !== "IFCARBITRARYPROFILEDEFWITHVOIDS") return { points };
        // Every hole read: they go with the outline. One that has arcs or isn't a closed line: the outline alone, and the reason.
        const inner = e.args[3]?.kind === "list" ? e.args[3].items.map((item) => this.curvePoints(this.entity(item))) : [];
        const holes = inner.filter((hole): hole is { x: number; y: number }[] => hole !== null);
        return holes.length === inner.length ? { points, holes } : { points, unread: OUTLINE_WITH_HOLES };
      }
      default:
        return null;
    }
  }

  /**
   * A straight-edged closed curve's points (2D), in the order the curve runs through them, or null when it has arcs
   * or isn't one this reads.
   */
  curvePoints(curve: ReadEntity | null): { x: number; y: number }[] | null {
    if (!curve) return null;
    if (curve.type === "IFCPOLYLINE") {
      const pts = curve.args[0]?.kind === "list" ? curve.args[0].items : [];
      const out = pts.map((p) => this.point(p)).filter((p): p is ImportPoint => p !== null).map((p) => ({ x: p.x, y: p.y }));
      return out.length >= 3 ? out : null;
    }
    if (curve.type === "IFCINDEXEDPOLYCURVE") {
      const segments = curve.args[1]?.kind === "list" ? curve.args[1].items : null;
      if (hasArcs(segments)) return null;
      const list = this.entity(curve.args[0]);
      const coords = list?.args[0]?.kind === "list" ? list.args[0].items : [];
      const stored = coords.flatMap((c) => {
        if (c.kind !== "list") return [];
        const [x, y] = c.items.map((i) => (this.num(i) ?? 0) * this.scale);
        return [{ x: x ?? 0, y: y ?? 0 }];
      });
      // No segments: a line through the points as stored. With segments: through them in the order the segments say.
      if (!segments) return stored.length >= 3 ? stored : null;
      const path = stored.length === coords.length ? indexedPath(segments, stored.length) : null;
      const out = path?.flatMap((i) => stored[i - 1] ?? []) ?? [];
      return path && out.length === path.length && out.length >= 3 ? out : null;
    }
    return null;
  }

  /** Why `curvePoints` read nothing of an outline, in a report's words. */
  private curveProblem(curve: ReadEntity | null): string {
    const segments = curve?.type === "IFCINDEXEDPOLYCURVE" && curve.args[1]?.kind === "list" ? curve.args[1].items : null;
    return segments && !hasArcs(segments) ? "an outline whose segments don't join up" : "a curved outline";
  }
}

function hasArcs(segments: readonly StepToken[] | null): boolean {
  return segments?.some((s) => s.kind === "typed" && s.type === "IFCARCINDEX") ?? false;
}

/** An IfcIndexedPolyCurve whose explicit segments end at the point the first one starts from. */
function segmentsClose(curve: ReadEntity | null): boolean {
  if (curve?.type !== "IFCINDEXEDPOLYCURVE" || curve.args[1]?.kind !== "list") return false;
  const segments = curve.args[1].items;
  const indices = (t: StepToken | undefined) => (t?.kind === "typed" && t.value.kind === "list" ? t.value.items : []);
  const start = indices(segments[0])[0];
  const end = indices(segments[segments.length - 1]).at(-1);
  return start?.kind === "number" && end?.kind === "number" && start.value === end.value;
}

/**
 * The points (1-based) an IfcIndexedPolyCurve's straight segments run through, in order, the closing point left off.
 * Null when the segments don't run on from one another as one line through each point once, or name a point that
 * isn't there: the points as stored are then not the outline.
 */
function indexedPath(segments: readonly StepToken[], count: number): number[] | null {
  const path: number[] = [];
  for (const segment of segments) {
    if (segment.kind !== "typed" || segment.type !== "IFCLINEINDEX" || segment.value.kind !== "list") return null;
    const run: number[] = [];
    for (const item of segment.value.items) {
      if (item.kind !== "number" || !Number.isInteger(item.value) || item.value < 1 || item.value > count) return null;
      run.push(item.value);
    }
    if (run.length < 2) return null;
    if (path.length === 0) path.push(...run);
    else if (run[0] === path[path.length - 1]) path.push(...run.slice(1));
    else return null;
  }
  if (path.length > 1 && path[0] === path[path.length - 1]) path.pop();
  return new Set(path).size === path.length ? path : null;
}

export function boundsOf(points: readonly ImportPoint[]): { min: ImportPoint; max: ImportPoint } | null {
  if (points.length === 0) return null;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of points) {
    min.x = Math.min(min.x, p.x);
    min.y = Math.min(min.y, p.y);
    min.z = Math.min(min.z, p.z);
    max.x = Math.max(max.x, p.x);
    max.y = Math.max(max.y, p.y);
    max.z = Math.max(max.z, p.z);
  }
  return { min, max };
}

/**
 * The box of host-frame points as `frame` sees them: from its origin, along
 * its own axes (`apply` undone; a frame's axes are unit vectors at right
 * angles). One pass and no second list of points, since a mesh has many.
 */
export function boundsIn(frame: Frame, points: readonly ImportPoint[]): { min: ImportPoint; max: ImportPoint } | null {
  if (points.length === 0) return null;
  const { o, x: ax, y: ay, z: az } = frame;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of points) {
    const dx = p.x - o.x;
    const dy = p.y - o.y;
    const dz = p.z - o.z;
    const x = ax.x * dx + ax.y * dy + ax.z * dz;
    const y = ay.x * dx + ay.y * dy + ay.z * dz;
    const z = az.x * dx + az.y * dy + az.z * dz;
    min.x = Math.min(min.x, x);
    min.y = Math.min(min.y, y);
    min.z = Math.min(min.z, z);
    max.x = Math.max(max.x, x);
    max.y = Math.max(max.y, y);
    max.z = Math.max(max.z, z);
  }
  return { min, max };
}

/** A run piece read from its faces as a box: its three edge lengths, for the reader to match the stated length against. */
function facedBox(out: ShapeReading, prism: ImportExtrusion): void {
  const [a, b, c] = prism.base;
  if (prism.circle || prism.base.length !== 4 || !a || !b || !c) return;
  const edge = (p: ImportPoint, q: ImportPoint): number => Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
  out.facedBoxEdges = [edge(a, b), edge(b, c), Math.hypot(prism.along.x, prism.along.y, prism.along.z)];
}

/** A section is round when it has at least this many corners, all this near (mm) one distance from their middle. */
const ROUND_SECTION_CORNERS = 8;
const ROUND_SECTION_MM = 0.5;

/**
 * A convex polygon can be split into smaller faces. In cyclic vertex order every boundary edge occurs
 * once and every interior diagonal twice in opposite directions. Normalize winding before counting.
 */
function tiledFace(parts: readonly number[][], count: number): boolean {
  const edges = new Set<number>();
  for (const face of parts) {
    if (new Set(face).size !== face.length) return false;
    let wraps = 0;
    for (const [i, a] of face.entries()) if (a > face[(i + 1) % face.length]!) wraps++;
    if (wraps !== 1 && wraps !== face.length - 1) return false;
    for (const [i, a] of face.entries()) {
      const b = face[(i + 1) % face.length]!;
      const edge = wraps === 1 ? a * count + b : b * count + a;
      if (edges.has(edge)) return false;
      edges.add(edge);
    }
  }
  for (let a = 0; a < count; a++) if (!edges.delete(a * count + (a + 1) % count)) return false;
  for (const edge of edges) if (!edges.has((edge % count) * count + Math.floor(edge / count))) return false;
  return true;
}

/** A side must tile one rectangle joining adjacent section vertices to their translated counterparts.
 * A surface model may be an uncapped tube. A closed shell needs both complete ends as well. */
function completePrismFaces(loops: readonly number[][], n: number, closed: boolean): boolean {
  const near: number[][] = [];
  const far: number[][] = [];
  const sides = Array.from({ length: n }, (): number[][] => []);
  for (const face of loops) {
    if (face.every((i) => i < n)) near.push(face);
    else if (face.every((i) => i >= n)) far.push(face.map((i) => i - n));
    else {
      const pair = [...new Set(face.map((i) => i % n))];
      if (pair.length !== 2) return false;
      const left = (pair[0]! + 1) % n === pair[1] ? pair[0]! : pair[1]!;
      if (!pair.includes((left + 1) % n)) return false;
      // A side's cyclic order is near-left, near-right, far-right, far-left.
      sides[left]!.push(face.map((i) => i < n ? (i === left ? 0 : 1) : (i - n === left ? 3 : 2)));
    }
  }
  if (!sides.every((side) => tiledFace(side, 4))) return false;
  return (!closed && !near.length && !far.length) || (tiledFace(near, n) && tiledFace(far, n));
}

/**
 * An extrusion whose section has at least eight equally spaced corners on one circle round their middle (within
 * 0.5 mm), with that circle set on it: a pipe drawn as flat faces has its corners on its outside, so the circle's
 * radius is the pipe's. Any other extrusion as it is.
 */
export function roundSection(prism: ImportExtrusion): ImportExtrusion {
  const pts = prism.base;
  if (prism.circle || prism.holes || pts.length < ROUND_SECTION_CORNERS) return prism;
  const centre = mul(pts.reduce((sum, p) => add(sum, p), { x: 0, y: 0, z: 0 }), 1 / pts.length);
  const [least, radius] = spanOf(pts.map((p) => Math.hypot(p.x - centre.x, p.y - centre.y, p.z - centre.z)));
  if (radius - least > ROUND_SECTION_MM) return prism;
  // Points clustered on opposite arcs of a thin polygon can all lie on a circle.
  const [short, long] = spanOf(pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
  }));
  return long - short > ROUND_SECTION_MM ? prism : { ...prism, circle: { centre, radius } };
}

/** The least and the most of some numbers, by a loop (a spread into Math.min overflows the stack on a long list). */
function spanOf(values: readonly number[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}
