import { slideContactBounds, slideContactInterval, slideRoundoff } from "./slide-contact";
import { linkedMoveBounds, type MoveLink } from "./linked-bounds";
import { modelNamesLink } from "./model-names-link";
import {
  copyPlainData, isPlainData, copyPoint, copyVector, typicalOf, virtualCopyId, componentBaseMm, componentPlanOutline, keepsOwnHeight, storedComponentHeightMm, PART_MOUNTS, resolvedColumnSpan, resolvedModelPrisms, type TypicalCopy, type TypicalSpec,
  memberSectionOutline, readSlabEdgeThickenings, statedBeamDimensions, activeClassRegistry, canonicalJson, classSolidsFace, classSolidsOf, elementTypeValue, elementValues, hostedIds, importedBodyGeometryKey, joinsChangeNothing, kindRowOf, lineJoinsOf, mountedGeometry, mountPoint,
  partBaseMm, partToWorld, runOuterSize, sha256HexOf, slabEdgeBodies, wallBodyProfile, type BimElement, type Component, type ModelState, type PartInstance, type ResolvedSlider, type Vec3,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, boxConvex, growAabb, loftConvex, p3, type Aabb, type Convex, type P3 } from "@permitzip/bim-lint";
import { moveCeilingEnvelope, moveClassEnvelope, movePassageLining, moveStairOuter, moveWallAroundOpenings, moveWallBinding, moveWallEnvelope } from "./move-building-envelope";
import { moveHeldPieces } from "./move-held-part";
import { moveParkedModeledPart } from "./move-parked-part";
import { moveFittingEnvelope, moveRouteGeometry, moveRunEnvelope, moveSlopedDuctOuter } from "./move-run-envelope";
import { classSolidConvexes, elementShape, partPieces, partPrimitives, placedFloor } from "@permitzip/bim-lint";
import { bodilessRecord } from "./bodiless-record";
import { missesNumber, recordMissesNumber } from "./missing-number";
import type { RigidMove } from "./rigid-move";

/** Complete native model, one placed body; displacements from its parked pose in its own frame.
 * A move that starts away from that pose reads clear only if the straight way from there to the start is clear too.
 * To ask about a part that got there some other way, place it at the start and ask from 0. */
export interface StraightMove {
  partId: string; kind: "slide" | "unsupported"; localAxis: Vec3; fromMm: number; toMm: number;
  /** Ids of what the part stands on. One is excused from a level slide only when all of it lies at or below the part's
   * lowest point, so touching it is standing on it. Any other stays in the way. This doesn't check that it holds the part up. */
  restsOn?: readonly string[];
}
/** Why a move that starts away from the parked pose isn't proven: the part may meet this obstacle on the way there. */
export const WAY_NOT_CLEAR = "way-to-the-start-not-clear";
/** Whether a move from one travel or angle to another leaves out the parked pose, at 0. */
export const startsAway = (from: number, to: number) => Math.min(from, to) > 0 || Math.max(from, to) < 0;
/** Host-independent order: the basis hash must not depend on the runtime's locale collation. */
export const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export interface MoveUncertainty {
  readonly obstacleId: string;
  readonly reason: string;
  /** The earliest the obstacle could matter. 0 if no spatial enclosure is known, or if it may be met before the move starts. */
  readonly earliestPossibleMm: number;
  /** One unbroken span of possible contact, not a contact interval. An obstacle has a row for each of its spans. */
  readonly possibleSpanMm: readonly [number, number] | null;
}
export interface MovePrefix {
  /** Proof from the requested starting pose up to this travel (exclusive unless `includesLimit`). */
  readonly distanceMm: number;
  readonly includesLimit: boolean;
  readonly limits: readonly { readonly kind: "witness" | "uncertainty"; readonly obstacleId: string }[];
}
export interface MoveAnswer {
  state: "clear" | "blocked" | "not-proven";
  contacts: { obstacleId: string; enterMm: number; exitMm: number }[];
  unresolved: string[];
  unresolvedEvidence: readonly MoveUncertainty[];
  prefix: MovePrefix;
  /** May be null even when contacts exist: an earlier obstacle wasn't resolved. */
  firstContactMm: number | null;
  /** All travel strictly below this distance was checked; not a pose safe to commit. */
  clearBeforeMm: number;
  /** A reference is a certified analysis input, not obstacle geometry. */
  coverage: { id: string; grade: "exact" | "outer" | "unknown" | "reference"; reason: string }[];
  basis: { modelId: string; revision: number; moveKey: string; geometryKey: string; contact: "closed"; toleranceMm: 0 };
}
export function isMoveAnswerCurrent(a: Pick<MoveAnswer, "basis">, b: Pick<MoveAnswer, "basis">): boolean {
  return a.basis.modelId === b.basis.modelId && a.basis.revision === b.basis.revision &&
    a.basis.moveKey === b.basis.moveKey && a.basis.geometryKey === b.basis.geometryKey;
}
export type Body = { pieces: readonly Convex[]; grade: "exact" | "outer" | "unknown" | "reference"; reason: string; residency?: unknown;
  /** Which pieces of an "outer" body are the solid itself, in the order of `pieces`. The others only rule contact out. */
  exactPieces?: readonly boolean[];
  /** The lowest point of the solid itself, when an outer bound of a round piece may dip below it. */
  lowestMm?: number;
  /** Nobody stated its height, so its pieces stop at a height that is no top. Read it with `readFor`. */
  topNotStated?: true;
  /** How far rounding in earlier moves can have put it from its true place. */
  offMm?: number;
  inexactTurn?: boolean;
  /** The same for heights alone, and for the angle it may have tilted, in radians. */
  heightOffMm?: number; tiltOff?: number };
const unknown = (reason: string, residency?: unknown): Body => ({pieces: [], grade: "unknown", reason, residency});
export const finite = (v: P3) => [v.x,v.y,v.z].every(Number.isFinite);
const valid = (c: Convex) => c.points.length >= 4 && c.normals.length >= 3 && c.edges.length >= 3 && [...c.points,...c.normals,...c.edges].every(finite);
function parts(pieces: readonly Convex[], grade: "exact" | "outer", reason: string): Body {
  return pieces.length && pieces.every(valid) ? {pieces, grade, reason} : unknown("invalid-or-empty-solid");
}
function translate(c: Convex, direction: P3, s: number): Convex {
  return {...c, points:c.points.map(p => p3(p.x + s*direction.x, p.y + s*direction.y, p.z + s*direction.z))};
}
export function axisOf(part: PartInstance, local: Vec3): P3 | null {
  // Requests can come from code that isn't type-checked. A null here would count as 0 and point along another line.
  if (!Array.isArray(local) || local.length !== 3 || !local.every(Number.isFinite)) return null;
  const [a,b,c] = mountPoint(part.mount,local), n = Math.hypot(a,b,c);
  if (!Number.isFinite(n) || n === 0) return null;
  const xy = partToWorld({position:{x:0,y:0}, rotationDeg:part.rotationDeg},{x:a/n,y:b/n});
  return p3(xy.x,xy.y,c/n);
}
/** The way a part slides, once it has been moved. */
export function slideLine(part: PartInstance, local: Vec3, at: RigidMove | undefined): P3 | null {
  const along = axisOf(part, local), way = along && at ? at.vector(along) : along;
  return way && finite(way) ? way : null;
}
// Explicitly nonphysical records; unknown/new kinds are NOT silently omitted.
export const nonphysical: ReadonlySet<string> = new Set(["level","part_type","element_type","view","view_template","sheet","sheet_set","tag","dimension","viewport",
  "drawing_item","grid","room","space","zone","space_separator","reference_plane","mounting_plane","mep_system","service_link",
  // Typed model metadata: service sizing records/demand anchors, project coordinate datums,
  // records of decisions/lifecycle, and an underlay drawn as a 2-D reference only. No
  // inference from an id, missing body, or class prefix (an electrical panel is a Part).
  "service_catalog","load_point","site","organization","determination","rule","divergence",
  "construction_stage","issued_artifact","submittal","question","drawing_underlay"]);
function ringCenter(ring: readonly P3[]): P3 {
  // Summed from the first point, so a large site coordinate doesn't add up its rounding.
  const o = ring[0] ?? p3(0,0,0);
  const sum = ring.reduce((s,q) => p3(s.x+q.x-o.x,s.y+q.y-o.y,s.z+q.z-o.z),p3(0,0,0));
  return p3(o.x+sum.x/ring.length,o.y+sum.y/ring.length,o.z+sum.z/ring.length);
}
const bottomOf = (c: Convex) => aabbOfPoints(c.points).min.z;
/** The lowest point of the true round drawn as `p`: its drawn corners may straddle it, and its outer bound may dip below. */
function roundBottom(p: Convex): number {
  const n = p.points.length/2;
  const a = ringCenter(p.points.slice(0,n)), b = ringCenter(p.points.slice(n));
  const radius = Math.max(...p.points.slice(0,n).map(q => Math.hypot(q.x-a.x,q.y-a.y,q.z-a.z)));
  const level = Math.hypot(b.x-a.x,b.y-a.y);
  return Math.min(a.z,b.z)-radius*level/Math.hypot(level,b.z-a.z);
}
/** A regular INSCRIBED ring from the analytic drawing is not an outer bound. Move its vertices
 * to the circumscribed ring in the same plane (any circle at this radius is then contained). */
/** Its corners moved out until its flats touch the true round. */
export function outerCylinder(p: Convex): Convex {
  const n = p.points.length/2;
  const points: P3[] = [];
  for (let k=0; k<2; k++) {
    const ring = p.points.slice(n*k,n*(k+1));
    const c = ringCenter(ring), f = (1 + 1e-12)/Math.cos(Math.PI/n);
    for (const q of ring) points.push(p3(c.x+(q.x-c.x)*f,c.y+(q.y-c.y)*f,c.z+(q.z-c.z)*f));
  }
  return {...p,points};
}
/** A prism with every side's direction kept: two nearly parallel sides of a taper or a slab can each be the one that clears. */
function everySide(p: Convex): Convex {
  const n = p.points.length/2;
  return loftConvex(p.points.slice(0,n),p.points.slice(n),{preserveDirections:true});
}
/** A beam or column the kernel draws itself. A plain rectangle of a stated size is exactly the drawn solid, so it may
 * witness contact. An outlined section, a hosted cut or a top the viewer trims under a slab only rules contact out. */
function kernelDrawnMember(els: ModelState["elements"], e: Extract<BimElement, {kind:"beam"|"column"}>, byName: (name:string)=>number|null, trimmed=false): Body {
  // A class this build doesn't know may have a body we can't see.
  if(e.classId && !activeClassRegistry().getClass(e.classId)) return unknown("member-class-not-known");
  const s=elementShape(els,e,byName);
  if(!s || s.layer !== undefined) return unknown("world-geometry-not-resolved");
  const exact=!trimmed && !memberSectionOutline(e) && hostedIds(els,e.id).length===0;
  return parts(s.pieces(),exact?"exact":"outer",exact?"plain-rectangular-"+e.kind:"own-section-or-trimmed-"+e.kind);
}
/** A flat slab's turned-down edges as the mesh export draws them: one convex band per slab edge, rectangular or tapered.
 * Keep near-parallel sides: a long shallow taper's inner face may be all that separates it from the moving part. */
function slabEdgePieces(slab: Extract<BimElement, {kind:"slab"}>, floorMm: number): Convex[] {
  const ring = (points: readonly { x: number; y: number }[], z: number) => points.map(q => p3(q.x,q.y,z));
  return slabEdgeBodies(slab,floorMm).flatMap(b => b.segments.map(s => loftConvex(
    ring([s.outerA,s.outerB,s.innerBotB,s.innerBotA],b.bottomZ), ring([s.outerA,s.outerB,s.innerTopB,s.innerTopA],b.underZ), { preserveDirections: true })));
}
/** How far up the pieces of furniture with no stated height go, 10,000 km. It is no top: `readFor` refuses a move that gets near it. */
const UNSTATED_TOP_MM = 1e10;
/** What stands in the way, for a move that gets no higher than `highestMm`. A solid whose top nobody stated is drawn only so far up.
 * A move past the middle of that isn't known to pass over it, so the solid is unknown there. Half leaves room for any rounding. */
export function readFor(o: Body, highestMm: number): Body {
  const reaches = (c: Convex) => { const { min, max } = aabbOfPoints(c.points); return highestMm <= (min.z + max.z) / 2; };
  return !o.topNotStated || o.pieces.every(reaches) ? o : unknown(o.reason);
}
/** Furniture and casework, as the box the 3D view draws. Only a stated height can witness contact: without one, the piece is
 * ruled out by its plan outline alone, at any height from its floor up. */
function furnitureBody(els: ModelState["elements"], e: Component, byName: (name:string)=>number|null): Body {
  const classes=activeClassRegistry();
  if(e.classId && !classes.getClass(e.classId) || classSolidsFace(e,els,classes)) return unknown("furniture-class-not-bounded");
  const floor=placedFloor(els,e,byName);
  if(floor.layer!==null) return unknown("furniture-level-missing");
  if(!(e.size.x>0 && e.size.y>0)) return unknown("furniture-size-not-stated");
  const height=storedComponentHeightMm(e), z0=floor.floorMm+componentBaseMm(e), outline=componentPlanOutline(e);
  const ring=(z:number)=>outline.map(q=>p3(q.x,q.y,z));
  const solid=[loftConvex(ring(z0),ring(z0+(height??UNSTATED_TOP_MM)),{preserveDirections:true})];
  if(height!==null) return parts(solid,"exact","furniture-at-its-stated-height");
  const open=parts(solid,"outer","furniture-height-not-stated");
  return open.pieces.length ? {...open,topNotStated:true} : open;
}
function body(m: ModelState, e: BimElement, byName: (name:string)=>number|null, obstacle:boolean, levels: readonly Extract<BimElement, {kind:"level"}>[]): Body {
  const els=m.elements;
  if (obstacle) {
    const row=kindRowOf(e.kind);
    const evidence=row?.moveObstacle?.(e,els);
    if (evidence?.mode==="unresolved") return unknown(evidence.reason,e);
    if (evidence?.mode==="reference" && !row?.solid && !row?.displaySupplement &&
      !classSolidsFace(e,els,activeClassRegistry())) {
      // Keep the excluded record in the coverage and stability receipt. An
      // explicit reference is not a silent skip of a bodiless physical kind.
      return {pieces:[],grade:"reference",reason:evidence.reason,residency:e};
    }
    const bodiless=bodilessRecord(e,els);
    if (bodiless) return {pieces:[],grade:"reference",reason:bodiless};
  }
  if (e.kind === "part") {
    const t=els[e.typeId];
    if (e.planned || t?.kind !== "part_type" || els[e.levelId]?.kind !== "level") return unknown("part-placement-or-type-missing");
    const def=t.definition;
    if (e.curbMm !== undefined && e.curbMm !== 0) return unknown("part-curb-not-bounded");
    if (e.mount !== undefined && !PART_MOUNTS.includes(e.mount)) return unknown("unknown-part-mount");
    const intake = e.intakes || def.connectors?.some(c=>c.intake);
    const prisms = def.model && !intake ? resolvedModelPrisms(def, e.values) : null;
    if ((def.model && !prisms) || intake) {
      const imports = def.model?.features.filter(f=>f.kind==="imported").map(f=>{
        return [f.body.contentHash, importedBodyGeometryKey(f.body,"fine")];
      });
      if (obstacle && def.model && !imports?.length) {
        const envelope=moveParkedModeledPart(m,e,def);
        if (envelope) return parts(envelope.pieces,"outer",envelope.reason);
      }
      const held = obstacle || intake ? null : moveHeldPieces(m,e,def);
      if (held) return {...parts(held.map(p=>p.round ? outerCylinder(p.solid) : p.solid),held.some(p=>p.round) ? "outer" : "exact","bodies-held-at-saved-joints"),
        exactPieces:held.map(p=>!p.round),lowestMm:Math.min(...held.map(p=>p.round ? roundBottom(p.solid) : bottomOf(p.solid)))};
      return unknown(imports?.some(x=>!x[1]) ? "unloaded-imported-body" : "unsupported-modeled-or-intake-body", imports);
    }
    const r=prisms ? { prims: mountedGeometry(prisms,e.mount) } : partPrimitives(t,e);
    if ("error" in r || !r.prims.length) return unknown("unresolved-primitives");
    let exact=true, lowestMm=Infinity;
    const pieces:Convex[]=[];
    const base=partBaseMm(m,e);
    for(const prim of r.prims) {
      // The clash resolver splits notched extrusions. Every piece can limit the slide.
      const resolved=partPieces(e,[prim],base);
      if(!resolved.length) return unknown("invalid-native-primitive");
      const upright=prisms!==null && prim.kind==="extrusion";
      if(prim.kind!=="box" && !upright) exact=false;
      for(const piece of resolved) {
        pieces.push(prim.kind==="cylinder" ? outerCylinder(piece) : upright ? everySide(piece) : piece);
        lowestMm=Math.min(lowestMm,prim.kind==="cylinder" ? roundBottom(piece) : bottomOf(piece));
      }
    }
    return {...parts(pieces,exact?"exact":"outer",!exact?"circumscribed-or-hulled-primitive":r.prims.every(p=>p.kind==="box")?"placed-boxes":"placed-convex-prisms"),lowestMm};
  }
  if (e.kind==="beam") {
    const z=placedFloor(els,e,byName); if(z.layer!==null) return unknown("beam-level-missing");
    const s=classSolidsOf(e,{elements:els,floorMm:z.floorMm},activeClassRegistry(),"check");
    // No class body: the kernel draws this beam itself, as its own outline or its stated width and depth.
    // The 200 x 400 drawing default is a placeholder and stays unknown.
    if(s===null) {
      if(e.placement?.kind!=="line" || e.placement.lateral!=="center" || !memberSectionOutline(e) && !statedBeamDimensions(els,e))
        return unknown("beam-size-or-placement-not-stated");
      return kernelDrawnMember(els,e,byName);
    }
    if(!s.length || !s.every(p=>p.resolvedSection && p.shape.form==="prisms"))
      return unknown("beam-section-not-certified");
    // Only the envelope is certified in V1; never promote fallback or rounded profiles.
    const p=classSolidConvexes(s);
    return parts(p,"outer","resolved-section-prisms");
  }
  if (e.kind === "component" && keepsOwnHeight(e.category)) return furnitureBody(els,e,byName);
  if (e.kind === "run_fitting") {
    const valid = moveRouteGeometry(e);
    if (!valid.ok) return unknown(valid.reason);
    const box = moveFittingEnvelope(m, e);
    return box ? parts([boxConvex(box)], "outer", "fitting-body-and-wrap-envelope") : unknown("fitting-body-not-bounded");
  }
  if (e.kind === "run_segment") {
    if (els[e.levelId]?.kind !== "level") return unknown("run-level-missing");
    const route = moveRouteGeometry(e);
    if (!route.ok) return unknown(route.reason);
    // Only a closed rectangular duct with no cutbacks, bend, differing elevation
    // or alternative open section may witness contact in V1.
    if (e.domain === "duct" && e.size.shape === "rect" && e.size.openWallMm === undefined && !e.flex &&
      !e.links.start && !e.links.end && e.start.z === e.end.z) {
      const outer = runOuterSize(e.size,e.insulation);
      // The legacy lint helper rounds a wrap to 0.001 mm whereas the
      // drawn insulation rings have the raw dimensions. If they differ,
      // the positive proof falls back to the conservative route envelope.
      if (outer.shape === "rect" && outer.width === e.size.width + 2 * route.wrapMm &&
        outer.height === e.size.height + 2 * route.wrapMm) {
        const s = elementShape(els, e, byName);
        return s ? parts(s.pieces(), "exact", "level-rectangular-duct-with-insulation") : unknown("duct-shape-unavailable");
      }
    }
    const narrow=moveSlopedDuctOuter(m,e,route.wrapMm);
    if(narrow&&valid(narrow)) return parts([narrow],"outer","sloped-rectangular-duct-local-envelope");
    const box = moveRunEnvelope(m, e);
    return box ? parts([boxConvex(box)], "outer", "swept-run-and-wrap-envelope") : unknown("run-body-not-bounded");
  }
  const outerBox = (b: Aabb | null, good: string, bad: string) =>
    b ? parts([boxConvex(b)], "outer", good) : unknown(bad);
  if (String(e.kind) === "architecture.stair") {
    const pieces = moveStairOuter(m, e);
    return pieces ? parts(pieces, "outer", "whole-stair-with-guards-and-landings") : unknown("whole-stair-envelope-unavailable");
  }
  if(e.kind==="ceiling") return outerBox(moveCeilingEnvelope(m,e,levels),"ceiling-board-and-soffit-skirt","ceiling-body-not-bounded");
  if(e.kind==="slab" && (e.placement?.kind==="area" && e.placement.slope)) return unknown("sloping-slab");
  if(e.kind==="wall") {
    if (e.classId && e.classId !== "arch.wall") return unknown("wall-class-not-bounded");
    const binding=moveWallBinding(m,e);
    if (binding==="unresolved") return unknown("wall-bound-body-missing-or-stale");
    const joins=lineJoinsOf(els,e.id);
    const profiled=wallBodyProfile(e) || e.endAttachments;
    const curtain=elementTypeValue(els,e,"architecture.wall_function")==="CURTAIN";
    const hosted=hostedIds(els, e.id).length > 0;
    if(binding==="resolved" || e.height<300 || profiled || curtain || hosted || e.cuts?.length || joins && !joinsChangeNothing(joins)) {
      const uncut=moveWallEnvelope(m,e), open=uncut && hosted ? moveWallAroundOpenings(m,e) : null;
      if(open) return parts(open,"outer","wall-in-pieces-around-its-openings");
      return outerBox(uncut,binding==="resolved"?"verified-bound-wall-envelope":"joined-or-profiled-wall-envelope","wall-body-not-bounded");
    }
    if(e.placement && (e.placement.kind!=="line" || e.placement.lateral!=="center") ||
      !(e.height>0 && e.thickness>0)) return unknown("unsupported-wall-placement");
  }
  if (e.kind === "column") {
    const floor = placedFloor(els, e, byName);
    const span = floor.layer === null && resolvedColumnSpan(els, e, floor.floorMm);
    if (!span || (span.topLevelId && span.heightMm < 300)) return unknown("column-span-not-bounded");
    // A legacy concrete column can carry the same outline, cuts and top tie
    // without a class. Resolve both through the same evidence check.
    const drawn = e.classId
      ? classSolidsOf(e,{elements:els,floorMm:floor.floorMm},activeClassRegistry(),"check")===null
      : e.material==="concrete";
    if (drawn) return kernelDrawnMember(els,e,byName,Boolean(span.topLevelId));
  }
  if (e.kind === "opening") {
    const lining = movePassageLining(m, e);
    if (lining) return lining.length ? parts(lining, "outer", "passage-lining") :
      {pieces: [], grade: "reference", reason: "opening-with-nothing-in-it", residency: e};
  }
  if (e.kind!=="wall" && e.kind!=="slab")
    return outerBox(moveClassEnvelope(m,e),"registered-whole-solid-envelope","unsupported-physical-record:"+e.kind);
  const s=elementShape(els,e,byName);
  if(!s || s.layer !== undefined) return unknown("world-geometry-not-resolved");
  const cut=hostedIds(els, e.id).length > 0;
  const pieces=e.kind==="slab" ? s.pieces().map(everySide) : s.pieces();
  // The shared clash shape is the slab's own prism. Its turned-down edges hang below that, so add them here.
  if (e.kind === "slab" && e.edgeThickenings?.length) {
    // An edge the kernel keeps but cannot place is concrete at an unknown spot, never proof of a clear path.
    if (readSlabEdgeThickenings(e).dormant.length) return unknown("slab-edge-not-resolved");
    const edges = slabEdgePieces(e, placedFloor(els, e, byName).floorMm);
    if (edges.length) return parts([...pieces, ...edges], cut ? "outer" : "exact",
      cut ? "uncut-host-envelope" : "flat-slab-with-holes-and-turned-down-edges");
  }
  return parts(pieces,cut?"outer":"exact",cut?"uncut-host-envelope":e.kind==="slab"?"flat-slab-with-authored-holes":"plain-wall");
}

const mapped = (c: Convex, point: (p: P3) => P3, vector: (v: P3) => P3): Convex =>
  ({ points: c.points.map(point), normals: c.normals.map(vector), edges: c.edges.map(vector) });

/** Transform the resolved body, including off-centre features and reflected
 * normals. Replacing only the part yaw loses handedness and hosted geometry. */
function copiedBody(source: Body, spec: TypicalSpec, copy: TypicalCopy): Body {
  if (!source.pieces.length) return source;
  if (missesNumber(copy) || missesNumber(spec.basePoint)) return unknown("typical-copy-number-missing");
  const point = (p: P3) => ({ ...copyPoint(spec, copy, p), z: p.z });
  const vector = (p: P3) => ({ ...copyVector(copy, p), z: p.z });
  const pieces = source.pieces.map(c => mapped(c, point, vector));
  return pieces.every(valid) ? { ...source, pieces } : unknown("invalid-typical-transform");
}

/** The same solid where earlier moves left it. A tilted one has its lowest point read from its pieces again. */
function movedBody(source: Body, at: RigidMove | undefined, next?: RigidMove | null): Body {
  if (!at || !source.pieces.length) return source;
  const pieces = source.pieces.map(c => mapped(c, at.point, at.vector));
  if (!pieces.every(valid)) return unknown("invalid-earlier-move");
  const { lowestMm, ...rest } = source;
  const most = (of: "offMm" | "heightOffMm") => Math.max(...source.pieces.flatMap(c => c.points.map(p => Math.max(at[of](p), next?.[of](p) ?? 0))));
  return { ...rest, pieces, inexactTurn: at.inexactTurn, offMm: most("offMm"), heightOffMm: most("heightOffMm"), tiltOff: at.tiltOff, ...(lowestMm !== undefined && at.riseMm !== null ? { lowestMm: lowestMm + at.riseMm } : {}) };
}

/** Sorted, with spans that meet joined. */
function unbroken(spans: readonly (readonly [number, number])[]): [number, number][] {
  const merged:[number,number][]=[];
  for(const [lo,hi] of [...spans].sort((a,b)=>a[0]-b[0])){
    const last=merged.at(-1);
    if(last && lo<=last[1]) last[1]=Math.max(last[1],hi); else merged.push([lo,hi]);
  }
  return merged;
}

/** Recompute from the current snapshot. Candidate discovery deliberately starts with the record
 * set, not the lint index: that index drops bodiless records, slabs, and some linked kinds. */
/** `links` is required: pass `linkedMoveBounds(sources, complete)`. `[]` attests a complete
 * native-only model with no linked models at all; an unknown inventory is `linkedMoveBounds([])`.
 * `order` holds parts that earlier moves left somewhere else, this one too: then 0 is where it was left. */
export function checkStraightMove(model: ModelState, request: StraightMove, links: readonly MoveLink[], order?: OrderScene): MoveAnswer {
  const result = motionSnapshot(model, request, "slide");
  if (result.spec === null) return {
    ...result.answer, firstContactMm: null, clearBeforeMm: 0,
    unresolvedEvidence: [{ ...result.evidence, earliestPossibleMm: 0, possibleSpanMm: null }],
    prefix: { ...result.prefix, distanceMm: 0 },
  };
  const { spec } = result;
  return checkTravel(model, spec, links, model.elements[spec.partId], order);
}

/** How one record of this model reads as a solid, as the mover or as something in its way. */
export function bodyReader(model: ModelState, native: readonly BimElement[]): (e: BimElement, obstacle: boolean) => Body {
  // Multiple levels can share a display name. Never choose one by insertion order.
  const levels = native.filter(e => e.kind === "level");
  const elevations = new Map<string, number | null>();
  for (const level of levels) elevations.set(level.name, elevations.has(level.name) ? null : level.elevationMm);
  const byName = (name: string) => elevations.get(name) ?? null;
  const types = new Map<string, boolean>();
  const typeMissesNumber = (id: string) => {
    let known = types.get(id);
    if (known === undefined) { const type = model.elements[id]; types.set(id, known = type !== undefined && recordMissesNumber(type)); }
    return known;
  };
  return (e, obstacle) => {
    try {
      const read = body(model,e,byName,obstacle,levels);
      // A null read as 0 would put the solid somewhere else. An empty opening has none, but its numbers place the hole in its wall.
      const placed = read.pieces.length > 0 || e.kind === "opening" && read.grade === "reference";
      return placed && (recordMissesNumber(e) || "typeId" in e && e.typeId && typeMissesNumber(e.typeId)) ? unknown("stored-number-missing") : read;
    } catch { return unknown("geometry-unavailable"); }
  };
}

/** Everything solid in the model by id, its typical copies and its links too. `moverId` itself is left out, its copies are not. */
function bodiesOf(model: ModelState, native: readonly BimElement[], links: readonly MoveLink[], read: ReturnType<typeof bodyReader>, moverId?: string): [string, Body][] {
  const bodies: [string, Body][]=[];
  for (const e of native) {
    // Anything may stand on this level, by its id or its name, so its height is a doubt of its own.
    if (e.kind === "level" && !Number.isFinite(e.elevationMm)) bodies.push([e.id, unknown("level-height-missing")]);
    if (nonphysical.has(e.kind)) continue;
    const typical = typicalOf(model.elements, e);
    if (e.id === moverId && !typical?.spec.copies.length) continue;
    const original = read(e, true);
    if (e.id !== moverId) bodies.push([e.id, original]);
    if (!typical) continue;
    for (const copy of typical.spec.copies) {
      const id = virtualCopyId(typical.groupId, { mark: copy.mark, copy }, e.id);
      bodies.push([id, copiedBody(original, typical.spec, copy)]);
    }
  }
  for(const l of links) {
    if (l.emptySource && !l.bound) continue; // Still included in the basis of a move.
    const b=l.bound;
    const ok=b && finite(b.min) && finite(b.max) && b.max.x>b.min.x && b.max.y>b.min.y && b.max.z>b.min.z;
    bodies.push([l.id,ok?parts([boxConvex(b)],"outer","host-world-outer-bound"):unknown("no-trusted-link-bound")]);
  }
  return bodies;
}

/** Everything that could be in the way of anything, read once for any number of questions about one model.
 * A part of several bodies stands as its joints hold it, not only as the outline a drive is limited by. */
export function openScene(model: ModelState, links: readonly MoveLink[]): readonly [string, Body][] {
  const native = elementValues(model.elements).sort((a,b)=>byCodePoint(a.id,b.id)), read = bodyReader(model, native);
  const held = (e: BimElement): Body => {
    const parked = read(e, true);
    if (e.kind !== "part" || parked.grade === "exact" || parked.grade === "reference") return parked;
    const as = read(e, false);
    return as.grade === "unknown" ? parked : as;
  };
  return bodiesOf(model, native, !links.length && modelNamesLink(model, native) ? linkedMoveBounds([]) : links, held);
}

export const moveKey = (value: unknown): string => sha256HexOf(canonicalJson(value));

/** One model read once for a whole order of moves, and the parts moved so far. */
export interface OrderScene {
  readonly native: readonly BimElement[];
  readonly read: ReturnType<typeof bodyReader>;
  /** Everything where the model has it. */
  readonly bodies: readonly [string, Body][];
  readonly savedKey: string;
  readonly moved: Map<string, RigidMove>;
  /** Where the step being asked about leaves its part. */
  next: RigidMove | null;
}
export function openOrder(model: ModelState, links: readonly MoveLink[]): OrderScene {
  const native = elementValues(model.elements).sort((a,b)=>byCodePoint(a.id,b.id));
  const all = !links.length && modelNamesLink(model, native) ? linkedMoveBounds([]) : links;
  const read = bodyReader(model, native), bodies = bodiesOf(model, native, all, read);
  return { native, read, bodies, savedKey: moveKey([bodies, all]), moved: new Map(), next: null };
}

/** Read the whole request before looking up the mover. A changing axis or
 * angle can otherwise describe one path in the receipt and sweep another. */
export function motionSnapshot<T extends { partId: string; restsOn?: readonly string[] }>(model: ModelState, request: T, kind: "slide" | "turn") {
  let obstacleId = "", reason = kind === "turn" ? "invalid-turn-axis-or-angle" : "invalid-or-unresolved-move";
  try {
    // The kernel validates the prototype (including other realms) and reads each
    // descriptor once. Only an explicitly undefined support list may be omitted.
    const spec = copyPlainData(request, () => {
      // Read reasons from descriptors only on rejection. None of these values
      // can reach the mover, a contact decision or a successful receipt.
      const id: unknown = Object.getOwnPropertyDescriptor(request, "partId")?.value;
      if (typeof id === "string") obstacleId = id;
      const supports = Object.getOwnPropertyDescriptor(request, "restsOn");
      if ("restsOn" in request && (!supports?.enumerable || !Object.hasOwn(supports, "value") ||
          supports.value !== undefined && !isPlainData(supports.value))) reason = "invalid-rests-on";
      else if (kind === "turn" && "localPivotMm" in request) {
        const pivot = Object.getOwnPropertyDescriptor(request, "localPivotMm");
        if (!pivot?.enumerable || !Object.hasOwn(pivot, "value") || !isPlainData(pivot.value)) reason = "invalid-turn-pivot";
      }
      throw new Error(reason);
    }, undefined, "restsOn");
    if (typeof spec === "object" && spec !== null && !Array.isArray(spec) && typeof spec.partId === "string") return { spec };
  } catch { /* Unreadable input cannot certify a path. */ }
  const basis: MoveAnswer["basis"] = { modelId: model.modelId, revision: Number(model.revision), contact: "closed",
    toleranceMm: 0, moveKey: moveKey(["unreadable", kind, obstacleId, reason]), geometryKey: moveKey(null) };
  return {
    spec: null,
    answer: { state: "not-proven" as const, basis, contacts: [], unresolved: [obstacleId],
      coverage: [{ id: obstacleId, grade: "unknown" as const, reason }] },
    prefix: { includesLimit: false, limits: [{ kind: "uncertainty" as const, obstacleId }] },
    evidence: { obstacleId, reason },
  };
}

/** Whether `mm` is within `allowedMm` when it may be `offMm` wrong: null when that is too close to say. Doubt never excuses anything. */
export const within = (mm: number, allowedMm: number, offMm: number) => mm <= allowedMm - offMm ? true : mm <= allowedMm + offMm ? null : false;

/** Only whole supports below the moving body can be excused. Both paths
 * use the same bottom (including rollers) and coordinate rounding. Null when earlier moves leave it too close to say. */
export function underfoot(moving: Body, offsetZ: number, slack: number, reachMm: number) {
  const lowestMm = (moving.lowestMm ?? Math.min(...moving.pieces.map(bottomOf))) + offsetZ;
  const bounded = (b: Body) => (b.grade === "exact" || b.grade === "outer") && b.pieces.length > 0;
  return (o: Body): boolean | null => {
    // A drawn extent is not a real support top, even when the rounding allowance exceeds it.
    if (o.topNotStated || !bounded(moving) || !bounded(o)) return false;
    const offMm = (moving.heightOffMm ?? 0) + (o.heightOffMm ?? 0);
    const below = o.pieces.map(b => within(aabbOfPoints(b.points).max.z - lowestMm, Math.max(slack, slideRoundoff([b], reachMm)), offMm));
    return below.includes(false) ? false : below.includes(null) ? null : true;
  };
}

/** Only the moving instance is projected. All stationary copies and indexes
 * continue to use the saved model, including when parked at the other end. */
export function moveScene(model: ModelState, spec: { readonly partId: string }, links: readonly MoveLink[], movers: BimElement | undefined, restsOn: readonly string[] = [], order?: OrderScene) {
  const native = order?.native ?? elementValues(model.elements).sort((a,b)=>byCodePoint(a.id,b.id));
  // Check the same snapshot as the geometry, including changes made since the host read its registry.
  if (!order && !links.length && modelNamesLink(model, native)) links = linkedMoveBounds([]);
  const read = order?.read ?? bodyReader(model, native);
  const moving = movedBody(movers?.kind==="part" ? read(movers,false) : unknown("missing-moving-part"), order?.moved.get(spec.partId), order?.next);
  const obstacleBodies = order ? order.bodies.filter(([id]) => id !== spec.partId).map(([id, b]): [string, Body] => [id, movedBody(b, order.moved.get(id))])
    : bodiesOf(model, native, links, read, spec.partId);
  const standsOn = Array.isArray(restsOn) && restsOn.every(id => typeof id === "string" && id.trim()) ? new Set<string>(restsOn) : null;
  const basis:MoveAnswer["basis"]={modelId:model.modelId, revision:Number(model.revision),moveKey:moveKey(spec),
    geometryKey:moveKey(order ? [order.savedKey,moving,obstacleBodies.filter(([id])=>order.moved.has(id))] : [moving,obstacleBodies,links]),contact:"closed",toleranceMm:0};
  // Receipt notes for what is drawn but never swept. Coverage only: they are not geometry, so
  // they stay out of geometryKey (a render asset must not expire a travel answer).
  const note=(id:string,reason:string)=>{
    const e=model.elements[id], t=e?.kind==="part" ? model.elements[e.typeId] : undefined;
    return t?.kind==="part_type" && t.definition.visualAsset ? reason+"; render-asset-not-swept" : reason;
  };
  const context=native.flatMap(e=>e.kind!=="site" ? [] : [
    ...(e.visualContext?.surroundingMassing?.length ? [{id:e.id+"/context-massing",grade:"reference" as const,reason:"site-context-massing-not-swept"}] : []),
    ...(e.visualContext?.scatterGroups?.some(g=>g.instances.length) ? [{id:e.id+"/context-scatter",grade:"reference" as const,reason:"site-context-scatter-not-swept"}] : []),
  ]);
  const coverage:MoveAnswer["coverage"]=[{id:spec.partId,grade:moving.grade,reason:note(spec.partId,moving.reason)}];
  // A level, the mover itself and a reference record have no stationary body to stand on.
  // Unknown obstacles already supply their own uncertainty. Keep testing all other bodies.
  const unresolvedSupports = new Set(standsOn);
  if (unresolvedSupports.size > 0) for (const [id, body] of obstacleBodies) {
    if (body.grade !== "reference") unresolvedSupports.delete(id);
  }
  return { moving, obstacleBodies, basis, note, context, coverage, standsOn, unresolvedSupports };
}

export const UNRESOLVED_SUPPORT = "unresolved-resting-support";
export const ROUNDING_OF_MOVES = "closer-than-rounding-in-earlier-moves";

function checkTravel(model: ModelState, spec: StraightMove, links: readonly MoveLink[], movers: BimElement | undefined, order?: OrderScene): MoveAnswer {
  const { moving, obstacleBodies, basis, note, context, coverage, standsOn, unresolvedSupports } = moveScene(model, spec, links, movers, spec.restsOn, order);
  const fail=(reason:string):MoveAnswer=>({state:"not-proven",contacts:[],unresolved:[spec.partId],
    unresolvedEvidence:[{obstacleId:spec.partId,reason,earliestPossibleMm:0,possibleSpanMm:null}],
    prefix:{distanceMm:0,includesLimit:false,limits:[{kind:"uncertainty",obstacleId:spec.partId}]},firstContactMm:null,clearBeforeMm:0,
    coverage:[...coverage,{id:spec.partId, grade:"unknown",reason}],basis});
  if(spec.kind!=="slide") return fail("unsupported-path");
  const dir=movers?.kind==="part" ? slideLine(movers,spec.localAxis,order?.moved.get(spec.partId)) : null;
  const length=Math.abs(spec.toMm-spec.fromMm);
  // A null would subtract as 0, and text would compare letter by letter.
  const measured=[spec.fromMm,spec.toMm,length].every(Number.isFinite);
  if(!dir || !measured || moving.grade==="unknown") return fail("invalid-or-unresolved-move");
  const delta=spec.toMm>=spec.fromMm?dir:p3(-dir.x,-dir.y,-dir.z);
  const start=moving.pieces.map((c,i)=>({solid:translate(c,dir,spec.fromMm),exact:moving.grade==="exact" || moving.exactPieces?.[i]===true}));
  // A swept AABB only excludes distant convex pairs. It cannot suppress
  // unknown records or turn an enclosing box into a contact.
  // A slide that starts away from the parked pose is also looked at from its start back to there.
  const wayMm = startsAway(spec.fromMm, spec.toMm) ? Math.abs(spec.fromMm) : 0;
  const back = spec.fromMm > 0 ? p3(-dir.x,-dir.y,-dir.z) : dir;
  const swept = aabbOfPoints(start.flatMap(({solid}) => [...solid.points, ...translate(solid, delta, length).points,
    ...(wayMm ? translate(solid, back, wayMm).points : [])]));
  // All the travel the answer speaks for, the way to the start included.
  const reachMm = Math.max(length, Math.abs(spec.fromMm), Math.abs(spec.toMm));
  const slack = slideRoundoff(start.map(({solid}) => solid), reachMm);
  // Two pieces with faces in one plane can reach an obstacle this far apart, by rounding alone.
  let rounding = slack;
  if (!standsOn) return fail("invalid-rests-on");
  const isLevel = within(Math.abs(delta.z)*reachMm, slack, (moving.tiltOff ?? 0)*reachMm);
  const isUnderfoot = underfoot(moving, spec.fromMm*dir.z, slack, reachMm);
  const contacts:MoveAnswer["contacts"]=[], unresolved:string[]=[];
  const unresolvedEvidence:MoveUncertainty[]=[];
  for (const id of unresolvedSupports) {
    unresolved.push(id);
    unresolvedEvidence.push({ obstacleId: id, reason: UNRESOLVED_SUPPORT, earliestPossibleMm: 0, possibleSpanMm: null });
  }
  for(const [id,stands] of obstacleBodies) {
    const o = readFor(stands, swept.max.z);
    const named = standsOn.has(id), under = named && isLevel !== false && isUnderfoot(o), excused = isLevel === true && under === true;
    // Named, and only rounding in earlier moves keeps it from being excused. Touching it is a doubt, not a contact.
    const maybeUnder = under !== false && !excused;
    coverage.push({id,grade:o.grade,reason:note(id,o.reason)+(excused ? "; stood-on-and-excused" : named ? "; named-as-stood-on-but-not-excused" : "")});
    if (o.grade === "reference" || excused) continue;
    if (o.grade === "unknown") {
      unresolved.push(id);
      unresolvedEvidence.push({obstacleId:id,reason:o.reason,earliestPossibleMm:0,possibleSpanMm:null});
      continue;
    }
    // Only an exact piece meeting an exact obstacle is a contact. Any other meeting is a doubt.
    const spans:[number,number][]=[], doubts:[number,number][]=[];
    let onTheWay=false, justOff=false;
    // Earlier moves can have left either body this far from its true place. A gap that small isn't one, and isn't a contact.
    const offMm=(moving.offMm ?? 0)+(o.offMm ?? 0);
    const needsWitness = moving.inexactTurn || o.inexactTurn;
    const heightOffMm = (moving.heightOffMm ?? 0) + (o.heightOffMm ?? 0);
    for (const b of o.pieces) {
      const box = aabbOfPoints(b.points);
      const near = Math.max(slack, slideRoundoff([b], reachMm)) + offMm;
      if (!aabbOverlap(growAabb(box, near), swept)) continue;
      rounding = Math.max(rounding, near);
      for (const a of start) {
        const exact = o.grade==="exact" && a.exact;
        if (needsWitness) {
          const bounds = slideContactBounds(a.solid, b, delta, length, offMm, heightOffMm);
          if (!bounds) continue;
          const { span, possible } = bounds;
          if (span && exact && !maybeUnder) spans.push(span);
          // A confirmed collision can begin later than the first possible contact.
          if (!span || !exact || maybeUnder || possible[0] < span[0] || possible[1] > span[1]) {
            doubts.push(possible);
            justOff ||= exact;
          }
          continue; // Steps in an order always start at the current pose.
        }
        const span = slideContactInterval(a.solid, b, delta, length);
        if (span) {
          (exact && !maybeUnder ? spans : doubts).push(span);
          justOff = justOff || exact && maybeUnder;
        }
        else if (offMm) {
          const maybe = slideContactInterval(a.solid, b, delta, length, offMm);
          if (maybe) { doubts.push(maybe); justOff = justOff || o.grade==="exact" && a.exact; }
        }
        // What the part only touches where it's parked comes at the very end of the way back. It isn't in the way of leaving.
        const met = wayMm && !onTheWay ? slideContactInterval(a.solid, b, back, wayMm) : null;
        // The requested stroke's broadphase rounding is not proof that a
        // nonzero contact interval only touches the parked endpoint. An
        // interval extending before that endpoint must withhold clearance.
        if (met && met[0] < wayMm) onTheWay = true;
      }
    }
    const touching=unbroken(spans);
    for(const [enterMm,exitMm] of touching) contacts.push({obstacleId:id,enterMm,exitMm});
    // A doubt inside a contact changes nothing. Any other is reported, even after a contact.
    const open=unbroken(doubts.filter(([lo,hi])=>!touching.some(([enter,exit])=>enter-rounding<=lo && hi<=exit+rounding)));
    if(open.length || onTheWay) unresolved.push(id);
    if(onTheWay) unresolvedEvidence.push({obstacleId:id,reason:WAY_NOT_CLEAR,earliestPossibleMm:0,possibleSpanMm:null});
    for(const span of open) unresolvedEvidence.push({obstacleId:id,reason:o.grade!=="exact"?o.reason:justOff?ROUNDING_OF_MOVES:"moving-body-is-outer",
      earliestPossibleMm:span[0],possibleSpanMm:span});
  }
  contacts.sort((a,b)=>a.enterMm-b.enterMm || byCodePoint(a.obstacleId,b.obstacleId));
  const first=contacts[0]?.enterMm;
  unresolvedEvidence.sort((a,b)=>a.earliestPossibleMm-b.earliestPossibleMm || byCodePoint(a.obstacleId,b.obstacleId));
  const uncertainty=unresolvedEvidence[0]?.earliestPossibleMm ?? Infinity;
  const distanceMm=Math.min(first??length,uncertainty);
  const witnessIds=[...new Set(contacts.filter(c=>c.enterMm-distanceMm<=rounding).map(c=>c.obstacleId))];
  const uncertaintyIds=[...new Set(unresolvedEvidence.filter(o=>o.earliestPossibleMm-distanceMm<=rounding).map(o=>o.obstacleId))];
  const limits:MovePrefix["limits"]=[
    ...witnessIds.map(obstacleId=>({kind:"witness" as const,obstacleId})),
    ...uncertaintyIds.map(obstacleId=>({kind:"uncertainty" as const,obstacleId})),
  ];
  return {state:first!==undefined?"blocked":unresolved.length?"not-proven":"clear",contacts,unresolved,unresolvedEvidence,
    prefix:{distanceMm,includesLimit:limits.length===0,limits},
    firstContactMm:first!==undefined && first-uncertainty<=rounding?first:null,clearBeforeMm:distanceMm,coverage:[...coverage,...context],basis};
}


/** Same hypothetical named trajectory for the editor and script, no writes.
 * Callers must supply the linked coverage facts, including the unknown row
 * when they cannot attest that inventory. */
export function checkResolvedSliderTravel(model: ModelState, result: ResolvedSlider, links: readonly MoveLink[]): MoveAnswer {
  const [x,y,z] = result.from.childOriginMm;
  const { partId } = result.relation.child;
  const child = model.elements[partId];
  const projected = child?.kind !== "part" ? child : {
    ...child, position: { x, y }, offsetMm: z - result.childLevelElevationMm, rotationDeg: result.from.yawDeg,
  };
  // A null would count as 0 here, and the slide would be checked from another place or over no distance at all.
  const known = [x, y, z, result.childLevelElevationMm, result.from.yawDeg, result.from.travelMm, result.to.travelMm].every(Number.isFinite);
  return checkTravel(model, { partId, kind: "slide", localAxis: result.childAxis,
    fromMm: 0, toMm: known ? result.to.travelMm - result.from.travelMm : NaN }, links, projected);
}
