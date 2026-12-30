import { OutlineGrid } from "../outline-grid";
import { lengthText, unitSystemOf } from "../display-units";
import { ceilingHeightAt } from "../ceilings/ceiling-index";
import { asCeiling, ceilingLabel } from "../ceilings/read";
import { modelLevels } from "../levels";
import { inSlabOpening } from "../placement/slab-top";
import { areaConvexPieces, convexIntersection } from "../placement/area-pieces";
import { polygonAreaAndCentroid } from "../placement/geometric-math";
import { inspectPlanRings } from "../placement/plan-rings";
import { pointInOutline } from "../propose/perimeter";
import { containsPoint } from "../spaces/space-geometry";
import { spaceAt } from "../spaces/space-index";
import { hostSupport, partBaseMm, standsOnRow, standsOnWord } from "../spatial";
import { recordsOfKinds } from "../store";
import type { BimElement, ElementId, Level, ModelState, Vec2 } from "../types";
import { importSourceOf } from "../import/source-of";
import { linkedFacesUsable, linkedRoofsOver, linkedSpanAt, linkedTopAt } from "./linked-roofs";
import { faceHoldsUp, isRoofSlab, surfaceFaceKinds, surfaceFaceRow, type FacePair, type SurfaceFaceRole, type SurfaceFaceRow } from "./faces";

/**
 * What is under and over a point (ROADMAP S3, NEXT-BATCH 5b-4): the floor or
 * roof it stands on, the ceiling over it, the roof, and the structure above,
 * each with its height and where it came from. Read from what the model
 * already holds: levels, our slabs, a space's stated ceiling height, a part's
 * stated host, and the linked models' slabs, roofs and ceilings that the host
 * indexes (bim-lint's linked index fits `LinkedSurfaceSource` as it is).
 *
 * Statements beat measurements: a part's own host, a typed ceiling drawn over
 * the point and, where none is drawn, a space's stated ceiling height win over
 * what a linked model shows, and the answer says when two disagree. Typed
 * ceilings come from their own plan-grid index (`ceilings/ceiling-index.ts`). No pass over the model per ask: our slabs go into a plan grid
 * once per set of slab objects (an edit that touches no slab keeps it), each
 * linked model's slabs, roofs and ceilings into a plan grid once per linked
 * revision (or index object when it names none), and an ask reads the one
 * cell under the point (plus the few surfaces too wide to grid). The space
 * comes from the space index.
 */

/** A straight service segment fitted to its linked faces in host millimetres. */
export interface LinkedStraightBody {
  readonly from: readonly [number, number, number];
  readonly to: readonly [number, number, number];
  readonly shape: "round" | "rect";
  /** The outside diameter, or the section along `side`. */
  readonly widthMm: number;
  /** The outside diameter again, or the section the other way. */
  readonly heightMm: number;
  /** A rectangular section's width direction. */
  readonly side?: readonly [number, number, number];
}

/**
 * Bounds for queries against a linked solid. A faceted mesh can stop short
 * of its fitted circle. Keep the observed extent too, including fit error.
 * Project the end disks onto each world axis without lengthening the ends.
 */
export function linkedBodyBounds({ box, straight }: Pick<LinkedSurfaceElement, "box" | "straight">): LinkedSurfaceElement["box"] {
  if (straight?.shape !== "round") return box;
  const { from: a, to: b, widthMm } = straight;
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const length = Math.hypot(dx, dy, dz);
  if (!(length >= 1e-6 && widthMm > 0 && Number.isFinite(length) && Number.isFinite(widthMm))) return box;
  const scale = widthMm / (2 * length);
  const x = scale * Math.hypot(dy, dz), y = scale * Math.hypot(dx, dz), z = scale * Math.hypot(dx, dy);
  return [
    Math.min(box[0], Math.min(a[0], b[0]) - x),
    Math.min(box[1], Math.min(a[1], b[1]) - y),
    Math.min(box[2], Math.min(a[2], b[2]) - z),
    Math.max(box[3], Math.max(a[0], b[0]) + x),
    Math.max(box[4], Math.max(a[1], b[1]) + y),
    Math.max(box[5], Math.max(a[2], b[2]) + z),
  ];
}

/** A system of a linked file, as the file states it. */
export interface LinkedSystem {
  readonly name?: string;
  /** Its `IfcDistributionSystem` predefined type. NOTDEFINED and USERDEFINED say nothing and are left out. */
  readonly predefinedType?: string;
  /** The author's or exporter's own word for its kind. */
  readonly objectType?: string;
}

/** A linked model's element as the host indexes it (bim-lint `LinkedElement` fits as is). */
export interface LinkedSurfaceElement {
  readonly globalId: string;
  readonly name: string;
  readonly ifcClass: string;
  readonly kind: string;
  /** Storey name it is contained in, or null. */
  readonly storey?: string | null;
  /** World mm: [minX, minY, minZ, maxX, maxY, maxZ]. */
  readonly box: readonly [number, number, number, number, number, number];
  /** Plan hull, flat [x0, y0, x1, y1, …]. Absent: the box's footprint. */
  readonly hull?: readonly number[];
  /** All faces of this occurrence in the host frame, nine coordinates per triangle. Missing means bounds only. */
  readonly trianglesMm?: readonly number[];
  /** A service run's own axis and outside size, where its faces are one straight prism. Missing means its bounds are all that is known. */
  readonly straight?: LinkedStraightBody;
  /** Host-mm exterior segments [x1,y1,x2,y2,...] at a known plan cut. */
  readonly wallCuts?: readonly { readonly zMm: number; readonly segments: readonly number[] }[];
  // What the linked file states about this occurrence. Every field below is
  // optional: a host that did not read it, or an index built before a host
  // read it, leaves it out, and a reader treats absent as "not stated".
  /** A room's number or short tag (IfcSpace Name) when `name` holds its long name. */
  readonly number?: string;
  /** The occurrence's type as the file names it (an IfcWallType's Name). */
  readonly typeName?: string;
  /** Its type's class (`IFCPUMPTYPE`), where that isn't only its own class again. */
  readonly typeClass?: string;
  /** Its predefined type, its own or else its type's. NOTDEFINED and USERDEFINED say nothing and are left out. */
  readonly predefinedType?: string;
  /** The systems the file puts it in, as the file calls them. */
  readonly systems?: readonly LinkedSystem[];
  /** The systems Revit's own properties put it in, for when `systems` don't tell. */
  readonly revitSystems?: readonly LinkedSystem[];
  /** IsExternal from the element's common property set (its own, else its type's). */
  readonly isExternal?: boolean;
  /** ThermalTransmittance as the file states it, W/(m²·K), the unit IFC gives the measure. */
  readonly uValueWPerM2K?: number;
  /** Solar heat gain coefficient as the file states it, 0 to 1. */
  readonly shgc?: number;
  /** GlobalId of the element an opening, door or window sits in (IfcRelVoidsElement, through IfcRelFillsElement for a door or window). */
  readonly hostGlobalId?: string;
  /** A room's stated occupancy type (Pset_SpaceOccupancyRequirements OccupancyType), as written. */
  readonly occupancyType?: string;
  /** A room's stated number of occupants (OccupancyNumber). */
  readonly occupants?: number;
  /** A room's plan outline in host mm: one simple ring that may be concave, flat [x0, y0, x1, y1, …]. `hull` stays convex. */
  readonly footprint?: readonly number[];
  /** Rings cut out of `footprint` (a core a ring of floor goes round), each flat like it. */
  readonly footprintHoles?: readonly (readonly number[])[];
  /** How the host got `footprint`: "mesh" is the body's faces projected to plan. Open: a reader keeps a value it does not know. */
  readonly footprintSource?: string;
}

export interface LinkedSurfaceSource {
  /** Stable across revisions of a linked file. */
  readonly linkId?: string;
  /** The version of the linked file read here: what an import of it records as its `source`. Absent: `modelId`, where a host uses that for the version. */
  readonly versionId?: string;
  /** Every version of the link, the one read here among them: an element converted from an older one still belongs to this link. Absent: only the version read here is known. */
  readonly versionIds?: readonly string[];
  readonly modelId: string;
  readonly label: string;
  readonly elements: readonly LinkedSurfaceElement[];
  /**
   * What identifies this content of the linked model (the file's content id
   * or the reference's revision). Given, the surface grid is kept per
   * (model, placement, revision), so a source re-read for every ask (a fresh object with
   * the same content) is gridded once; absent, per source object.
   */
  readonly revision?: string;
  /** Optional linked-model discipline carried from the host's linked index. */
  readonly discipline?: string;
  /** Optional storey elevations carried from the host's linked index. */
  readonly storeys?: readonly { readonly name: string; readonly elevationMm: number }[];
  /**
   * The host read this source and it has no bodies. Only meaningful when the host also
   * attests a complete move inventory: without it, a source with no elements is unloaded,
   * and a travel check stays Not proven.
   */
  readonly verifiedEmpty?: true;
  /** The host left out some of this link's elements, so what isn't here can still be in the linked model. Absent: none, or the host didn't say. */
  readonly partlyRead?: true;
}

export type SurfaceRole = "floor" | "ceiling" | "roof" | "structure";

export type SurfaceOrigin =
  | { readonly kind: "level"; readonly id: ElementId; readonly name: string }
  | { readonly kind: "slab"; readonly id: ElementId; readonly name: string }
  | { readonly kind: "space"; readonly id: ElementId; readonly name: string }
  /** A typed ceiling (`ceilings/`): its form and surface role as stored (a role this release doesn't know is kept). */
  | { readonly kind: "ceiling"; readonly id: ElementId; readonly name: string; readonly form: string; readonly surfaceRole: string }
  /** One of our own elements an add-on's surface face row reads (a roof, a deck). */
  | { readonly kind: "element"; readonly id: ElementId; readonly name: string; readonly elementKind: string }
  | { readonly kind: "host"; readonly name: string }
  | { readonly kind: "linked"; readonly modelId: string; readonly modelLabel: string; readonly globalId: string; readonly name: string; readonly ifcClass: string };

export interface SurfaceAt {
  readonly role: SurfaceRole;
  /** Model elevation of the face that matters (a floor's top, a ceiling's or structure's underside, a roof's top when standing on it), mm. */
  readonly elevationMm: number;
  /** Height above the floor found under the point, mm (null for the floor itself or with no floor). */
  readonly aboveFloorMm: number | null;
  readonly source: SurfaceOrigin;
}

export type SurfacesTarget = { readonly elementId: ElementId } | { readonly point: Vec2; readonly levelId?: ElementId; readonly elevationMm?: number };

export type SurfacesAtResult =
  | {
      readonly ok: true;
      readonly point: Vec2;
      /** The elevation asked about, mm (a part's base, or the level's floor). */
      readonly probeMm: number;
      readonly level: { readonly id: ElementId; readonly name: string; readonly elevationMm: number } | null;
      readonly floor: SurfaceAt | null;
      readonly ceiling: SurfaceAt | null;
      readonly roof: SurfaceAt | null;
      readonly structureAbove: SurfaceAt | null;
      /** Plain notes: a statement that disagrees with a linked model, nothing found where something was expected. */
      readonly notes: readonly string[];
    }
  | { readonly ok: false; readonly reason: string };

/** A surface standing this close below the probe still counts as under it (a seated part, rounding in an export). */
const STAND_TOLERANCE_MM = 50;
/** Statements and linked surfaces that differ by more than this are said. */
const DISAGREE_MM = 25;

interface LinkedFace {
  readonly kind: "slab" | "roof" | "covering";
  readonly index: number;
  readonly box: LinkedSurfaceElement["box"];
  readonly outline: readonly Vec2[];
  readonly bottom: number;
  readonly top: number;
  readonly origin: Extract<SurfaceOrigin, { kind: "linked" }>;
}

/** Plan grid cell, mm (about a 16 ft bay, as the space index uses). */
const GRID_MM = 5000;

const facesBySource = new WeakMap<LinkedSurfaceSource, OutlineGrid<LinkedFace>>();
/** Grids of sources that name their revision, most recently used last. */
const facesByRevision = new Map<string, OutlineGrid<LinkedFace>>();
/** About a project's linked models several times over; a 250k model's grid is tens of MB. */
const MAX_REVISIONS = 16;

function linkedFaceGrid(source: LinkedSurfaceSource): OutlineGrid<LinkedFace> {
  const hit = facesBySource.get(source);
  if (hit) return hit;
  // Placements of the same file revision can have different world coordinates.
  // The label is in every answer's source, so a renamed reference is a different grid.
  // Partial reads of the same revision can contain different equal-size subsets.
  const revisionKey = source.revision === undefined || source.partlyRead ? null : `${source.modelId}\u0000${source.linkId ?? ""}\u0000${source.revision}\u0000${source.label}\u0000${source.elements.length}`;
  if (revisionKey !== null) {
    const known = facesByRevision.get(revisionKey);
    if (known) {
      facesByRevision.delete(revisionKey);
      facesByRevision.set(revisionKey, known);
      facesBySource.set(source, known);
      return known;
    }
  }
  const grid = new OutlineGrid(GRID_MM, containsPoint, linkedFaces(source));
  facesBySource.set(source, grid);
  if (revisionKey !== null) {
    facesByRevision.set(revisionKey, grid);
    while (facesByRevision.size > MAX_REVISIONS) {
      const oldest = facesByRevision.keys().next();
      if (oldest.done) break;
      facesByRevision.delete(oldest.value);
    }
  }
  return grid;
}

function linkedFaces(source: LinkedSurfaceSource): LinkedFace[] {
  const out: LinkedFace[] = [];
  for (const [index, e] of source.elements.entries()) {
    if (e.kind !== "slab" && e.kind !== "roof" && e.kind !== "covering") continue;
    const [x0, y0, z0, x1, y1, z1] = e.box;
    const outline = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    out.push({ kind: e.kind, index, box: e.box, outline, bottom: z0, top: z1, origin: { kind: "linked", modelId: source.modelId, modelLabel: source.label, globalId: e.globalId, name: e.name || e.ifcClass, ifcClass: e.ifcClass } });
  }
  return out;
}

// A reduced geometry read can supply a different hull at the same revision.
const hulls = new WeakMap<readonly number[], readonly Vec2[]>();
function insideLinkedHull(flat: readonly number[] | undefined, point: Vec2): boolean {
  if (!flat || flat.length < 6) return true;
  let hull = hulls.get(flat);
  if (!hull) {
    const points: Vec2[] = [];
    for (let i = 0; i + 1 < flat.length; i += 2) points.push({ x: flat[i] as number, y: flat[i + 1] as number });
    hull = points;
    hulls.set(flat, hull);
  }
  return containsPoint(hull, point);
}

// Some files repeat a GlobalId. Check every occurrence field the grid reuses
// before pairing a cached candidate with the current read's faces or hull.
function matchesLinkedFace(face: LinkedFace, element: LinkedSurfaceElement | undefined): boolean {
  return element !== undefined && element.globalId === face.origin.globalId && element.kind === face.kind
    && element.ifcClass === face.origin.ifcClass && (element.name || element.ifcClass) === face.origin.name
    && (element.box === face.box || face.box.every((value, i) => value === element.box[i]));
}

function linkedFacesAt(source: LinkedSurfaceSource, point: Vec2): LinkedFace[] {
  const result: LinkedFace[] = [];
  let hits = linkedFaceGrid(source).at(point);
  // A re-ordered read has different array offsets. Rebuild its spatial index
  // once instead of silently substituting a box for another occurrence.
  if (hits.some(face => !matchesLinkedFace(face, source.elements[face.index]))) {
    const local = new OutlineGrid(GRID_MM, containsPoint, linkedFaces(source));
    facesBySource.set(source, local);
    hits = local.at(point);
  }
  for (const face of hits) {
    // The same revision can arrive with a different face budget. Keep only
    // the bounds in the shared grid and measure this read's triangles.
    const element = source.elements[face.index];
    if (!element) continue;
    const xyz = element.trianglesMm;
    if (xyz && linkedFacesUsable(xyz)) {
      const span = linkedSpanAt(xyz, point.x, point.y);
      if (span) result.push({ ...face, ...span });
      // A measured gap is empty, even if the plan hull covers it.
    } else if (insideLinkedHull(element.hull, point)) result.push(face);
  }
  return result;
}

/** One of our own elements that offers faces (`kernel.surface_face`): a slab, an add-on's roof or deck. Ceilings have their own index. */
interface NativeFace {
  readonly el: BimElement;
  readonly row: SurfaceFaceRow;
  readonly outline: readonly Vec2[];
}

interface NativeFaceGrid {
  readonly records: readonly BimElement[];
  readonly grid: OutlineGrid<NativeFace>;
}

/** Our faced elements in a plan grid per elements record; a revision whose faced elements are the same objects as the last one's reuses its grid. */
const facedByElements = new WeakMap<object, NativeFaceGrid>();
let lastFaceGrid: NativeFaceGrid | null = null;

function nativeFaceGrid(model: Pick<ModelState, "elements">): OutlineGrid<NativeFace> {
  const hit = facedByElements.get(model.elements);
  if (hit) return hit.grid;
  const kinds = surfaceFaceKinds().filter((k) => surfaceFaceRow(k)?.role !== "ceiling");
  const records = recordsOfKinds(model.elements, kinds);
  const last = lastFaceGrid;
  const same = last !== null && last.records.length === records.length && records.every((s, i) => last.records[i] === s);
  let entry: NativeFaceGrid;
  if (same && last) entry = last;
  else {
    const faced: NativeFace[] = [];
    for (const el of records) {
      const row = surfaceFaceRow(el.kind);
      const outline = row?.footprint(el, model.elements);
      if (row && outline) faced.push({ el, row, outline });
    }
    entry = { records, grid: new OutlineGrid(GRID_MM, containsPoint, faced) };
  }
  facedByElements.set(model.elements, entry);
  lastFaceGrid = entry;
  return entry.grid;
}

/** A roof top over a plan point, in world mm. */
export interface RoofTopAt {
  readonly topMm: number;
  /** The linked roof it is. Null: one of this model's own. */
  readonly linked: Extract<SurfaceOrigin, { kind: "linked" }> | null;
}

export interface HighestRoof {
  /** The highest roof surface measured at the point, ours or linked. Null: none is measured there. */
  readonly top: RoofTopAt | null;
  /**
   * A linked roof known only by its bounds that may reach higher: the highest point of the whole roof, wherever that is.
   * The roof can be lower at this point, or not reach it, so this never proves that something is below a roof. What is
   * above it clears that roof. Null: every roof here is measured, or none unmeasured goes above `top`.
   */
  readonly unmeasured: RoofTopAt | null;
}

const importedRoofs = new WeakMap<object, ReadonlySet<string>>();
const importKey = (version: string, link: string | null, globalId: string): string => JSON.stringify([version, link, globalId]);

/** The linked roofs that came into this model as roofs of its own, by the import record each one keeps. */
function importedRoofKeys(elements: ModelState["elements"]): ReadonlySet<string> {
  let keys = importedRoofs.get(elements);
  if (!keys) {
    const found = new Set<string>();
    for (const el of recordsOfKinds(elements, surfaceFaceKinds().filter((k) => surfaceFaceRow(k)?.role === "roof"))) {
      const from = importSourceOf(el);
      if (from) for (const id of [from.globalId, ...from.partGlobalIds]) found.add(importKey(from.source, from.referenceId, id));
    }
    keys = found;
    importedRoofs.set(elements, keys);
  }
  return keys;
}

/**
 * The highest roof over a plan point, ours or a linked model's. A linked roof is measured on its faces at the point, or
 * known only by its bounds when the host gave no usable faces. One that came into this model as a roof is left out, so
 * ours speaks for it: the import record has to name this link, this version and the roof's GlobalId. An older import
 * that names no link, or another version of the file, proves nothing, so both roofs count.
 */
export function highestRoofAt(model: Pick<ModelState, "elements">, point: Vec2, linked: readonly LinkedSurfaceSource[] = []): HighestRoof {
  let top: RoofTopAt | null = null;
  let unmeasured: RoofTopAt | null = null;
  for (const { el, row } of nativeFaceGrid(model).at(point)) {
    if (row.role !== "roof") continue;
    const face = row.faceAt(el, model.elements, point);
    if (face && (top === null || face.top > top.topMm)) top = { topMm: face.top, linked: null };
  }
  for (const source of linked) {
    for (const { element: e } of linkedRoofsOver(source, point)) {
      if (importedRoofKeys(model.elements).has(importKey(source.versionId ?? source.modelId, source.linkId ?? null, e.globalId))) continue;
      const measured = e.trianglesMm !== undefined && linkedFacesUsable(e.trianglesMm);
      const topMm = measured && e.trianglesMm ? linkedTopAt(e.trianglesMm, point.x, point.y) : e.box[5];
      if (topMm === undefined) continue;
      const at: RoofTopAt = { topMm, linked: { kind: "linked", modelId: source.modelId, modelLabel: source.label, globalId: e.globalId, name: e.name || e.ifcClass, ifcClass: e.ifcClass } };
      if (measured) {
        if (top === null || topMm > top.topMm) top = at;
      } else if (unmeasured === null || topMm > unmeasured.topMm) unmeasured = at;
    }
  }
  return { top, unmeasured: unmeasured && top && unmeasured.topMm <= top.topMm ? null : unmeasured };
}

/** Highest measured roof top over a plan point, in world mm. Null when no roof is measured there. */
export function highestRoofTopAt(model: Pick<ModelState, "elements">, point: Vec2, linked: readonly LinkedSurfaceSource[] = []): number | null {
  return highestRoofAt(model, point, linked).top?.topMm ?? null;
}

/** Drop the face grid read from a working record an edit is still writing (a later write must not see a stale grid). */
export function forgetSurfaceIndexes(elements: object): void {
  facedByElements.delete(elements);
  importedRoofs.delete(elements);
}

function faceOrigin(f: NativeFace): SurfaceOrigin {
  if (f.el.kind === "slab") return { kind: "slab", id: f.el.id, name: `slab ${f.el.id}${f.el.partition?.level ? ` on ${f.el.partition.level}` : ""}` };
  return { kind: "element", id: f.el.id, name: `${f.row.label.toLowerCase()} ${f.el.id}`, elementKind: f.el.kind };
}

/** A point in one of an add-on area record's drawn holes (a courtyard through a roof). */
function inDrawnHole(el: BimElement, point: Vec2): boolean {
  return !!inspectPlanRings(el)?.holes.some((hole) => pointInOutline(point, hole));
}

/** A strip of roof no wider than this over a room is where two drawn edges meet, not a roof over it, mm. */
const ROOF_STRIP_MM = 1;

/**
 * Where to ask for the roof over a room outline: `middle`, a point of the
 * room, unless one of our roofs or roof slabs has an opening there. One opening doesn't
 * unroof the whole room, so then it is the middle of the largest piece the room
 * shares with what is left of that roof. `middle` when nothing is left of it.
 */
export function roofedPointIn(model: Pick<ModelState, "elements">, outline: readonly Vec2[], middle: Vec2): Vec2 {
  const openedAt = (p: Vec2) => nativeFaceGrid(model).at(p).filter((f) => (f.row.role === "roof" || isRoofSlab(model.elements, f.el)) && inDrawnHole(f.el, p));
  const opened = openedAt(middle);
  if (opened.length === 0) return middle;
  const room = areaConvexPieces(outline);
  const shared = opened.flatMap(({ el }) => {
    const rings = inspectPlanRings(el);
    return rings ? areaConvexPieces(rings.outline, rings.holes).flatMap((left) => room.map((piece) => convexIntersection(piece, left))) : [];
  }).flatMap((ring) => {
    if (ring.length < 3) return [];
    const { areaMm2, centroid } = polygonAreaAndCentroid(ring);
    const xs = ring.map((p) => p.x), ys = ring.map((p) => p.y);
    const long = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    return centroid && Math.abs(areaMm2) > long * ROOF_STRIP_MM ? [{ areaMm2: Math.abs(areaMm2), centroid }] : [];
  }).sort((a, b) => b.areaMm2 - a.areaMm2);
  // Another roof over the same piece can have its own opening there.
  return shared.find((piece) => openedAt(piece.centroid).length === 0)?.centroid ?? middle;
}

/** Our faced elements over a plan point with their faces there, leaving out a slab or a roof where the point is in one of its drawn holes. */
function* nativeFacesAt(model: Pick<ModelState, "elements">, point: Vec2, includeOpenings = false): Generator<{ readonly f: NativeFace; readonly face: FacePair; readonly opening: boolean }> {
  for (const f of nativeFaceGrid(model).at(point)) {
    const opening = f.el.kind === "slab" ? inSlabOpening(f.el, point) : inDrawnHole(f.el, point);
    if (opening && !includeOpenings) continue;
    const face = f.row.faceAt(f.el, model.elements, point);
    if (face) yield { f, face, opening };
  }
}

/** A floor or roof with its top at a plan point, or with a hole there. */
export interface StandingTop {
  readonly element: BimElement;
  readonly topMm: number;
  /** The point is in one of its openings, so nothing is at `topMm` there. */
  readonly opening: boolean;
}

/**
 * This model's floors, decks and roofs at a plan point that start at or under
 * `reachMm`: what someone looking down from there can be standing on. One that
 * is over it everywhere (a roof drawn on the floor below it) is left out, and a
 * ramp that climbs past it isn't.
 */
export function standingTopsAt(model: Pick<ModelState, "elements">, point: Vec2, reachMm: number): StandingTop[] {
  const out: StandingTop[] = [];
  for (const { f, face, opening } of nativeFacesAt(model, point, true)) {
    if (f.row.bindingOnly) continue;
    const starts = face.top <= reachMm || f.outline.some((p) => (f.row.faceAt(f.el, model.elements, p)?.top ?? Infinity) <= reachMm);
    if (starts) out.push({ element: f.el, topMm: face.top, opening });
  }
  return out;
}

/** The structure over a point as `surfacesAt` finds it in this model: the face, what it is and the element that offers it. */
export interface StructureAbove {
  /** Model elevation of its underside at the point, mm. */
  readonly elevationMm: number;
  readonly source: SurfaceOrigin;
  readonly element: BimElement;
  /** What its underside is to what is under it (`kernel.surface_face`). */
  readonly role: SurfaceFaceRole;
}

/**
 * The lowest underside over a plan point among this model's slabs, roofs and
 * decks that don't hold up what stands at `probeMm` (outside slab openings):
 * the face a top bound to `structure` runs to (`placement/surface-bind.ts`),
 * and `surfacesAt`'s `structureAbove` when no linked model is read.
 * Filter candidate faces before choosing the lowest, so an excluded surface
 * cannot hide another one over the same point. A caller measuring an interval
 * can also observe the planes skipped at openings, to check either side.
 * Exact joins use the face itself without the allowance for a seated part.
 */
export function structureAboveAt(
  model: Pick<ModelState, "elements">,
  point: Vec2,
  probeMm: number,
  include?: (element: BimElement) => boolean,
  onOpening?: (element: BimElement, undersideMm: number) => void,
  contact: "standing" | "exact" = "standing",
): StructureAbove | null {
  let best: StructureAbove | null = null;
  for (const { f, face, opening } of nativeFacesAt(model, point, !!onOpening)) {
    if (include && !include(f.el)) continue;
    if (faceHoldsUp(f.row.role, face, probeMm, contact === "exact" ? 0 : STAND_TOLERANCE_MM)) continue;
    if (opening) {
      onOpening?.(f.el, face.underside);
      continue;
    }
    if (!best || face.underside < best.elevationMm) best = { elevationMm: face.underside, source: faceOrigin(f), element: f.el, role: f.row.role };
  }
  return best;
}

function levelById(model: ModelState, id: ElementId | undefined): Level | null {
  if (!id) return null;
  const el = model.elements[id];
  return el?.kind === "level" ? el : null;
}

/** The highest level at or below an elevation (a point given without a level). */
function levelBelow(model: ModelState, z: number): Level | null {
  let best: Level | null = null;
  for (const l of modelLevels(model)) if (l.elevationMm <= z + STAND_TOLERANCE_MM && (!best || l.elevationMm > best.elevationMm)) best = l;
  return best;
}

interface Probe {
  readonly point: Vec2;
  readonly z: number;
  readonly level: Level | null;
  /** A part's stated host: its top and what it is. */
  readonly host: { readonly topMm: number; readonly name: string; readonly surface: "slab" | "roof" | null; readonly globalId: string | null } | null;
}

function probeOf(model: ModelState, target: SurfacesTarget): Probe | string {
  if ("elementId" in target) {
    const el = model.elements[target.elementId];
    if (!el) return `There is no element ${target.elementId}`;
    if (el.kind !== "part") return `${target.elementId} is a ${el.kind.replace(/_/g, " ")}; ask about a placed part, or give a point and level`;
    if (el.planned !== undefined) return `${el.mark || el.id} isn't placed yet, so it has no point in the model`;
    const level = levelById(model, el.levelId);
    let host: Probe["host"] = null;
    if (el.host?.kind === "linked") host = { topMm: el.host.topMm, name: `${el.host.name} (linked)`, surface: el.host.surface ?? null, globalId: el.host.globalId ?? null };
    else if (el.host?.kind === "slab") {
      const top = hostSupport(model, el).topMm;
      const surface = model.elements[el.host.elementId];
      if (top !== null) host = { topMm: top, name: `${standsOnWord(surface)} ${el.host.elementId}`, surface: standsOnRow(surface)?.role === "roof" ? "roof" : "slab", globalId: null };
    }
    return { point: { x: el.position.x, y: el.position.y }, z: partBaseMm(model, el), level, host };
  }
  const level = target.levelId ? levelById(model, target.levelId) : null;
  if (target.levelId && !level) return `There is no level ${target.levelId}`;
  const z = target.elevationMm ?? level?.elevationMm;
  if (z === undefined) return "Say which level the point is on (or its elevation)";
  return { point: target.point, z, level: level ?? levelBelow(model, z), host: null };
}

/** The floor, ceiling, roof and structure over a placed part or a point on a level. Heights in mm. */
export function surfacesAt(model: ModelState, target: SurfacesTarget, linked: readonly LinkedSurfaceSource[] = []): SurfacesAtResult {
  const len = (mm: number): string => lengthText(mm, unitSystemOf(model));
  const probe = probeOf(model, target);
  if (typeof probe === "string") return { ok: false, reason: probe };
  const { point, z } = probe;
  const notes: string[] = [];
  const faces = linked.flatMap((s) => linkedFacesAt(s, point));

  // Floor: the part's stated host, else the highest surface under the probe (our slabs and roofs, linked slabs and roofs, the level's floor).
  type Candidate = { readonly elevationMm: number; readonly source: SurfaceOrigin; readonly roof: boolean };
  const under: Candidate[] = [];
  if (probe.level) under.push({ elevationMm: probe.level.elevationMm, source: { kind: "level", id: probe.level.id, name: probe.level.name }, roof: false });
  const nativeAbove: Candidate[] = [];
  let nativeRoof: Candidate | null = null;
  /** One of our roofs the probe is set in (its base between the roof's underside and top): the roof it stands on, even under a stated host. */
  let roofSetIn: Candidate | null = null;
  for (const { f, face } of nativeFacesAt(model, point)) {
    const source = faceOrigin(f);
    const isRoof = f.row.role === "roof";
    // A roof holds what is set from its underside up (its level's datum), so a unit placed on the roof's level stands on it.
    if (faceHoldsUp(f.row.role, face, z, STAND_TOLERANCE_MM)) {
      under.push({ elevationMm: face.top, source, roof: isRoof });
      if (isRoof && face.top > z + STAND_TOLERANCE_MM && (!roofSetIn || face.top > roofSetIn.elevationMm)) roofSetIn = { elevationMm: face.top, source, roof: true };
    } else {
      const c: Candidate = { elevationMm: face.underside, source, roof: isRoof };
      nativeAbove.push(c);
      if (isRoof && (!nativeRoof || c.elevationMm < nativeRoof.elevationMm)) nativeRoof = c;
    }
  }
  for (const f of faces) if (f.kind !== "covering" && f.top <= z + STAND_TOLERANCE_MM) under.push({ elevationMm: f.top, source: f.origin, roof: f.kind === "roof" });
  let floorPick: Candidate | null = null;
  // The highest; at the same height a real surface beats the level's nominal floor.
  for (const c of under) if (!floorPick || c.elevationMm > floorPick.elevationMm || (c.elevationMm === floorPick.elevationMm && floorPick.source.kind === "level")) floorPick = c;
  if (probe.host) {
    const stated: Candidate = { elevationMm: probe.host.topMm, source: { kind: "host", name: probe.host.name }, roof: probe.host.surface === "roof" };
    if (floorPick && Math.abs(floorPick.elevationMm - stated.elevationMm) > DISAGREE_MM && floorPick.source.kind === "linked") {
      notes.push(`It is stood on ${probe.host.name} at ${len(stated.elevationMm)}, but the linked model shows ${floorPick.source.name} at ${len(floorPick.elevationMm)} under it; the stated host is used`);
    }
    floorPick = stated;
  }
  const floorMm = floorPick?.elevationMm ?? null;
  const above = (elevationMm: number) => (floorMm === null ? null : Math.round(elevationMm - floorMm));
  const floor: SurfaceAt | null = floorPick ? { role: "floor", elevationMm: floorPick.elevationMm, aboveFloorMm: null, source: floorPick.source } : null;

  // Roof: the roof it stands on, else the lowest roof over it.
  let roof: SurfaceAt | null = null;
  if (floorPick?.roof) roof = { role: "roof", elevationMm: floorPick.elevationMm, aboveFloorMm: 0, source: floorPick.source };
  else if (roofSetIn) roof = { role: "roof", elevationMm: roofSetIn.elevationMm, aboveFloorMm: above(roofSetIn.elevationMm), source: roofSetIn.source };
  else {
    let best: LinkedFace | null = null;
    for (const f of faces) if (f.kind === "roof" && f.bottom > z && (!best || f.bottom < best.bottom)) best = f;
    // Our own roof over the point (an add-on's roof row), when it is lower than any linked one.
    if (nativeRoof && (!best || nativeRoof.elevationMm <= best.bottom)) roof = { role: "roof", elevationMm: nativeRoof.elevationMm, aboveFloorMm: above(nativeRoof.elevationMm), source: nativeRoof.source };
    else if (best) roof = { role: "roof", elevationMm: best.bottom, aboveFloorMm: above(best.bottom), source: best.origin };
  }

  // Structure above: the lowest underside over the probe (our slabs on higher levels, linked slabs and roofs).
  let structure: Candidate | null = null;
  for (const c of nativeAbove) if (!structure || c.elevationMm < structure.elevationMm) structure = c;
  for (const f of faces) if (f.kind !== "covering" && f.bottom > z + STAND_TOLERANCE_MM && (!structure || f.bottom < structure.elevationMm)) structure = { elevationMm: f.bottom, source: f.origin, roof: f.kind === "roof" };
  const structureAbove: SurfaceAt | null = structure ? { role: "structure", elevationMm: structure.elevationMm, aboveFloorMm: above(structure.elevationMm), source: structure.source } : null;

  // Ceiling: a typed ceiling over the point, else the space's stated ceiling height, else a linked ceiling over the probe below the structure.
  let ceiling: SurfaceAt | null = null;
  let linkedCeiling: LinkedFace | null = null;
  for (const f of faces) if (f.kind === "covering" && f.bottom > z && (structure === null || f.bottom < structure.elevationMm) && (!linkedCeiling || f.bottom < linkedCeiling.bottom)) linkedCeiling = f;
  const space = probe.level ? spaceAt(model.elements, probe.level.id, point) : null;
  const typed = probe.level ? ceilingHeightAt(model.elements, probe.level.id, point) : null;
  const typedCeiling = typed ? asCeiling(model.elements[typed.ceilingId]) : null;
  if (typed && typedCeiling && probe.level) {
    // A typed ceiling is a statement too, and the more specific one: it is drawn where it is.
    const at = probe.level.elevationMm + typed.heightMm;
    const name = ceilingLabel(typedCeiling);
    ceiling = { role: "ceiling", elevationMm: at, aboveFloorMm: above(at), source: { kind: "ceiling", id: typed.ceilingId, name, form: typed.form, surfaceRole: typed.role } };
    if (space?.ceilingHeightMm !== undefined && Math.abs(space.ceilingHeightMm - typed.heightMm) > DISAGREE_MM) notes.push(`Space ${space.number} states its ceiling at ${len(space.ceilingHeightMm)}, but ${name} is drawn at ${len(typed.heightMm)} here; the drawn ceiling is used`);
    if (linkedCeiling && Math.abs(linkedCeiling.bottom - at) > DISAGREE_MM) notes.push(`${name} is at ${len(typed.heightMm)}, but the linked model shows ${linkedCeiling.origin.name} at ${len(linkedCeiling.bottom - probe.level.elevationMm)} above the floor; the drawn ceiling is used`);
  } else if (space?.ceilingHeightMm !== undefined && probe.level) {
    const at = probe.level.elevationMm + space.ceilingHeightMm;
    ceiling = { role: "ceiling", elevationMm: at, aboveFloorMm: above(at), source: { kind: "space", id: space.id, name: `${space.number} ${space.name}`.trim() } };
    if (linkedCeiling && Math.abs(linkedCeiling.bottom - at) > DISAGREE_MM) notes.push(`Space ${space.number} says its ceiling is at ${len(space.ceilingHeightMm)}, but the linked model shows ${linkedCeiling.origin.name} at ${len(linkedCeiling.bottom - probe.level.elevationMm)} above the floor; the space's height is used`);
  } else if (linkedCeiling) ceiling = { role: "ceiling", elevationMm: linkedCeiling.bottom, aboveFloorMm: above(linkedCeiling.bottom), source: linkedCeiling.origin };

  if (!floor) notes.push("Nothing under this point: no level, slab or roof the model knows");
  if (linked.length === 0) notes.push("No linked model was read, so roofs and ceilings come only from this model");
  return { ok: true, point, probeMm: z, level: probe.level ? { id: probe.level.id, name: probe.level.name, elevationMm: probe.level.elevationMm } : null, floor, ceiling, roof, structureAbove, notes };
}

