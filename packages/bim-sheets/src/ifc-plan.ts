/**
 * IFC -> plan background: cut and project a linked IFC at a storey's cut height
 * into ReferencePlan linework (host model frame, millimetres) with web-ifc on Node.
 *
 * Coordinate composition is derived from what the parser actually returns, not
 * assumed (MutinyBIM transform contract):
 *   - meshes: web-ifc bakes unit scale and its Z-up -> Y-up turn into each
 *     geometry's flatTransformation. deriveModelFrame() measures that matrix
 *     against the raw placements and inverts it exactly once.
 *   - 2D plan symbols (FootPrint curves): raw project units, placed by the
 *     element's raw world placement, then scaled by the file's length unit once.
 *   - link placement (IFC -> host IFC, metres) is applied once, last.
 * No recentering: models open with COORDINATE_TO_ORIGIN false and the
 * derivation refuses a translation in the mesh normalisation.
 *   - a file with no object that measurement can use is placed from its length
 *     unit instead, then checked against its own shapes (unitFrame).
 */
import { createHash } from "node:crypto";
import * as WebIFC from "web-ifc";
import {
  convexHullCcw,
  linkedPlanPlacement,
  type LinkedPlanDisplay,
  type LinkedPlanLocalBoundsMm,
  type LinkedPlanRange,
  type LinkedPlanRule,
  type LinkedPlanSymbolInput,
  type LinkedSurfaceElement,
  type LinkedSurfaceSource,
  type ReferenceDiscipline,
  type ReferenceLabel,
  type ReferenceLayer,
  type ReferencePlan,
  seenCut,
} from "@permitzip/bim-kernel";
import {
  IDENTITY4,
  apply,
  arcThrough,
  cutTriangle,
  invertAffine,
  mat4,
  maxAbsDiff,
  mergeCollinear,
  multiply,
  scaleMat,
  splitSharedBoundaries,
  uniformScale,
  upFacingOutline,
  type Mat4,
  type Vec3,
} from "./plan-geometry";
import { LinkedHiddenLines, closedLoops, facingOutline3d, normalZ, symbolDepth } from "./linked-hidden-lines";

export type IfcApi = WebIFC.IfcAPI;
export { fromRowMajor, IDENTITY4 } from "./plan-geometry";

/** Element types sampled to measure web-ifc's mesh normalisation (unmapped bodies first). */
const FRAME_SAMPLE_TYPES = [WebIFC.IFCWALL, WebIFC.IFCSLAB, WebIFC.IFCPIPESEGMENT, WebIFC.IFCDUCTSEGMENT, WebIFC.IFCCOLUMN];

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
  | "moved";

/** The reader's meshes can't be placed with certainty, so nothing of the file is drawn. */
export class IfcFrameError extends Error {
  constructor(readonly reason: IfcFrameReason, message: string) {
    super(message);
    this.name = "IfcFrameError";
  }
}

/** Reasons that say today's measurement had nothing sound to go on, not that anything is wrong. */
const UNSETTLED: ReadonlySet<IfcFrameReason> = new Set<IfcFrameReason>(["no geometry", "no extrusion origins", "origins outside meshes"]);

export interface StoreyLevel {
  readonly name: string;
  /** Storey elevation in IFC project space, metres (from its composed placement). */
  readonly elevationMetres: number;
  /** Storey elevation relative to its parent placement (IfcBuilding / IfcSite), metres. */
  readonly localElevationMetres: number;
  /** IfcBuildingStorey.Elevation x length unit, metres (cross-check). */
  readonly attributeElevationMetres: number | null;
}

export interface PlanCutOptions {
  readonly id: string;
  readonly file: string;
  readonly bytes: Uint8Array;
  readonly discipline: ReferenceDiscipline;
  /** IFC -> host IFC, column-major, metres, Z-up. Identity for the host model itself. */
  readonly ifcToHostMetres: Mat4;
  readonly storeyName: string;
  readonly cutAboveLevelMm: number;
  /** Max chord error when tessellating plan-symbol arcs, mm. */
  readonly chordErrorMm?: number;
  /** Remove linework hidden under nearer elements (a chair under a table). Default true. */
  readonly hiddenLines?: boolean;
  /** Leave out furniture, fixtures and other non-cut elements smaller than this across in plan, mm. Default 0 (keep all). */
  readonly minObjectMm?: number;
  /** The lowest height the view shows, mm above the level (its bottom less its depth). Default: 10 mm below the level. */
  readonly lowestAboveLevelMm?: number;
  /** The highest height the view shows, mm above the level (its top). Default: no limit. */
  readonly topAboveLevelMm?: number;
  /** How each IFC category shows in plan, from the add-ons (`linkedPlanDisplay`). A category with no rule is not drawn. */
  readonly display: LinkedPlanDisplay;
  /** A ceiling plan: looking up from the cut. */
  readonly lookingUp?: boolean;
  /** Ceiling plans: also draw categories visible below the cut (doors, swings, fixtures, casework) as a floor underlay. */
  readonly underlayBelow?: boolean;
  /** The view's detail level. Default medium. */
  readonly detail?: "coarse" | "medium" | "fine";
  /** IFC GlobalIds of elements the view hides one by one (`ReferenceDisplay.hiddenElements`): left out with their parts, before the cut merges linework. */
  readonly skipGlobalIds?: readonly string[];
}

export interface PlanCutStats {
  readonly elementsWithGeometry: number;
  readonly cut: number;
  readonly beyond: number;
  readonly symbols: number;
  readonly above: number;
  readonly belowLevel: number;
  /** In the view range, but its category's rule doesn't draw it there (a slab the cut passes through, a door in a ceiling plan). */
  readonly notShownThere: number;
  readonly otherCategory: number;
  readonly symbolFallbacks: number;
  /** Elements left out as smaller than `minObjectMm`. */
  readonly small: number;
  /** Stretches of linework removed because a nearer element covers them. */
  readonly hiddenStretches: number;
  readonly occluders: number;
  readonly unsupportedCurves: Readonly<Record<string, number>>;
  readonly segmentsRaw: number;
  readonly segmentsMerged: number;
  readonly byLayer: Readonly<Record<string, number>>;
  readonly ms: { readonly frame: number; readonly stream: number; readonly symbols: number; readonly hidden: number; readonly merge: number; readonly total: number };
}

export interface PlanCutResult {
  /** Same exterior segments as the drawing, ready for the script host's linkedSurfaces provider. */
  readonly wallSource: LinkedSurfaceSource;
  readonly plan: ReferencePlan;
  readonly stats: PlanCutStats;
  readonly frame: IfcModelFrame;
  readonly level: StoreyLevel;
}

// ---------------------------------------------------------------------------
// Typed access to web-ifc lines (GetLine returns untyped objects).

function field(line: unknown, key: string): unknown {
  if (typeof line !== "object" || line === null || !(key in line)) return undefined;
  return Reflect.get(line, key);
}

function refOf(value: unknown): number | undefined {
  const v = field(value, "value");
  return field(value, "type") === 5 && typeof v === "number" ? v : undefined;
}

function numberOf(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  const v = field(value, "value");
  if (typeof v === "number") return v;
  const rep = field(value, "_representationValue");
  if (typeof rep === "number") return rep;
  const internal = field(value, "_internalValue");
  if (typeof internal === "string") {
    const n = Number(internal);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function stringOf(value: unknown): string | undefined {
  const v = field(value, "value");
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function line(api: IfcApi, modelId: number, id: number): unknown {
  const l: unknown = api.GetLine(modelId, id);
  return l;
}

function typeName(api: IfcApi, modelId: number, id: number): string {
  const code: unknown = api.GetLineType(modelId, id);
  if (typeof code !== "number" || !Number.isInteger(code)) throw new Error(`Invalid IFC type code for line #${id}.`);
  return api.GetNameFromTypeCode(code).toUpperCase();
}

/**
 * The express ids a view hides one by one: each GlobalId's element and the
 * parts it is made of (IfcRelAggregates, nested). Null when it hides none, so
 * the cut does no lookup. Layers merge linework across elements, so this has
 * to happen before the cut, not on the finished plan.
 */
export function skippedExpressIds(api: IfcApi, modelId: number, globalIds: readonly string[] | undefined): ReadonlySet<number> | null {
  if (!globalIds || globalIds.length === 0) return null;
  const out = new Set<number>();
  for (const globalId of globalIds) {
    const id = api.GetExpressIdFromGuid(modelId, globalId);
    if (typeof id === "number") out.add(id);
  }
  if (out.size === 0) return out;
  const parts = new Map<number, number[]>();
  const rels = api.GetLineIDsWithType(modelId, WebIFC.IFCRELAGGREGATES);
  for (let i = 0; i < rels.size(); i++) {
    const rel = line(api, modelId, rels.get(i));
    const whole = refOf(field(rel, "RelatingObject"));
    if (whole === undefined) continue;
    const children = parts.get(whole) ?? [];
    for (const related of listOf(field(rel, "RelatedObjects"))) {
      const part = refOf(related);
      if (part !== undefined) children.push(part);
    }
    parts.set(whole, children);
  }
  // Set iteration visits newly added descendants once, even for cyclic input.
  for (const whole of out) for (const part of parts.get(whole) ?? []) out.add(part);
  return out;
}

// ---------------------------------------------------------------------------
// Units and frame derivation.

const SI_PREFIX: Record<string, number> = { MILLI: 1e-3, CENTI: 1e-2, DECI: 1e-1, KILO: 1e3 };

export function lengthUnit(api: IfcApi, modelId: number): { metres: number; name: string } {
  const assignments = api.GetLineIDsWithType(modelId, WebIFC.IFCUNITASSIGNMENT);
  if (assignments.size() !== 1) throw new Error(`Expected one IfcUnitAssignment, found ${assignments.size()}`);
  const ua = line(api, modelId, assignments.get(0));
  for (const u of listOf(field(ua, "Units"))) {
    const id = refOf(u);
    if (id === undefined) continue;
    const unit = line(api, modelId, id);
    if (field(field(unit, "UnitType"), "value") !== "LENGTHUNIT") continue;
    const t = typeName(api, modelId, id);
    if (t === "IFCSIUNIT") return { metres: siFactor(unit), name: `${String(field(field(unit, "Prefix"), "value") ?? "")}METRE` };
    if (t === "IFCCONVERSIONBASEDUNIT") {
      const mwuId = refOf(field(unit, "ConversionFactor"));
      if (mwuId === undefined) throw new Error("Conversion-based length unit has no factor");
      const mwu = line(api, modelId, mwuId);
      const value = numberOf(field(mwu, "ValueComponent"));
      const baseId = refOf(field(mwu, "UnitComponent"));
      if (value === undefined || baseId === undefined) throw new Error("Conversion-based length unit is incomplete");
      return { metres: value * siFactor(line(api, modelId, baseId)), name: stringOf(field(unit, "Name")) ?? "conversion-based" };
    }
    throw new Error(`Unsupported length unit entity ${t}`);
  }
  throw new Error("IFC declares no length unit");
}

function siFactor(unit: unknown): number {
  if (field(field(unit, "Name"), "value") !== "METRE") throw new Error("SI length unit is not METRE");
  const prefix = field(field(unit, "Prefix"), "value");
  return typeof prefix === "string" ? (SI_PREFIX[prefix] ?? Number.NaN) : 1;
}

/** Multiplier converting IFC PLANEANGLEUNIT parameter values (e.g. IFCTRIMMEDCURVE on IFCCIRCLE) to radians. */
function planeAngleUnitRadians(api: IfcApi, modelId: number): number {
  const assignments = api.GetLineIDsWithType(modelId, WebIFC.IFCUNITASSIGNMENT);
  if (assignments.size() < 1) return 1;
  const ua = line(api, modelId, assignments.get(0));
  for (const u of listOf(field(ua, "Units"))) {
    const id = refOf(u);
    if (id === undefined) continue;
    const unit = line(api, modelId, id);
    if (field(field(unit, "UnitType"), "value") !== "PLANEANGLEUNIT") continue;
    const t = typeName(api, modelId, id);
    if (t === "IFCSIUNIT") return 1;
    if (t === "IFCCONVERSIONBASEDUNIT") {
      const mwuId = refOf(field(unit, "ConversionFactor"));
      if (mwuId !== undefined) {
        const value = numberOf(field(line(api, modelId, mwuId), "ValueComponent"));
        if (value !== undefined && value > 0) return value;
      }
      const name = stringOf(field(unit, "Name"))?.toUpperCase() ?? "";
      if (name.includes("DEG")) return Math.PI / 180;
    }
  }
  return 1;
}

function directBodyItems(api: IfcApi, modelId: number, product: unknown): Set<number> {
  const result = new Set<number>();
  const shape = refOf(field(product, "Representation"));
  if (shape === undefined) return result;
  for (const r of listOf(field(line(api, modelId, shape), "Representations"))) {
    const id = refOf(r);
    if (id === undefined) continue;
    const rep = line(api, modelId, id);
    if (stringOf(field(rep, "RepresentationIdentifier"))?.toLowerCase() !== "body") continue;
    for (const item of listOf(field(rep, "Items"))) {
      const entity = refOf(item);
      if (entity !== undefined) result.add(entity);
    }
  }
  return result;
}

/**
 * Measure web-ifc's mesh normalisation N (raw IFC units, Z-up -> metres, Y-up).
 *
 * flatTransformation = N x object placement x item placement x an internal
 * per-mesh re-centring offset (pure translation, not in the IFC). So the
 * linear part of flatTransformation x inverse(authored placement) is N's linear
 * part for every body: require most bodies to agree, and its uniform scale to
 * equal the file's length unit. N's translation is then proven zero: each
 * extrusion's authored origin must land inside its own mesh, mapped back.
 *
 * A file without such objects, or whose profiles are drawn away from their
 * extrusion origins, falls back to unitFrame.
 */
export function deriveModelFrame(api: IfcApi, modelId: number): IfcModelFrame {
  try {
    return measuredFrame(api, modelId);
  } catch (error) {
    if (!(error instanceof IfcFrameError) || !UNSETTLED.has(error.reason)) throw error;
    return unitFrame(api, modelId);
  }
}

function measuredFrame(api: IfcApi, modelId: number): IfcModelFrame {
  const unit = lengthUnit(api, modelId);
  interface Sample {
    readonly linear: Mat4;
    readonly flat: Mat4;
    readonly geometryId: number;
    /** Authored extrusion origin, raw units, IFC space; null for other bodies. */
    readonly origin: Vec3 | null;
  }
  const samples: Sample[] = [];
  const sampleType = (type: number, limit: number, directOnly = false): void => {
    // Include products such as IfcWallStandardCase. web-ifc defaults to exact class matches.
    const ids = api.GetLineIDsWithType(modelId, type, true);
    const count = directOnly ? Math.min(ids.size(), 60) : ids.size();
    for (let i = 0; i < count && samples.length < limit; i++) {
      const id = ids.get(i);
      const product = line(api, modelId, id);
      const placement = refOf(field(product, "ObjectPlacement"));
      if (placement === undefined) continue;
      const body = directOnly ? directBodyItems(api, modelId, product) : undefined;
      if (body?.size === 0) continue;
      const world = mat4(api.GetWorldTransformMatrix(modelId, placement));
      const mesh = api.GetFlatMesh(modelId, id);
      for (let g = 0; g < mesh.geometries.size() && samples.length < limit; g++) {
        const pg = mesh.geometries.get(g);
        const item = pg.geometryExpressID;
        const isExtrusion = typeName(api, modelId, item) === "IFCEXTRUDEDAREASOLID";
        if (body && (!isExtrusion || !body.has(item))) continue;
        const authored = isExtrusion ? multiply(world, placement3d(api, modelId, refOf(field(line(api, modelId, item), "Position")))) : world;
        const flat = mat4(pg.flatTransformation);
        const k = multiply(flat, invertAffine(authored));
        samples.push({ linear: [...k.slice(0, 12), 0, 0, 0, 1], flat, geometryId: item, origin: isExtrusion ? apply(authored, 0, 0, 0) : null });
      }
    }
  };
  for (const type of FRAME_SAMPLE_TYPES) sampleType(type, 60);
  // A clipped wall can have no direct extrusion to verify its translation.
  // Only direct body extrusions are safe controls here. Mapped symbols have
  // additional transforms that the product placement alone cannot explain.
  if (!samples.some((s) => s.origin !== null)) {
    const limit = samples.length + 60;
    for (const type of [WebIFC.IFCDOOR, WebIFC.IFCWINDOW]) sampleType(type, limit, true);
  }
  if (!samples.length) throw new IfcFrameError("no geometry", "No placed element geometry to derive the mesh frame from");
  let best: Mat4 = samples[0]?.linear ?? [];
  let bestCount = 0;
  for (const s of samples) {
    const count = samples.filter((o) => maxAbsDiff(o.linear, s.linear) < 1e-9).length;
    if (count > bestCount) {
      best = s.linear;
      bestCount = count;
    }
  }
  if (bestCount < Math.ceil(samples.length * 0.8)) {
    throw new IfcFrameError("inconsistent directions", `Mesh normalisation is not consistent: ${bestCount}/${samples.length} body geometries agree`);
  }
  const meshScale = uniformScale(best);
  if (meshScale === null) throw new IfcFrameError("uneven scale", "web-ifc mesh normalisation is not a uniform scale + rotation");
  if (Math.abs(meshScale - unit.metres) > 1e-9 * unit.metres) {
    throw new IfcFrameError("wrong scale", `web-ifc scaled meshes by ${meshScale}, but the file's length unit is ${unit.metres} m (${unit.name})`);
  }
  const meshToIfcMetres = multiply(scaleMat(unit.metres), invertAffine(best));

  // Zero translation: authored extrusion origins sit inside their own mapped-back meshes.
  const withOrigin = samples.filter((s) => s.origin !== null && maxAbsDiff(s.linear, best) < 1e-9);
  let contained = 0;
  for (const s of withOrigin) {
    const geom = api.GetGeometry(modelId, s.geometryId);
    const v = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
    const m = multiply(meshToIfcMetres, s.flat);
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 5 < v.length; i += 6) {
      const p = apply(m, v[i] ?? 0, v[i + 1] ?? 0, v[i + 2] ?? 0);
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a] ?? 0, p[a] ?? 0);
        hi[a] = Math.max(hi[a] ?? 0, p[a] ?? 0);
      }
    }
    geom.delete();
    const o = s.origin ?? [0, 0, 0];
    const tol = 0.005;
    if ([0, 1, 2].every((a) => (o[a] ?? 0) * unit.metres >= (lo[a] ?? 0) - tol && (o[a] ?? 0) * unit.metres <= (hi[a] ?? 0) + tol)) contained += 1;
  }
  if (!withOrigin.length) throw new IfcFrameError("no extrusion origins", "No direct extrusion origins to verify the linked IFC mesh placement");
  if (contained < Math.ceil(withOrigin.length * 0.8)) {
    throw new IfcFrameError("origins outside meshes", `Mesh positions do not match authored placements (${contained}/${withOrigin.length} extrusion origins inside their meshes): a recentering or unit is being applied`);
  }
  return {
    lengthUnitMetres: unit.metres,
    lengthUnitName: unit.name,
    meshToIfcMetres,
    derivation: { method: "measured", samples: samples.length, agreeing: bestCount, originChecks: withOrigin.length, originsContained: contained, meshScale },
  };
}

/** Shapes the fallback looks at, spread over the file, and the most from one object. */
const CHECKED_BODIES = 60;
const CHECKED_PER_OBJECT = 4;
/** Objects it reads to find them, and body items it follows in one object. */
const CHECKED_OBJECTS = 2000;
/** Entries it passes over to find those: an opening costs a type lookup though it is never read. */
const CHECKED_ENTRIES = 50_000;
const ITEMS_PER_OBJECT = 200;
/** How far a mesh may sit from the file's own points, metres. */
const IN_PLACE = 0.005;

/** Kinds that are never drawn or have no body: reading them would use up the sample. */
const NOT_SAMPLED = new Set(["IFCDISTRIBUTIONPORT", "IFCOPENINGELEMENT", "IFCSPACE", "IFCANNOTATION", "IFCGRID", "IFCVIRTUALELEMENT"]);

/**
 * The frame for a file measuredFrame can't settle. Files open without
 * recentring, so web-ifc's normalisation is always the length unit and one
 * fixed turn (x, z, -y), with no shift. That is assumed here, then checked: the
 * reader must report no recentring, and at least 80% of the shapes that can be
 * compared must sit where the file's own points put them. A shape that can't be
 * compared proves nothing either way.
 */
function unitFrame(api: IfcApi, modelId: number): IfcModelFrame {
  const unit = lengthUnit(api, modelId);
  const u = unit.metres;
  const meshToIfcMetres = multiply(scaleMat(u), invertAffine([u, 0, 0, 0, 0, 0, -u, 0, 0, u, 0, 0, 0, 0, 0, 1]));
  const rawToMetres = scaleMat(u);
  let samples = 0;
  let bodyChecks = 0;
  let bodiesInPlace = 0;
  let unsure = 0;
  let withBody = 0;
  let read = 0;
  let entries = 0;
  let gaveUp = false;
  for (const id of sampledProducts(api, modelId, () => samples > 0)) {
    if (samples >= CHECKED_BODIES) break;
    if (read >= CHECKED_OBJECTS || entries >= CHECKED_ENTRIES) {
      gaveUp = true;
      break;
    }
    entries++;
    if (NOT_SAMPLED.has(typeName(api, modelId, id))) continue;
    read++;
    const product = line(api, modelId, id);
    const placement = refOf(field(product, "ObjectPlacement"));
    if (placement === undefined || refOf(field(product, "Representation")) === undefined) continue;
    if (directBodyItems(api, modelId, product).size > 0) withBody++;
    const mesh = api.GetFlatMesh(modelId, id);
    const size = Math.min(mesh.geometries.size(), CHECKED_PER_OBJECT);
    if (size === 0) continue;
    const world = multiply(rawToMetres, mat4(api.GetWorldTransformMatrix(modelId, placement)));
    const items = bodyItemPlacements(api, modelId, product);
    for (let g = 0; g < size && samples < CHECKED_BODIES; g++) {
      const pg = mesh.geometries.get(g);
      if (!hasVertices(api, modelId, pg.geometryExpressID)) continue;
      samples++;
      const placed = items.get(pg.geometryExpressID);
      if (!placed) continue;
      const toMetres = multiply(meshToIfcMetres, mat4(pg.flatTransformation));
      // One shape can be placed several times in one object: any of its places will do.
      const verdicts = new Set<BodyVerdict>();
      for (const at of placed) {
        verdicts.add(bodyInPlace(api, modelId, pg.geometryExpressID, multiply(world, at), toMetres));
        if (verdicts.has("in place")) break;
      }
      if (verdicts.has("in place")) bodiesInPlace++;
      else if (verdicts.has("unsure")) unsure++;
      if (verdicts.has("in place") || (verdicts.has("moved") && !verdicts.has("unsure") && !verdicts.has("not comparable"))) bodyChecks++;
    }
  }
  if (samples === 0 && (withBody > 0 || gaveUp)) {
    throw new IfcFrameError("no geometry", "The file has shapes, but none of those sampled could be read to check their place");
  }
  // web-ifc fills this in as it reads meshes, so it says nothing before then.
  if (samples > 0 && maxAbsDiff(mat4(api.GetCoordinationMatrix(modelId)), scaleMat(1)) > 0) {
    throw new IfcFrameError("moved", "web-ifc recentred the file: its meshes are not where the file puts them");
  }
  // Cut-down shapes alone could hide a small shift, so they need one shape that settles it.
  if (bodiesInPlace === 0 && unsure > 0) {
    throw new IfcFrameError("moved", `None of the ${unsure} cut shapes could be matched to the file's own points`);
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

/** Building elements first: they leave out ports, spaces and grids, which can outnumber them. Anything else only if those gave no shape. */
function* sampledProducts(api: IfcApi, modelId: number, found: () => boolean): Generator<number> {
  if (api.GetLineIDsWithType(modelId, WebIFC.IFCPRODUCTDEFINITIONSHAPE).size() === 0) return;
  for (const type of [WebIFC.IFCELEMENT, WebIFC.IFCPRODUCT]) {
    const ids = api.GetLineIDsWithType(modelId, type, true);
    for (const i of spread(ids.size())) yield ids.get(i);
    if (found()) return;
  }
}

/** 0..count-1, evenly spread first: a file lists one kind after another, so its first objects are all alike. */
function* spread(count: number): Generator<number> {
  const step = Math.max(1, Math.floor(count / CHECKED_BODIES));
  for (let from = 0; from < step; from++) for (let i = from; i < count; i += step) yield i;
}

/** Where each of an object's body items sits in the object's own space, following mapped copies and clipped solids. */
function bodyItemPlacements(api: IfcApi, modelId: number, product: unknown): Map<number, Mat4[]> {
  const out = new Map<number, Mat4[]>();
  let left = ITEMS_PER_OBJECT;
  const walk = (id: number, at: Mat4, depth: number): void => {
    if (left-- <= 0 || depth > 8) return;
    if (typeName(api, modelId, id) === "IFCMAPPEDITEM") {
      const item = line(api, modelId, id);
      const target = refOf(field(item, "MappingTarget"));
      const source = refOf(field(item, "MappingSource"));
      if (target === undefined || source === undefined) return;
      const operator = line(api, modelId, target);
      // A mirrored or unevenly scaled copy can't be compared here.
      if (refOf(field(operator, "Axis2")) !== undefined && mirrored(api, modelId, operator)) return;
      if (field(operator, "Scale2") !== undefined || field(operator, "Scale3") !== undefined) return;
      const map = line(api, modelId, source);
      const origin = invertAffine(placement3d(api, modelId, refOf(field(map, "MappingOrigin"))));
      const placed = multiply(at, multiply(transformOperator(api, modelId, target), origin));
      const inner = refOf(field(map, "MappedRepresentation"));
      if (inner === undefined) return;
      for (const next of listOf(field(line(api, modelId, inner), "Items"))) {
        const nextId = refOf(next);
        if (nextId !== undefined) walk(nextId, placed, depth + 1);
      }
      return;
    }
    const places = out.get(id) ?? [];
    places.push(at);
    out.set(id, places);
    // web-ifc names some shapes by the shell inside them.
    const whole = line(api, modelId, id);
    for (const key of ["Outer", "SbsmBoundary", "FbsmFaces"]) {
      const value = field(whole, key);
      for (const shell of Array.isArray(value) ? listOf(value) : [value]) {
        const shellId = refOf(shell);
        if (shellId !== undefined) walk(shellId, at, depth + 1);
      }
    }
  };
  for (const item of directBodyItems(api, modelId, product)) walk(item, IDENTITY4, 0);
  return out;
}

function mirrored(api: IfcApi, modelId: number, operator: unknown): boolean {
  const x = direction(api, modelId, refOf(field(operator, "Axis1"))) ?? [1, 0, 0];
  const y = direction(api, modelId, refOf(field(operator, "Axis2"))) ?? [0, 1, 0];
  const z = direction(api, modelId, refOf(field(operator, "Axis3"))) ?? [0, 0, 1];
  return (x[1] * y[2] - x[2] * y[1]) * z[0] + (x[2] * y[0] - x[0] * y[2]) * z[1] + (x[0] * y[1] - x[1] * y[0]) * z[2] < 0;
}

/** "unsure": inside its solid, but cut on both sides of some direction, so it could have moved within it. */
type BodyVerdict = "in place" | "moved" | "unsure" | "not comparable";

/**
 * Whether a mesh sits where the file writes its shape. `authored` takes the
 * item's space to metres in the file, `toMetres` the mesh's.
 */
function bodyInPlace(api: IfcApi, modelId: number, item: number, authored: Mat4, toMetres: Mat4): BodyVerdict {
  // A clip only takes material away, so what is left stays inside the whole solid.
  let solid = item;
  for (let depth = 0; depth < 20 && /^IFCBOOLEAN(CLIPPING)?RESULT$/.test(typeName(api, modelId, solid)); depth++) {
    const clip = line(api, modelId, solid);
    const first = refOf(field(clip, "FirstOperand"));
    if (first === undefined || enumToken(field(clip, "Operator")) === "UNION") return "not comparable";
    solid = first;
  }
  if (typeName(api, modelId, solid) === "IFCEXTRUDEDAREASOLID") return extrusionInPlace(api, modelId, item, line(api, modelId, solid), authored, toMetres);
  if (solid !== item) return "not comparable";
  const written = writtenPoints(api, modelId, item).map((p) => apply(authored, ...p));
  if (written.length === 0) return "not comparable";
  const near = written.map(() => Infinity);
  eachVertex(api, modelId, item, toMetres, (x, y, z) => {
    written.forEach((p, i) => {
      near[i] = Math.min(near[i] ?? Infinity, Math.hypot(p[0] - x, p[1] - y, p[2] - z));
    });
  });
  return near.filter((d) => d <= IN_PLACE).length >= written.length * 0.8 ? "in place" : "moved";
}

/** An extrusion's mesh against its profile swept along its depth, square to the profile so a turned shape's box stays tight. */
function extrusionInPlace(api: IfcApi, modelId: number, item: number, extrusion: unknown, authored: Mat4, toMetres: Mat4): BodyVerdict {
  const profile = profileBounds(api, modelId, refOf(field(extrusion, "SweptArea")));
  const along = direction(api, modelId, refOf(field(extrusion, "ExtrudedDirection")));
  const depth = numberOf(field(extrusion, "Depth"));
  if (!profile || !along || depth === undefined) return "not comparable";
  const length = Math.hypot(...along);
  const local = multiply(authored, placement3d(api, modelId, refOf(field(extrusion, "Position"))));
  const metres = uniformScale(local, 1e-6);
  if (!(length > 0) || !metres) return "not comparable";
  const push = along.map((v) => (v / length) * depth);
  const lo = [profile.minX, profile.minY, 0].map((v, a) => v + Math.min(0, push[a] ?? 0));
  const hi = [profile.maxX, profile.maxY, 0].map((v, a) => v + Math.max(0, push[a] ?? 0));
  const tol = IN_PLACE / metres;
  const { round } = profile;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let radius = 0;
  eachVertex(api, modelId, item, multiply(invertAffine(local), toMetres), (...p) => {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a] ?? 0, p[a] ?? 0);
      max[a] = Math.max(max[a] ?? 0, p[a] ?? 0);
    }
    if (round) {
      const t = depth === 0 || !push[2] ? 0 : p[2] / push[2];
      radius = Math.max(radius, Math.hypot(p[0] - round.x - t * (push[0] ?? 0), p[1] - round.y - t * (push[1] ?? 0)));
    }
  });
  if ([0, 1, 2].some((a) => (min[a] ?? 0) < (lo[a] ?? 0) - tol || (max[a] ?? 0) > (hi[a] ?? 0) + tol)) return "moved";
  if (round && radius > round.r + tol) return "moved";
  // The reader draws a circle as a polygon inside it, whose flats stop short of the circle's own box.
  const slack = round ? round.r * 0.05 : 0;
  const reaches = [slack, slack, 0].every((s, a) => (min[a] ?? 0) <= (lo[a] ?? 0) + tol + s || (max[a] ?? 0) >= (hi[a] ?? 0) - tol - s);
  return reaches ? "in place" : "unsure";
}

/** A profile's extent in its own plane, raw units, for the kinds that say it outright; null for the rest. */
function profileBounds(api: IfcApi, modelId: number, id: number | undefined): { minX: number; minY: number; maxX: number; maxY: number; round?: { x: number; y: number; r: number } } | null {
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

/** Up to a dozen of the points a faceted or triangulated shape is written with, from across it. */
function writtenPoints(api: IfcApi, modelId: number, item: number): Vec3[] {
  const type = typeName(api, modelId, item);
  const few = <T>(all: readonly T[], n: number): T[] => all.filter((_, i) => i % Math.max(1, Math.ceil(all.length / n)) === 0);
  const shape = line(api, modelId, item);
  if (type === "IFCTRIANGULATEDFACESET" || type === "IFCPOLYGONALFACESET") {
    const list = refOf(field(shape, "Coordinates"));
    if (list === undefined || listOf(field(shape, "PnIndex")).length > 0) return [];
    const coords = listOf(field(line(api, modelId, list), "CoordList"));
    const corners = type === "IFCTRIANGULATEDFACESET"
      ? few(listOf(field(shape, "CoordIndex")), 12).map((t) => listOf(t)[0])
      : few(listOf(field(shape, "Faces")), 12).map((f) => {
          const face = refOf(f);
          return face === undefined ? undefined : listOf(field(line(api, modelId, face), "CoordIndex"))[0];
        });
    return corners.flatMap((corner) => {
      const p = listOf(coords[(numberOf(corner) ?? 0) - 1]).map(numberOf);
      const [x, y, z] = p;
      return x === undefined || y === undefined || z === undefined ? [] : [[x, y, z] as const];
    });
  }
  const shell = refOf(field(shape, "Outer")) ?? (type === "IFCADVANCEDBREP" ? undefined : item);
  if (shell === undefined || type === "IFCADVANCEDBREP") return [];
  const out: Vec3[] = [];
  for (const f of few(listOf(field(line(api, modelId, shell), "CfsFaces")), 12)) {
    const face = refOf(f);
    if (face === undefined || typeName(api, modelId, face) !== "IFCFACE") continue;
    const bound = refOf(listOf(field(line(api, modelId, face), "Bounds"))[0]);
    const loop = bound === undefined ? undefined : refOf(field(line(api, modelId, bound), "Bound"));
    if (loop === undefined || typeName(api, modelId, loop) !== "IFCPOLYLOOP") continue;
    const first = refOf(listOf(field(line(api, modelId, loop), "Polygon"))[0]);
    if (first !== undefined) out.push(point(api, modelId, first));
  }
  return out;
}

function eachVertex(api: IfcApi, modelId: number, geometryId: number, m: Mat4, visit: (x: number, y: number, z: number) => void): void {
  const geom = api.GetGeometry(modelId, geometryId);
  const v = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
  for (let i = 0; i + 5 < v.length; i += 6) visit(...apply(m, v[i] ?? 0, v[i + 1] ?? 0, v[i + 2] ?? 0));
  geom.delete();
}

function hasVertices(api: IfcApi, modelId: number, geometryId: number): boolean {
  const geom = api.GetGeometry(modelId, geometryId);
  const some = geom.GetVertexDataSize() > 0;
  geom.delete();
  return some;
}

export function storeyLevel(api: IfcApi, modelId: number, frame: IfcModelFrame, name: string): StoreyLevel {
  const ids = api.GetLineIDsWithType(modelId, WebIFC.IFCBUILDINGSTOREY);
  const names: string[] = [];
  for (let i = 0; i < ids.size(); i++) {
    const s = line(api, modelId, ids.get(i));
    const storeyName = stringOf(field(s, "Name")) ?? "";
    names.push(storeyName);
    if (storeyName !== name) continue;
    const placement = refOf(field(s, "ObjectPlacement"));
    if (placement === undefined) throw new Error(`Storey ${name} has no placement`);
    const world = mat4(api.GetWorldTransformMatrix(modelId, placement));
    const worldZ = world[14] ?? 0;
    const parentPlacement = refOf(field(line(api, modelId, placement), "PlacementRelTo"));
    const parentWorldZ = parentPlacement === undefined ? 0 : (mat4(api.GetWorldTransformMatrix(modelId, parentPlacement))[14] ?? 0);
    const attr = numberOf(field(s, "Elevation"));
    return {
      name,
      elevationMetres: worldZ * frame.lengthUnitMetres,
      localElevationMetres: (worldZ - parentWorldZ) * frame.lengthUnitMetres,
      attributeElevationMetres: attr === undefined ? null : attr * frame.lengthUnitMetres,
    };
  }
  throw new Error(`No storey named "${name}"; the file has ${names.map((n) => `"${n}"`).join(", ")}`);
}

/** Host transform must keep Z vertical (plan cuts are horizontal). */
function assertLevelPlacement(m: Mat4): void {
  const tilt = Math.hypot(m[2] ?? 0, m[6] ?? 0, m[8] ?? 0, m[9] ?? 0);
  if (tilt > 1e-9 || Math.abs((m[10] ?? 0) - 1) > 1e-9) throw new Error("Link placement tilts the model; a horizontal plan cut is not defined");
}

// ---------------------------------------------------------------------------
// Plan symbols (FootPrint representation curves).

interface SymbolContext {
  readonly api: IfcApi;
  readonly modelId: number;
  /** IfcIndexedPolyCurve id -> segment kinds in order ("arc" | "line"), read from the STEP text. */
  readonly polyCurveSegments: ReadonlyMap<number, readonly ("arc" | "line")[]>;
  /** Multiplier from IFC plane-angle parameters to radians (π/180 for DEGREE files, 1 for RADIAN). */
  readonly angleUnitRadians: number;
  readonly chordError: number;
  readonly unsupported: Map<string, number>;
}

/** web-ifc does not tell IfcArcIndex from IfcLineIndex; the STEP text does. */
export function indexPolyCurveSegments(bytes: Uint8Array): Map<number, ("arc" | "line")[]> {
  const text = new TextDecoder("latin1").decode(bytes);
  const out = new Map<number, ("arc" | "line")[]>();
  const re = /^#(\d+)\s*=\s*IFCINDEXEDPOLYCURVE\((.*)\);\s*$/gm;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const body = m[2] ?? "";
    const kinds: ("arc" | "line")[] = [];
    for (const k of body.matchAll(/IFC(ARC|LINE)INDEX\(/g)) kinds.push(k[1] === "ARC" ? "arc" : "line");
    out.set(Number(m[1]), kinds);
  }
  return out;
}

function placement3d(api: IfcApi, modelId: number, id: number | undefined): Mat4 {
  if (id === undefined) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const p = line(api, modelId, id);
  const loc = point(api, modelId, refOf(field(p, "Location")));
  const z = direction(api, modelId, refOf(field(p, "Axis"))) ?? [0, 0, 1];
  const xRaw = direction(api, modelId, refOf(field(p, "RefDirection"))) ?? [1, 0, 0];
  return basis(loc, xRaw, z);
}

function basis(origin: Vec3, xRaw: Vec3, zRaw: Vec3, scale = 1): Mat4 {
  const zl = Math.hypot(...zRaw);
  const z: Vec3 = [zRaw[0] / zl, zRaw[1] / zl, zRaw[2] / zl];
  const d = xRaw[0] * z[0] + xRaw[1] * z[1] + xRaw[2] * z[2];
  const xo: Vec3 = [xRaw[0] - d * z[0], xRaw[1] - d * z[1], xRaw[2] - d * z[2]];
  const xl = Math.hypot(...xo);
  const x: Vec3 = [xo[0] / xl, xo[1] / xl, xo[2] / xl];
  const y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [x[0] * scale, x[1] * scale, x[2] * scale, 0, y[0] * scale, y[1] * scale, y[2] * scale, 0, z[0] * scale, z[1] * scale, z[2] * scale, 0, origin[0], origin[1], origin[2], 1];
}

function transformOperator(api: IfcApi, modelId: number, id: number | undefined): Mat4 {
  if (id === undefined) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const t = line(api, modelId, id);
  if (field(t, "Scale2") !== undefined && field(t, "Scale2") !== null) throw new Error("Non-uniform mapping transforms are not supported");
  const origin = point(api, modelId, refOf(field(t, "LocalOrigin")));
  const x = direction(api, modelId, refOf(field(t, "Axis1"))) ?? [1, 0, 0];
  const z = direction(api, modelId, refOf(field(t, "Axis3"))) ?? [0, 0, 1];
  return basis(origin, x, z, numberOf(field(t, "Scale")) ?? 1);
}

function point(api: IfcApi, modelId: number, id: number | undefined): Vec3 {
  if (id === undefined) return [0, 0, 0];
  const c = listOf(field(line(api, modelId, id), "Coordinates")).map((v) => numberOf(v) ?? 0);
  return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0];
}

function direction(api: IfcApi, modelId: number, id: number | undefined): Vec3 | undefined {
  if (id === undefined) return undefined;
  const c = listOf(field(line(api, modelId, id), "DirectionRatios")).map((v) => numberOf(v) ?? 0);
  return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0];
}

function booleanOf(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  const v = field(value, "value");
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const up = v.toUpperCase();
    if (up === "T" || up === "TRUE") return true;
    if (up === "F" || up === "FALSE") return false;
  }
  return fallback;
}

/** 2D center, local X-axis angle, and handedness (+1 CCW, -1 CW if Z points down) for IfcAxis2Placement2D/3D. */
function circlePlacement2d(api: IfcApi, modelId: number, id: number | undefined): { cx: number; cy: number; baseAngle: number; zSign: number } {
  if (id === undefined) return { cx: 0, cy: 0, baseAngle: 0, zSign: 1 };
  const p = line(api, modelId, id);
  const loc = point(api, modelId, refOf(field(p, "Location")));
  const refDir = direction(api, modelId, refOf(field(p, "RefDirection"))) ?? [1, 0, 0];
  const axis = direction(api, modelId, refOf(field(p, "Axis")));
  const zSign = axis && axis[2] < 0 ? -1 : 1;
  return { cx: loc[0], cy: loc[1], baseAngle: Math.atan2(refDir[1], refDir[0]), zSign };
}

function tessellateCircleArc(cx: number, cy: number, radius: number, startAngle: number, endAngle: number, ccw: boolean, chordError: number): [number, number][] {
  if (!(radius > 0)) return [];
  const twoPi = Math.PI * 2;
  let sweep = ccw
    ? ((endAngle - startAngle) % twoPi + twoPi) % twoPi
    : -(((startAngle - endAngle) % twoPi + twoPi) % twoPi);
  if (Math.abs(sweep) < 1e-6) sweep = ccw ? twoPi : -twoPi;
  const cosHalf = Math.max(-1, Math.min(1, 1 - Math.max(chordError, radius * 1e-4) / radius));
  const maxStep = Math.max(0.05, 2 * Math.acos(cosHalf));
  const steps = Math.max(4, Math.min(128, Math.ceil(Math.abs(sweep) / maxStep)));
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = startAngle + (sweep * i) / steps;
    out.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
  }
  return out;
}

function readTrimSelect(api: IfcApi, modelId: number, trimField: unknown): { pt?: [number, number]; param?: number } {
  let pt: [number, number] | undefined;
  let param: number | undefined;
  for (const item of listOf(trimField)) {
    const r = refOf(item);
    if (r !== undefined) {
      const p = point(api, modelId, r);
      pt = [p[0], p[1]];
      continue;
    }
    const n = numberOf(item);
    if (n !== undefined) param = n;
  }
  return { pt, param };
}

/** Polylines (raw local units) for one curve; unknown curve types are counted, never silently dropped. */
function curvePolylines(ctx: SymbolContext, id: number): [number, number][][] {
  const t = typeName(ctx.api, ctx.modelId, id);
  const l = line(ctx.api, ctx.modelId, id);
  if (t === "IFCINDEXEDPOLYCURVE") {
    const ptsId = refOf(field(l, "Points"));
    if (ptsId === undefined) return [];
    const coords = listOf(field(line(ctx.api, ctx.modelId, ptsId), "CoordList")).map((row): [number, number] => {
      const r = listOf(row).map((v) => numberOf(v) ?? 0);
      return [r[0] ?? 0, r[1] ?? 0];
    });
    const segs = listOf(field(l, "Segments"));
    if (!segs.length) return [coords];
    const kinds = ctx.polyCurveSegments.get(id);
    if (!kinds || kinds.length !== segs.length) {
      ctx.unsupported.set("IFCINDEXEDPOLYCURVE(segment kinds unreadable)", (ctx.unsupported.get("IFCINDEXEDPOLYCURVE(segment kinds unreadable)") ?? 0) + 1);
      return [];
    }
    const out: [number, number][] = [];
    segs.forEach((s, k) => {
      const idx = listOf(field(s, "value")).map((v) => (numberOf(v) ?? 1) - 1);
      const p = idx.map((i) => coords[i]).filter((v): v is [number, number] => v !== undefined);
      if (kinds[k] === "arc" && p.length === 3 && p[0] && p[1] && p[2]) out.push(...arcThrough(p[0], p[1], p[2], ctx.chordError));
      else out.push(...p);
    });
    return [out];
  }
  if (t === "IFCPOLYLINE") {
    return [
      listOf(field(l, "Points")).map((r): [number, number] => {
        const p = point(ctx.api, ctx.modelId, refOf(r));
        return [p[0], p[1]];
      }),
    ];
  }
  if (t === "IFCCIRCLE") {
    const radius = numberOf(field(l, "Radius")) ?? 0;
    const pl = circlePlacement2d(ctx.api, ctx.modelId, refOf(field(l, "Position")));
    const poly = tessellateCircleArc(pl.cx, pl.cy, radius, pl.baseAngle, pl.baseAngle, true, ctx.chordError);
    return poly.length >= 2 ? [poly] : [];
  }
  if (t === "IFCTRIMMEDCURVE") {
    const basisId = refOf(field(l, "BasisCurve"));
    if (basisId === undefined) return [];
    const basisType = typeName(ctx.api, ctx.modelId, basisId);
    const basisLine = line(ctx.api, ctx.modelId, basisId);
    const trim1 = readTrimSelect(ctx.api, ctx.modelId, field(l, "Trim1"));
    const trim2 = readTrimSelect(ctx.api, ctx.modelId, field(l, "Trim2"));
    const sense = booleanOf(field(l, "SenseAgreement"), true);
    if (basisType === "IFCCIRCLE") {
      const radius = numberOf(field(basisLine, "Radius")) ?? 0;
      const pl = circlePlacement2d(ctx.api, ctx.modelId, refOf(field(basisLine, "Position")));
      const angleFor = (trim: { pt?: [number, number]; param?: number }): number | undefined => {
        if (trim.pt) return Math.atan2(trim.pt[1] - pl.cy, trim.pt[0] - pl.cx);
        if (trim.param !== undefined) return pl.baseAngle + pl.zSign * trim.param * ctx.angleUnitRadians;
        return undefined;
      };
      const a1 = angleFor(trim1);
      const a2 = angleFor(trim2);
      if (a1 === undefined || a2 === undefined) return [];
      const ccw = pl.zSign > 0 ? sense : !sense;
      const poly = tessellateCircleArc(pl.cx, pl.cy, radius, a1, a2, ccw, ctx.chordError);
      return poly.length >= 2 ? [poly] : [];
    }
    if (basisType === "IFCLINE") {
      const pnt = point(ctx.api, ctx.modelId, refOf(field(basisLine, "Pnt")));
      const vecId = refOf(field(basisLine, "Dir"));
      const vecLine = vecId === undefined ? undefined : line(ctx.api, ctx.modelId, vecId);
      const dir = vecLine ? (direction(ctx.api, ctx.modelId, refOf(field(vecLine, "Orientation"))) ?? [1, 0, 0]) : ([1, 0, 0] as Vec3);
      const mag = (vecLine ? numberOf(field(vecLine, "Magnitude")) : undefined) ?? 1;
      const dLen = Math.hypot(dir[0], dir[1]) || 1;
      const ux = (dir[0] / dLen) * mag;
      const uy = (dir[1] / dLen) * mag;
      const ptFor = (trim: { pt?: [number, number]; param?: number }): [number, number] | undefined => {
        if (trim.pt) return trim.pt;
        if (trim.param !== undefined) return [pnt[0] + trim.param * ux, pnt[1] + trim.param * uy];
        return undefined;
      };
      const p1 = ptFor(trim1);
      const p2 = ptFor(trim2);
      return p1 && p2 ? [[p1, p2]] : [];
    }
    ctx.unsupported.set(`IFCTRIMMEDCURVE(${basisType})`, (ctx.unsupported.get(`IFCTRIMMEDCURVE(${basisType})`) ?? 0) + 1);
    return [];
  }
  if (t === "IFCCOMPOSITECURVE") {
    const out: [number, number][][] = [];
    for (const s of listOf(field(l, "Segments"))) {
      const segId = refOf(s);
      const parent = segId === undefined ? undefined : refOf(field(line(ctx.api, ctx.modelId, segId), "ParentCurve"));
      if (parent !== undefined) out.push(...curvePolylines(ctx, parent));
    }
    return out;
  }
  ctx.unsupported.set(t, (ctx.unsupported.get(t) ?? 0) + 1);
  return [];
}

/** 2D plan symbol curves of one element (FootPrint, falling back to Plan/Annotation unless `footprintOnly`), as flat raw-unit segments in the element's object frame. */
function footprintSegments(ctx: SymbolContext, elementId: number, footprintOnly = false): { segments: number[]; found: boolean } {
  const productShape = refOf(field(line(ctx.api, ctx.modelId, elementId), "Representation"));
  if (productShape === undefined) return { segments: [], found: false };
  const identity: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const collectForIds = (accepted: ReadonlySet<string>): { segments: number[]; found: boolean } => {
    const segments: number[] = [];
    let found = false;
    const walkItems = (items: unknown[], m: Mat4) => {
      for (const it of items) {
        const id = refOf(it);
        if (id === undefined) continue;
        const t = typeName(ctx.api, ctx.modelId, id);
        const l = line(ctx.api, ctx.modelId, id);
        if (t === "IFCMAPPEDITEM") {
          const mapId = refOf(field(l, "MappingSource"));
          if (mapId === undefined) continue;
          const map = line(ctx.api, ctx.modelId, mapId);
          const origin = placement3d(ctx.api, ctx.modelId, refOf(field(map, "MappingOrigin")));
          const target = transformOperator(ctx.api, ctx.modelId, refOf(field(l, "MappingTarget")));
          const repId = refOf(field(map, "MappedRepresentation"));
          if (repId === undefined) continue;
          walkItems(listOf(field(line(ctx.api, ctx.modelId, repId), "Items")), multiply(m, multiply(target, origin)));
        } else if (t === "IFCGEOMETRICSET" || t === "IFCGEOMETRICCURVESET") {
          walkItems(listOf(field(l, "Elements")), m);
        } else {
          for (const poly of curvePolylines(ctx, id)) {
            for (let k = 0; k + 1 < poly.length; k++) {
              const a = poly[k];
              const b = poly[k + 1];
              if (!a || !b) continue;
              const pa = apply(m, a[0], a[1], 0);
              const pb = apply(m, b[0], b[1], 0);
              segments.push(pa[0], pa[1], pb[0], pb[1]);
            }
          }
        }
      }
    };
    for (const r of listOf(field(line(ctx.api, ctx.modelId, productShape), "Representations"))) {
      const repId = refOf(r);
      if (repId === undefined) continue;
      const rep = line(ctx.api, ctx.modelId, repId);
      const repIdent = (stringOf(field(rep, "RepresentationIdentifier")) ?? "").toLowerCase();
      if (!accepted.has(repIdent)) continue;
      found = true;
      walkItems(listOf(field(rep, "Items")), identity);
    }
    return { segments, found };
  };
  const primary = collectForIds(new Set(["footprint"]));
  if (footprintOnly || (primary.found && primary.segments.length > 0)) return primary;
  const secondary = collectForIds(new Set(["plan", "annotation", "symbol"]));
  return secondary.found && secondary.segments.length > 0 ? secondary : primary;
}

// ---------------------------------------------------------------------------
// Dynamic 2D symbol metadata extraction (for pack-contributed `synthesizeSymbol`).

function enumToken(value: unknown): string | undefined {
  const raw = typeof value === "string" ? value.trim() : stringOf(value);
  if (!raw) return undefined;
  const cleaned = raw.replace(/^\.+|\.+$/g, "").trim().toUpperCase();
  return cleaned.length > 0 && cleaned !== "NOTDEFINED" ? cleaned : undefined;
}

function buildTypeByElement(api: IfcApi, modelId: number): Map<number, number> {
  const map = new Map<number, number>();
  const relIds = api.GetLineIDsWithType(modelId, WebIFC.IFCRELDEFINESBYTYPE);
  for (let i = 0; i < relIds.size(); i++) {
    const rel = line(api, modelId, relIds.get(i));
    const typeId = refOf(field(rel, "RelatingType"));
    if (typeId === undefined) continue;
    for (const obj of listOf(field(rel, "RelatedObjects"))) {
      const objId = refOf(obj);
      if (objId !== undefined && !map.has(objId)) map.set(objId, typeId);
    }
  }
  return map;
}

function readEnumWithUserDefined(entityLine: unknown, attr: string, userAttr: string, fallbackAttr?: string): string | undefined {
  const token = enumToken(field(entityLine, attr));
  if (!token) return undefined;
  if (token === "USERDEFINED") {
    const custom = stringOf(field(entityLine, userAttr)) ?? (fallbackAttr ? stringOf(field(entityLine, fallbackAttr)) : undefined);
    return custom ? custom.toUpperCase() : token;
  }
  return token;
}

function resolveOperationType(elLine: unknown, typeLine: unknown): string | undefined {
  return (
    readEnumWithUserDefined(elLine, "OperationType", "UserDefinedOperationType", "ObjectType") ??
    readEnumWithUserDefined(elLine, "PartitioningType", "UserDefinedPartitioningType", "ObjectType") ??
    (typeLine !== undefined ? readEnumWithUserDefined(typeLine, "OperationType", "UserDefinedOperationType", "ElementType") : undefined) ??
    (typeLine !== undefined ? readEnumWithUserDefined(typeLine, "PartitioningType", "UserDefinedPartitioningType", "ElementType") : undefined)
  );
}

function resolvePredefinedType(elLine: unknown, typeLine: unknown): string | undefined {
  return (
    enumToken(field(elLine, "PredefinedType")) ??
    (typeLine !== undefined ? enumToken(field(typeLine, "PredefinedType")) : undefined)
  );
}

function localBoundsFromTris(
  tris: readonly Tri[],
  hostMmToLocalMm: Mat4,
  fallbackWidthMm: number,
  fallbackHeightMm: number,
): LinkedPlanLocalBoundsMm {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const visit = (p: Vec3) => {
    const q = apply(hostMmToLocalMm, p[0], p[1], p[2]);
    if (q[0] < minX) minX = q[0];
    if (q[0] > maxX) maxX = q[0];
    if (q[1] < minY) minY = q[1];
    if (q[1] > maxY) maxY = q[1];
    if (q[2] < minZ) minZ = q[2];
    if (q[2] > maxZ) maxZ = q[2];
  };
  for (const t of tris) {
    visit(t.a);
    visit(t.b);
    visit(t.c);
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, maxX: fallbackWidthMm, minY: 0, maxY: 0, minZ: 0, maxZ: fallbackHeightMm };
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

// ---------------------------------------------------------------------------
// The cut.

interface Tri {
  readonly a: Vec3;
  readonly b: Vec3;
  readonly c: Vec3;
  /** Representation item index within the element (compound-wall layers are separate items). */
  readonly part: number;
}

/** Layer-joint linework of a cut element is drawn on its own category: `${category}${LAYER_JOINT}`. */
export const LAYER_JOINT = ":LAYER_JOINT";

/** Secondary FootPrint overlay linework (such as ACT ceiling grids on IFCCOVERING): `${category}${FOOTPRINT_GRID}`. */
export const FOOTPRINT_GRID = ":GRID";

export function cutIfcPlan(api: IfcApi, modelId: number, opts: PlanCutOptions): PlanCutResult {
  const t0 = performance.now();
  const frame = deriveModelFrame(api, modelId);
  const level = storeyLevel(api, modelId, frame, opts.storeyName);
  // IFC defines IfcBuildingStorey.Elevation relative to the building's 0.00 datum
  // (localElevationMetres), while some exporters write world/datum elevation
  // (elevationMetres). Accept agreement with either; keep cutting at world elevationMetres
  // where mesh geometry sits.
  if (
    level.attributeElevationMetres !== null &&
    Math.abs(level.attributeElevationMetres - level.elevationMetres) > 0.001 &&
    Math.abs(level.attributeElevationMetres - level.localElevationMetres) > 0.001
  ) {
    const placementDetail =
      Math.abs(level.elevationMetres - level.localElevationMetres) > 0.001
        ? `placement elevation ${level.elevationMetres} m (local ${level.localElevationMetres} m)`
        : `placement elevation ${level.elevationMetres} m`;
    throw new Error(`Storey ${level.name}: ${placementDetail} disagrees with its Elevation attribute ${level.attributeElevationMetres} m`);
  }
  assertLevelPlacement(opts.ifcToHostMetres);
  const tFrame = performance.now();

  // Host plan millimetres from web-ifc mesh world, and from raw object frames.
  const meshToHostMm = multiply(scaleMat(1000), multiply(opts.ifcToHostMetres, frame.meshToIfcMetres));
  const rawToHostMm = multiply(scaleMat(1000), multiply(opts.ifcToHostMetres, scaleMat(frame.lengthUnitMetres)));
  const unitMm = frame.lengthUnitMetres * 1000;
  const levelZ = apply(multiply(scaleMat(1000), opts.ifcToHostMetres), 0, 0, level.elevationMetres)[2];
  const cutZ = levelZ + opts.cutAboveLevelMm;

  const layers = new Map<string, { kind: "cut" | "projection"; category: string; segments: number[] }>();
  const push = (kind: "cut" | "projection", category: string, segs: readonly number[], underlay = false) => {
    if (!segs.length) return;
    const key = underlay ? `underlay:${category}` : `${kind}:${category}`;
    const layer = layers.get(key) ?? { kind, category, segments: [] };
    for (const v of segs) layer.segments.push(v);
    layers.set(key, layer);
  };

  let elementsWithGeometry = 0;
  let cut = 0;
  let beyond = 0;
  let above = 0;
  let belowLevel = 0;
  let notShownThere = 0;
  let otherCategory = 0;
  let small = 0;
  const deferred = new Map<number, { category: string; rule: LinkedPlanRule; tris: Tri[]; minZ: number; maxZ: number; underlay: boolean }>();
  /** Body-drawn elements whose active rule requests a secondary FootPrint overlay (e.g. ceiling grid lines). */
  const footprintOverlays = new Map<number, string>();
  // Looking up, nearer is lower: the hidden-line engine looks down, so a ceiling plan draws outlines as they are.
  const useHidden = opts.hiddenLines !== false && opts.lookingUp !== true;
  const hidden = new LinkedHiddenLines();
  /** Projection linework held for hidden-line removal: the element's category, by express id. */
  const heldCategory = new Map<number, string>();
  const lowestZ = levelZ + (opts.lowestAboveLevelMm ?? -10);
  const minObject = opts.minObjectMm ?? 0;
  const range: LinkedPlanRange = {
    cutMm: cutZ,
    lowMm: lowestZ,
    highMm: opts.topAboveLevelMm === undefined ? Infinity : levelZ + opts.topAboveLevelMm,
    lookingUp: opts.lookingUp === true,
    ...(opts.underlayBelow ? { underlayBelow: true, underlayLowMm: levelZ - 10 } : {}),
    detail: opts.detail ?? "medium",
  };

  /** Faces turned up, wholly below the cut: what can cover linework beneath them. */
  const addOccluders = (id: number, tris: readonly Tri[]): void => {
    if (!useHidden) return;
    for (const t of tris) {
      if (t.a[2] > cutZ || t.b[2] > cutZ || t.c[2] > cutZ) continue;
      if (normalZ(t.a, t.b, t.c) < 0.2) continue;
      hidden.addTriangle(id, t.a, t.b, t.c);
    }
  };

  const wallCuts: Record<string, number[]> = {};
  Object.setPrototypeOf(wallCuts, null);
  const cutWalls: LinkedSurfaceElement[] = [];
  const drawFromMesh = (id: number, category: string, tris: readonly Tri[], minZ: number, maxZ: number, underlay = false): void => {
    if (minZ < cutZ && maxZ > cutZ) {
      const parts: number[][] = [];
      for (const t of tris) {
        const s = cutTriangle(t.a, t.b, t.c, cutZ, 0.5);
        if (!s) continue;
        const part = (parts[t.part] ??= []);
        part.push(...s);
      }
      const { outline, shared } = splitSharedBoundaries(parts.filter((p) => p.length > 0), 1);
      if (/^IFC(WALL(STANDARDCASE|ELEMENTEDCASE)?|CURTAINWALL)$/.test(category)) {
        const record = line(api, modelId, id);
        const globalId = stringOf(field(record, "GlobalId"));
        if (globalId && outline.length) {
          const segments = mergeCollinear(outline, 1).map(n => Math.round(n * 10) / 10);
          wallCuts[globalId] = segments;
          let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
          // The full mesh retains the wall above end openings. A cut alone
          // would move the station origin to the first jamb on every refresh.
          const vertices = new Set<Vec3>();
          for (const t of tris) vertices.add(t.a).add(t.b).add(t.c);
          const hull = convexHullCcw(Array.from(vertices, ([x, y]) => ({ x, y })));
          for (const { x, y } of hull) {
            left = Math.min(left, x);
            right = Math.max(right, x);
            bottom = Math.min(bottom, y);
            top = Math.max(top, y);
          }
          if (segments.length) cutWalls.push({
            globalId, name: stringOf(field(record, "Name")) ?? category, ifcClass: category, kind: "wall",
            box: [left, bottom, minZ, right, top, maxZ], hull: hull.flatMap(p => [p.x, p.y]),
            wallCuts: [{ zMm: cutZ, segments }],
          });
        }
      }
      push("cut", category, outline);
      push("cut", `${category}${LAYER_JOINT}`, shared);
      cut += 1;
    } else if (useHidden) {
      heldCategory.set(id, category);
      for (const [a, b] of facingOutline3d(tris.map((t) => [t.a, t.b, t.c] as const), 0.5)) hidden.addEdge({ owner: id, a, b, ignoreOwn: false });
      beyond += 1;
    } else {
      push("projection", category, upFacingOutline(tris.map((t) => [t.a, t.b, t.c] as const), 0.5), underlay);
      beyond += 1;
    }
  };

  const hiddenOnes = skippedExpressIds(api, modelId, opts.skipGlobalIds);
  api.StreamAllMeshes(modelId, (mesh) => {
    elementsWithGeometry += 1;
    if (hiddenOnes?.has(mesh.expressID)) return;
    const category = typeName(api, modelId, mesh.expressID);
    const rule = opts.display.rules[category];
    if (!rule) {
      otherCategory += 1;
      return;
    }
    const tris: Tri[] = [];
    let minZ = Infinity;
    let maxZ = -Infinity;
    let elMinX = Infinity;
    let elMinY = Infinity;
    let elMaxX = -Infinity;
    let elMaxY = -Infinity;
    const geoms = mesh.geometries;
    for (let g = 0; g < geoms.size(); g++) {
      const pg = geoms.get(g);
      const geom = api.GetGeometry(modelId, pg.geometryExpressID);
      const v = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
      const idx = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
      const m = multiply(meshToHostMm, mat4(pg.flatTransformation));
      const pts: Vec3[] = [];
      for (let i = 0; i + 5 < v.length; i += 6) {
        const p = apply(m, v[i] ?? 0, v[i + 1] ?? 0, v[i + 2] ?? 0);
        pts.push(p);
        if (p[2] < minZ) minZ = p[2];
        if (p[2] > maxZ) maxZ = p[2];
        if (p[0] < elMinX) elMinX = p[0];
        if (p[0] > elMaxX) elMaxX = p[0];
        if (p[1] < elMinY) elMinY = p[1];
        if (p[1] > elMaxY) elMaxY = p[1];
      }
      for (let k = 0; k + 2 < idx.length; k += 3) {
        const a = pts[idx[k] ?? 0];
        const b = pts[idx[k + 1] ?? 0];
        const c = pts[idx[k + 2] ?? 0];
        if (a && b && c) tris.push({ a, b, c, part: g });
      }
      geom.delete();
    }
    const placement = linkedPlanPlacement(rule, minZ, maxZ, range);
    if (placement === "skip") {
      if (minZ >= range.highMm || (minZ >= cutZ && !rule.above)) above += 1;
      else if (maxZ < lowestZ) belowLevel += 1;
      else notShownThere += 1;
      return;
    }
    // What is cut through stays whole (a wall); symbols, what is never cut and what is seen above may be left out as small.
    const mayBeSmall = rule.drawAs === "symbol" || !rule.cut || placement === "above";
    if (mayBeSmall && minObject > 0 && Math.max(elMaxX - elMinX, elMaxY - elMinY) < minObject) {
      small += 1;
      return;
    }
    // What everything stands on (slabs) doesn't occlude: it would hide door swings drawn at the floor.
    if (rule.occludes) addOccluders(mesh.expressID, tris);
    const isUnderlay = range.lookingUp && range.underlayBelow === true && placement === "below";
    if (rule.drawAs === "symbol") {
      deferred.set(mesh.expressID, { category, rule, tris, minZ, maxZ, underlay: isUnderlay });
      return;
    }
    if (rule.footprintOverlay) footprintOverlays.set(mesh.expressID, category);
    drawFromMesh(mesh.expressID, category, tris, minZ, maxZ, isUnderlay);
  });
  const tStream = performance.now();

  const ctx: SymbolContext = {
    api,
    modelId,
    polyCurveSegments: indexPolyCurveSegments(opts.bytes),
    angleUnitRadians: planeAngleUnitRadians(api, modelId),
    chordError: (opts.chordErrorMm ?? 5) / 1000 / frame.lengthUnitMetres,
    unsupported: new Map(),
  };
  let symbols = 0;
  let symbolFallbacks = 0;
  let typeByElement: Map<number, number> | null = null;
  for (const [id, d] of deferred) {
    const { segments, found } = footprintSegments(ctx, id);
    const elLine = line(api, modelId, id);
    const placement = refOf(field(elLine, "ObjectPlacement"));
    const world: Mat4 = placement === undefined ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : mat4(api.GetWorldTransformMatrix(modelId, placement));
    const m = multiply(rawToHostMm, world);

    if (found && segments.length > 0) {
      // A symbol is flat: it sits at the height of the element's main top (a chair's seat), so a table top above it covers it.
      const depth = symbolDepth(d.tris.map((t) => [t.a, t.b, t.c] as const)) ?? d.maxZ;
      const host: number[] = [];
      for (let i = 0; i + 3 < segments.length; i += 4) {
        const a = apply(m, segments[i] ?? 0, segments[i + 1] ?? 0, 0);
        const b = apply(m, segments[i + 2] ?? 0, segments[i + 3] ?? 0, 0);
        if (useHidden) hidden.addEdge({ owner: id, a: [a[0], a[1], depth], b: [b[0], b[1], depth], ignoreOwn: true });
        else host.push(a[0], a[1], b[0], b[1]);
      }
      if (useHidden) heldCategory.set(id, d.category);
      else push("projection", d.category, host, d.underlay);
      symbols += 1;
      continue;
    }

    if (d.rule.synthesizeSymbol) {
      const localMmToHostMm = multiply(m, scaleMat(1 / unitMm));
      let hostMmToLocalMm: Mat4 | null = null;
      try {
        hostMmToLocalMm = invertAffine(localMmToHostMm);
      } catch {
        hostMmToLocalMm = null;
      }
      if (hostMmToLocalMm) {
        typeByElement ??= buildTypeByElement(api, modelId);
        const typeId = typeByElement.get(id);
        const typeLine = typeId !== undefined ? line(api, modelId, typeId) : undefined;
        const widthAttr = numberOf(field(elLine, "OverallWidth"));
        const heightAttr = numberOf(field(elLine, "OverallHeight"));
        const attrWidthMm = widthAttr !== undefined && widthAttr > 0 ? widthAttr * unitMm : 0;
        const attrHeightMm = heightAttr !== undefined && heightAttr > 0 ? heightAttr * unitMm : 0;
        const localBoundsMm = localBoundsFromTris(d.tris, hostMmToLocalMm, attrWidthMm, attrHeightMm);
        const operationType = resolveOperationType(elLine, typeLine);
        const predefinedType = resolvePredefinedType(elLine, typeLine);
        const symbolInput: LinkedPlanSymbolInput = {
          ifcEntity: d.category,
          ...(operationType !== undefined ? { operationType } : {}),
          ...(predefinedType !== undefined ? { predefinedType } : {}),
          widthMm: attrWidthMm > 0 ? attrWidthMm : Math.max(0, localBoundsMm.maxX - localBoundsMm.minX),
          depthMm: Math.max(0, localBoundsMm.maxY - localBoundsMm.minY),
          heightMm: attrHeightMm > 0 ? attrHeightMm : Math.max(0, localBoundsMm.maxZ - localBoundsMm.minZ),
          localBoundsMm,
          chordErrorMm: opts.chordErrorMm ?? 5,
          ...(d.rule.symbolConfig !== undefined ? { config: d.rule.symbolConfig } : {}),
        };
        const synthesized = d.rule.synthesizeSymbol(symbolInput);
        if (synthesized && synthesized.length >= 4) {
          const depth = symbolDepth(d.tris.map((t) => [t.a, t.b, t.c] as const)) ?? d.maxZ;
          const host: number[] = [];
          for (let i = 0; i + 3 < synthesized.length; i += 4) {
            const a = apply(localMmToHostMm, synthesized[i] ?? 0, synthesized[i + 1] ?? 0, 0);
            const b = apply(localMmToHostMm, synthesized[i + 2] ?? 0, synthesized[i + 3] ?? 0, 0);
            if (useHidden) hidden.addEdge({ owner: id, a: [a[0], a[1], depth], b: [b[0], b[1], depth], ignoreOwn: true });
            else host.push(a[0], a[1], b[0], b[1]);
          }
          if (useHidden) heldCategory.set(id, d.category);
          else push("projection", d.category, host, d.underlay);
          symbols += 1;
          continue;
        }
      }
    }

    symbolFallbacks += 1;
    drawFromMesh(id, d.category, d.tris, d.minZ, d.maxZ, d.underlay);
  }
  for (const [id, category] of footprintOverlays) {
    const { segments, found } = footprintSegments(ctx, id, true);
    if (!found || !segments.length) continue;
    const placement = refOf(field(line(api, modelId, id), "ObjectPlacement"));
    const world = placement === undefined ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : mat4(api.GetWorldTransformMatrix(modelId, placement));
    const m = multiply(rawToHostMm, world);
    const host: number[] = [];
    for (let i = 0; i + 3 < segments.length; i += 4) {
      const a = apply(m, segments[i] ?? 0, segments[i + 1] ?? 0, 0);
      const b = apply(m, segments[i + 2] ?? 0, segments[i + 3] ?? 0, 0);
      host.push(a[0], a[1], b[0], b[1]);
    }
    push("projection", `${category}${FOOTPRINT_GRID}`, host);
  }
  const tSymbols = performance.now();

  let hiddenStretches = 0;
  if (useHidden) {
    const resolved = hidden.resolve();
    hiddenStretches = resolved.hiddenStretches;
    for (const [owner, segs] of resolved.visible) {
      const category = heldCategory.get(owner);
      if (category) push("projection", category, segs);
    }
  }
  const tHidden = performance.now();

  let segmentsRaw = 0;
  let segmentsMerged = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const byLayer: Record<string, number> = {};
  const out: ReferenceLayer[] = [...layers.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, l]) => {
      segmentsRaw += l.segments.length / 4;
      const merged = mergeCollinear(l.segments, 1).map((n) => Math.round(n * 10) / 10);
      segmentsMerged += merged.length / 4;
      byLayer[key] = merged.length / 4;
      for (let i = 0; i + 1 < merged.length; i += 2) {
        const x = merged[i] ?? 0;
        const y = merged[i + 1] ?? 0;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      return { id: `${opts.id}:${key.toLowerCase()}`, discipline: opts.discipline, kind: l.kind, category: l.category, segments: merged };
    });
  const tMerge = performance.now();

  const plan: ReferencePlan = {
    id: opts.id,
    source: { file: opts.file, sha256: createHash("sha256").update(opts.bytes).digest("hex") },
    level: { name: level.name, elevationMm: Math.round(levelZ * 10) / 10 },
    cutHeightMm: opts.cutAboveLevelMm,
    ...(Object.keys(wallCuts).length ? { wallCuts } : {}),
    bounds: { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } },
    layers: out,
    labels: [],
  };
  const r = (n: number) => Math.round(n);
  return {
    wallSource: { modelId: opts.id, label: opts.file, elements: cutWalls },
    plan,
    frame,
    level,
    stats: {
      elementsWithGeometry,
      cut,
      beyond,
      symbols,
      above,
      belowLevel,
      notShownThere,
      otherCategory,
      symbolFallbacks,
      small,
      hiddenStretches,
      occluders: hidden.occluderCount,
      unsupportedCurves: Object.fromEntries(ctx.unsupported),
      segmentsRaw,
      segmentsMerged,
      byLayer,
      ms: { frame: r(tFrame - t0), stream: r(tStream - tFrame), symbols: r(tSymbols - tStream), hidden: r(tHidden - tSymbols), merge: r(tMerge - tHidden), total: r(tMerge - t0) },
    },
  };
}

/**
 * Room labels from IfcSpace (name + number) at plan positions, for spaces whose
 * height range contains the cut. Host frame, millimetres.
 */
export function ifcSpaceLabels(api: IfcApi, modelId: number, ifcToHostMetres: Mat4, cutZMm: number): ReferenceLabel[] {
  const frame = deriveModelFrame(api, modelId);
  const m = multiply(scaleMat(1000), multiply(ifcToHostMetres, frame.meshToIfcMetres));
  const labels: ReferenceLabel[] = [];
  api.StreamAllMeshesWithTypes(modelId, [WebIFC.IFCSPACE], (mesh) => {
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const geoms = mesh.geometries;
    for (let g = 0; g < geoms.size(); g++) {
      const pg = geoms.get(g);
      const geom = api.GetGeometry(modelId, pg.geometryExpressID);
      const v = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
      const pm = multiply(m, mat4(pg.flatTransformation));
      for (let i = 0; i + 5 < v.length; i += 6) {
        const [x, y, z] = apply(pm, v[i] ?? 0, v[i + 1] ?? 0, v[i + 2] ?? 0);
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      geom.delete();
    }
    if (!(minZ <= cutZMm && maxZ >= cutZMm)) return;
    const l = line(api, modelId, mesh.expressID);
    const number = stringOf(field(l, "Name"));
    const name = stringOf(field(l, "LongName"));
    const text = name && number && name !== number ? `${name} ${number}` : (name ?? number);
    if (text) labels.push({ text, at: { x: Math.round((minX + maxX) / 2), y: Math.round((minY + maxY) / 2) } });
  });
  return labels;
}

// ---------------------------------------------------------------------------
// Vertical sections and the storey list.

/** Elements a vertical section cuts (walls, floors, roofs, structure) and draws beyond. */
const SECTION_CATEGORIES = new Set([
  "IFCWALL",
  "IFCWALLSTANDARDCASE",
  "IFCCURTAINWALL",
  "IFCCOLUMN",
  "IFCMEMBER",
  "IFCPLATE",
  "IFCWINDOW",
  "IFCRAILING",
  "IFCSTAIR",
  "IFCSTAIRFLIGHT",
  "IFCSLAB",
  "IFCROOF",
  "IFCBEAM",
  "IFCCOVERING",
  "IFCDOOR",
  "IFCFOOTING",
]);

export interface SectionCutOptions {
  readonly id: string;
  readonly file: string;
  readonly bytes: Uint8Array;
  readonly discipline: ReferenceDiscipline;
  /** IFC -> host IFC, column-major, metres, Z-up. */
  readonly ifcToHostMetres: Mat4;
  /** The cut line in host plan millimetres, which side it looks at, and how far. */
  readonly cut: { readonly start: { x: number; y: number }; readonly end: { x: number; y: number }; readonly direction: 1 | -1; readonly depthMm: number };
  /** Remove linework behind nearer elements and behind what the cut passes through. Default true. */
  readonly hiddenLines?: boolean;
  /** Leave out elements beyond the cut smaller than this across, mm. Default 0. */
  readonly minObjectMm?: number;
  /** IFC GlobalIds of elements the view hides one by one, left out with their parts. */
  readonly skipGlobalIds?: readonly string[];
}

export interface SectionCutResult {
  /** Linework in the section's drawing frame: x = distance along the cut from the end at the viewer's left (`seenCut`), y = elevation (host mm). */
  readonly plan: ReferencePlan;
  readonly stats: { readonly elementsWithGeometry: number; readonly cut: number; readonly beyond: number; readonly skipped: number; readonly small: number; readonly hiddenStretches: number; readonly ms: number };
}

/**
 * A linked IFC cut by a vertical section, in the section's own frame. Cut
 * linework comes from intersecting each element's triangles with the cut
 * plane; elements beyond (up to the far clip) draw the outline of the faces
 * that look back at the viewer, with hidden lines removed by the kernel's
 * engine: faces turned toward the viewer, and the convex outlines of what
 * the cut passes through, cover what lies behind them.
 */
export function cutIfcSection(api: IfcApi, modelId: number, opts: SectionCutOptions): SectionCutResult {
  const t0 = performance.now();
  const frame = deriveModelFrame(api, modelId);
  const meshToHostMm = multiply(scaleMat(1000), multiply(opts.ifcToHostMetres, frame.meshToIfcMetres));
  const { start, end, depthMm } = seenCut(opts.cut);
  const len = Math.hypot(end.x - start.x, end.y - start.y);
  if (!(len > 0)) throw new Error("The section cut line has no length");
  const ax = (end.x - start.x) / len;
  const ay = (end.y - start.y) / len;
  const lx = -ay;
  const ly = ax;
  // (u, v, -w): u along the cut from the viewer's left, v up, w away from the viewer.
  const toSection = (p: Vec3): Vec3 => {
    const dx = p[0] - start.x;
    const dy = p[1] - start.y;
    return [dx * ax + dy * ay, p[2], -(dx * lx + dy * ly)];
  };
  const layers = new Map<string, { kind: "cut" | "projection"; category: string; segments: number[] }>();
  const push = (kind: "cut" | "projection", category: string, segs: readonly number[]) => {
    if (!segs.length) return;
    const key = `${kind}:${category}`;
    const layer = layers.get(key) ?? { kind, category, segments: [] };
    for (const v of segs) layer.segments.push(v);
    layers.set(key, layer);
  };
  let elementsWithGeometry = 0;
  let cut = 0;
  let beyond = 0;
  let skipped = 0;
  let small = 0;
  const useHidden = opts.hiddenLines !== false;
  const hidden = new LinkedHiddenLines();
  const heldCategory = new Map<number, string>();
  const minObject = opts.minObjectMm ?? 0;
  const hiddenOnes = skippedExpressIds(api, modelId, opts.skipGlobalIds);
  api.StreamAllMeshes(modelId, (mesh) => {
    elementsWithGeometry += 1;
    if (hiddenOnes?.has(mesh.expressID)) return;
    const category = typeName(api, modelId, mesh.expressID);
    if (!SECTION_CATEGORIES.has(category)) {
      skipped += 1;
      return;
    }
    const tris: Array<readonly [Vec3, Vec3, Vec3]> = [];
    let minW = Infinity;
    let maxW = -Infinity;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    const geoms = mesh.geometries;
    for (let g = 0; g < geoms.size(); g++) {
      const pg = geoms.get(g);
      const geom = api.GetGeometry(modelId, pg.geometryExpressID);
      const v = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
      const idx = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
      const m = multiply(meshToHostMm, mat4(pg.flatTransformation));
      const pts: Vec3[] = [];
      for (let i = 0; i + 5 < v.length; i += 6) {
        const p = toSection(apply(m, v[i] ?? 0, v[i + 1] ?? 0, v[i + 2] ?? 0));
        pts.push(p);
        // Stored as -w: w = -p[2].
        if (-p[2] < minW) minW = -p[2];
        if (-p[2] > maxW) maxW = -p[2];
        if (p[0] < minU) minU = p[0];
        if (p[0] > maxU) maxU = p[0];
        if (p[1] < minV) minV = p[1];
        if (p[1] > maxV) maxV = p[1];
      }
      for (let k = 0; k + 2 < idx.length; k += 3) {
        const a = pts[idx[k] ?? 0];
        const b = pts[idx[k + 1] ?? 0];
        const c = pts[idx[k + 2] ?? 0];
        if (a && b && c) tris.push([a, b, c]);
      }
      geom.delete();
    }
    if (maxW < 0 || minW > depthMm) {
      skipped += 1;
      return;
    }
    const isCut = minW < 0 && maxW > 0;
    if (!isCut && minObject > 0 && Math.max(maxU - minU, maxV - minV, maxW - minW) < minObject) {
      small += 1;
      return;
    }
    if (isCut) {
      const segs: number[] = [];
      for (const [a, b, c] of tris) {
        const s = cutTriangle(a, b, c, 0, 0.5);
        if (s) segs.push(...s);
      }
      push("cut", category, segs);
      if (useHidden) for (const loop of closedLoops(segs, 1)) hidden.addConvexLoop(mesh.expressID, loop, 0);
      cut += 1;
    } else {
      beyond += 1;
    }
    // What lies beyond the cut plane (w >= 0, so -w <= 0) shows as the outline of the faces turned toward the viewer.
    const behind = tris.filter(([a, b, c]) => a[2] <= 0.5 && b[2] <= 0.5 && c[2] <= 0.5 && Math.max(-a[2], -b[2], -c[2]) <= depthMm);
    if (!useHidden) {
      push("projection", category, upFacingOutline(behind, 0.5));
      return;
    }
    heldCategory.set(mesh.expressID, category);
    for (const [a, b, c] of behind) if (normalZ(a, b, c) >= 0.2) hidden.addTriangle(mesh.expressID, a, b, c);
    for (const [a, b] of facingOutline3d(behind, 0.5)) hidden.addEdge({ owner: mesh.expressID, a, b, ignoreOwn: false });
  });
  let hiddenStretches = 0;
  if (useHidden) {
    const resolved = hidden.resolve();
    hiddenStretches = resolved.hiddenStretches;
    for (const [owner, segs] of resolved.visible) {
      const category = heldCategory.get(owner);
      if (category) push("projection", category, segs);
    }
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const out: ReferenceLayer[] = [...layers.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, l]) => {
      const merged = mergeCollinear(l.segments, 1).map((n) => Math.round(n * 10) / 10);
      for (let i = 0; i + 1 < merged.length; i += 2) {
        const x = merged[i] ?? 0;
        const y = merged[i + 1] ?? 0;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      return { id: `${opts.id}:section:${key.toLowerCase()}`, discipline: opts.discipline, kind: l.kind, category: l.category, segments: merged };
    });
  const plan: ReferencePlan = {
    id: opts.id,
    source: { file: opts.file, sha256: createHash("sha256").update(opts.bytes).digest("hex") },
    level: { name: "section", elevationMm: 0 },
    cutHeightMm: 0,
    bounds: Number.isFinite(minX) ? { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } } : { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } },
    layers: out,
    labels: [],
  };
  return { plan, stats: { elementsWithGeometry, cut, beyond, skipped, small, hiddenStretches, ms: Math.round(performance.now() - t0) } };
}

/** Every storey in the file with its elevation in the host frame (mm), for matching a view's level. */
export function listStoreys(api: IfcApi, modelId: number, ifcToHostMetres: Mat4): Array<{ name: string; elevationMm: number }> {
  // Heights need only the unit. The cut that follows still refuses a file whose shapes can't be placed.
  const { metres } = lengthUnit(api, modelId);
  const ids = api.GetLineIDsWithType(modelId, WebIFC.IFCBUILDINGSTOREY);
  const out: Array<{ name: string; elevationMm: number }> = [];
  for (let i = 0; i < ids.size(); i++) {
    const s = line(api, modelId, ids.get(i));
    const name = stringOf(field(s, "Name"));
    const placement = refOf(field(s, "ObjectPlacement"));
    if (!name || placement === undefined) continue;
    const world = mat4(api.GetWorldTransformMatrix(modelId, placement));
    const z = apply(multiply(scaleMat(1000), ifcToHostMetres), 0, 0, (world[14] ?? 0) * metres)[2];
    out.push({ name, elevationMm: Math.round(z * 10) / 10 });
  }
  return out;
}
