/**
 * Where a linked IFC's meshes sit, for a file with no object the measurement in
 * ifc-plan.ts can use: services, site work, walls drawn as faces.
 *
 * Files open without recentring, so web-ifc's normalisation is always the
 * length unit and one fixed turn (x, z, -y), with no shift. That is assumed
 * here, then checked against the file's own lines.
 */
import * as WebIFC from "web-ifc";
import { direction, directBodyItems, enumToken, field, type IfcApi, line, listOf, numberOf, placement3d, point, refOf, typeName } from "./ifc-lines";
import { apply, IDENTITY4, invertAffine, type Mat4, mat4, maxAbsDiff, multiply, scaleMat, uniformScale, type Vec3 } from "./plan-geometry";

export interface IfcModelFrame {
  /** Metres per project length unit, from IfcUnitAssignment. */
  readonly lengthUnitMetres: number;
  readonly lengthUnitName: string;
  /** web-ifc mesh world (metres, Y-up) -> IFC project space (metres, Z-up). */
  readonly meshToIfcMetres: Mat4;
  readonly derivation: {
    /** "measured": read off walls, slabs, pipes, ducts or columns. "length unit": those couldn't settle it (unitFrame). */
    readonly method: "measured" | "length unit";
    readonly samples: number;
    readonly agreeing: number;
    /** Extrusions whose authored origin was checked against their mapped-back mesh. */
    readonly originChecks: number;
    readonly originsContained: number;
    /** Uniform scale found in web-ifc's normalisation; must equal lengthUnitMetres. */
    readonly meshScale: number;
    /** "length unit" only: shapes whose own written points could be compared with their mesh, and how many matched. */
    readonly bodyChecks?: number;
    readonly bodiesInPlace?: number;
  };
}

export type IfcFrameReason =
  /** Nothing to measure: no sampled object has a mesh, or the file has shapes and none can be read. */
  | "no geometry"
  /** Sampled objects exist, but none is a plain extrusion. */
  | "no extrusion origins"
  /** Extrusions whose origin is outside their own mesh: moved by the reader, or drawn that way. */
  | "origins outside meshes"
  | "inconsistent directions"
  | "uneven scale"
  | "wrong scale"
  /** The reader's meshes are not where the file's own points say. */
  | "moved"
  /** Something is placed on a grid, which the reader ignores: it would land at the origin. */
  | "grid placement"
  /** Something is placed along a kind of curve the reader isn't known to follow: it can land metres off. */
  | "linear placement";

/** The reader's meshes can't be placed with certainty, so nothing of the file is drawn. */
export class IfcFrameError extends Error {
  constructor(readonly reason: IfcFrameReason, message: string) {
    super(message);
    this.name = "IfcFrameError";
  }
}

/** Shapes looked at, spread over the file, and the most from one object. */
const CHECKED_BODIES = 60;
const CHECKED_PER_OBJECT = 4;
/** Objects read to find them, entries passed over on the way, and body items followed in one object. */
const CHECKED_OBJECTS = 2000;
const CHECKED_ENTRIES = 50_000;
const ITEMS_PER_OBJECT = 200;
/** A bigger mesh is not compared point by point: its lines alone can take half a second to read. */
const COMPARED_TRIANGLES = 2000;
/** Once this many triangles are loaded, a few shapes are enough. */
const LOADED_TRIANGLES = 1_000_000;
const ENOUGH_BODIES = 10;
/** Placements along a curve read before giving up on the file. */
const LINEAR_PLACEMENTS = 10_000;
/** The one curve the reader places things along correctly: arcs in the others land metres off, and a line leaves them at its start. */
const FOLLOWED_CURVE = "IFCPOLYLINE";
/** How far a mesh may sit from the file's own points, metres. */
const IN_PLACE = 0.005;

/** Never drawn, or without a body: reading them would use up the objects read. */
const NOT_SAMPLED = new Set(["IFCDISTRIBUTIONPORT", "IFCOPENINGELEMENT", "IFCANNOTATION", "IFCGRID"]);

/**
 * "size" and "turned": the mesh is not at the file's scale or in its direction.
 * "unsure": inside its solid, but cut back, so it could have moved within it.
 */
type BodyVerdict = "in place" | "moved" | "turned" | "size" | "unsure" | "not comparable";

/** One mesh as the reader holds it, in its own space. */
interface BodyMesh {
  readonly triangles: number;
  /** x, y, z and a normal per vertex; null when the mesh is too big to compare. */
  readonly vertices: Float32Array | null;
}

/** One place of a drawn shape within its object. */
interface Part {
  readonly item: number;
  readonly at: Mat4;
  readonly mapped: boolean;
}

/**
 * The frame from the length unit, refused when the reader reports recentring,
 * when any sampled shape has the wrong size, or when fewer than 80% of the
 * shapes that can be compared sit where the file's own points put them. A shape
 * that can't be compared proves nothing either way.
 */
export function unitFrame(api: IfcApi, modelId: number, unit: { readonly metres: number; readonly name: string }): IfcModelFrame {
  // The reader's own matrix for these is wrong, so no sampled shape would show it.
  if (count(api, modelId, WebIFC.IFCGRIDPLACEMENT) > 0) {
    throw new IfcFrameError("grid placement", "The file places objects on a grid, which can't be read: they would be drawn at the origin");
  }
  if (!followsCurves(api, modelId)) {
    throw new IfcFrameError("linear placement", "The file places objects along a kind of curve that can't be read: they would be drawn in the wrong place");
  }
  const u = unit.metres;
  const meshToIfcMetres = multiply(scaleMat(u), invertAffine([u, 0, 0, 0, 0, 0, -u, 0, 0, u, 0, 0, 0, 0, 0, 1]));
  const { verdicts, unread } = sampleBodies(api, modelId, meshToIfcMetres, u);
  const samples = verdicts.length;
  const tally = (...kinds: BodyVerdict[]) => verdicts.filter((v) => kinds.includes(v)).length;
  if (samples === 0 && unread) {
    throw new IfcFrameError("no geometry", "The file has shapes, but none of those sampled could be read to check their place");
  }
  // web-ifc fills this in as it reads meshes, so it says nothing before then.
  if (samples > 0 && maxAbsDiff(mat4(api.GetCoordinationMatrix(modelId)), IDENTITY4) > 0) {
    throw new IfcFrameError("moved", "web-ifc recentred the file: its meshes are not where the file puts them");
  }
  if (tally("size") > 0) {
    throw new IfcFrameError("wrong scale", `web-ifc did not scale ${tally("size")} of ${samples} shapes by the file's length unit, ${u} m (${unit.name})`);
  }
  const bodiesInPlace = tally("in place");
  const bodyChecks = tally("in place", "moved", "turned");
  // Cut-down shapes alone could hide a small shift, so they need one shape that settles it.
  if (bodiesInPlace === 0 && tally("unsure") > 0) {
    throw new IfcFrameError("moved", `None of the ${tally("unsure")} cut shapes could be matched to the file's own points`);
  }
  if (bodiesInPlace < Math.ceil(bodyChecks * 0.8)) {
    throw new IfcFrameError("moved", `Only ${bodiesInPlace} of ${bodyChecks} shapes are where the file's own points put them`);
  }
  return {
    lengthUnitMetres: u,
    lengthUnitName: unit.name,
    meshToIfcMetres,
    derivation: { method: "length unit", samples, agreeing: bodiesInPlace, originChecks: 0, originsContained: 0, meshScale: u, bodyChecks, bodiesInPlace },
  };
}

function followsCurves(api: IfcApi, modelId: number): boolean {
  const next = (id: number | undefined, key: string) => (id === undefined ? undefined : refOf(field(line(api, modelId, id), key)));
  return withIds(api, modelId, WebIFC.IFCLINEARPLACEMENT, true, (ids) => {
    const n = ids.size();
    if (n > LINEAR_PLACEMENTS) return false;
    for (let i = 0; i < n; i++) {
      const curve = next(next(next(ids.get(i), "RelativePlacement"), "Location"), "BasisCurve");
      if (curve === undefined || typeName(api, modelId, curve) !== FOLLOWED_CURVE) return false;
    }
    return true;
  });
}

/** A verdict per shape looked at. `unread`: there are shapes, or may be, that it could not get to. */
function sampleBodies(api: IfcApi, modelId: number, meshToIfcMetres: Mat4, unitMetres: number): { verdicts: BodyVerdict[]; unread: boolean } {
  const verdicts: BodyVerdict[] = [];
  let unread = false;
  if (count(api, modelId, WebIFC.IFCPRODUCTDEFINITIONSHAPE) === 0) return { verdicts, unread };
  const bodies = new BodyReader(api, modelId);
  const sample = (ids: Pick<WebIFC.Vector<number>, "size" | "get">): void => {
    let read = 0;
    let entries = 0;
    for (const entry of spread(ids.size())) {
      if (verdicts.length >= CHECKED_BODIES || (bodies.loaded >= LOADED_TRIANGLES && verdicts.length >= ENOUGH_BODIES)) break;
      if (read >= CHECKED_OBJECTS || entries >= CHECKED_ENTRIES) {
        unread = true;
        break;
      }
      entries++;
      const id = ids.get(entry);
      if (NOT_SAMPLED.has(typeName(api, modelId, id))) continue;
      read++;
      const product = line(api, modelId, id);
      const placement = refOf(field(product, "ObjectPlacement"));
      if (placement === undefined || refOf(field(product, "Representation")) === undefined) continue;
      const items = directBodyItems(api, modelId, product);
      if (items.size > 0) unread = true;
      const world = multiply(scaleMat(unitMetres), mat4(api.GetWorldTransformMatrix(modelId, placement)));
      let parts: ReturnType<BodyReader["partsOf"]> | undefined;
      for (const pg of placedGeometries(api, modelId, id)) {
        if (verdicts.length >= CHECKED_BODIES) break;
        if (bodies.mesh(pg.item).triangles === 0) continue;
        parts ??= bodies.partsOf(items.size > 0 ? items : everyItem(api, modelId, product));
        verdicts.push(verdictOf(bodies, pg.item, world, multiply(meshToIfcMetres, pg.flat), parts));
      }
    }
  };
  // Building elements first; consult other products only when no element gave a shape.
  withIds(api, modelId, WebIFC.IFCELEMENT, true, sample);
  if (verdicts.length === 0) withOtherProducts(api, modelId, sample);
  return { verdicts, unread };
}

/** One shape can be placed several times in one object: any of the places it could be will do. */
function verdictOf(bodies: BodyReader, item: number, world: Mat4, toMetres: Mat4, parts: ReturnType<BodyReader["partsOf"]>): BodyVerdict {
  const places = parts.list.filter((p) => p.item === item);
  // With no place to go by, or some left out, it can't be told.
  if (places.length === 0) return "not comparable";
  if (!places.some((p) => sameSize(multiply(world, p.at), toMetres, p.mapped))) {
    if (!parts.all) return "not comparable";
    // The reader misreads some copies, so one of those is evidence like any other; a wrong unit gets them all.
    return places.every((p) => p.mapped) ? "turned" : "size";
  }
  if (parts.all && skewed(toMetres) && !places.some((p) => skewed(multiply(world, p.at)))) return "turned";
  const own = bodies.position(item);
  const facing = places.filter((p) => {
    const at = multiply(world, p.at);
    return sameDirection(at, toMetres) || sameDirection(multiply(at, own), toMetres);
  });
  // How a copy with some axes left out is turned is the reader's to decide, so it says nothing.
  if (facing.length === 0) return parts.all && places.every((p) => !p.mapped) ? "turned" : "not comparable";
  const found = new Set<BodyVerdict>();
  for (const p of facing) {
    const verdict = bodyInPlace(bodies, item, multiply(world, p.at), toMetres);
    if (verdict === "in place") return verdict;
    found.add(verdict);
  }
  if (found.has("unsure")) return "unsure";
  return found.has("not comparable") || !parts.all ? "not comparable" : "moved";
}

/**
 * Whether a mesh sits where the file writes its shape. `authored` takes the
 * item's space to metres in the file, `toMetres` the mesh's.
 */
function bodyInPlace(bodies: BodyReader, item: number, authored: Mat4, toMetres: Mat4): BodyVerdict {
  const { vertices } = bodies.mesh(item);
  const metres = uniformScale(toMetres, 1e-6);
  // A mirrored or unevenly scaled copy has no plain solid to compare with.
  if (!vertices || !metres || volume(authored) <= 0) return "not comparable";
  const solid = bodies.solidOf(item);
  if (solid === null) return "not comparable";
  if (solid.extrusion) return extrusionInPlace(solid.extrusion, vertices, authored, toMetres);
  const written = bodies.writtenPoints(item);
  if (!written) return "not comparable";
  // Compared in the mesh's own space, so its vertices need no work for each place.
  const toMesh = multiply(invertAffine(toMetres), authored);
  const near = (IN_PLACE / metres) ** 2;
  let missesLeft = Math.floor(written.few.length * 0.2);
  for (const p of written.few) {
    const [x, y, z] = apply(toMesh, ...p);
    let found = false;
    for (let i = 0; i + 5 < vertices.length && !found; i += 6) {
      found = ((vertices[i] ?? 0) - x) ** 2 + ((vertices[i + 1] ?? 0) - y) ** 2 + ((vertices[i + 2] ?? 0) - z) ** 2 <= near;
    }
    if (!found && missesLeft-- === 0) return cutBack(bodies.allPoints(item), vertices, authored, toMetres) ? "unsure" : "moved";
  }
  return "in place";
}

/** An opening takes away written corners but adds nothing outside them; a shifted mesh sticks out, unless it is much smaller. */
function cutBack(written: readonly Vec3[], vertices: Float32Array, authored: Mat4, toMetres: Mat4): boolean {
  if (written.length === 0) return true;
  const whole = boundsOf(written);
  const left = boundsOf(points(vertices, multiply(invertAffine(authored), toMetres)));
  return inside(left, whole, IN_PLACE / (uniformScale(authored, 1e-6) ?? 1));
}

/** An extrusion's mesh against its profile swept along its depth, square to the profile so a turned shape's box stays tight. */
function extrusionInPlace(extrusion: Extrusion, vertices: Float32Array, authored: Mat4, toMetres: Mat4): BodyVerdict {
  const { profile, push, position } = extrusion;
  const local = multiply(authored, position);
  const metres = uniformScale(local, 1e-6);
  if (!metres) return "not comparable";
  const whole: Bounds = {
    lo: [profile.minX + Math.min(0, push[0]), profile.minY + Math.min(0, push[1]), Math.min(0, push[2])],
    hi: [profile.maxX + Math.max(0, push[0]), profile.maxY + Math.max(0, push[1]), Math.max(0, push[2])],
  };
  const tol = IN_PLACE / metres;
  const mesh = points(vertices, multiply(invertAffine(local), toMetres));
  const { lo, hi } = boundsOf(mesh);
  if (!inside({ lo, hi }, whole, tol)) return "moved";
  const { round } = profile;
  if (round) {
    const reach = (p: Vec3) => { const t = push[2] ? p[2] / push[2] : 0; return Math.hypot(p[0] - round.x - t * push[0], p[1] - round.y - t * push[1]); };
    if (mesh.some((p) => reach(p) > round.r + tol)) return "moved";
  }
  // The reader draws a circle as a polygon inside it, whose flats stop short of the circle's own box.
  const slack = round ? round.r * 0.05 : 0;
  const reaches = ([0, 1, 2] as const).every((a) => lo[a] <= whole.lo[a] + tol + (a < 2 ? slack : 0) || hi[a] >= whole.hi[a] - tol - (a < 2 ? slack : 0));
  return reaches ? "in place" : "unsure";
}

interface Profile {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly round?: { readonly x: number; readonly y: number; readonly r: number };
}

interface Extrusion {
  readonly profile: Profile;
  readonly push: Vec3;
  readonly position: Mat4;
}

/** Reads each shape once, however many copies or objects use it. */
class BodyReader {
  /** Triangles in the meshes read so far. */
  loaded = 0;
  private readonly meshes = new Map<number, BodyMesh>();
  private readonly parts = new Map<number, { list: Part[]; all: boolean }>();
  private readonly solids = new Map<number, { extrusion?: Extrusion } | null>();
  private readonly written = new Map<number, WrittenPoints | null>();
  private readonly corners = new Map<number, Vec3[]>();

  constructor(private readonly api: IfcApi, private readonly modelId: number) {}

  mesh(item: number): BodyMesh {
    return once(this.meshes, item, () => {
      const geometry = this.api.GetGeometry(this.modelId, item);
      try {
        const size = geometry.GetVertexDataSize();
        const triangles = size > 0 ? geometry.GetIndexDataSize() / 3 : 0;
        this.loaded += triangles;
        return { triangles, vertices: triangles > COMPARED_TRIANGLES ? null : this.api.GetVertexArray(geometry.GetVertexData(), size) };
      } finally {
        geometry.delete();
      }
    });
  }

  /** Where each body item sits in the object's own space, following mapped copies. `all` is false when some were left out. */
  partsOf(items: Iterable<number>): { list: Part[]; all: boolean } {
    return joined([...items].slice(0, ITEMS_PER_OBJECT + 1).map((item) => this.partsIn(item, 0)));
  }

  private partsIn(id: number, depth: number): { list: Part[]; all: boolean } {
    if (depth > 8) return { list: [], all: false };
    return once(this.parts, id, () => {
      const type = typeName(this.api, this.modelId, id);
      if (type === "IFCMAPPEDITEM") return this.copy(line(this.api, this.modelId, id), depth);
      const shells = SHELLS[type] === undefined ? [] : refs(field(line(this.api, this.modelId, id), SHELLS[type]));
      // web-ifc names some shapes by the shell inside them.
      return { list: [id, ...shells].map((item) => ({ item, at: IDENTITY4, mapped: false })), all: true };
    });
  }

  private copy(item: unknown, depth: number): { list: Part[]; all: boolean } {
    const target = refOf(field(item, "MappingTarget"));
    const source = refOf(field(item, "MappingSource"));
    if (target === undefined || source === undefined) return { list: [], all: false };
    const { list, all } = once(this.parts, source, () => {
      const map = line(this.api, this.modelId, source);
      const origin = invertAffine(placement3d(this.api, this.modelId, refOf(field(map, "MappingOrigin"))));
      const drawn = refOf(field(map, "MappedRepresentation"));
      if (drawn === undefined) return { list: [], all: false };
      const items = refs(field(line(this.api, this.modelId, drawn), "Items"));
      const inner = joined(items.slice(0, ITEMS_PER_OBJECT + 1).map((next) => this.partsIn(next, depth + 1)));
      return { list: inner.list.map((p) => ({ ...p, at: multiply(origin, p.at) })), all: inner.all };
    });
    const to = copyMatrix(this.api, this.modelId, target);
    return { list: list.map((p) => ({ item: p.item, at: multiply(to, p.at), mapped: true })), all };
  }

  /** A shape's own Position, which the reader folds into its mesh for some kinds. */
  position(item: number): Mat4 {
    if (/FACESET|BREP|SHELL|MODEL/.test(typeName(this.api, this.modelId, item))) return IDENTITY4;
    return placement3d(this.api, this.modelId, refOf(field(line(this.api, this.modelId, item), "Position")));
  }

  /** The whole solid a shape is cut from: a clip only takes material away. Null when it can't be compared. */
  solidOf(item: number): { extrusion?: Extrusion } | null {
    return once(this.solids, item, () => {
      let solid = item;
      for (let depth = 0; depth < 20 && /^IFCBOOLEAN(CLIPPING)?RESULT$/.test(typeName(this.api, this.modelId, solid)); depth++) {
        const clip = line(this.api, this.modelId, solid);
        const first = refOf(field(clip, "FirstOperand"));
        if (first === undefined || enumToken(field(clip, "Operator")) === "UNION") return null;
        solid = first;
      }
      if (typeName(this.api, this.modelId, solid) !== "IFCEXTRUDEDAREASOLID") return solid === item ? {} : null;
      const drawn = line(this.api, this.modelId, solid);
      const profile = profileBounds(this.api, this.modelId, refOf(field(drawn, "SweptArea")));
      const along = direction(this.api, this.modelId, refOf(field(drawn, "ExtrudedDirection")));
      const depth = numberOf(field(drawn, "Depth"));
      const length = along ? Math.hypot(...along) : 0;
      if (!profile || !along || depth === undefined || !(length > 0)) return null;
      const push: Vec3 = [(along[0] / length) * depth, (along[1] / length) * depth, (along[2] / length) * depth];
      return { extrusion: { profile, push, position: placement3d(this.api, this.modelId, refOf(field(drawn, "Position"))) } };
    });
  }

  /** The points a faceted or triangulated shape is written with. */
  writtenPoints(item: number): WrittenPoints | null {
    return once(this.written, item, () => {
      const read = writtenPoints(this.api, this.modelId, item);
      return read && read.few.length > 0 ? read : null;
    });
  }

  allPoints(item: number): Vec3[] {
    return once(this.corners, item, () => this.writtenPoints(item)?.all() ?? []);
  }
}

/** Kinds whose mesh can carry the id of a shell inside them, and where that shell is. */
const SHELLS: Readonly<Record<string, string>> = {
  IFCFACETEDBREP: "Outer",
  IFCFACETEDBREPWITHVOIDS: "Outer",
  IFCADVANCEDBREP: "Outer",
  IFCADVANCEDBREPWITHVOIDS: "Outer",
  IFCSHELLBASEDSURFACEMODEL: "SbsmBoundary",
  IFCFACEBASEDSURFACEMODEL: "FbsmFaces",
};

function joined(found: readonly { list: Part[]; all: boolean }[]): { list: Part[]; all: boolean } {
  const list = found.flatMap((f) => f.list);
  return { list: list.slice(0, ITEMS_PER_OBJECT), all: list.length <= ITEMS_PER_OBJECT && found.every((f) => f.all) };
}

function once<T>(known: Map<number, T>, id: number, read: () => T): T {
  const had = known.get(id);
  if (had !== undefined) return had;
  const value = read();
  known.set(id, value);
  return value;
}

/** A mapped copy's matrix as IFC defines it, mirrored and uneven ones included. */
function copyMatrix(api: IfcApi, modelId: number, id: number): Mat4 {
  const operator = line(api, modelId, id);
  const axis = (key: string, otherwise: Vec3) => direction(api, modelId, refOf(field(operator, key))) ?? otherwise;
  const unitOf = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  const without = (v: Vec3, n: Vec3): Vec3 => { const d = v[0] * n[0] + v[1] * n[1] + v[2] * n[2]; return [v[0] - d * n[0], v[1] - d * n[1], v[2] - d * n[2]]; };
  const z = unitOf(axis("Axis3", [0, 0, 1]));
  const x = unitOf(without(axis("Axis1", [1, 0, 0]), z));
  const y = unitOf(without(without(axis("Axis2", [0, 1, 0]), z), x));
  const s = numberOf(field(operator, "Scale")) ?? 1;
  const [sy, sz] = [numberOf(field(operator, "Scale2")) ?? s, numberOf(field(operator, "Scale3")) ?? s];
  const o = point(api, modelId, refOf(field(operator, "LocalOrigin")));
  return [x[0] * s, x[1] * s, x[2] * s, 0, y[0] * sy, y[1] * sy, y[2] * sy, 0, z[0] * sz, z[1] * sz, z[2] * sz, 0, o[0], o[1], o[2], 1];
}

/** The signed volume of a unit cube once placed: negative when mirrored. */
function volume(m: Mat4): number {
  const [a = 0, b = 0, c = 0, , d = 0, e = 0, f = 0, , g = 0, h = 0, i = 0] = m;
  return a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
}

/** Whether a matrix leans or flattens a square shape, beyond what axes written with a few decimals do. */
function skewed(m: Mat4): boolean {
  const [x, y, z] = [0, 4, 8].map((c) => [m[c] ?? 0, m[c + 1] ?? 0, m[c + 2] ?? 0] as const);
  const lean = (a: Vec3 = [0, 0, 0], b: Vec3 = [0, 0, 0]) => Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b));
  return ![lean(x, y), lean(y, z), lean(z, x)].every((l) => l < 1e-3);
}

/** Copies get room for the ways a reader can take left-out axes; a wrong length unit is out by far more. */
function sameSize(authored: Mat4, mesh: Mat4, copy = false): boolean {
  const ratio = Math.cbrt(Math.abs(volume(mesh)) / Math.abs(volume(authored)));
  return copy ? ratio > 1 / 1.5 && ratio < 1.5 : Math.abs(ratio - 1) < 1e-6;
}

function sameDirection(authored: Mat4, mesh: Mat4): boolean {
  const size = Math.max(...authored.slice(0, 11).map(Math.abs));
  return [0, 1, 2, 4, 5, 6, 8, 9, 10].every((i) => Math.abs((authored[i] ?? 0) - (mesh[i] ?? 0)) <= 1e-6 * size);
}

interface Bounds {
  readonly lo: Vec3;
  readonly hi: Vec3;
}

function boundsOf(all: readonly Vec3[]): Bounds {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity];
  const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const p of all) for (const a of [0, 1, 2] as const) {
    lo[a] = Math.min(lo[a], p[a]);
    hi[a] = Math.max(hi[a], p[a]);
  }
  return { lo, hi };
}

const inside = (part: Bounds, whole: Bounds, tol: number) => ([0, 1, 2] as const).every((a) => part.lo[a] >= whole.lo[a] - tol && part.hi[a] <= whole.hi[a] + tol);

function points(vertices: Float32Array, m: Mat4): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i + 5 < vertices.length; i += 6) out.push(apply(m, vertices[i] ?? 0, vertices[i + 1] ?? 0, vertices[i + 2] ?? 0));
  return out;
}

/** A profile's extent in its own plane, raw units, for the kinds that say it outright; null for the rest. */
function profileBounds(api: IfcApi, modelId: number, id: number | undefined): Profile | null {
  if (id === undefined) return null;
  const profile = line(api, modelId, id);
  const type = typeName(api, modelId, id);
  const at = (corners: readonly (readonly [number, number])[]) => {
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  };
  if (type === "IFCRECTANGLEPROFILEDEF" || type === "IFCROUNDEDRECTANGLEPROFILEDEF" || type === "IFCRECTANGLEHOLLOWPROFILEDEF") {
    const x = (numberOf(field(profile, "XDim")) ?? NaN) / 2;
    const y = (numberOf(field(profile, "YDim")) ?? NaN) / 2;
    if (!(x > 0) || !(y > 0)) return null;
    const m = placement3d(api, modelId, refOf(field(profile, "Position")));
    return at(([[-x, -y], [x, -y], [x, y], [-x, y]] as const).map(([px, py]) => {
      const p = apply(m, px, py, 0);
      return [p[0], p[1]];
    }));
  }
  if (type === "IFCCIRCLEPROFILEDEF" || type === "IFCCIRCLEHOLLOWPROFILEDEF") {
    const r = numberOf(field(profile, "Radius")) ?? NaN;
    if (!(r > 0)) return null;
    const c = apply(placement3d(api, modelId, refOf(field(profile, "Position"))), 0, 0, 0);
    return { ...at([[c[0] - r, c[1] - r], [c[0] + r, c[1] + r]]), round: { x: c[0], y: c[1], r } };
  }
  if (type === "IFCARBITRARYCLOSEDPROFILEDEF" || type === "IFCARBITRARYPROFILEDEFWITHVOIDS") {
    const curve = refOf(field(profile, "OuterCurve"));
    if (curve === undefined || typeName(api, modelId, curve) !== "IFCPOLYLINE") return null;
    const corners = listOf(field(line(api, modelId, curve), "Points")).map((p) => point(api, modelId, refOf(p)));
    return corners.length > 2 ? at(corners.map((p) => [p[0], p[1]])) : null;
  }
  return null;
}

const few = <T>(all: readonly T[], n: number): T[] => all.filter((_, i) => i % Math.max(1, Math.ceil(all.length / n)) === 0);

/** Up to a dozen points from across a shape, and all of them, which cost more to read. */
interface WrittenPoints {
  readonly few: readonly Vec3[];
  readonly all: () => Vec3[];
}

function writtenPoints(api: IfcApi, modelId: number, item: number): WrittenPoints | null {
  const type = typeName(api, modelId, item);
  if (type === "IFCTRIANGULATEDFACESET" || type === "IFCPOLYGONALFACESET") {
    const shape = line(api, modelId, item);
    const list = refOf(field(shape, "Coordinates"));
    if (list === undefined || listOf(field(shape, "PnIndex")).length > 0) return null;
    const coords = listOf(field(line(api, modelId, list), "CoordList"));
    const corners = type === "IFCTRIANGULATEDFACESET"
      ? few(listOf(field(shape, "CoordIndex")), 12).map((t) => listOf(t)[0])
      : few(refs(field(shape, "Faces")), 12).map((face) => listOf(field(line(api, modelId, face), "CoordIndex"))[0]);
    const written = (raw: unknown): Vec3[] => {
      const [x, y, z] = listOf(raw).map(numberOf);
      return x === undefined || y === undefined || z === undefined ? [] : [[x, y, z]];
    };
    return { few: corners.flatMap((corner) => written(coords[(numberOf(corner) ?? 0) - 1])), all: () => coords.flatMap(written) };
  }
  if (!["IFCFACETEDBREP", "IFCFACETEDBREPWITHVOIDS", "IFCCLOSEDSHELL", "IFCOPENSHELL", "IFCCONNECTEDFACESET"].includes(type)) return null;
  const shell = type.startsWith("IFCFACETEDBREP") ? refOf(field(line(api, modelId, item), "Outer")) : item;
  const faces = shell === undefined ? [] : refs(field(line(api, modelId, shell), "CfsFaces"));
  const cornersOf = (face: number): Vec3[] => {
    if (typeName(api, modelId, face) !== "IFCFACE") return [];
    const [bound] = refs(field(line(api, modelId, face), "Bounds"));
    const loop = bound === undefined ? undefined : refOf(field(line(api, modelId, bound), "Bound"));
    if (loop === undefined || typeName(api, modelId, loop) !== "IFCPOLYLOOP") return [];
    return refs(field(line(api, modelId, loop), "Polygon")).map((p) => point(api, modelId, p));
  };
  return { few: few(faces, 12).flatMap((face) => cornersOf(face).slice(0, 1)), all: () => faces.flatMap(cornersOf) };
}

/** One object's first meshes: the drawn shape each came from, and its matrix. */
function placedGeometries(api: IfcApi, modelId: number, id: number): { item: number; flat: Mat4 }[] {
  const { geometries } = api.GetFlatMesh(modelId, id);
  try {
    return Array.from({ length: Math.min(geometries.size(), CHECKED_PER_OBJECT) }, (_, i) => {
      const pg = geometries.get(i);
      return { item: pg.geometryExpressID, flat: mat4(pg.flatTransformation) };
    });
  } finally {
    free(geometries);
  }
}

/** Every item an object is drawn with, for one that names no Body. */
function everyItem(api: IfcApi, modelId: number, product: unknown): number[] {
  const shape = refOf(field(product, "Representation"));
  if (shape === undefined) return [];
  return refs(field(line(api, modelId, shape), "Representations")).flatMap((rep) => refs(field(line(api, modelId, rep), "Items")));
}

const refs = (value: unknown): number[] => (Array.isArray(value) ? value : [value]).flatMap((v) => refOf(v) ?? []);

/** web-ifc's lists live in its own memory until deleted, though its types don't say so. */
function free(list: unknown): void {
  const release = field(list, "delete");
  if (typeof release === "function") Reflect.apply(release, list, []);
}

function withIds<T>(api: IfcApi, modelId: number, type: number, inherited: boolean, use: (ids: WebIFC.Vector<number>) => T): T {
  const ids = api.GetLineIDsWithType(modelId, type, inherited);
  try {
    return use(ids);
  } finally {
    free(ids);
  }
}

const count = (api: IfcApi, modelId: number, type: number) => withIds(api, modelId, type, false, (ids) => ids.size());

/** Read the other product classes in web-ifc's schema order. Excluding element
 * classes here keeps even a site behind a million empty elements reachable
 * without copying all the file's product ids into JS to subtract the elements. */
function withOtherProducts(api: IfcApi, modelId: number, use: (ids: Pick<WebIFC.Vector<number>, "size" | "get">) => void): void {
  const schema = api.GetModelSchema(modelId).toUpperCase();
  const index = WebIFC.SchemaNames.findIndex((names) => names?.includes(schema));
  const types = field(WebIFC.InheritanceDef, String(index));
  const children = (type: number) => listOf(field(types, String(type))).filter((id): id is number => typeof id === "number");
  const elements = new Set([WebIFC.IFCELEMENT, ...children(WebIFC.IFCELEMENT)]);
  const products = children(WebIFC.IFCPRODUCT);
  if (products.length === 0 || elements.size === 1) throw new IfcFrameError("no geometry", "No product classes for this IFC schema");
  const lists: { ids: WebIFC.Vector<number>; end: number }[] = [];
  try {
    let size = 0;
    for (const type of [WebIFC.IFCPRODUCT, ...products]) {
      if (elements.has(type)) continue;
      const ids = api.GetLineIDsWithType(modelId, type, false);
      const part = { ids, end: size };
      lists.push(part);
      size += ids.size();
      part.end = size;
    }
    use({
      size: () => size,
      get(i) {
        let from = 0;
        for (const { ids, end } of lists) {
          if (i < end) return ids.get(i - from);
          from = end;
        }
        throw new RangeError("Missing IFC product");
      },
    });
  } finally {
    for (const { ids } of lists) free(ids);
  }
}

/** Evenly spread first: a file lists one kind after another, so its first objects are all alike. */
function* spread(size: number): Generator<number> {
  const step = Math.max(1, Math.floor(size / CHECKED_BODIES));
  for (let from = 0; from < step; from++) for (let i = from; i < size; i += step) yield i;
}
