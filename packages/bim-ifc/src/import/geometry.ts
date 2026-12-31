import { geometryAt, MESH_FILE_LIMITS, MESH_GEOMETRY, OUTLINE_WITH_HOLES, faceTriangles, polygonAreaAndCentroid, sweptDiskArcs, sweptDiskBends, sweptDiskBoundsMm, symmetricISectionOutline, validSweptDiskRadii, type ImportExtrusion, type ImportIndexedMesh, type ImportMesh, type ImportPoint, type ImportRoundArc, type ImportSweptDisk, type SweptDiskArc } from "@permitzip/bim-kernel";
import type { ReadEntity, StepFile, StepToken } from "../read";
import { indexedLinePath, indexedRun } from "./indexed-path";
import { IndexedFaces } from "./indexed-faces";
import { closedMesh, mergeCoplanar, overLimit, windingKept, type MeshFace } from "./mesh-faces";
import { ROOM_SEPARATE_SOLIDS, closedRoomFaces, roomFacesWhy, roomPrismProblem } from "./room-faces";
import { notchedPrismFromFaces, type NotchedPrismFace } from "./notched-prism";
import { trimmedBox } from "./box-trims";
import { CUT_BY_ANOTHER_SHAPE, cutFromSide } from "./side-cuts";
import { cappedPrism, cappedPrismOf, clipFootCut, clipTopCut, withFootCut, withTopCut } from "./top-cuts";
import { readFacetedBrep, readIndexedMesh, readShellBasedSurfaceModel, shellPoint } from "./mesh-geometry";
import { resolveAxis2PlacementLinear, type AlignmentCurveCache } from "./alignment-reader";
import { readDirectrixSweptAreaSolid, readSectionedSolidHorizontal } from "./sectioned-solid-reader";
import { add, apply, compose, cross, dot, frameDeterminant, IDENTITY, mul, rotate, type Frame } from "./frame";

export { apply, compose, hostFrame, IDENTITY, rotate, type Frame } from "./frame";

/**
 * Placements and the solids the importer reads exactly (round 9 I9): local
 * placements, extruded area solids of rectangle, circle and polyline
 * profiles (and the bounding rectangle of a standard steel section), mapped
 * items, bounding boxes, the bounds of meshes, a wall's or a slab's brep
 * that is an upright prism (holes and all) and a beam's brep that is a prism
 * along its length (as that extrusion), the same read from a closed surface
 * model or triangulated or polygonal face set (`mesh-faces.ts` puts their
 * triangles back into faces), and a space's footprint inside its
 * bounding box (as that outline pushed up the box). Everything else is
 * reported in words and kept on the linked model.
 */

/** What to read beyond the bounds of a mesh. */
export interface ReadShapeOptions {
  /** Product axes for bounding circular extrusions in placement coordinates as well as world coordinates. */
  readonly boundsFrame?: Frame;
  /**
   * Read a faceted brep, or a closed surface model or triangulated or polygonal face set (`fitFaces`), that is one
   * footprint pushed straight up as that extrusion (see `meshPrism`). For walls and
   * slabs only: a brep beam or a lying member is upright too, and reading it as a vertical prism would turn it on its end.
   */
  readonly meshPrisms?: boolean;
  /**
   * Read a faceted brep, or a closed surface model or face set, that is one section pushed straight along its longest
   * edge as that extrusion (see `meshPrismAlong`). For beams: a beam's length is its longest edge, whichever way it lies.
   */
  readonly meshPrismsAlong?: boolean;
  /** Retain the source topology when a facility rule needs its original faces and winding. */
  readonly preserveFaceSets?: boolean;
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
   * With `meshPrisms`: take faces as a prism only when they also close round a solid, and when they aren't one, say
   * why in a room's words (`facesWhy`, see `room-faces.ts`). For spaces: a room is its floor outline, so faces that
   * don't prove one upright prism mustn't make one up.
   */
  readonly explainFaces?: boolean;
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
  /**
   * Read an outline with arcs in it (an IfcCompositeCurve of polylines and arcs of circles) as straight segments within
   * `ARC_OUTLINE_MM` of each arc, and a circle profile the same way. A rule that needs straight edges still sees the
   * outline isn't a rectangle (a curved wall stays linked as not one straight piece).
   */
  readonly arcOutlines?: boolean;
  /** Recognise circular sections and fit tessellated member prisms within 1 mm. Keep the actual outline for other sections. */
  readonly memberSections?: boolean;
}

/** A footprint corner may stand this far outside its bounding box, mm. */
const FOOTPRINT_IN_BOX_MM = 1;

/** An arc read with `arcOutlines` is drawn as straight segments that stray from it by no more than this, mm. */
export const ARC_OUTLINE_MM = 1;
/** Segment ends in a composite curve meet to this, mm. */
const CURVE_JOIN_MM = 1;

/** Corners at the same height, or on the same upright face, to this, mm. */
const MESH_PRISM_MM = 0.5;
/** Breps with more faces than this aren't searched for a prism (the outline search is quadratic). */
const MESH_PRISM_MAX_FACES = 256;
/** Shapes with more faces than this aren't read as a run piece (a tube of a few dozen faces is usual). */
const RUN_PRISM_MAX_FACES = 4096;
/** Corners at most over a run piece's faces (each read one by one, never spread into a call: a face of 200,000 corners would overflow the stack). */
const RUN_PRISM_MAX_CORNERS = 4 * RUN_PRISM_MAX_FACES;
/** Meshes with more faces than this (before coplanar ones are put together) aren't read as faces at all. */
const MESH_MAX_PIECES = 20000;
/**
 * Triangles of free-form meshes one import reads in all (`readMesh`), each distinct mesh counted once however many
 * products place it: about 110 MB of corners. Past it, a mesh-shaped product stays linked and says so.
 */
export const MESH_IMPORT_TRIANGLES = 1_500_000;

/**
 * Corners one face of a mesh may have (its outer loop and holes together). Splitting a face into triangles costs about
 * the square of its corners, and meshes from modelling tools give triangles or small polygons, so a face past this
 * keeps the product linked, quickly, rather than slowing the whole import.
 */
export const MESH_FACE_CORNERS = 1_000;
/** `ShapeReading.unread` for a mesh written as several solids (face sets), none of them the whole product. */
export const SEPARATE_SOLIDS = "a mesh of several separate solids";
/** Why a product stays linked when reading one of its items threw. */
export const UNREADABLE_ITEM = "a shape that couldn't be read";
/** A face set or shell read as one prism has at most this many corners, counted face by face. */
const MESH_MAX_CORNERS = 100_000;
/** A slot `slottedPrism` leaves out is no higher than this, mm, from its floor to its ceiling. */
const MESH_SLOT_MM = 20;

/** Maximum gap between the endpoints of a closed directrix in world millimetres. */
const CURVE_CLOSE_MM = 1e-2;

/** The smallest and largest of `values`, by a loop: spreading a long list into `Math.min` overflows the stack. */
function range(values: readonly number[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}
const norm = (a: ImportPoint): ImportPoint => {
  const l = Math.hypot(a.x, a.y, a.z);
  return l > 0 ? mul(a, 1 / l) : a;
};

export interface ShapeReading {
  readonly extrusions: ImportExtrusion[];
  /** A partial set would understate the quantity of bars or tendons. */
  incompleteDisks?: boolean;
  /** Held apart from points so each coordinate frame can bound the analytic bends. */
  readonly sweptDisks: ImportSweptDisk[];
  readonly meshes: ImportIndexedMesh[];
  /** These diagonal endpoints are extrema only in world axes, not vertices of the mesh. */
  readonly meshWorldCorners: ImportPoint[];
  readonly points: ImportPoint[];
  unread: string | null;
  /** An outline with holes was read, holes and all. Only that: `unread` says anything else that wasn't read. */
  holed?: boolean;
  /** Planes cutting a solid's top were read as its top cuts. Only that: `unread` says anything else that wasn't read. */
  topCut?: boolean;
  /** Planes cutting a solid's foot were read as its foot cuts. Only that: `unread` says anything else that wasn't read. */
  footCut?: boolean;
  /** Pieces cut out of a solid from the side were read as its side cuts. Only that: `unread` says anything else that wasn't read. */
  sideCut?: boolean;
  /**
   * The edge lengths, mm, of a run piece read as a box from its flat faces (`runPrism`): such a box was pushed no way
   * of its own, so which edge is its length only a length the file states can say.
   */
  facedBoxEdges?: readonly [number, number, number];
  /** With `explainFaces`: why the faces read aren't one upright prism, in a room's words. */
  facesWhy?: string;
}

function emptyShape(): ShapeReading {
  return { extrusions: [], sweptDisks: [], meshes: [], meshWorldCorners: [], points: [], unread: null };
}

export function numberList(token: StepToken | undefined, dimensions: 2 | 3): token is { readonly kind: "list"; readonly items: readonly Extract<StepToken, { kind: "number" }>[] } {
  return token?.kind === "list" && token.items.length === dimensions && token.items.every((v) => v.kind === "number" && Number.isFinite(v.value));
}

/** Fixed numeric attributes and the payload of IfcParameterValue must be plain numbers.
 * Unwrapping an arbitrary SELECT here would let a time or area become a length. */
function diskNumber(token: StepToken | undefined): number | null {
  return token?.kind === "number" && Number.isFinite(token.value) ? token.value : null;
}

function diskSense(token: StepToken | undefined): boolean | null {
  const value = token?.kind === "enum" ? token.value.toUpperCase() : "";
  return value === "T" ? true : value === "F" ? false : null;
}

function diskGap(a: ImportPoint, b: ImportPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** A seam needs two actual endpoints and at least three distinct stations. */
function diskCloses(points: readonly ImportPoint[], tolerance = CURVE_CLOSE_MM): boolean {
  const first = points[0], last = points.at(-1);
  return points.length >= 4 && !!first && !!last && diskGap(first, last) <= tolerance;
}

interface DiskCurve {
  readonly points: ImportPoint[];
  readonly closed: boolean;
  readonly arcs?: readonly SweptDiskArc[];
}

/** A circle and its swept cross-section remain circular only under a similarity transform. */
function diskScale({ x, y, z }: Frame): number | null {
  const xx = dot(x, x);
  const tolerance = xx * 1e-9;
  if (!(xx > 0 && Number.isFinite(xx)) || ![dot(y, y) - xx, dot(z, z) - xx, dot(x, y), dot(y, z), dot(z, x)].every((n) => Math.abs(n) <= tolerance)) return null;
  return Math.sqrt(xx);
}

/** How far a swept section's middle may lie off its path, mm: writers leave rounding there. */
const ON_PATH_MM = 0.01;

interface RectangleProfile {
  readonly x: number;
  readonly y: number;
  readonly position: Frame;
}

/**
 * Transform the section's own axes, never subtract corners after a site translation.
 * Keep exact source dimensions for rigid motion, including roundoff in composed
 * rotations. A nonuniform map can scale the two edges differently or shear them.
 */
function mappedRectangle(local: Frame, profile: RectangleProfile): ImportExtrusion["rectangle"] {
  const u = rotate(local, { ...profile.position.x, z: 0 });
  const v = rotate(local, { ...profile.position.y, z: 0 });
  const sx = Math.hypot(u.x, u.y, u.z), sy = Math.hypot(v.x, v.y, v.z);
  if (!(sx > 0 && sy > 0 && Math.abs(dot(u, v)) <= 1e-9 * sx * sy)) return undefined;
  const scaled = (length: number, scale: number) => Math.abs(scale - 1) <= 8 * Number.EPSILON ? length : length * scale;
  const x = scaled(profile.x, sx), y = scaled(profile.y, sy);
  return x > 0 && y > 0 && Number.isFinite(x * y) ? { x, y } : undefined;
}

interface DiskTrim {
  readonly point?: ImportPoint;
  readonly dimensions?: 2 | 3;
  readonly param?: number;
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
  private readonly placements = new Map<number, { frame: Frame; depth: number }>();
  private readonly measuredPlacements = new Map<number, boolean>();
  readonly curveCache: AlignmentCurveCache = new Map();

  constructor(
    readonly file: StepFile,
    readonly scale: number,
    private readonly angleScale: () => number | null = () => 1,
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

  /** IfcAxis2Placement3D / 2D / Linear as a frame (absent: identity). */
  axis2(t: StepToken | undefined): Frame {
    const e = this.entity(t);
    if (!e) return IDENTITY;
    if (e.type === "IFCAXIS2PLACEMENTLINEAR") {
      return resolveAxis2PlacementLinear(this.file, e, this.scale, this.curveCache) ?? IDENTITY;
    }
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

  /** Spatial levels may lack a placement. A product must distinguish that default from a resolved frame. */
  placement(t: StepToken | undefined): Frame {
    return this.resolvedPlacement(t) ?? IDENTITY;
  }

  /** Bound the complete chain, including a cached suffix, before composing any world frames. */
  resolvedPlacement(t: StepToken | undefined, initialDepth = 0): Frame | null {
    const chain: ReadEntity[] = [];
    let frame = IDENTITY;
    let depth = 0;
    for (let at = t; ; ) {
      const e = this.entity(at);
      if (!e || (e.type !== "IFCLOCALPLACEMENT" && e.type !== "IFCLINEARPLACEMENT")) return null;
      const cached = this.placements.get(e.id);
      if (initialDepth + chain.length + (cached?.depth ?? 1) > 64) return null;
      if (cached) {
        frame = cached.frame;
        depth = cached.depth;
        break;
      }
      chain.push(e);
      at = e.args[0];
      if (at?.kind === "null") break;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      const e = geometryAt(chain, i);
      const relative = this.entity(e.args[1]);
      let local: Frame | null = null;
      if (e.type === "IFCLOCALPLACEMENT") {
        const dimensions = relative?.type === "IFCAXIS2PLACEMENT2D" ? 2 : 3;
        if (this.readsAxisPlacement(e.args[1], dimensions)) local = this.axis2(e.args[1]);
      } else if (this.readsAxisPlacement(e.args[2], 3)) {
        local = this.axis2(e.args[2]);
      } else if (relative) {
        local = resolveAxis2PlacementLinear(this.file, relative, this.scale, this.curveCache);
      }
      if (!local) return null;
      frame = compose(frame, local);
      if (![frame.o, frame.x, frame.y, frame.z].every(v => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z))) return null;
      this.placements.set(e.id, { frame, depth: ++depth });
    }
    return frame;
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

  /**
   * A body that is one free-form mesh as triangles in `frame` (`ImportGeometry.mesh`): one item, or one item mapped
   * once, that is a triangulated or polygonal face set, a faceted brep or a surface model of one set of faces. Null
   * when the body isn't one such item (several solids, a sweep, a cut). Faces are split into triangles exactly
   * (`faceTriangles`); no corner is moved. Whether they close round one solid is the kernel's to check.
   */
  readMesh(representation: StepToken | undefined, frame: Frame): ImportMesh | null {
    const shape = this.entity(representation);
    const reps = shape?.args[2]?.kind === "list" ? this.bodyFirst(shape.args[2].items) : [];
    const items = reps.flatMap((rep) => {
      const r = this.entity(rep);
      return r?.args[3]?.kind === "list" ? r.args[3].items : [];
    });
    return items.length === 1 ? this.meshItem(items[0], frame, 0) : null;
  }

  /** `readMesh` of a type's representation map placed at `frame` (a product with no body of its own). */
  readMappedMesh(rep: StepToken | undefined, frame: Frame): ImportMesh | null {
    const r = this.entity(rep);
    const items = r?.args[3]?.kind === "list" ? r.args[3].items : [];
    return items.length === 1 ? this.meshItem(items[0], frame, 0) : null;
  }

  private meshItem(t: StepToken | undefined, frame: Frame, depth: number): ImportMesh | null {
    const e = this.entity(t);
    if (!e || depth > 8) return null;
    if (e.type === "IFCMAPPEDITEM") {
      const map = this.entity(e.args[0]);
      const rep = this.entity(map?.args[1]);
      const items = rep?.args[3]?.kind === "list" ? rep.args[3].items : [];
      if (!map || items.length !== 1) return null;
      return this.meshItem(items[0], compose(compose(frame, this.operator(e.args[1])), this.axis2(map.args[0])), depth + 1);
    }
    // The same faces placed the same way (a type's map, placed by many products) are read once and shared.
    const key = `${e.id}|${[frame.o, frame.x, frame.y, frame.z].map((v) => `${v.x},${v.y},${v.z}`).join(";")}`;
    const had = this.meshes.get(key);
    if (had) return had;
    let faces: MeshFace[] | IndexedFaces | string;
    switch (e.type) {
      case "IFCTRIANGULATEDFACESET":
      case "IFCPOLYGONALFACESET":
        faces = this.indexedFaces(e, MESH_FILE_LIMITS.triangles, MESH_FILE_LIMITS.triangles * 3);
        break;
      case "IFCFACETEDBREP":
        faces = this.shellFaces(e.args[0], frame, true, MESH_FILE_LIMITS.triangles);
        break;
      case "IFCFACEBASEDSURFACEMODEL":
      case "IFCSHELLBASEDSURFACEMODEL": {
        const sets = e.args[0]?.kind === "list" ? e.args[0].items : [];
        if (sets.length !== 1) return null;
        faces = this.shellFaces(sets[0], frame, true, MESH_FILE_LIMITS.triangles);
        break;
      }
      default:
        return null;
    }
    const read = this.facesToMesh(faces, frame);
    this.meshes.set(key, read);
    return read;
  }

  /** Meshes read, by item and frame (`meshItem`), and the triangles read so far in this file. */
  private readonly meshes = new Map<string, ImportMesh>();
  private meshTriangles = 0;

  private facesToMesh(faces: MeshFace[] | IndexedFaces | string, frame: Frame): ImportMesh {
    if (typeof faces === "string") return { unread: `its faces couldn't be read (${faces})` };
    if (this.meshTriangles > MESH_IMPORT_TRIANGLES) return { unread: `the file has more mesh than one import reads (${MESH_IMPORT_TRIANGLES.toLocaleString("en-US")} triangles)` };
    // Check the file limit before allocating any placed corners for indexed faces.
    const tooLarge = faces instanceof IndexedFaces ? faces.largestFace > MESH_FACE_CORNERS
      : faces.some(face => face.loops.reduce((size, loop) => size + loop.length, 0) > MESH_FACE_CORNERS);
    if (tooLarge) return { unread: `a face of it has more than ${MESH_FACE_CORNERS.toLocaleString("en-US")} corners` };
    if (faces instanceof IndexedFaces) faces = this.placedFaces(faces, frame);
    // Wound as the file winds them, also through a frame that mirrors.
    faces = windingKept(faces, frame.x, frame.y, frame.z);
    const triangles: number[] = [];
    for (const face of faces) {
      const tris = faceTriangles(face.loops);
      if (!tris) return { unread: "a face of it couldn't be split into triangles exactly (a crossed or folded face)" };
      for (const n of tris) triangles.push(n);
      if (triangles.length > MESH_FILE_LIMITS.triangles * 9) return { unread: `it has more than ${MESH_FILE_LIMITS.triangles.toLocaleString("en-US")} triangles, more than a mesh file holds` };
    }
    this.meshTriangles += triangles.length / 9;
    return { triangles };
  }

  private itemVolume(t: StepToken | undefined, frame: Frame, depth: number): number | null {
    const e = this.entity(t);
    if (!e || depth > 8) return null;
    switch (e.type) {
      case "IFCMAPPEDITEM": {
        const mapped = this.mappedBody(e, frame);
        return mapped?.items.length === 1 ? this.itemVolume(mapped.items[0], mapped.frame, depth + 1) : null;
      }
      case "IFCEXTRUDEDAREASOLID": {
        const profile = this.profile(e.args[0]);
        if (!profile || profile.unread || profile.holes || profile.outerBound) return null;
        const local = compose(frame, this.axis2(e.args[1]));
        const along = rotate(local, mul(this.direction(e.args[2], { x: 0, y: 0, z: 1 }), (this.num(e.args[3]) ?? 0) * this.scale));
        // A circle exactly; any other section by its outline. Through the frame, so a scaled map scales it.
        const { circle } = profile;
        const loop = circle
          ? Array.from({ length: 64 }, (_, i) => ({ x: circle.cx + circle.r * Math.cos((i * Math.PI) / 32), y: circle.cy + circle.r * Math.sin((i * Math.PI) / 32) }))
          : profile.points;
        const area = areaVector(loop.map((p) => apply(local, { x: p.x, y: p.y, z: 0 })));
        // A 64-gon has 1 - sin(2π/64)·32/π of the circle's area less: put it back.
        const exact = circle ? Math.PI / (32 * Math.sin(Math.PI / 32)) : 1;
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

  /** Diagnose a failed resolution without rejecting a supported alignment or a 2D local frame. */
  unresolvedPlacementReason(t: StepToken | undefined): string {
    let at = t;
    for (let depth = 0; depth < 64; depth++) {
      const e = this.entity(at);
      if (!e) return at?.kind === "ref" ? "placed relative to a placement that is missing from the file" : "unresolved object placement or parent frame";
      if (e.type === "IFCGRIDPLACEMENT" || e.type === "IFCLINEARPLACEMENT") {
        return depth === 0 ? "unresolved object placement on a grid or alignment" : "unresolved object placement: placed relative to a grid or alignment";
      }
      if (e.type !== "IFCLOCALPLACEMENT" || e.args[0]?.kind === "null") return "unresolved object placement or parent frame";
      at = e.args[0];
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

  /** A single straight 3D axis, verified from the representation. Do not take an axis alongside a body. */
  singleAxis(t: StepToken | undefined, frame: Frame): readonly [ImportPoint, ImportPoint] | null {
    const reps = this.entity(t)?.args[2];
    if (reps?.kind !== "list" || reps.items.length !== 1) return null;
    const rep = this.entity(reps.items[0]);
    const name = rep?.args[1], type = rep?.args[2], items = rep?.args[3];
    if (rep?.type !== "IFCSHAPEREPRESENTATION" || name?.kind !== "string" || name.value !== "Axis" ||
        type?.kind !== "string" || type.value !== "Curve3D" || items?.kind !== "list" || items.items.length !== 1) return null;
    const line = this.entity(items.items[0]);
    const ends = line?.args[0];
    if (line?.type !== "IFCPOLYLINE" || ends?.kind !== "list" || ends.items.length !== 2) return null;
    const [a, b] = ends.items.map((item) => {
      const xyz = this.entity(item)?.args[0];
      if (xyz?.kind !== "list" || xyz.items.length !== 3 || !xyz.items.every((v) => v.kind === "number" && Number.isFinite(v.value))) return null;
      const point = this.point(item);
      return point ? apply(frame, point) : null;
    });
    return a && b ? [a, b] : null;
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

  /** The single Body representation owns both its geometry and its coordinate context. */
  bodyRepresentation(t: StepToken | undefined): ReadEntity | null {
    const shape = this.entity(t);
    if (shape?.type !== "IFCPRODUCTDEFINITIONSHAPE" || shape.args[2]?.kind !== "list") return null;
    const bodies = shape.args[2].items.map((rep) => this.entity(rep)).filter((rep) => {
      const label = rep?.args[1];
      return label?.kind === "string" && label.value.toLowerCase() === "body";
    });
    const [rep] = bodies;
    return bodies.length === 1 && rep?.type === "IFCSHAPEREPRESENTATION" ? rep : null;
  }

  /** Direct items of a single Body representation, in the order readShape visits them. */
  bodyItems(t: StepToken | undefined): readonly StepToken[] {
    const items = this.bodyRepresentation(t)?.args[3];
    return items?.kind === "list" ? items.items : [];
  }

  /** Evidence only: check that neither body frame nor profile frame needed a reading fallback. */
  readsRectangularBody(t: StepToken | undefined): boolean {
    const items = this.bodyItems(t);
    return items.length === 1 && this.readsRectangularSolid(items[0]);
  }

  /** Evidence only: one direct extrusion of a rectangle or a closed straight-edged polygon, with no frame or profile read by fallback. */
  readsPrismaticBody(t: StepToken | undefined): boolean {
    const items = this.bodyItems(t);
    return items.length === 1 && this.readsStraightProfile(items[0], "polygon");
  }

  readsCircularBody(t: StepToken | undefined): boolean {
    const items = this.bodyItems(t);
    const profile = items.length === 1 ? this.extrusionProfile(items[0]) : null;
    return profile?.type === "IFCCIRCLEPROFILEDEF" && profile.args.length === 4
      && (profile.args[2]?.kind === "null" || this.readsAxisPlacement(profile.args[2], 2))
      && this.positive(profile.args[3]);
  }

  /**
   * The body as one round section swept along one arc of a circle (IfcSurfaceCurveSweptAreaSolid), drawn directly or
   * through maps that keep it round, in world mm. Null: it is anything else, or part of it couldn't be read. A second
   * item, or a path of more than one piece, could have a branch, so isn't one.
   */
  readRoundArc(t: StepToken | undefined, frame: Frame): ImportRoundArc | null {
    let items = this.bodyItems(t);
    let placed: Frame = frame;
    for (let depth = 0; depth <= 8; depth++) {
      const solid = items.length === 1 ? this.entity(items[0]) : null;
      const scale = diskScale(placed);
      if (!solid || !scale) return null;
      if (solid.type !== "IFCMAPPEDITEM") return this.sweptRoundArc(solid, placed, scale);
      const mapped = this.mappedBody(solid, placed);
      if (!mapped) return null;
      ({ items, frame: placed } = mapped);
    }
    return null;
  }

  private sweptRoundArc(solid: ReadEntity, frame: Frame, scale: number): ImportRoundArc | null {
    if (solid.type !== "IFCSURFACECURVESWEPTAREASOLID") return null;
    const own = solid.args[1]?.kind !== "null";
    if (own && !this.readsAxisPlacement(solid.args[1], 3)) return null;
    const profile = this.entity(solid.args[0]);
    const hollow = profile?.type === "IFCCIRCLEHOLLOWPROFILEDEF";
    if ((!hollow && profile?.type !== "IFCCIRCLEPROFILEDEF") || profile.args[0]?.kind !== "enum" || profile.args[0].value !== "AREA") return null;
    const radius = diskNumber(profile.args[3]);
    const wall = hollow ? diskNumber(profile.args[4]) : null;
    if (radius === null || !(radius > 0) || (hollow && !(wall !== null && wall > 0 && wall < radius))) return null;
    const mm = this.scale * scale;
    // The section sits on the path: one set to the side would sweep a different arc.
    if (profile.args[2]?.kind !== "null") {
      if (!this.readsAxisPlacement(profile.args[2], 2)) return null;
      const { o } = this.axis2(profile.args[2]);
      if (Math.hypot(o.x, o.y) * scale > ON_PATH_MM + 1e-9) return null;
    }
    const path = this.entity(solid.args[2]);
    if (path?.type !== "IFCTRIMMEDCURVE" || this.entity(path.args[0])?.type !== "IFCCIRCLE") return null;
    // Read about the body's own origin and placed after: far from the world's, two near points lose their direction.
    const turned = { ...frame, o: { x: 0, y: 0, z: 0 } };
    const curve = this.readCurve3d(solid.args[2], own ? compose(turned, this.axis2(solid.args[1])) : turned, 0);
    const sweepRad = curve?.arcs?.[0]?.sweepRad;
    if (!curve || curve.closed || sweepRad === undefined || !this.sweepsWhole(solid.args[3], solid.args[4], sweepRad)) return null;
    const { points } = curve;
    const [p0, p1, p2] = points;
    const [q2, q1, q0] = points.slice(-3);
    if (!p0 || !p1 || !p2 || !q0 || !q1 || !q2) return null;
    // The stations lie at equal steps along the circle, so two chords give its direction at an end exactly.
    const step = sweepRad / (points.length - 1);
    const leaving = (a: ImportPoint, b: ImportPoint, c: ImportPoint) => norm(add(mul(add(b, mul(a, -1)), -Math.sin(1.5 * step)), mul(add(c, mul(b, -1)), Math.sin(0.5 * step))));
    return {
      ends: [{ at: add(frame.o, p0), out: leaving(p0, p1, p2) }, { at: add(frame.o, q0), out: leaving(q0, q1, q2) }],
      sweepDeg: (sweepRad * 180) / Math.PI,
      bendRadiusMm: diskGap(p0, p1) / (2 * Math.sin(step / 2)),
      radiusMm: radius * mm,
    };
  }

  /**
   * Whether a sweep's own trims leave the whole path: absent, or from 0 to the path's own length as a parameter,
   * written plainly or named as one (IFC4.3 lets a trim be a length too: that isn't read). To 0.00001 radians, which
   * takes 1.5708 for a quarter turn: 0.01 mm on a bend of 1 m.
   */
  private sweepsWhole(from: StepToken | undefined, to: StepToken | undefined, sweepRad: number): boolean {
    const scale = this.angleScale();
    const at = (t: StepToken | undefined, whole: number): boolean => {
      if (!t || t.kind === "null") return true;
      const n = diskNumber(t.kind === "typed" && t.type === "IFCPARAMETERVALUE" ? t.value : t);
      return n !== null && scale !== null && Math.abs(n * scale - whole) <= 1e-5;
    };
    return at(from, 0) && at(to, sweepRad);
  }

  private extrusionProfile(t: StepToken | undefined): ReadEntity | null {
    const solid = this.entity(t);
    if (solid?.type !== "IFCEXTRUDEDAREASOLID" || solid.args.length !== 4) return null;
    if (solid.args[1]?.kind !== "null" && !this.readsAxisPlacement(solid.args[1], 3)) return null;
    if (!this.readsDirection(solid.args[2], 3) || !this.positive(solid.args[3])) return null;
    return this.entity(solid.args[0]);
  }

  /** An IfcIShapeProfileDef is centred on its own 2D placement. A fillet, flange
   * edge radius or slope changes the area. Keep those as bounds only. */
  private iSection(solid: StepToken): ReturnType<GeometryReader["profile"]> {
    const profile = this.extrusionProfile(solid);
    if (!profile) return null;
    const args = profile.args;
    const schema = this.file.schemas.length === 1 ? this.file.schemas[0]?.toUpperCase() : undefined;
    const legacy = schema?.startsWith("IFC2X3");
    if ((!legacy && !schema?.startsWith("IFC4")) || args.length !== (legacy ? 8 : 10)) return null;
    if (args[0]?.kind !== "enum" || args[0].value !== "AREA") return null;
    if ((legacy || args[2]?.kind !== "null") && !this.readsAxisPlacement(args[2], 2)) return null;
    if (args.slice(7).some((v) => v.kind !== "null" && (v.kind !== "number" || v.value !== 0))) return null;
    const mm = (i: number) => args[i]?.kind === "number" ? args[i].value * this.scale : 0;
    const outline = symmetricISectionOutline({ widthMm: mm(3), depthMm: mm(4), webMm: mm(5), flangeMm: mm(6) });
    if (!outline) return null;
    const frame = this.axis2(args[2]);
    return { points: outline.map(({ x, y }) => apply(frame, { x, y, z: 0 })) };
  }

  /** Validate the straight-edged extrusions the writer emits, including triangular facets and plates with holes through them. */
  readsPolygonalExtrusion(t: StepToken | undefined): boolean {
    const profile = this.extrusionProfile(t);
    if (profile?.type !== "IFCARBITRARYPROFILEDEFWITHVOIDS") return this.readsStraightProfile(t, "polygon");
    const voids = profile.args[3];
    return profile.args.length === 4 && profile.args[0]?.kind === "enum" && profile.args[0].value === "AREA" && voids?.kind === "list" && voids.items.length > 0 &&
      [profile.args[2], ...voids.items].every((curve) => this.readsStraightCurve(this.entity(curve), "polygon"));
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
    return this.readsStraightCurve(this.entity(profile.args[2]), shape);
  }

  private readsStraightCurve(curve: ReturnType<GeometryReader["entity"]>, shape: "polygon" | "box"): boolean {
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
      const first = points[0];
      const last = points[points.length - 1];
      if (!first || !last || first.x !== last.x || first.y !== last.y) return false;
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

  /**
   * What an extruded solid's profile proves exactly, for a generic part: "extrusion" when its outline is all straight
   * edges (a rectangle, or a closed polyline or indexed curve with no arc), "circle" for a solid circle. Null for arcs,
   * holes, hollow or rolled sections, and anything else not read exactly.
   */
  exactProfile(t: StepToken | undefined): "extrusion" | "circle" | null {
    const profile = this.extrusionProfile(t);
    if (profile?.args[0]?.kind !== "enum" || profile.args[0].value !== "AREA") return null;
    if (profile.type === "IFCCIRCLEPROFILEDEF") {
      return profile.args.length === 4 && (profile.args[2]?.kind === "null" || this.readsAxisPlacement(profile.args[2], 2)) && this.positive(profile.args[3]) ? "circle" : null;
    }
    if (this.readsStraightProfile(t, "polygon")) return "extrusion";
    if (profile.type !== "IFCARBITRARYCLOSEDPROFILEDEF" || profile.args.length !== 3) return null;
    const curve = this.entity(profile.args[2]);
    if (curve?.type !== "IFCINDEXEDPOLYCURVE") return null;
    // The display reader can project a 3D list and fill in missing numbers.
    // Exact imports require every coordinate, including intermediate points.
    const points = this.entity(curve.args[0]);
    const coords = points?.args[0];
    if (points?.type !== "IFCCARTESIANPOINTLIST2D" || coords?.kind !== "list" || !coords.items.every((c) => numberList(c, 2))) return null;
    const segments = curve.args[1];
    if (segments?.kind === "list") return segments.items.every((s) => s.kind === "typed" && s.type === "IFCLINEINDEX") && segmentsClose(curve) && this.curvePoints(curve) ? "extrusion" : null;
    // No segments: the points in order, the last the first again.
    const [first, last] = [coords.items[0], coords.items.at(-1)];
    return segments?.kind === "null" && coords.items.length >= 4 && numberList(first, 2) && numberList(last, 2)
      && first.items.every((v, i) => v.value === last.items[i]?.value) && this.curvePoints(curve) ? "extrusion" : null;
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
    const out = emptyShape();
    // An absent body can inherit its type. A failed read must leave evidence so it cannot.
    if (!representation || representation.kind === "null") return out;
    const shape = this.entity(representation);
    const reps = shape?.args[2]?.kind === "list" ? shape.args[2].items : [];
    if (reps.length === 0) out.unread = UNREADABLE_ITEM;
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

  /** Feature limits are checked along the host's axes. Include all eight
   * corners of the world envelope of non-point geometry: a diagonal alone
   * can collapse when projected onto a turned wall. A partial body cannot
   * establish that the entire opening is small enough to leave out. */
  featurePoints(shape: ShapeReading): ImportPoint[] {
    if (shape.unread && shape.unread !== MESH_GEOMETRY) return [];
    const bounds = boundsOf(shape.meshWorldCorners, shape.sweptDisks);
    if (bounds) {
      const { min, max } = bounds;
      for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) shape.points.push({ x, y, z });
    }
    return shape.points;
  }

  /** Whether a product's shape has an Axis of any kind. */
  hasAxis(representation: StepToken | undefined): boolean {
    const reps = this.entity(representation)?.args[2];
    return reps?.kind === "list" && reps.items.some((r) => {
      const label = this.entity(r)?.args[1];
      return label?.kind === "string" && label.value.toLowerCase() === "axis";
    });
  }

  /** One explicit three-dimensional polyline Axis, separate from the product body. */
  readPolylineAxis(representation: StepToken | undefined, frame: Frame): readonly ImportPoint[] | undefined {
    const shape = this.entity(representation);
    if (shape?.type !== "IFCPRODUCTDEFINITIONSHAPE" || shape.args[2]?.kind !== "list") return undefined;
    const axes = shape.args[2].items.map((r) => this.entity(r)).filter((r) => {
      const label = r?.args[1];
      return label?.kind === "string" && label.value.toLowerCase() === "axis";
    });
    const [rep] = axes;
    if (axes.length !== 1 || rep?.type !== "IFCSHAPEREPRESENTATION" || rep.args[2]?.kind !== "string" || rep.args[2].value.toLowerCase() !== "curve3d") return undefined;
    const items = rep.args[3];
    if (items?.kind !== "list" || items.items.length !== 1) return undefined;
    const curve = this.entity(items.items[0]);
    const points = curve?.args[0];
    if (curve?.type !== "IFCPOLYLINE" || points?.kind !== "list" || points.items.length < 3 || points.items.length > 64) return undefined;
    const result: ImportPoint[] = [];
    for (const ref of points.items) {
      const point = this.entity(ref);
      if (point?.type !== "IFCCARTESIANPOINT" || !numberList(point.args[0], 3)) return undefined;
      const [x = 0, y = 0, z = 0] = point.args[0].items.map((n) => n.value * this.scale);
      const p = apply(frame, { x, y, z });
      if (![p.x, p.y, p.z].every(Number.isFinite)) return undefined;
      result.push(p);
    }
    return result;
  }

  /** One IfcShapeRepresentation's items under `frame`, into `out`. */
  readRepresentation(rep: StepToken | undefined, frame: Frame, out: ShapeReading, opts: ReadShapeOptions = {}): void {
    const r = this.entity(rep);
    const items = r?.args[3]?.kind === "list" ? r.args[3].items : [];
    // A readable mesh is a fallback representation, not a reason to mask an
    // incomplete sibling. Keep a more specific refusal in either item order.
    if (out.unread === MESH_GEOMETRY) out.unread = null;
    // A missing auxiliary Reference item is not a missing disk in the Body.
    const label = r?.args[1];
    const auxiliary = label?.kind === "string" && label.value.toLowerCase() === "reference";
    if (!items.length && !auxiliary) this.incompleteBody(out);
    for (const item of items) {
      if (auxiliary && !this.entity(item)) continue;
      // One item that can't be read (one too big to walk, say) leaves its product linked; it never stops the import.
      try {
        this.item(item, frame, out, 0, opts);
      } catch {
        this.incompleteBody(out, UNREADABLE_ITEM);
      }
    }
    if (out.incompleteDisks) out.sweptDisks.length = 0;
    if (out.meshes.length) out.unread ??= MESH_GEOMETRY;
  }

  /** One item of a body read on its own, as `readRepresentation` reads each (a piece of several, `pieceEvidence`). */
  readItem(item: StepToken, frame: Frame): ShapeReading {
    const out = emptyShape();
    try {
      this.item(item, frame, out, 0, {});
    } catch {
      this.incompleteBody(out, UNREADABLE_ITEM);
    }
    if (out.incompleteDisks) out.sweptDisks.length = 0;
    return out;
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

  /** Both mapped items and type bodies need a measured source frame. axis2 alone can supply a default. */
  private mapDimensions(map: ReadEntity): 2 | 3 | null {
    if (map.type !== "IFCREPRESENTATIONMAP") return null;
    const dimensions = this.entity(map.args[0])?.type === "IFCAXIS2PLACEMENT2D" ? 2 : 3;
    return this.readsAxisPlacement(map.args[0], dimensions) ? dimensions : null;
  }

  readTypeMap(map: ReadEntity | undefined, frame: Frame, out: ShapeReading, opts: ReadShapeOptions): void {
    if (!map || !this.mapDimensions(map)) return this.incompleteBody(out);
    this.readRepresentation(map.args[1], compose(frame, this.axis2(map.args[0])), out, opts);
  }

  /** Omitted optional directions and scales have defaults. Unreadable explicit values do not. */
  private readsMapTarget(op: ReadEntity, dimensions: 2 | 3): boolean {
    const type = `IFCCARTESIANTRANSFORMATIONOPERATOR${dimensions}D`;
    const extraScales = op.type === type + "NONUNIFORM" ? dimensions - 1 : 0;
    if ((!extraScales && op.type !== type) || op.args.length !== dimensions + 2 + extraScales) return false;
    const point = this.entity(op.args[2]);
    if (point?.type !== "IFCCARTESIANPOINT" || !numberList(point.args[0], dimensions)) return false;
    return op.args.every((arg, i) => {
      if (i === 2 || arg.kind === "null") return true;
      return i < 2 || (dimensions === 3 && i === 4) ? this.readsDirection(arg, dimensions) : this.positive(arg);
    });
  }

  /** Use the same validated transform for solid geometry and opening volume. */
  private mappedBody(item: ReadEntity, frame: Frame) {
    const map = this.entity(item.args[0]);
    const dimensions = map && this.mapDimensions(map);
    const op = this.entity(item.args[1]);
    if (!map || !dimensions || !op || !this.readsMapTarget(op, dimensions)) return null;
    const rep = this.entity(map.args[1]);
    const items = rep?.args[3];
    if (items?.kind !== "list" || !items.items.length || items.items.some(ref => !this.entity(ref))) return null;
    const target = this.operator(item.args[1]);
    const determinant = frameDeterminant(target);
    if (!Number.isFinite(determinant) || determinant === 0) return null;
    return { op, dimensions, items: items.items, frame: compose(compose(frame, target), this.axis2(map.args[0])) };
  }

  private incompleteBody(out: ShapeReading, reason = "an incomplete body representation"): void {
    // The omitted item may itself be a bar. A sibling disk cannot stand for the full set.
    out.incompleteDisks = true;
    out.sweptDisks.length = 0;
    out.unread ??= reason;
  }

  private item(t: StepToken, frame: Frame, out: ShapeReading, depth: number, opts: ReadShapeOptions, uniformDiskMap = true): void {
    const e = this.entity(t);
    if (!e || depth > 8) return this.incompleteBody(out);
    switch (e.type) {
      case "IFCEXTRUDEDAREASOLID": {
        const local = compose(frame, this.axis2(e.args[1]));
        const dir = this.direction(e.args[2], { x: 0, y: 0, z: 1 });
        const length = (this.num(e.args[3]) ?? 0) * this.scale;
        const member = opts.memberSections === true;
        const exact = member && this.entity(e.args[0])?.type === "IFCISHAPEPROFILEDEF" ? this.iSection(t) : null;
        const profile = exact ?? this.profile(e.args[0], opts.arcOutlines === true, member);
        if (!profile) {
          out.unread ??= "a section that couldn't be read";
          return;
        }
        if (profile.unread) out.unread ??= profile.unread;
        if (profile.holes) out.holed = true;
        const base = profile.points.map((p) => apply(local, { x: p.x, y: p.y, z: 0 }));
        const along = rotate(local, mul(dir, length));
        const centre = profile.circle ? apply(local, { x: profile.circle.cx, y: profile.circle.cy, z: 0 }) : undefined;
        for (const p of base) out.points.push(p, add(p, along));
        // A sampled circle can miss its extrema. Project each bounds axis onto the two
        // transformed section axes to find the actual support points, including for mapped items.
        if (profile.circle && centre && opts.boundsFrame) {
          // Both axes already include the map scale. Use the original radius here.
          const radius = profile.circle.r;
          const f = opts.boundsFrame;
          for (const axis of [IDENTITY.x, IDENTITY.y, IDENTITY.z, f.x, f.y, f.z]) {
            const x = dot(axis, local.x), y = dot(axis, local.y);
            const projection = Math.hypot(x, y);
            if (!projection) continue;
            const offset = mul(add(mul(local.x, x), mul(local.y, y)), radius / projection);
            const high = add(centre, offset), low = add(centre, mul(offset, -1));
            out.points.push(high, low, add(high, along), add(low, along));
          }
        }
        let circle: ImportExtrusion["circle"];
        if (profile.circle && centre) {
          // Only the section plane must preserve circles. The extrusion depth may scale independently.
          const xx = dot(local.x, local.x);
          const tolerance = xx * 1e-9;
          if (!(xx > 0 && Number.isFinite(xx) && Math.abs(dot(local.y, local.y) - xx) <= tolerance && Math.abs(dot(local.x, local.y)) <= tolerance)) {
            out.unread ??= this.planeNormal(local) ? "a circle scaled unevenly (an ellipse)" : "a circle mapped to a degenerate section";
            return;
          }
          circle = { centre, radius: profile.circle.r * Math.sqrt(xx) };
        }
        const rectangle = profile.rectangle && mappedRectangle(local, profile.rectangle);
        const extrusion: ImportExtrusion = {
          base,
          along,
          ...(circle ? { circle } : {}),
          ...(rectangle ? { rectangle } : {}),
          ...(profile.rectangle && !rectangle ? { skewedRectangle: true as const } : {}),
          // Re-read only hollow members without curve sampling. A chorded
          // representation of an arc cannot prove the wall thickness.
          ...(member && profile.holes?.length === 1 && this.profile(e.args[0])?.holes?.length === 1 ? { polygonalVoid: true as const } : {}),
          ...(profile.holes ? { holes: profile.holes.map((hole) => hole.map((p) => apply(local, { x: p.x, y: p.y, z: 0 }))) } : {}),
          ...(profile.unread === OUTLINE_WITH_HOLES ? { holesUnread: true as const } : {}),
          ...(profile.outerBound ? { outerBound: true as const } : {}),
          // A beam's or column's line: where its solid is placed, which its section is drawn around (maybe off-centre).
          ...(opts.memberSections === true ? { origin: apply(local, { x: 0, y: 0, z: 0 }) } : {}),
          ...(length < 0 ? { negativeDepth: true as const } : {}),
        };
        out.extrusions.push(extrusion);
        return;
      }
      case "IFCSWEPTDISKSOLID":
      case "IFCSWEPTDISKSOLIDPOLYGONAL": {
        const frameScale = uniformDiskMap ? diskScale(frame) : null;
        if (!frameScale) {
          out.incompleteDisks = true;
          out.unread ??= "a swept disk under a nonuniform or degenerate transform";
          return;
        }
        const rawRadius = diskNumber(e.args[1]);
        const radiusMm = rawRadius !== null && rawRadius > 0 ? rawRadius * this.scale * frameScale : 0;
        const rawInner = diskNumber(e.args[2]);
        const innerRadiusMm = rawInner !== null && rawInner > 0 ? rawInner * this.scale * frameScale : undefined;
        const fillet = e.type === "IFCSWEPTDISKSOLIDPOLYGONAL" ? e.args[5] : undefined;
        const rawFillet = diskNumber(fillet);
        const filletRadiusMm = rawFillet !== null && rawFillet > 0 ? rawFillet * this.scale * frameScale : undefined;
        if (fillet && fillet.kind !== "null" && !(filletRadiusMm !== undefined && filletRadiusMm > 0 && Number.isFinite(filletRadiusMm))) {
          out.incompleteDisks = true;
          out.unread ??= "a swept disk whose fillet radius couldn't be read";
          return;
        }
        const start = e.args[3];
        const end = e.args[4];
        const ranged = (start && start.kind !== "null") || (end && end.kind !== "null");
        const directrix = ranged ? this.entity(e.args[0]) : null;
        // Parameters refer to the original curve, never the sampled station numbers.
        const curve = !ranged ? this.readCurve3d(e.args[0], frame, 0)
          : directrix?.type === "IFCPOLYLINE" ? this.polyline3d(directrix, frame,
            start && start.kind !== "null" ? diskNumber(start) : 0,
            end && end.kind !== "null" ? diskNumber(end) : undefined)
          : null;
        // Only an omitted bore describes a solid disk. A bad bore invalidates the set.
        const statedInner = e.args[2] && e.args[2].kind !== "null";
        if (!curve || curve.points.length < 2 || (statedInner && innerRadiusMm === undefined)
          || !validSweptDiskRadii(radiusMm, innerRadiusMm)) {
          out.incompleteDisks = true;
          out.unread ??= "a swept disk whose directrix or radius couldn't be read";
          return;
        }
        const disk: ImportSweptDisk = {
          pointsMm: curve.points,
          radiusMm,
          ...(innerRadiusMm !== undefined ? { innerRadiusMm } : {}),
          ...(filletRadiusMm !== undefined ? { filletRadiusMm } : {}),
          ...(curve.closed ? { closed: true } : {}),
          ...(curve.arcs?.length ? { arcs: curve.arcs } : {}),
        };
        if (disk.arcs && (filletRadiusMm !== undefined || sweptDiskArcs(disk).length !== disk.arcs.length)) {
          out.incompleteDisks = true;
          out.unread ??= "a swept disk whose circular directrix couldn't be verified";
          return;
        }
        if (filletRadiusMm !== undefined) {
          // Native previews can clamp oversized bends, but importing the result
          // as the stated IFC radius would change both geometry and quantity.
          const { verts, closed, filletAt } = sweptDiskBends(disk);
          for (let i = closed ? 0 : 1; i < (closed ? verts.length : verts.length - 1); i++) {
            const bend = filletAt(i);
            if (!bend || Math.abs(bend.effRadius - filletRadiusMm) > 1e-6) {
              out.incompleteDisks = true;
              out.unread ??= "a swept disk whose fillet radius does not fit its path";
              return;
            }
          }
        }
        out.sweptDisks.push(disk);
        return;
      }
      case "IFCBOOLEANCLIPPINGRESULT":
      case "IFCBOOLEANRESULT": {
        const first = emptyShape();
        this.item(e.args[1] ?? { kind: "null" }, frame, first, depth + 1, opts, uniformDiskMap);
        // Revit often writes a cut whose plane lies on the wall's face: it removes nothing, so the wall reads as uncut.
        const cuts = !this.removesNothing(e, frame, first);
        const one = cuts && opts.topCuts && !first.unread && !first.holed && !first.sideCut && first.extrusions.length === 1 && !first.extrusions[0]?.circle ? (first.extrusions[0] as ImportExtrusion) : null;
        // A plane cutting the top off one upright extrusion: kept on it, for a wall to take as its top.
        const top = one ? clipTopCut(this, e, frame) : null;
        // A plane cutting the foot off (level or not): kept on it, for a wall to take as its foot, so the rule knows the
        // foot was cut wherever it now starts.
        const foot = one && !top ? clipFootCut(this, e, frame) : null;
        // A plane square to a box that takes a slab off it right across (an end, one face): the box left.
        const trimmed = one && !top && !foot ? trimmedBox(this, e, frame, one) : null;
        // A piece cut out of one upright solid from the side: kept on it, for a wall to take as a recess.
        const sided = cuts && opts.topCuts && !top && !foot && !trimmed ? cutFromSide(this, e, frame, first) : null;
        const left = trimmed ?? sided;
        if (left) {
          out.extrusions.push(left);
          for (const p of left.base) out.points.push(p, add(p, left.along));
        } else {
          out.extrusions.push(...(top ? [withTopCut(one as ImportExtrusion, top)] : foot ? [withFootCut(one as ImportExtrusion, foot)] : first.extrusions));
          out.points.push(...first.points);
        }
        if (first.holed) out.holed = true;
        if (first.topCut || top) out.topCut = true;
        if (first.footCut || foot || trimmed?.footCuts) out.footCut = true;
        if (first.sideCut || sided) out.sideCut = true;
        out.sweptDisks.push(...first.sweptDisks);
        out.meshes.push(...first.meshes);
        out.meshWorldCorners.push(...first.meshWorldCorners);
        // A boolean operand is not a measured directrix of the resulting solid.
        if (first.incompleteDisks || (cuts && first.sweptDisks.length)) out.incompleteDisks = true;
        if (first.unread) out.unread ??= first.unread;
        if (cuts && !top && !left && !foot) out.unread ??= CUT_BY_ANOTHER_SHAPE;
        return;
      }
      case "IFCMAPPEDITEM": {
        const mapped = this.mappedBody(e, frame);
        if (!mapped) return this.incompleteBody(out);
        const { op, dimensions, items, frame: placed } = mapped;
        // Even if a nested map cancels the distortion, each disk mapping must preserve a circular section.
        const uniform = uniformDiskMap && op.args.slice(dimensions + 2)
          .every((k) => k.kind === "null" || this.num(k) === (this.num(op.args[3]) ?? 1));
        for (const item of items) this.item(item, placed, out, depth + 1, opts, uniform);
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
      case "IFCPOLYGONALFACESET":
      case "IFCTRIANGULATEDIRREGULARNETWORK": {
        // Only a proven solid may substitute for its faces. Terrain and every
        // other mesh retain the indexed geometry in the same placement frame.
        if (opts.meshRuns && !opts.preserveFaceSets && e.type !== "IFCTRIANGULATEDIRREGULARNETWORK" && this.pushFaceSetRun(e, frame, out)) return;
        if (!opts.preserveFaceSets && e.type !== "IFCTRIANGULATEDIRREGULARNETWORK" && (opts.meshPrisms || opts.meshPrismsAlong)) {
          const faces = this.faceSetFaces(e, frame);
          let prism = this.fitFaces(faces, opts);
          if (typeof prism === "string" && opts.meshPrisms && !opts.explainFaces && typeof faces !== "string" && closedMesh(faces)) prism = faceSetCuts(faces, opts) ?? prism;
          if (typeof prism !== "string") {
            this.pushPrism(prism, out);
            return;
          }
          if (opts.explainFaces) out.facesWhy ??= roomFacesWhy(faces, prism);
        }
        const mesh = readIndexedMesh(this.file, e, this.scale, frame, out.meshWorldCorners,
          () => this.indexedFaces(e, MESH_MAX_PIECES, MESH_FILE_LIMITS.triangles * 3));
        if (mesh) out.meshes.push(mesh);
        else out.unread ??= out.facesWhy ?? "an incomplete mesh";
        return;
      }
      case "IFCFACETEDBREP": {
        // ArchiCAD writes many walls as a brep (its "elements with junctions" export): one that is a straight upright prism reads as one.
        const shell = e.args[0];
        if (opts.meshRuns && shell && this.entity(shell)?.type === "IFCCLOSEDSHELL" && this.pushRunPrism([shell], frame, out)) return;
        const faces = opts.meshPrisms || opts.meshPrismsAlong ? this.shellFaces(e.args[0], frame) : null;
        let prism = faces === null || typeof faces === "string" ? faces
          : opts.meshPrisms ? GeometryReader.meshPrismOf(faces) : meshPrismAlongOf(faces);
        // Only the room check needs oriented bounds. Reuse that reading for its explanation.
        const room = opts.explainFaces ? this.shellFaces(e.args[0], frame, true) : null;
        if (typeof prism === "string" && opts.meshPrisms) prism = this.shellCuts(e.args[0], frame, opts) ?? prism;
        // Failing those, the shared path: its faces, triangles put back together (`fitFaces`).
        if (typeof prism === "string" && faces !== null) {
          const again = this.fitFaces(room ?? faces, opts);
          if (typeof again !== "string") prism = again;
        } else if (prism && typeof prism !== "string" && opts.memberSections) prism = roundMemberPrism(prism);
        // A brep says its shell is closed; a room's faces must show it, and enclose the prism's volume (`roomPrismProblem`).
        if (prism && typeof prism !== "string" && room !== null) prism = roomPrismProblem(room, prism) ?? prism;
        if (prism && typeof prism !== "string") {
          this.pushPrism(prism, out);
          return;
        }
        if (room !== null) out.facesWhy ??= roomFacesWhy(room, prism ?? "");
        const mesh = readFacetedBrep(this.file, e, this.scale, frame, out.meshWorldCorners);
        if (mesh) out.meshes.push(mesh);
        else this.brepPoints(e.args[0], frame, out);
        if (!mesh) out.unread ??= out.facesWhy ?? "an incomplete mesh";
        return;
      }
      // Sets of faces, open or closed (Revit writes many door and window families this way): their corners, like a brep's.
      case "IFCFACEBASEDSURFACEMODEL":
      case "IFCSHELLBASEDSURFACEMODEL": {
        const sets = e.args[0]?.kind === "list" ? e.args[0].items : [];
        // Revit can split one straight run across surface sets. Only the run reader may join their faces.
        if (opts.meshRuns && this.pushRunPrism(sets, frame, out)) return;
        // One closed set of faces is a solid like a brep's shell (Revit writes "Compound Ceiling" coverings so): a prism reads as one.
        const faces = sets.length === 1 && (opts.meshPrisms || opts.meshPrismsAlong || opts.explainFaces)
          ? this.shellFaces(sets[0], frame, opts.explainFaces) : null;
        const prism = faces !== null && (opts.meshPrisms || opts.meshPrismsAlong)
          ? this.fitFaces(faces, opts, () => this.shellCuts(sets[0], frame, opts)) : null;
        if (prism && typeof prism !== "string") {
          this.pushPrism(prism, out);
          return;
        }
        if (opts.explainFaces) out.facesWhy ??= faces !== null ? roomFacesWhy(faces, prism ?? "") : ROOM_SEPARATE_SOLIDS;
        const mesh = readShellBasedSurfaceModel(this.file, e, this.scale, frame, out.meshWorldCorners);
        if (mesh) out.meshes.push(mesh);
        else for (const set of sets) this.brepPoints(set, frame, out);
        // A mesh of separate solids cannot stand in for one structural member.
        if (!mesh) out.unread ??= out.facesWhy ?? "an incomplete mesh";
        else if (sets.length > 1) out.unread ??= out.facesWhy ?? SEPARATE_SOLIDS;
        return;
      }
      case "IFCSECTIONEDSOLIDHORIZONTAL": {
        const mesh = readSectionedSolidHorizontal(this, e, frame, out.meshWorldCorners);
        if (mesh) {
          out.meshes.push(mesh);
        } else {
          out.unread ??= "a sectionedsolidhorizontal shape";
        }
        return;
      }
      case "IFCFIXEDREFERENCESWEPTAREASOLID":
      case "IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID": {
        const mesh = readDirectrixSweptAreaSolid(this, e, frame, out.meshWorldCorners);
        if (mesh) {
          out.meshes.push(mesh);
        } else {
          out.unread ??= `a ${e.type.replace(/^IFC/, "").toLowerCase()} shape`;
        }
        return;
      }
      default:
        out.unread ??= `a ${e.type.replace(/^IFC/, "").toLowerCase()} shape`;
    }
  }

  /** Extra cuts on an upright prism. Both breps and closed surface sets use the same readers. */
  private shellCuts(shellRef: StepToken | undefined, frame: Frame, opts: ReadShapeOptions): ImportExtrusion | null {
    if (opts.slottedPrisms) {
      const slotted = this.slottedPrism(shellRef, frame);
      if (slotted) return slotted;
    }
    if (opts.notchedPrisms) {
      const notched = this.notchedPrism(shellRef, frame);
      if (typeof notched !== "string") return notched;
    }
    return opts.topCuts ? cappedPrism(this, shellRef, frame, MESH_PRISM_MAX_FACES) : null;
  }

  /**
   * A DIFFERENCE with a half-space that leaves every corner of the first solid on the kept side (within 1 mm).
   * Bounded half-spaces are tested as their whole plane: if the plane misses the solid, the bounded part does too.
   * Only exact corners count: extrusions of a polyline or rectangle, nothing curved or approximated.
   */
  private removesNothing(e: ReadEntity, frame: Frame, first: ShapeReading): boolean {
    if (e.args[0]?.kind !== "enum" || e.args[0].value !== "DIFFERENCE") return false;
    if (first.unread || first.sweptDisks.length > 0 || first.extrusions.length === 0 || first.extrusions.some((x) => x.circle)) return false;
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
   * A face set that is a run piece's tube (`runPrismOf`): closed only when its Closed flag says so, which then needs
   * both ends; an open or unflagged set needs its sides alone, as an open shell does. Faces with holes aren't read.
   */
  private pushFaceSetRun(e: ReadEntity, frame: Frame, out: ShapeReading): boolean {
    const faces = this.faceSetFaces(e, frame, undefined, undefined, true);
    if (typeof faces === "string" || faces.some((f) => f.loops.length !== 1)) return false;
    const flag = e.args[e.type === "IFCTRIANGULATEDFACESET" ? 2 : 1];
    const prism = runPrismOf(faces.map((f) => f.loops[0] as readonly ImportPoint[]), flag?.kind === "enum" && flag.value.toUpperCase() === "T");
    if (typeof prism === "string") return false;
    facedBox(out, prism);
    this.pushPrism(prism, out);
    return true;
  }

  /** Preserve a box's three edge lengths for matching the run's stated length before accepting it. */
  private pushRunPrism(sets: readonly StepToken[], frame: Frame, out: ShapeReading): boolean {
    const prism = this.runPrism(sets, frame);
    if (typeof prism === "string") return false;
    facedBox(out, prism);
    this.pushPrism(prism, out);
    return true;
  }

  /** A prism read from a mesh, as the shape: its corners its points. */
  private pushPrism(prism: ImportExtrusion, out: ShapeReading): void {
    out.extrusions.push(prism);
    if (prism.holes) out.holed = true;
    if (prism.topCuts) out.topCut = true;
    if (prism.footCuts) out.footCut = true;
    for (const p of prism.base) out.points.push(p, add(p, prism.along));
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
    const faces = this.shellFaces(shellRef, frame);
    return typeof faces === "string" ? faces : GeometryReader.meshPrismOf(faces);
  }

  /**
   * Faces (world space) that are one footprint pushed straight up, as that extrusion: see `meshPrism`.
   * Else, in words, why not.
   */
  static meshPrismOf(input: readonly MeshFace[]): ImportExtrusion | string {
    if (input.length < 5) return "fewer than five faces";
    if (input.length > MESH_PRISM_MAX_FACES) return overLimit(input.length, "faces", MESH_PRISM_MAX_FACES, "searched for a prism");
    // Each face's corners, its outer loop's and its holes' together.
    const faces = input.map((f) => ({ pts: f.loops.flat(), holed: f.loops.length > 1 }));
    let zMin = Infinity;
    let zMax = -Infinity;
    for (const { pts } of faces) {
      for (const p of pts) {
        zMin = Math.min(zMin, p.z);
        zMax = Math.max(zMax, p.z);
      }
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
      const [lo, hi] = range(pts.map((p) => p.z));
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
   * A shell's faces (an IfcClosedShell, IfcOpenShell or IfcConnectedFaceSet of IfcPolyLoop bounds) in world space,
   * each its loops with the outer bound first. Else, in words, why not. For a room (`room`), each bound's Orientation
   * flag is honoured (.F. runs its points the other way), and a face with no IfcFaceOuterBound takes its largest loop
   * as its outline, as IFC allows a face whose bounds are all IfcFaceBound, listed in any order.
   */
  shellFaces(shellRef: StepToken | undefined, frame: Frame, room = false, maxFaces = MESH_MAX_PIECES): MeshFace[] | string {
    const shell = this.entity(shellRef);
    const faceRefs = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    if (faceRefs.length > maxFaces) return overLimit(faceRefs.length, "faces", maxFaces, "read as faces");
    const faces: MeshFace[] = [];
    for (const f of faceRefs) {
      const bounds = this.entity(f)?.args[0];
      if (bounds?.kind !== "list" || bounds.items.length === 0) return "a face that couldn't be read";
      // The outer bound first (IfcFaceOuterBound), then the holes, each in the order the file lists them.
      const sorted = [...bounds.items].sort((a, b) => Number(this.entity(b)?.type === "IFCFACEOUTERBOUND") - Number(this.entity(a)?.type === "IFCFACEOUTERBOUND"));
      const loops: ImportPoint[][] = [];
      for (const bound of sorted) {
        const loop = this.entity(this.entity(bound)?.args[0]);
        const refs = loop?.type === "IFCPOLYLOOP" && loop.args[0]?.kind === "list" ? loop.args[0].items : [];
        if (refs.length < 3) return "a face that couldn't be read";
        const pts: ImportPoint[] = [];
        for (const r of refs) {
          const q = shellPoint(this.file, r, this.scale);
          if (!q) return "a face that couldn't be read";
          pts.push(apply(frame, q));
        }
        const flag = this.entity(bound)?.args[1];
        loops.push(room && flag?.kind === "enum" && flag.value === "F" ? pts.reverse() : pts);
      }
      if (room && loops.length > 1 && !sorted.some((b) => this.entity(b)?.type === "IFCFACEOUTERBOUND")) {
        const size = (loop: readonly ImportPoint[]): number => {
          const { x, y, z } = areaVector(loop);
          return Math.hypot(x, y, z);
        };
        const largest = loops.reduce((best, loop) => (size(loop) > size(best) ? loop : best));
        loops.splice(loops.indexOf(largest), 1);
        loops.unshift(largest);
      }
      faces.push({ loops });
    }
    return faces;
  }

  /**
   * An IfcTriangulatedFaceSet's or IfcPolygonalFaceSet's faces in world space (through its PnIndex when it has one),
   * each its loops with the outer bound first. Else, in words, why not.
   */
  faceSetFaces(e: ReadEntity, frame: Frame, maxFaces = MESH_MAX_PIECES, maxCorners = MESH_MAX_CORNERS, open = false): MeshFace[] | string {
    const indexed = this.indexedFaces(e, maxFaces, maxCorners, open);
    return typeof indexed === "string" ? indexed : this.placedFaces(indexed, frame);
  }

  // Keep only the current item, never a second file-sized cache of source loops.
  private lastFaces?: IndexedFaces;

  private indexedFaces(e: ReadEntity, maxFaces: number, maxCorners: number, open = false): IndexedFaces | string {
    const triangles = e.type === "IFCTRIANGULATEDFACESET";
    // Closed is optional. A missing flag still needs the topology check in fitFaces.
    // An explicitly open surface cannot become a solid just because its edges coincide (`open`: a run piece's tube may).
    const closed = e.args[triangles ? 2 : 1];
    if (!open && closed?.kind !== "null" && !(closed?.kind === "enum" && closed.value.toUpperCase() === "T")) return "an open or invalid face set";
    const faceRefs = triangles ? (e.args[3]?.kind === "list" ? e.args[3].items : []) : e.args[2]?.kind === "list" ? e.args[2].items : [];
    if (faceRefs.length === 0) return "no faces";
    if (faceRefs.length > maxFaces) return overLimit(faceRefs.length, "faces", maxFaces, "read as faces");
    if (this.lastFaces?.source !== e) this.lastFaces = new IndexedFaces(this, e, faceRefs, triangles);
    return this.lastFaces.read(maxCorners);
  }

  private placedFaces(indexed: IndexedFaces, frame: Frame): MeshFace[] {
    const p = indexed.positionsMm;
    const points: ImportPoint[] = [];
    const corner = (id: number) => {
      const offset = 3 * id;
      const placed = points[id];
      if (placed) return placed;
      const x = p[offset], y = p[offset + 1], z = p[offset + 2];
      if (x === undefined || y === undefined || z === undefined) throw new RangeError("Missing indexed face vertex");
      return points[id] = apply(frame, { x, y, z });
    };
    return indexed.faces.map(({ outer, holes }) => {
      const loops = [outer.map(corner)];
      if (holes) for (const hole of holes) loops.push(hole.map(corner));
      return { loops };
    });
  }

  /**
   * Closed faces read as one prism, as `meshPrisms` or `meshPrismsAlong` ask: as they are, and failing that with
   * neighbouring faces in one plane put together (`mergeCoplanar`: a triangulated solid's triangles back into its
   * faces). A member may also be a faceted round bar.
   * The caller selects a fitting mode. A failed fit returns its reason.
   */
  private fitFaces(faces: readonly MeshFace[] | string, opts: ReadShapeOptions, shellCuts?: () => ImportExtrusion | null): ImportExtrusion | string {
    // Return an unreadable face description unchanged.
    if (typeof faces === "string") return faces;
    const corners = faces.reduce((n, f) => n + f.loops.reduce((m, loop) => m + loop.length, 0), 0);
    if (corners > MESH_MAX_CORNERS) return overLimit(corners, "face corners", MESH_MAX_CORNERS, "read as one prism");
    // A room's side may be split across or along, its edges meeting in a T: it still closes (`closedRoomFaces`).
    if (!(opts.explainFaces ? closedRoomFaces(faces) : closedMesh(faces))) return "faces that don't close round a solid";
    const fit = (set: readonly MeshFace[]) => (opts.meshPrisms ? GeometryReader.meshPrismOf(set) : meshPrismAlongOf(set));
    let prism = fit(faces);
    // Surface models do not promise closure. Only try the extra cuts once every edge has a mate.
    if (typeof prism === "string" && opts.meshPrisms && shellCuts) prism = shellCuts() ?? prism;
    if (typeof prism === "string") {
      const merged = mergeCoplanar(faces);
      if (merged.length < faces.length) prism = fit(merged);
      // A beam whose ends are cut at an angle in plan is an upright prism (not extruded along its length).
      // Read it exact before the tolerant tessellated member pass so corners are never approximated.
      if (typeof prism === "string" && opts.meshPrismsAlong) {
        const upright = GeometryReader.meshPrismOf(faces);
        if (typeof upright !== "string") return upright;
        if (merged.length < faces.length) {
          const uprightMerged = GeometryReader.meshPrismOf(merged);
          if (typeof uprightMerged !== "string") return uprightMerged;
        }
      }
      // A member, read by its size: within the tessellation's tolerance (`capPrismOf`).
      if (typeof prism === "string" && opts.memberSections) {
        if (opts.meshPrisms) prism = capPrismOf(merged, faces);
        else {
          const t = upAlongEnds(merged);
          const tolerant = typeof t === "string" ? t : capPrismOf(t.into(merged), t.into(faces));
          prism = typeof tolerant === "string" || typeof t === "string" ? tolerant : t.out(tolerant);
        }
      }
    }
    // A room's faces must also enclose the prism's volume: two solids in one shell read as a room with a hole otherwise.
    if (typeof prism !== "string" && opts.explainFaces) return roomPrismProblem(faces, prism) ?? prism;
    return typeof prism !== "string" && opts.memberSections ? roundMemberPrism(prism) : prism;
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
        const pts = refs.map((r) => shellPoint(this.file, r, this.scale));
        if (pts.length < 3 || pts.some((p) => !p)) return null;
        loops.push(pts.map((p) => apply(frame, p as ImportPoint)));
      }
      faces.push(loops);
    }
    return slottedPrismOf(faces);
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
        const pts = refs.map((r) => shellPoint(this.file, r, this.scale));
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
    const faces = this.shellFaces(shellRef, frame);
    return typeof faces === "string" ? faces : meshPrismAlongOf(faces);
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
    let pts = 0;
    const loops: ImportPoint[][] = [];
    let closed = false;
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
          if (pts + refs.length > RUN_PRISM_MAX_CORNERS) return "too many corners";
          const loopPts: ImportPoint[] = [];
          for (const r of refs) {
            const q = this.point(r);
            if (!q) return "a face that couldn't be read";
            loopPts.push(apply(frame, q));
          }
          loops.push(loopPts);
          pts += loopPts.length;
        }
      }
    }
    return runPrismOf(loops, closed);
  }

  private brepPoints(shellRef: StepToken | undefined, frame: Frame, out: ShapeReading): void {
    const shell = this.entity(shellRef);
    const faces = shell?.args[0]?.kind === "list" ? shell.args[0].items : [];
    const start = out.points.length;
    for (const f of faces) {
      const face = this.entity(f);
      const bounds = face?.args[0]?.kind === "list" ? face.args[0].items : [];
      for (const b of bounds) {
        const loop = this.entity(this.entity(b)?.args[0]);
        const pts = loop?.args[0]?.kind === "list" ? loop.args[0].items : [];
        for (const p of pts) {
          const q = shellPoint(this.file, p, this.scale);
          if (!q) {
            out.points.length = start;
            return;
          }
          out.points.push(apply(frame, q));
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
    const planar = e.type.startsWith("IFCCARTESIANTRANSFORMATIONOPERATOR2D");
    const uneven = e.type.endsWith("NONUNIFORM");
    const k2 = uneven ? (this.num(e.args[planar ? 4 : 5]) ?? k) : k;
    const k3 = planar ? 1 : uneven ? (this.num(e.args[6]) ?? k) : k;
    const x = this.direction(e.args[0], { x: 1, y: 0, z: 0 });
    // IfcBaseAxis defaults Axis3 to +Z. Deriving it from X and Y would undo a reflection.
    const z = this.direction(e.args[4], { x: 0, y: 0, z: 1 });
    const y = this.direction(e.args[1], cross(z, x));
    return { o, x: mul(x, k), y: mul(y, k2), z: mul(z, k3) };
  }

  sectionArc(a: ImportPoint, mid: ImportPoint, b: ImportPoint): ImportPoint[] | null {
    const arc = sampleArc3Points(a, mid, b, 48);
    return arc?.sweepRad ? arc.points : null;
  }

  /**
   * A profile in its own plane: points (closed, in order), and whether it is a rectangle or a circle. `holes`: the
   * outlines cut through it, when every one was read. `outerBound`: the points are only the profile's outer bound (a
   * hollow section, a rounded rectangle, a rolled shape as its box).
   */
  profile(t: StepToken | undefined, arcs = false, memberSection = false): { points: { x: number; y: number }[]; rectangle?: RectangleProfile; circle?: { cx: number; cy: number; r: number }; holes?: { x: number; y: number }[][]; outerBound?: true; unread?: string } | null {
    const e = this.entity(t);
    if (!e) return null;
    const pos = this.axis2(e.args[2]);
    const at = (x: number, y: number) => {
      const p = apply(pos, { x, y, z: 0 });
      return { x: p.x, y: p.y };
    };
    const rect = (xd: number, yd: number) => ({ points: [at(-xd / 2, -yd / 2), at(xd / 2, -yd / 2), at(xd / 2, yd / 2), at(-xd / 2, yd / 2)], rectangle: { x: xd, y: yd, position: pos } });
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
        const n = arcs ? arcSteps(r, 2 * Math.PI) : 16;
        const points = Array.from({ length: n }, (_, i) => at(r * Math.cos((i * 2 * Math.PI) / n), r * Math.sin((i * 2 * Math.PI) / n)));
        const c = at(0, 0);
        return { points, circle: { cx: c.x, cy: c.y, r }, ...(e.type === "IFCCIRCLEHOLLOWPROFILEDEF" ? { outerBound: true as const } : {}) };
      }
      case "IFCARBITRARYCLOSEDPROFILEDEF":
      case "IFCARBITRARYPROFILEDEFWITHVOIDS": {
        const curve = this.entity(e.args[2]);
        const points = this.curvePoints(curve, arcs);
        if (!points) return { points: [], unread: this.curveProblem(curve) };
        // A circle described by arcs keeps its radius. Fillets on a rolled section belong to its outline.
        if (memberSection && e.type === "IFCARBITRARYCLOSEDPROFILEDEF" && !this.curvePoints(curve)) {
          const circle = facetedCircle(points);
          if (circle) return { points, circle };
        }
        if (e.type !== "IFCARBITRARYPROFILEDEFWITHVOIDS") return { points };
        // Every hole read: they go with the outline. One that has arcs or isn't a closed line: the outline alone, and the reason.
        const inner = e.args[3]?.kind === "list" ? e.args[3].items.map((item) => this.curvePoints(this.entity(item), arcs)) : [];
        const holes = inner.filter((hole): hole is { x: number; y: number }[] => hole !== null);
        return holes.length === inner.length ? { points, holes } : { points, unread: OUTLINE_WITH_HOLES };
      }
      default:
        return null;
    }
  }

  /**
   * A straight-edged closed curve's points (2D), in the order the curve runs through them, or null when it has arcs
   * or isn't one this reads. With `arcs`: an IfcCompositeCurve of polylines and arcs of circles too, each arc as
   * straight segments within `ARC_OUTLINE_MM` of it.
   */
  curvePoints(curve: ReadEntity | null, arcs = false): { x: number; y: number }[] | null {
    if (!curve) return null;
    if (curve.type === "IFCCOMPOSITECURVE") return arcs ? this.compositePoints(curve) : null;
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

  /**
   * A closed IfcCompositeCurve of polylines and trimmed circles, as one loop of points (the closing point left off).
   * Each segment runs as its SameSense says; each must start where the one before it ends. Null for anything else.
   */
  private compositePoints(curve: ReadEntity): { x: number; y: number }[] | null {
    const segments = curve.args[0]?.kind === "list" ? curve.args[0].items : [];
    const out: { x: number; y: number }[] = [];
    for (const ref of segments) {
      const segment = this.entity(ref);
      if (segment?.type !== "IFCCOMPOSITECURVESEGMENT") return null;
      const run = this.segmentPoints(this.entity(segment.args[2]));
      if (!run || run.length < 2) return null;
      if (segment.args[1]?.kind === "enum" && segment.args[1].value === "F") run.reverse();
      const last = out[out.length - 1];
      const first = run[0] as { x: number; y: number };
      if (last && Math.hypot(first.x - last.x, first.y - last.y) > CURVE_JOIN_MM) return null;
      out.push(...(last ? run.slice(1) : run));
    }
    const start = out[0];
    const end = out[out.length - 1];
    if (!start || !end || out.length < 4 || Math.hypot(start.x - end.x, start.y - end.y) > CURVE_JOIN_MM) return null;
    out.pop();
    return out;
  }

  /** One composite-curve segment's points in its own direction: a polyline's, or a trimmed circle's as straight segments. */
  private segmentPoints(e: ReadEntity | null): { x: number; y: number }[] | null {
    if (e?.type === "IFCPOLYLINE") {
      const pts = e.args[0]?.kind === "list" ? e.args[0].items : [];
      const out = pts.map((p) => this.point(p));
      return out.every((p): p is ImportPoint => p !== null) ? out.map((p) => ({ x: p.x, y: p.y })) : null;
    }
    if (e?.type !== "IFCTRIMMEDCURVE") return null;
    const circle = this.entity(e.args[0]);
    if (circle?.type !== "IFCCIRCLE") return null;
    const frame = this.axis2(circle.args[0]);
    // A circle in a plane turned over (its axis pointing down) runs the other way round in plan.
    if (Math.abs(frame.z.z) < 1 - 1e-9) return null;
    const turn = frame.z.z > 0 ? 1 : -1;
    const r = (this.num(circle.args[1]) ?? 0) * this.scale;
    if (!(r > 0)) return null;
    const base = Math.atan2(frame.x.y, frame.x.x);
    const master = e.args[4]?.kind === "enum" ? e.args[4].value : null;
    const angle = (trim: StepToken | undefined): number | null => {
      const items = trim?.kind === "list" ? trim.items : [];
      const param = items.find((i) => i.kind === "typed" && i.type === "IFCPARAMETERVALUE");
      const point = items.map((i) => this.point(i)).find((p): p is ImportPoint => p !== null);
      const byPoint = point ? Math.atan2(point.y - frame.o.y, point.x - frame.o.x) : null;
      const raw = this.num(param);
      const scale = raw === null ? null : this.angleScale();
      const byParam = raw !== null && scale !== null ? base + turn * raw * scale : null;
      return master === "CARTESIAN" ? (byPoint ?? byParam) : (byParam ?? byPoint);
    };
    const a1 = angle(e.args[1]);
    const a2 = angle(e.args[2]);
    if (a1 === null || a2 === null) return null;
    // SenseAgreement: from the first trim to the second the way the circle runs (anticlockwise in its own plane), or back.
    const ccw = (e.args[3]?.kind === "enum" && e.args[3].value === "F" ? -1 : 1) * turn > 0;
    const twoPi = 2 * Math.PI;
    let sweep = ccw ? (((a2 - a1) % twoPi) + twoPi) % twoPi : -((((a1 - a2) % twoPi) + twoPi) % twoPi);
    if (Math.abs(sweep) < 1e-9) sweep = ccw ? twoPi : -twoPi;
    const n = arcSteps(r, Math.abs(sweep));
    return Array.from({ length: n + 1 }, (_, i) => {
      const a = a1 + (sweep * i) / n;
      return { x: frame.o.x + r * Math.cos(a), y: frame.o.y + r * Math.sin(a) };
    });
  }

  /** Why `curvePoints` read nothing of an outline, in a report's words. */
  private curveProblem(curve: ReadEntity | null): string {
    const segments = curve?.type === "IFCINDEXEDPOLYCURVE" && curve.args[1]?.kind === "list" ? curve.args[1].items : null;
    return segments && !hasArcs(segments) ? "an outline whose segments don't join up" : "a curved outline";
  }

  /** A scheduled path must not substitute zero for a missing ordinate. Only planar lists omit Z. */
  private diskStation(coords: StepToken | undefined, dimensions: 2 | 3): ImportPoint | null {
    if (!numberList(coords, dimensions)) return null;
    const [a, b, c] = coords.items;
    if (!a || !b || (dimensions === 3 && !c)) return null;
    const x = a.value * this.scale;
    const y = b.value * this.scale;
    const z = c ? c.value * this.scale : 0;
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? { x, y, z } : null;
  }

  private diskPoint(ref: StepToken | undefined) {
    const entity = this.entity(ref);
    if (entity?.type !== "IFCCARTESIANPOINT" || entity.args.length !== 1) return null;
    const dimensions: 2 | 3 = numberList(entity.args[0], 2) ? 2 : 3;
    const point = this.diskStation(entity.args[0], dimensions);
    return point ? { point, dimensions } : null;
  }

  /** Trim sets can identify an endpoint by point, parameter, or one of each. Never ignore a bad member. */
  private diskTrim(arg: StepToken | undefined): DiskTrim | null {
    if (arg?.kind !== "list" || !arg.items.length || arg.items.length > 2) return null;
    let cartesian: ReturnType<GeometryReader["diskPoint"]> = null;
    let param: number | undefined;
    for (const item of arg.items) {
      if (item.kind === "ref" && !cartesian) {
        cartesian = this.diskPoint(item);
        if (!cartesian) return null;
      } else if (item.kind === "typed" && item.type === "IFCPARAMETERVALUE" && param === undefined) {
        const n = diskNumber(item.value);
        if (n === null || !Number.isFinite(n)) return null;
        param = n;
      } else return null;
    }
    return { ...cartesian, ...(param !== undefined ? { param } : {}) };
  }

  private diskLine(basis: ReadEntity, frame: Frame, first: DiskTrim, last: DiskTrim, sense: boolean) {
    const origin = this.diskPoint(basis.args[0]);
    const vector = this.entity(basis.args[1]);
    if (!origin || vector?.type !== "IFCVECTOR" || !this.readsDirection(vector.args[0], origin.dimensions)) return null;
    const magnitude = diskNumber(vector.args[1]);
    if (magnitude === null || !(magnitude > 0 && Number.isFinite(magnitude))) return null;
    const dir = this.direction(vector.args[0], { x: 0, y: 0, z: 0 });
    const distance = (trim: DiskTrim) => {
      if (trim.dimensions && trim.dimensions !== origin.dimensions) return null;
      let t: number;
      if (trim.param !== undefined) t = trim.param * magnitude * this.scale;
      else if (trim.point) t = dot(add(trim.point, mul(origin.point, -1)), dir);
      else return null;
      if (!Number.isFinite(t)) return null;
      // A Cartesian trim must lie on the line and agree with its parameter if both are supplied.
      if (trim.point && diskGap(trim.point, add(origin.point, mul(dir, t))) > CURVE_CLOSE_MM) return null;
      return t;
    };
    const a = distance(first);
    const b = distance(last);
    if (a === null || b === null || (sense ? a >= b : a <= b)) return null;
    // Trim1 is the start even when the line runs against its basis.
    return { points: [a, b].map((t) => apply(frame, add(origin.point, mul(dir, t)))), closed: false };
  }

  /** Each IfcPolyline segment spans one parameter unit, irrespective of its length. */
  private polyline3d(curve: ReadEntity, frame: Frame, start: number | null = 0, end?: number | null): DiskCurve | null {
    const items = curve.args[0]?.kind === "list" ? curve.args[0].items : [];
    const last = items.length - 1;
    const stop = end === undefined ? last : end;
    if (start === null || stop === null || !(0 <= start && start < stop && stop <= last)) return null;
    // Validate the whole basis, including stations outside the selected interval.
    let dimensions: 2 | 3 | undefined;
    const stations: ImportPoint[] = [];
    for (const ref of items) {
      const station = this.diskPoint(ref);
      if (!station || (dimensions && dimensions !== station.dimensions)) return null;
      dimensions = station.dimensions;
      stations.push(station.point);
    }
    const station = (u: number): ImportPoint | null => {
      const i = Math.floor(u);
      const a = stations[i];
      if (!a) return null;
      if (u === i) return a;
      const b = stations[i + 1];
      return b ? add(mul(a, 1 - (u - i)), mul(b, u - i)) : null;
    };
    const pts: ImportPoint[] = [];
    // Interpolate before removing duplicates so the parameters keep their original indices.
    for (let u: number = start; ; u = Math.min(stop, Math.floor(u) + 1)) {
      const p = station(u);
      if (!p) return null;
      const q = apply(frame, p);
      const prev = pts.at(-1);
      if (!prev || Math.hypot(q.x - prev.x, q.y - prev.y, q.z - prev.z) > 1e-3) pts.push(q);
      if (u === stop) break;
    }
    if (pts.length < 2) return null;
    const closed = start === 0 && stop === last && diskCloses(pts);
    return { points: closed ? pts.slice(0, -1) : pts, closed };
  }

  /**
   * Read a 3D curve (used as a swept-disk directrix) in world millimetres under `frame`:
   * supports `IFCPOLYLINE`, `IFCINDEXEDPOLYCURVE` (both `IFCLINEINDEX` and 3-point `IFCARCINDEX`),
   * `IFCCOMPOSITECURVE`, and `IFCTRIMMEDCURVE` on a circle, line or numerically trimmed polyline.
   */
  private readCurve3d(t: StepToken | undefined, frame: Frame, depth: number): DiskCurve | null {
    const curve = this.entity(t);
    if (!curve || depth > 8) return null;
    switch (curve.type) {
      case "IFCPOLYLINE":
        return this.polyline3d(curve, frame);
      case "IFCINDEXEDPOLYCURVE": {
        const list = this.entity(curve.args[0]);
        const coords = list?.args[0]?.kind === "list" ? list.args[0].items : [];
        const dimensions = list?.type === "IFCCARTESIANPOINTLIST2D" ? 2 : list?.type === "IFCCARTESIANPOINTLIST3D" ? 3 : null;
        if (!dimensions) return null;
        const stored: ImportPoint[] = [];
        for (const c of coords) {
          const p = this.diskStation(c, dimensions);
          if (!p) return null;
          stored.push(apply(frame, p));
        }
        if (stored.length < 2) return null;
        const segments = curve.args[1];
        const pts: ImportPoint[] = [];
        const arcs: SweptDiskArc[] = [];
        if (!segments || segments.kind === "null") {
          for (const p of stored) {
            const prior = pts.at(-1);
            if (prior && diskGap(prior, p) <= 1e-3) return null;
            pts.push(p);
          }
        } else {
          if (segments.kind !== "list" || segments.items.length === 0) return null;
          let previous: number | undefined;
          for (const seg of segments.items) {
            // An omitted index or disconnected run would add a chord or lose part of the bar.
            const ids = indexedRun(seg, stored.length);
            if (!ids || (previous !== undefined && ids[0] !== previous)) return null;
            const firstId = ids[0];
            if (firstId === undefined) return null;
            const first = stored[firstId - 1];
            if (!first) return null;
            previous = ids.at(-1);
            // Only the shared endpoint is repeated. Even a short arc needs all its equally spaced stations.
            if (!pts.length) pts.push(first);
            if (seg.kind === "typed" && seg.type === "IFCARCINDEX") {
              const [, middleId, lastId] = ids;
              if (middleId === undefined || lastId === undefined) return null;
              const middle = stored[middleId - 1], last = stored[lastId - 1];
              // Adjacent arc controls can be closer than the straight segment tolerance on a short trim.
              if (!middle || !last || diskGap(first, middle) <= 0 || diskGap(middle, last) <= 0) return null;
              const arc = sampleArc3Points(first, middle, last, 24);
              if (!arc) return null;
              const start = pts.length - 1;
              for (const [i, p] of arc.points.entries()) if (i !== 0) pts.push(p);
              if (arc.sweepRad) arcs.push({ start, end: pts.length - 1, sweepRad: arc.sweepRad });
            } else {
              let prior = first;
              for (let i = 1; i < ids.length; i++) {
                const id = ids[i];
                if (id === undefined) return null;
                const point = stored[id - 1];
                if (!point || diskGap(prior, point) <= 1e-3) return null;
                pts.push(point);
                prior = point;
              }
            }
          }
        }
        // The stored list and every explicit index run have at least two stations.
        // A short arc's two endpoints can lie within the normal polyline seam tolerance.
        const closed = diskCloses(pts, arcs.length ? 0 : CURVE_CLOSE_MM);
        return { points: closed ? pts.slice(0, -1) : pts, closed, arcs };
      }
      case "IFCCOMPOSITECURVE": {
        const segRefs = curve.args[0]?.kind === "list" ? curve.args[0].items : [];
        const pts: ImportPoint[] = [];
        const arcs: SweptDiskArc[] = [];
        let openEnd = false;
        for (const ref of segRefs) {
          const seg = this.entity(ref);
          // Omitting an unreadable segment would shorten the path or invent a straight chord.
          if (!seg || seg.type !== "IFCCOMPOSITECURVESEGMENT") return null;
          const transition = seg.args[0]?.kind === "enum" ? seg.args[0].value.toUpperCase() : "";
          const sameSense = diskSense(seg.args[1]);
          if (sameSense === null || openEnd || !["DISCONTINUOUS", "CONTINUOUS", "CONTSAMEGRADIENT", "CONTSAMEGRADIENTSAMECURVATURE"].includes(transition)) return null;
          const sub = this.readCurve3d(seg.args[2], frame, depth + 1);
          if (!sub || sub.points.length < 2) return null;
          // Walk in the requested sense without copying or reversing the directrix.
          const n = sub.points.length;
          const first = sub.points[sameSense || sub.closed ? 0 : n - 1];
          const previous = pts.at(-1);
          if (!first || (previous && diskGap(previous, first) > CURVE_CLOSE_MM)) return null;
          if (!previous) pts.push(first);
          const start = pts.length - 1;
          for (let i = 1; i < n; i++) {
            const p = sub.points[sameSense ? i : (sub.closed ? n : n - 1) - i];
            if (!p) return null;
            pts.push(p);
          }
          if (sub.closed) pts.push(first);
          const end = pts.length - 1;
          if (sub.arcs) {
            for (let i = 0; i < sub.arcs.length; i++) {
              const arc = sub.arcs[sameSense ? i : sub.arcs.length - 1 - i];
              if (!arc) return null;
              arcs.push(sameSense
                ? { start: start + arc.start, end: start + arc.end, sweepRad: arc.sweepRad }
                : { start: end - arc.end, end: end - arc.start, sweepRad: arc.sweepRad });
            }
          }
          // IfcCompositeCurve.ClosedCurve uses the last segment's transition.
          openEnd = transition === "DISCONTINUOUS";
          // A short trim can end within the join tolerance without making a full turn.
          // A single segment declared closed must therefore close on its own.
          if (segRefs.length === 1 && !openEnd && !sub.closed) return null;
        }
        if (pts.length < 2) return null;
        if (openEnd) return { points: pts, closed: false, arcs };
        if (!diskCloses(pts)) return null;
        return { points: pts.slice(0, -1), closed: true, arcs };
      }
      case "IFCTRIMMEDCURVE": {
        const basis = this.entity(curve.args[0]);
        if (!basis) return null;
        const sense = diskSense(curve.args[3]);
        const trim1 = this.diskTrim(curve.args[1]);
        const trim2 = this.diskTrim(curve.args[2]);
        if (sense === null || !trim1 || !trim2) return null;
        if (basis.type === "IFCLINE") return this.diskLine(basis, frame, trim1, trim2, sense);
        if (basis.type === "IFCCIRCLE") {
          const dimensions = this.entity(basis.args[0])?.type === "IFCAXIS2PLACEMENT2D" ? 2 : 3;
          if (!this.readsAxisPlacement(basis.args[0], dimensions)) return null;
          const placement = this.axis2(basis.args[0]);
          const local = compose(frame, placement);
          const r = (diskNumber(basis.args[1]) ?? 0) * this.scale;
          if (!(r > 0 && Number.isFinite(r))) return null;
          const angleOf = (trim: DiskTrim): number | null => {
            if (trim.dimensions && trim.dimensions !== dimensions) return null;
            const scale = trim.param !== undefined ? this.angleScale() : null;
            if (trim.param !== undefined && scale === null) return null;
            const parameter = trim.param !== undefined && scale !== null ? trim.param * scale : null;
            if (!trim.point) return parameter;
            // Validate in the circle's coordinate system, before applying the host transform.
            const d = add(trim.point, mul(placement.o, -1));
            const x = dot(d, placement.x);
            const y = dot(d, placement.y);
            if (!(Math.hypot(x, y) > 0)) return null;
            const angle = parameter ?? Math.atan2(y, x);
            const expected = apply(placement, { x: Math.cos(angle) * r, y: Math.sin(angle) * r, z: 0 });
            return diskGap(trim.point, expected) <= CURVE_CLOSE_MM ? angle : null;
          };
          const a1 = angleOf(trim1);
          const a2 = angleOf(trim2);
          if (a1 === null || a2 === null) return null;
          const turn = 2 * Math.PI;
          const sweep = sense ? a2 - a1 : a1 - a2;
          if (!Number.isFinite(sweep)) return null;
          const remainder = sweep % turn;
          const revolutions = Math.round(sweep / turn);
          // Only widen the tolerance for an explicit whole turn in degrees. A short
          // trim across zero can also have a raw angle difference close to −2π.
          const errorRad = Math.abs(sweep - revolutions * turn);
          // angleOf already checked any companion Cartesian point against its
          // parameter. Supplying that evidence must not turn a ring into a short arc.
          const degreeTurn = trim1.param !== undefined && trim2.param !== undefined
            && Math.abs(Math.abs(trim2.param - trim1.param) - 360 * Math.abs(revolutions)) < 1e-10;
          const radiusMm = r * Math.hypot(local.x.x, local.x.y, local.x.z);
          const rounded = degreeTurn && errorRad <= 1e-5 && errorRad * radiusMm <= CURVE_CLOSE_MM;
          const closed = sweep === 0 || (revolutions !== 0 && (errorRad < 1e-12 || rounded));
          const delta = closed ? turn : remainder < 0 ? remainder + turn : remainder;
          const dirSign = sense ? 1 : -1;
          const steps = Math.max(3, Math.ceil((delta / (Math.PI / 2)) * 6));
          const pts: ImportPoint[] = [];
          // The kernel joins a closed path itself. Repeating the seam as an open path adds two end caps.
          for (let i = 0; i < (closed ? steps : steps + 1); i++) {
            const ang = a1 + dirSign * (delta * i) / steps;
            pts.push(apply(local, { x: Math.cos(ang) * r, y: Math.sin(ang) * r, z: 0 }));
          }
          return { points: pts, closed, arcs: [{ start: 0, end: steps, sweepRad: delta }] };
        }
        if (basis.type === "IFCPOLYLINE" && !trim1.point && !trim2.point && trim1.param !== undefined && trim2.param !== undefined) {
          if (sense) return this.polyline3d(basis, frame, trim1.param, trim2.param);
          const trimmed = this.polyline3d(basis, frame, trim2.param, trim1.param);
          if (trimmed) trimmed.points.reverse();
          return trimmed;
        }
        // Unsupported trims must not import the entire underlying curve.
        return null;
      }
      default:
        return null;
    }
  }
}

/** Sample a 3-point circular arc in 3D from `a` through `mid` to `b`. Falls back to `[a, mid, b]` if collinear. */
function sampleArc3Points(a: ImportPoint, mid: ImportPoint, b: ImportPoint, segments: number): { points: ImportPoint[]; sweepRad?: number } | null {
  const u = { x: mid.x - a.x, y: mid.y - a.y, z: mid.z - a.z };
  const v = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const n = cross(u, v);
  const n2 = dot(n, n);
  const u2 = dot(u, u);
  const v2 = dot(v, v);
  if (!v2) return null;
  if (n2 <= Number.EPSILON * u2 * v2) return { points: [a, mid, b] };
  // Circumcenter of triangle (a, mid, b) in 3D: a + (u2*(v×n) + v2*(n×u)) / (2*n2)
  const term1 = mul(cross(v, n), u2);
  const term2 = mul(cross(n, u), v2);
  const center = add(a, mul(add(term1, term2), 1 / (2 * n2)));
  const rVec = { x: a.x - center.x, y: a.y - center.y, z: a.z - center.z };
  const r = Math.hypot(rVec.x, rVec.y, rVec.z);
  if (!(r > 0 && Number.isFinite(r))) return null;
  const e1 = mul(rVec, 1 / r);
  const normal = norm(n);
  const e2 = norm(cross(normal, e1));
  const angOf = (p: ImportPoint): number => {
    const d = { x: p.x - center.x, y: p.y - center.y, z: p.z - center.z };
    let ang = Math.atan2(dot(d, e2), dot(d, e1));
    if (ang < 0) ang += Math.PI * 2;
    return ang;
  };
  const aMid = angOf(mid);
  const aEnd = angOf(b);
  // The oriented normal (mid - a) × (b - a) puts mid strictly before b.
  // If rounding collapses the endpoints, do not manufacture a full circle.
  if (!(aMid > 0 && aMid < aEnd && aEnd < 2 * Math.PI)) return null;
  const ccwSweep = aEnd;
  const steps = Math.max(3, segments);
  const out: ImportPoint[] = [a];
  for (let i = 1; i < steps; i++) {
    const ang = (ccwSweep * i) / steps;
    out.push(add(center, add(mul(e1, Math.cos(ang) * r), mul(e2, Math.sin(ang) * r))));
  }
  out.push(b);
  return { points: out, sweepRad: Math.abs(ccwSweep) };
}

/**
 * The cuts a brep's shell is read with (`shellCuts`: thin slots, shallow notches, a top or foot cut by planes), read
 * from a closed face set's faces: first with the triangles in one plane put back together (`mergeCoplanar`), then as
 * written, so an IFC4 triangulated wall or slab reads as its IFC2X3 brep does (triangles read as they are can put a
 * notch's edge a millimetre or two off). The volume a notch takes is measured on the faces as written, whose winding
 * the file sets. Null when none reads it.
 */
function faceSetCuts(raw: readonly MeshFace[], opts: ReadShapeOptions): ImportExtrusion | null {
  const cut = faceSetCutsAsRead(raw, opts);
  return cut ? anticlockwise(cut) : null;
}

/** A footprint anticlockwise seen from above and its holes clockwise, as a brep's are read: a face set's merged faces run either way. */
function anticlockwise(prism: ImportExtrusion): ImportExtrusion {
  const turn = (loop: readonly ImportPoint[]) => areaVector(loop).z;
  const base = turn(prism.base) < 0 ? [...prism.base].reverse() : prism.base;
  const holes = prism.holes?.map((h) => (turn(h) > 0 ? [...h].reverse() : h));
  return { ...prism, base, ...(holes ? { holes } : {}) };
}

function faceSetCutsAsRead(raw: readonly MeshFace[], opts: ReadShapeOptions): ImportExtrusion | null {
  const merged = mergeCoplanar(raw);
  const sets = merged.length < raw.length ? [merged, raw] : [raw];
  const loopsOf = (faces: readonly MeshFace[]) => faces.map((f) => f.loops);
  if (opts.slottedPrisms) {
    for (const faces of sets) {
      const slotted = slottedPrismOf(loopsOf(faces));
      if (slotted) return slotted;
    }
  }
  if (opts.notchedPrisms) {
    const wound = raw.map(({ loops }) => {
      const outer = areaVector(loops[0] ?? []);
      let normal = outer;
      // A hole wound opposite the outer loop already has a negative signed area.
      for (let i = 1; i < loops.length; i++) {
        const hole = areaVector(loops[i] ?? []);
        normal = add(normal, dot(outer, hole) > 0 ? mul(hole, -1) : hole);
      }
      return { loops, normal };
    });
    for (const faces of sets) {
      if (faces.length < 6 || faces.length > MESH_PRISM_MAX_FACES) continue;
      const notched = notchedPrismFromFaces(faces.map((f) => ({ loops: f.loops, normal: areaVector(f.loops[0] ?? []) })), wound);
      if (typeof notched !== "string") return notched;
    }
  }
  if (opts.topCuts) {
    for (const faces of sets) {
      if (faces.some((f) => f.loops.length !== 1)) continue;
      const capped = cappedPrismOf(faces.map((f) => f.loops[0] as readonly ImportPoint[]), MESH_PRISM_MAX_FACES);
      if (capped) return capped;
    }
  }
  return null;
}

/**
 * `slottedPrism` read from faces in world space (each its loops, the outer bound first): a shell's, or a face set's
 * with the triangles in one plane put back together (`mergeCoplanar`). Null for anything else.
 */
export function slottedPrismOf(faces: readonly (readonly (readonly ImportPoint[])[])[]): ImportExtrusion | null {
  if (faces.length < 6 || faces.length > MESH_PRISM_MAX_FACES) return null;
  const all = faces.flat(2);
  const [zMin, zMax] = range(all.map((p) => p.z));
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
 * `runPrism` read from faces in world space, each one loop (a shell's, or a triangulated or polygonal face set's):
 * `closed` when they say they close round a solid, which then needs both ends. Else, in words, why not.
 */
export function runPrismOf(loops: readonly (readonly ImportPoint[])[], closed: boolean): ImportExtrusion | string {
  if (loops.length > RUN_PRISM_MAX_FACES) return "too many faces";
  let d: ImportPoint | null = null;
  let longest = 0;
  const pts: ImportPoint[] = [];
  for (const loopPts of loops) {
    if (loopPts.length < 3) return "a face that couldn't be read";
    if (pts.length + loopPts.length > RUN_PRISM_MAX_CORNERS) return "too many corners";
    loopPts.forEach((a, i) => {
      const b = loopPts[(i + 1) % loopPts.length] as ImportPoint;
      const v = add(b, mul(a, -1));
      const l = Math.hypot(v.x, v.y, v.z);
      if (l > longest) [longest, d] = [l, mul(v, 1 / l)];
    });
    for (const q of loopPts) pts.push(q);
  }
  const faces = loops.length;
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
  const anchor = base[0];
  if (!anchor) return "ends of different sections";
  const offset = far.findIndex((q) => matches(anchor, q));
  if (offset < 0) return "ends of different sections";
  const indices = new Map<string, number>();
  for (const [i, p] of base.entries()) {
    const q = far[(i + offset) % far.length];
    if (!q || !matches(p, q)) return "ends of different sections";
    indices.set(key(p), i);
    indices.set(key(q), i + base.length);
  }
  const indexedLoops: number[][] = [];
  for (const loop of loops) {
    const face: number[] = [];
    for (const p of loop) {
      const index = indices.get(key(p));
      if (index === undefined) return "missing or inconsistent faces";
      face.push(index);
    }
    indexedLoops.push(face);
  }
  if (!completePrismFaces(indexedLoops, base.length, closed)) return "missing or inconsistent faces";
  return roundSection({ base, along });
}

/**
 * An outline (in its own plane, in order round) that is a circle drawn in straight pieces: eight corners or more,
 * every one as far from the middle of its box as the others (within `ARC_OUTLINE_MM` either way), and no piece
 * straying more than `ARC_OUTLINE_MM` from the circle (r - sqrt(r^2 - (c/2)^2) for a piece c long), so an
 * octagonal column is an octagon, not a circle. Else null.
 */
function facetedCircle(points: readonly { x: number; y: number }[]): { cx: number; cy: number; r: number } | null {
  if (points.length < 8) return null;
  const [x0, x1] = range(points.map((p) => p.x));
  const [y0, y1] = range(points.map((p) => p.y));
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const [rMin, rMax] = range(points.map((p) => Math.hypot(p.x - cx, p.y - cy)));
  const r = (rMin + rMax) / 2;
  if (!(r > 0) || rMax - rMin > 2 * ARC_OUTLINE_MM) return null;
  const [, chord] = range(points.map((p, i) => {
    const q = points[(i + 1) % points.length] as { x: number; y: number };
    return Math.hypot(q.x - p.x, q.y - p.y);
  }));
  const sag = r - Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2));
  return sag <= ARC_OUTLINE_MM ? { cx, cy, r } : null;
}

/** How many straight segments draw an arc of radius `r` (mm) through `sweep` radians within `ARC_OUTLINE_MM` of it. */
function arcSteps(r: number, sweep: number): number {
  const half = r > ARC_OUTLINE_MM ? Math.acos(1 - ARC_OUTLINE_MM / r) : Math.PI / 2;
  return Math.max(Math.ceil(sweep / (2 * half)), Math.ceil(sweep / (Math.PI / 2)), 1);
}

function hasArcs(segments: readonly StepToken[] | null): boolean {
  return segments?.some((s) => s.kind === "typed" && s.type === "IFCARCINDEX") ?? false;
}

/**
 * The turn that takes the faces' longest edge to up (x level where it can be, y to make the set right-handed): `into`
 * turns faces so, `out` turns an extrusion read from them back. Else, in words, why not.
 */
function upAlongLongestEdge(faces: readonly MeshFace[]): { into: (set: readonly MeshFace[]) => MeshFace[]; out: (e: ImportExtrusion) => ImportExtrusion } | string {
  let d: ImportPoint | null = null;
  let longest = 0;
  for (const face of faces) {
    const pts = face.loops[0] ?? [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i] as ImportPoint;
      const b = pts[(i + 1) % pts.length] as ImportPoint;
      const v = add(b, mul(a, -1));
      const l = Math.hypot(v.x, v.y, v.z);
      if (l > longest) [longest, d] = [l, mul(v, 1 / l)];
    }
  }
  return d ? upAlong(d) : "a face that couldn't be read";
}

/**
 * The same turn, up along the line between the solid's two ends: the pair of parallel flat faces with the same area
 * (to 2%) furthest apart, and at least half its longest edge apart (a tapered beam's two sides are no ends). A tessellated member's longest edge can be a triangle's diagonal
 * rather than its length. Else, in words, why not.
 */
function upAlongEnds(faces: readonly MeshFace[]): ReturnType<typeof upAlongLongestEdge> {
  // Bound the end search before enumerating all pairs, even when no two planes match.
  if ((faces.length * (faces.length - 1)) / 2 > TESSELLATED_PRISM_MAX_CHECKS) return "too many faces";
  const planes = faces.map((f) => {
    const loop = f.loops[0] ?? [];
    const v = loop.reduce((n, p, i) => {
      const q = loop[(i + 1) % loop.length] as ImportPoint;
      return { x: n.x + (p.y - q.y) * (p.z + q.z), y: n.y + (p.z - q.z) * (p.x + q.x), z: n.z + (p.x - q.x) * (p.y + q.y) };
    }, { x: 0, y: 0, z: 0 });
    const l = Math.hypot(v.x, v.y, v.z);
    const n = l > 0 ? mul(v, 1 / l) : v;
    return { n, area: l / 2, offset: loop.length > 0 ? dot(n, loop[0] as ImportPoint) : 0 };
  });
  // The ends are at its length apart: as far as its longest edge, or near it (that edge may run across a side).
  let longest = 0;
  for (const face of faces) {
    const loop = face.loops[0] ?? [];
    loop.forEach((p, i) => {
      const q = loop[(i + 1) % loop.length] as ImportPoint;
      longest = Math.max(longest, Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z));
    });
  }
  let best: { d: ImportPoint; gap: number } | null = null;
  for (let i = 0; i < planes.length; i++) {
    const a = planes[i] as (typeof planes)[number];
    if (!(a.area > 0)) continue;
    for (let j = i + 1; j < planes.length; j++) {
      const b = planes[j] as (typeof planes)[number];
      // A merged face's loop may run either way round, so its normal may point either way.
      const sense = dot(a.n, b.n);
      if (Math.abs(sense) < 0.99999 || Math.abs(a.area - b.area) > 0.02 * Math.max(a.area, b.area)) continue;
      const gap = Math.abs(a.offset - Math.sign(sense) * b.offset);
      if (gap >= longest / 2 && (!best || gap > best.gap)) best = { d: a.n, gap };
    }
  }
  return best ? upAlong(best.d) : "no two ends alike";
}

function upAlong(d: ImportPoint): { into: (set: readonly MeshFace[]) => MeshFace[]; out: (e: ImportExtrusion) => ImportExtrusion } {
  const x = norm(Math.hypot(d.x, d.y) > 1e-6 ? cross({ x: 0, y: 0, z: 1 }, d) : { x: 1, y: 0, z: 0 });
  const turn: Frame = { o: { x: 0, y: 0, z: 0 }, x, y: cross(d, x), z: d };
  const back: Frame = { o: turn.o, x: { x: x.x, y: turn.y.x, z: d.x }, y: { x: x.y, y: turn.y.y, z: d.y }, z: { x: x.z, y: turn.y.z, z: d.z } };
  return {
    into: (set) => set.map((f) => ({ loops: f.loops.map((loop) => loop.map((p) => apply(back, p))) })),
    out: (e) => ({
      ...e,
      base: e.base.map((p) => apply(turn, p)),
      along: rotate(turn, e.along),
      ...(e.holes ? { holes: e.holes.map((hole) => hole.map((p) => apply(turn, p))) } : {}),
    }),
  };
}

/**
 * Faces (world space) that are one section pushed straight along their longest edge, as that extrusion: `meshPrismOf`
 * read with that edge as up, and the answer turned back. Else, in words, why not.
 */
function meshPrismAlongOf(faces: readonly MeshFace[]): ImportExtrusion | string {
  if (faces.length > MESH_PRISM_MAX_FACES) return "too many faces";
  const t = upAlongLongestEdge(faces);
  if (typeof t === "string") return t;
  const prism = GeometryReader.meshPrismOf(t.into(faces));
  return typeof prism === "string" ? prism : t.out(prism);
}

/** A tessellated member's corners lie on the sides its end cap's outline makes to this, mm (see `capPrismOf`). */
const TESSELLATED_PRISM_MM = 1;
/** ...and its volume is that outline's area times its length to this share. */
const TESSELLATED_VOLUME_SHARE = 0.05;
/** Work limit for each of the end-pair search and the cap boundary checks. */
const TESSELLATED_PRISM_MAX_CHECKS = 5_000_000;

/**
 * Faces (world space, coplanar ones put together, as `merged`; `raw` as read) that are, within a tolerance, one
 * outline pushed straight up: a flat bottom and a flat top, each one face, every corner of the solid within
 * `TESSELLATED_PRISM_MM` in plan of the bottom's outline (its sides, or a hole's), the top's outline as wide as the
 * bottom's, and the solid's volume within `TESSELLATED_VOLUME_SHARE` of the outline's area times its height. For a
 * tessellated member whose side triangles join corners of the section at different places along it (a rounded corner
 * sampled one way at one end and another at the next station): `meshPrismOf` reads its sides face by face, to 0.5 mm,
 * and refuses it. Else, in words, why not.
 */
function capPrismOf(merged: readonly MeshFace[], raw: readonly MeshFace[]): ImportExtrusion | string {
  const all = raw.flatMap((f) => f.loops.flat());
  if (all.length === 0) return "no faces";
  const [zMin, zMax] = range(all.map((p) => p.z));
  if (!(zMax - zMin > 1)) return "flat";
  const at = (face: MeshFace, z: number) => face.loops.every((loop) => loop.every((p) => Math.abs(p.z - z) <= MESH_PRISM_MM));
  const bottoms = merged.filter((f) => at(f, zMin));
  const tops = merged.filter((f) => at(f, zMax));
  if (bottoms.length !== 1 || tops.length !== 1) return "its ends aren't each one flat face";
  const loops = (bottoms[0] as MeshFace).loops;
  const sides = loops.reduce((n, loop) => n + loop.length, 0);
  if (all.length * sides > TESSELLATED_PRISM_MAX_CHECKS) return "too many faces";
  let remaining = TESSELLATED_PRISM_MAX_CHECKS;
  const nearSide = (p: ImportPoint, s: ImportPoint, e: ImportPoint): boolean => {
    if (--remaining < 0) return false;
    const l2 = (e.x - s.x) ** 2 + (e.y - s.y) ** 2;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - s.x) * (e.x - s.x) + (p.y - s.y) * (e.y - s.y)) / l2)) : 0;
    return Math.hypot(s.x + t * (e.x - s.x) - p.x, s.y + t * (e.y - s.y) - p.y) <= TESSELLATED_PRISM_MM;
  };
  const near = (p: ImportPoint, set: readonly (readonly ImportPoint[])[], q?: ImportPoint): boolean => set.some((loop) => loop.some((s, i) => {
    const e = loop[(i + 1) % loop.length] as ImportPoint;
    return nearSide(p, s, e) && (!q || nearSide(q, s, e));
  }));
  if (!all.every((p) => near(p, loops))) return "corners off its section's outline (it bends, tapers or has something cut from it)";
  if (!loops.flat().every((p) => near(p, (tops[0] as MeshFace).loops))) return "a top narrower than its bottom";
  // A notch can have every vertex on the perimeter and still cut through the section.
  // If both endpoints are close to the same segment, the entire edge is close by convexity.
  // Split edges crossing several segments (e.g. a fillet sampled differently at each end).
  const follows = (p: ImportPoint, q: ImportPoint, depth: number): boolean => {
    if (near(p, loops, q)) return true;
    if (remaining <= 0 || depth === 0) return false;
    const mid = mul(add(p, q), 0.5);
    return near(mid, loops) && follows(p, mid, depth - 1) && follows(mid, q, depth - 1);
  };
  for (const face of raw) {
    if (at(face, zMin) || at(face, zMax)) continue;
    for (const loop of face.loops) {
      if (!loop.every((p, i) => follows(p, loop[(i + 1) % loop.length] as ImportPoint, 12))) return "a side edge cuts across its section";
    }
  }
  // Volume by the divergence theorem, each loop fanned from its first corner: the faces must turn one way round.
  let volume = 0;
  for (const face of raw) {
    for (const loop of face.loops) {
      const a = loop[0] as ImportPoint;
      for (let i = 1; i + 1 < loop.length; i++) {
        const b = loop[i] as ImportPoint;
        const c = loop[i + 1] as ImportPoint;
        volume += dot(a, cross(b, c)) / 6;
      }
    }
  }
  const area = (loop: readonly ImportPoint[]) => Math.abs(loop.reduce((sum, p, i) => {
    const q = loop[(i + 1) % loop.length] as ImportPoint;
    return sum + p.x * q.y - q.x * p.y;
  }, 0)) / 2;
  const [outline, ...holes] = loops as [readonly ImportPoint[], ...(readonly ImportPoint[])[]];
  const expected = (area(outline) - holes.reduce((sum, hole) => sum + area(hole), 0)) * (zMax - zMin);
  if (!(expected > 0) || Math.abs(Math.abs(volume) - expected) > TESSELLATED_VOLUME_SHARE * expected) return "a volume that isn't its section's area times its length";
  const flat = (loop: readonly ImportPoint[]) => loop.map((p) => ({ x: p.x, y: p.y, z: zMin }));
  return { base: flat(outline), along: { x: 0, y: 0, z: zMax - zMin }, ...(holes.length > 0 ? { holes: holes.map(flat) } : {}) };
}

/** Recognise a faceted round bar. Keep every other section's outline for the kernel member rules. */
function roundMemberPrism(prism: ImportExtrusion): ImportExtrusion {
  const base = prism.base;
  const l = Math.hypot(prism.along.x, prism.along.y, prism.along.z);
  // A hollow one keeps its holes and stays as it was: a native member is solid, so the hole would be lost.
  if (base.length <= 4 || prism.holes || !(l > 0)) return prism;
  // The section's plane: its normal the push, two axes in it.
  const n = mul(prism.along, 1 / l);
  const u0 = norm(Math.abs(n.z) < 0.9 ? cross({ x: 0, y: 0, z: 1 }, n) : cross(n, { x: 1, y: 0, z: 0 }));
  const v0 = cross(n, u0);
  const o = base[0] as ImportPoint;
  const flat = base.map((p) => {
    const q = add(p, mul(o, -1));
    return { x: dot(q, u0), y: dot(q, v0) };
  });
  // A faceted circle (a round bar): read as that circle.
  const circle = facetedCircle(flat);
  if (circle) return { base: prism.base, along: prism.along, circle: { centre: add(o, add(mul(u0, circle.cx), mul(v0, circle.cy))), radius: circle.r } };
  return prism;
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
  const path = indexedLinePath(segments, count);
  if (!path) return null;
  if (path.length > 1 && path[0] === path[path.length - 1]) path.pop();
  return new Set(path).size === path.length ? path : null;
}

export function boundsOf(points: readonly ImportPoint[], disks?: readonly ImportSweptDisk[]): { min: ImportPoint; max: ImportPoint } | null {
  const box = disks?.length ? sweptDiskBoundsMm(disks) : null;
  if (points.length === 0) return box;
  const min = box ? { ...box.min } : { x: Infinity, y: Infinity, z: Infinity };
  const max = box ? { ...box.max } : { x: -Infinity, y: -Infinity, z: -Infinity };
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
export function boundsIn(
  frame: Frame,
  points: readonly ImportPoint[],
  disks?: readonly ImportSweptDisk[],
  meshes?: readonly ImportIndexedMesh[],
): { min: ImportPoint; max: ImportPoint } | null {
  const { o, x: ax, y: ay, z: az } = frame;
  // Rotating opposite corners of a world box can collapse an entire local axis.
  // Rotate each path into the product frame before finding its extrema instead.
  const box = disks?.length ? sweptDiskBoundsMm(disks.map((disk) => ({
    ...disk,
    pointsMm: disk.pointsMm.map((p) => {
      const d = add(p, mul(o, -1));
      return { x: dot(ax, d), y: dot(ay, d), z: dot(az, d) };
    }),
  }))) : null;
  if (points.length === 0 && !meshes?.length) return box;
  const min = box ? { ...box.min } : { x: Infinity, y: Infinity, z: Infinity };
  const max = box ? { ...box.max } : { x: -Infinity, y: -Infinity, z: -Infinity };
  const include = (px: number, py: number, pz: number) => {
    const dx = px - o.x;
    const dy = py - o.y;
    const dz = pz - o.z;
    const x = ax.x * dx + ax.y * dy + ax.z * dz;
    const y = ay.x * dx + ay.y * dy + ay.z * dz;
    const z = az.x * dx + az.y * dy + az.z * dz;
    min.x = Math.min(min.x, x);
    min.y = Math.min(min.y, y);
    min.z = Math.min(min.z, z);
    max.x = Math.max(max.x, x);
    max.y = Math.max(max.y, y);
    max.z = Math.max(max.z, z);
  };
  for (const p of points) include(p.x, p.y, p.z);
  if (meshes) {
    for (const { positionsMm: p } of meshes) {
      for (let i = 0; i + 2 < p.length; i += 3) include(geometryAt(p, i), geometryAt(p, i + 1), geometryAt(p, i + 2));
    }
  }
  return Number.isFinite(min.x) ? { min, max } : null;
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
    const last = face[face.length - 1];
    if (last === undefined || face.length < 3 || new Set(face).size !== face.length) return false;
    let wraps = 0, previous = last;
    for (const vertex of face) {
      if (previous > vertex) wraps++;
      previous = vertex;
    }
    if (wraps !== 1 && wraps !== face.length - 1) return false;
    previous = last;
    for (const vertex of face) {
      const edge = wraps === 1 ? previous * count + vertex : vertex * count + previous;
      if (edges.has(edge)) return false;
      edges.add(edge);
      previous = vertex;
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
      const [a, b] = pair;
      if (pair.length !== 2 || a === undefined || b === undefined) return false;
      const left = (a + 1) % n === b ? a : b;
      const side = sides[left];
      if (!side || !pair.includes((left + 1) % n)) return false;
      // A side's cyclic order is near-left, near-right, far-right, far-left.
      side.push(face.map((i) => i < n ? (i === left ? 0 : 1) : (i - n === left ? 3 : 2)));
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
  let short = Infinity, long = 0;
  let previous = pts[pts.length - 1];
  if (!previous) return prism;
  for (const p of pts) {
    const chord = Math.hypot(p.x - previous.x, p.y - previous.y, p.z - previous.z);
    short = Math.min(short, chord);
    long = Math.max(long, chord);
    previous = p;
  }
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
