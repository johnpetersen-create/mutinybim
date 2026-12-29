// SPDX-License-Identifier: Apache-2.0
/**
 * How close an element comes to what stands near it, read the way the soft
 * clash check reads it, for a sheet or a schedule to print. A round or oval
 * section is measured on corners that sit on its curve, so a gap is a range:
 * the least the real gap can be, and the gap measured on the corners.
 */
import { componentPlanOutline, elementValues, isAnalyticalStandIn, isLiveElement, kindBodyBox, levelOf, modelLevels, partGeometryEpoch, normalizeLevelName, resolveField, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { aabbOfPoints, facetDepthMm, growAabb, type Aabb, type Convex, type PairMeasure } from "./geometry/convex";
import { leastNeighborGapMm, measureNeighborPair, type MeasuredBody } from "./measure-bodies";
import { coarsePieces, elementName, elementShape, isTangentJoint, partShapeBasis, type BodyRole, type ElementShape } from "./shapes";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { bodyJoint, coexist } from "./body-pairs";
import { expectsBody } from "./nearby-bodies";
import { UniformGrid } from "./spatial/grid";

type Elements = ModelState["elements"];

export interface ClearanceReading {
  readonly id: string;
  readonly name: string;
  /** The clearance this pair is held to: between services, or to the structure. */
  readonly clearanceMm: number;
  /** Measured on the sampled corners: the most the real gap can be. */
  readonly gapMm: number;
  /** The least the real gap can be. Equal to `gapMm` when both bodies are exact and `thinWall` is unset. */
  readonly leastMm: number;
  /** A recess leaves thin wall here. The check takes it as 12.8 mm thick, so `leastMm` is less than the gap to the wall as it is. */
  readonly thinWall?: true;
}

export interface ClearanceReadings {
  /** Each body within its clearance, by the least its real gap can be, nearest first. */
  readonly readings: readonly ClearanceReading[];
  /**
   * Elements whose body couldn't be worked out, nearby or anywhere when where
   * they stand isn't known either. An empty `readings` beside any of these is
   * not clear.
   */
  readonly unread: readonly string[];
}

export interface ClearanceReadingOptions {
  /** Between services. Default 1 in., as the soft clash check. */
  readonly softClearanceMm?: number;
  /** To walls, roofs and structure. Default 2 in., as the soft clash check. */
  readonly structureClearanceMm?: number;
}

interface Placed {
  readonly el: BimElement;
  readonly shape: ElementShape | null;
}

const STRUCTURE: ReadonlySet<BodyRole> = new Set(["architecture", "structure", "roof"]);
interface PlacedIndex {
  readonly placed: readonly Placed[];
  readonly grid: UniformGrid;
  readonly byId: ReadonlyMap<string, Placed>;
  readonly joined: ReturnType<typeof bodyJoint>;
  readonly packs: ReturnType<typeof activePackSet>;
  readonly epoch: string;
  /** Elements whose shape couldn't be worked out, so where they stand isn't known. */
  readonly unplaced: readonly string[];
}

const indexes = new WeakMap<Elements, PlacedIndex>();

/** Every element's broad box, once per version of the elements. */
function placedOf(elements: Elements): PlacedIndex {
  const known = indexes.get(elements);
  const packs = activePackSet(), epoch = partGeometryEpoch();
  if (known && known.packs === packs && known.epoch === epoch) return known;
  const heights = new Map<string, number>();
  for (const l of modelLevels({ elements })) {
    heights.set(l.name, l.elevationMm);
    heights.set(`~${normalizeLevelName(l.name)}`, l.elevationMm);
  }
  const heightOf = (name: string) => heights.get(name) ?? heights.get(`~${normalizeLevelName(name)}`) ?? null;
  const byId = new Map<string, Placed>();
  const placed: Placed[] = [];
  const grid = new UniformGrid();
  grid.beginBulk();
  const unplaced: string[] = [];
  for (const el of elementValues(elements)) {
    if (!isLiveElement(el)) continue;
    try {
      const shape = elementShape(elements, el, heightOf);
      // Missing floor elevations still leave a usable plan position.
      // Keep these in the same XY grid, with an unrestricted height.
      let box = shape?.box;
      if (!shape) {
        if (!expectsBody(el)) continue;
        const outline = el.kind === "component" ? componentPlanOutline(el) : [];
        const level = levelOf(elements, el);
        box = outline.length ? aabbOfPoints(outline.map(p => ({ ...p, z: 0 }))) :
          (level ? kindBodyBox(elements, el, level.elevationMm) ?? undefined : undefined);
        if (!box) { unplaced.push(el.id); continue; }
      }
      if (!box) continue;
      const unread = shape?.layer !== undefined || !shape;
      const entry = { el, shape: unread ? null : shape };
      grid.insert(placed.length, unread ? {
        min: { ...box.min, z: -Number.MAX_VALUE }, max: { ...box.max, z: Number.MAX_VALUE },
      } : box);
      placed.push(entry);
      byId.set(el.id, entry);
    } catch {
      // not skipped: listed in `unread`, which a reader must not take as clear
      unplaced.push(el.id);
    }
  }
  grid.endBulk();
  const joined = bodyJoint({ elements }, id => byId.get(id)?.shape ?? undefined);
  const index = { placed, unplaced, byId, grid, joined, packs, epoch };
  indexes.set(elements, index);
  return index;
}

/** The clash check's short name, or the kind and mark where that is only the element's id. */
function nameOf(elements: Elements, el: BimElement): string {
  const name = elementName(elements, el);
  if (name !== el.id) return name;
  const field = resolveField(elements, el.id, "mark").value;
  const values = "values" in el && el.values && typeof el.values === "object" ? (el.values as Readonly<Record<string, unknown>>) : {};
  const mark = typeof field === "string" && field.trim() ? field : values["mark"];
  return typeof mark === "string" && mark.trim() ? `${el.kind.replace(/_/g, " ")} ${mark.trim()}` : name;
}

/** A body to measure; `asItIs` for a wall with recesses (`ElementShape.asItIs`). */
type ReadBody = MeasuredBody & Pick<ElementShape, "asItIs">;

/** Points are kept to 0.001 mm, so two bodies that meet can read this far apart or into each other. */
const TOUCH_MM = 1e-3;

/** `atLeast`: the gap is only the least it can be, as some recesses counted as wall. */
interface PairReading extends Pick<ClearanceReading, "gapMm" | "leastMm" | "thinWall"> {
  readonly overlapMm?: number;
  readonly atLeast?: true;
}

/** Put the floor second for the same seam-aware reading in either order.
 * Nearest searches stop beyond the clearance. Direct inspection asks for
 * the full distance and overlap depth. */
function pairReading(elements: Elements, first: ReadBody, second: ReadBody, clearanceMm: number, nearest: boolean): PairReading {
  const isSlab = (body: MeasuredBody) => body.elementId && elements[body.elementId]?.kind === "slab" && body.pieces().length > 1;
  const [a, b] = isSlab(first) && !isSlab(second) ? [second, first] : [first, second];
  const slack = facetDepthMm(a.pieces()) + facetDepthMm(b.pieces());
  const m: PairMeasure = measureNeighborPair({ elements }, a, b, nearest ? clearanceMm + slack + 1 : Infinity, nearest ? 0 : Infinity);
  const leastMm = m.kind === "overlap" ? 0 : leastNeighborGapMm({ elements }, a, b, m.gapMm, clearanceMm, slack);
  // The check goes by a recessed wall a little thicker than it is. The gap is the one to the wall as it is, and the least stays the check's.
  if (a.asItIs || b.asItIs) {
    const [one, two] = [(a.asItIs ?? a.pieces)(), (b.asItIs ?? b.pieces)()];
    if (!one || !two) return { gapMm: leastMm, leastMm, atLeast: true };
    const real = measureNeighborPair({ elements }, { ...a, pieces: () => one }, { ...b, pieces: () => two }, Infinity, Infinity);
    const gapMm = real.kind === "gap" ? real.gapMm : 0;
    const same = m.kind === "gap" && gapMm - m.gapMm <= TOUCH_MM;
    if (!same && (real.kind === "gap" || real.depthMm <= TOUCH_MM)) return { gapMm, leastMm, ...(gapMm > TOUCH_MM ? { thinWall: true } : {}) };
    if (m.kind === "overlap" && real.kind === "overlap" && m.depthMm - real.depthMm > TOUCH_MM) return { gapMm: 0, leastMm: 0, overlapMm: m.depthMm, thinWall: true };
  }
  return m.kind === "overlap" ? { gapMm: 0, leastMm: 0, overlapMm: m.depthMm } : { gapMm: m.gapMm, leastMm };
}

/**
 * Each body within its clearance of element `id`, by the least its real gap
 * can be, nearest first. Pieces joined to it end to end are left out, as the
 * clash check leaves them. Readings are empty when the element has no body or
 * nothing is that near; `unread` names what couldn't be measured.
 */
export function clearanceReadings(elements: Elements, id: string, options: ClearanceReadingOptions = {}): ClearanceReadings {
  const soft = options.softClearanceMm ?? 25.4;
  const structure = options.structureClearanceMm ?? 50.8;
  const { placed, unplaced, byId, grid, joined } = placedOf(elements);
  if (isAnalyticalStandIn(elements[id])) return { readings: [], unread: [] };
  const own = byId.get(id);
  if (!own?.shape) return { readings: [], unread: own || unplaced.includes(id) ? [id] : [] };
  const model = { elements, connections: [] };
  const unread = unplaced.filter(u => !isAnalyticalStandIn(elements[u]) && coexist(model, id, u));
  let pieces;
  try {
    pieces = own.shape.pieces();
    if (!pieces.length || coarsePieces(pieces)) return { readings: [], unread: isTangentJoint(elements, own.el) ? [] : [id] };
  } catch {
    // not skipped: the subject is the unread body, so its schedule cannot report a clear gap.
    return { readings: [], unread: [id] };
  }
  const reach: Aabb = growAabb(own.shape.box, Math.max(soft, structure) + facetDepthMm(pieces));
  const out: ClearanceReading[] = [];
  for (const slot of grid.query(reach)) {
    const other = placed[slot];
    if (!other || other === own || isAnalyticalStandIn(other.el) || !coexist(model, id, other.el.id)) continue;
    if (!other.shape) { unread.push(other.el.id); continue; }
    const clearanceMm = STRUCTURE.has(own.shape.role) || STRUCTURE.has(other.shape.role) ? structure : soft;
    let theirs;
    try {
      if (joined(id, other.el.id)) continue;
      theirs = other.shape.pieces();
      if (!theirs.length || coarsePieces(theirs)) {
        if (!isTangentJoint(elements, other.el)) unread.push(other.el.id);
        continue;
      }
    } catch {
      // not skipped: flag this neighbor as unread while retaining measurements for the others.
      unread.push(other.el.id);
      continue;
    }
    const { gapMm, leastMm, thinWall } = pairReading(elements,
      { elementId: id, box: own.shape.box, pieces: () => pieces, asItIs: own.shape.asItIs },
      { elementId: other.el.id, box: other.shape.box, pieces: () => theirs, asItIs: other.shape.asItIs }, clearanceMm, true);
    if (leastMm >= clearanceMm) continue;
    out.push({ id: other.el.id, name: nameOf(elements, other.el), clearanceMm, gapMm, leastMm, ...(thinWall ? { thinWall } : {}) });
  }
  out.sort((a, b) => a.leastMm - b.leastMm || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { readings: out, unread: unread.sort() };
}

/**
 * How the soft clash check could read one pair: `measured` on both bodies' solids, `broad_phase_only` where a body is
 * known only by its box or by an envelope round it, `unread` where a body's solid could not be worked out, and
 * `unsupported` where the check does not measure the pair at all.
 */
export type ClearanceEvidenceStatus = "measured" | "broad_phase_only" | "unread" | "unsupported";

/** What one body was measured on. */
export interface ClearanceEvidenceBody {
  readonly id: string;
  readonly name: string;
  /** "structure" (architecture, structure and roofs) or "service"; null when the body was not read. */
  readonly role: "structure" | "service" | null;
  /**
   * `exact`: its solids are its surface. `sampled`: a round or oval section, measured on corners on its curve, whose
   * flat sides fall up to `facetMm` short of it. `mesh`: hulls of an imported mesh. `envelope`: an envelope round
   * its lofts (no solid engine), which the real part stands inside. `box`: only its box is known. `unread`: its body
   * could not be worked out. `none`: it has no body the check measures.
   */
  readonly read: "exact" | "sampled" | "mesh" | "envelope" | "box" | "unread" | "none";
  /** With `sampled`: how far the real surface can stand outside the corners, mm. */
  readonly facetMm?: number;
}

export interface ClearanceEvidence {
  readonly status: ClearanceEvidenceStatus;
  readonly first: ClearanceEvidenceBody;
  readonly second: ClearanceEvidenceBody;
  /** The clearance the soft clash check holds this pair to (to structure, else between services); null when not measured. */
  readonly clearanceMm: number | null;
  /**
   * `measured`: the gap on the solids, the most the real gap can be. `broad_phase_only`: the gap between boxes or
   * envelopes, the least it can be. Full precision: round it only to print it.
   */
  readonly gapMm?: number;
  /** `measured`: the least the real gap can be; equal to `gapMm` when both bodies are exact, but less beside thin wall that a recess leaves, which the check takes as 12.8 mm thick. */
  readonly leastMm?: number;
  /** As in `ClearanceReading`. */
  readonly thinWall?: true;
  /** `measured`: how deep the solids overlap, when they do (then there is no gap). */
  readonly overlapMm?: number;
  /** Why the status is what it is, in words. */
  readonly note: string;
}

/** The distance between two boxes; a box with no height limit is compared in plan only. 0 when they meet. */
function boxGapMm(a: Aabb, b: Aabb): number {
  const d = (lo1: number, hi1: number, lo2: number, hi2: number) => Math.max(0, lo1 - hi2, lo2 - hi1);
  return Math.hypot(d(a.min.x, a.max.x, b.min.x, b.max.x), d(a.min.y, a.max.y, b.min.y, b.max.y), d(a.min.z, a.max.z, b.min.z, b.max.z));
}

/**
 * The numbers behind one pair's clearance, read the way the soft clash check reads it: what each body was measured
 * on, and the gap. It tests no clearance: `clearanceMm` is the one the check would hold the pair to. A body known only
 * by its box, or by an envelope round its lofts, gives the gap to that, which the real gap can only exceed. A slab cut
 * into pieces is measured as one slab, as the check measures it. Pieces joined end to end, elements in phases that
 * never stand together, an analytical stand-in (the linked element is the solid) and an element with no body are not
 * measured (`unsupported`).
 */
export function clearanceEvidence(elements: Elements, firstId: string, secondId: string, options: ClearanceReadingOptions = {}): ClearanceEvidence {
  const soft = options.softClearanceMm ?? 25.4;
  const structure = options.structureClearanceMm ?? 50.8;
  const { byId, unplaced, joined, grid, placed } = placedOf(elements);
  const model = { elements, connections: [] };
  /** The box the index keeps: the solid's box, or for an element with no solid its plan box at any height. */
  const boxOf = (id: string): Aabb | undefined => {
    const entry = byId.get(id);
    if (entry?.shape) return entry.shape.box;
    const slot = entry ? placed.indexOf(entry) : -1;
    return slot >= 0 ? grid.box(slot) : undefined;
  };
  const pieceCache = new Map<string, readonly Convex[] | "unread">();
  const piecesOf = (id: string): readonly Convex[] | "unread" | null => {
    const shape = byId.get(id)?.shape;
    if (!shape) return null;
    let pieces = pieceCache.get(id);
    if (!pieces) {
      try {
        const read = shape.pieces();
        pieces = read.length > 0 ? read : "unread";
      } catch {
        // not skipped: reported as an unread body, never as a clear gap.
        pieces = "unread";
      }
      pieceCache.set(id, pieces);
    }
    return pieces;
  };
  const describe = (id: string): ClearanceEvidenceBody & { readonly box?: Aabb; readonly pieces?: readonly Convex[] } => {
    const el = elements[id];
    const name = el ? nameOf(elements, el) : id;
    const entry = byId.get(id);
    const role = entry?.shape ? (STRUCTURE.has(entry.shape.role) ? "structure" : "service") : null;
    if (!entry) return { id, name, role, read: unplaced.includes(id) ? "unread" : "none" };
    const pieces = piecesOf(id);
    if (pieces === null) return { id, name, role, read: "box", box: boxOf(id) };
    if (pieces === "unread") return { id, name, role, read: "unread" };
    if (coarsePieces(pieces)) return { id, name, role, read: "box", box: boxOf(id) };
    const basis = partShapeBasis(pieces);
    if (basis === "loft envelopes") return { id, name, role, read: "envelope", box: boxOf(id), pieces };
    const facet = facetDepthMm(pieces);
    return { id, name, role, read: basis === "mesh" ? "mesh" : facet > 0 ? "sampled" : "exact", ...(facet > 0 ? { facetMm: facet } : {}), pieces };
  };
  const first = describe(firstId), second = describe(secondId);
  const plain = ({ box: _box, pieces: _pieces, ...body }: typeof first): ClearanceEvidenceBody => body;
  const out = (status: ClearanceEvidenceStatus, note: string, more: Partial<ClearanceEvidence> = {}): ClearanceEvidence =>
    ({ status, first: plain(first), second: plain(second), clearanceMm: null, ...more, note });
  if (firstId === secondId) return out("unsupported", "The same element twice: there is no pair to measure.");
  for (const b of [first, second]) if (b.read === "none") return out("unsupported", `${b.name} has no body the clash check measures.`);
  for (const [id, b] of [[firstId, first], [secondId, second]] as const) {
    if (isAnalyticalStandIn(elements[id])) return out("unsupported", `${b.name} is an analytical stand-in for a linked element, so the clash check leaves it out: the linked element is the solid.`);
  }
  if (!coexist(model, firstId, secondId)) return out("unsupported", "The two are in phases that never stand together, so the check does not compare them.");
  for (const b of [first, second]) if (b.read === "unread") return out("unread", `${b.name}'s body could not be worked out, so the gap is not known. It is not clear.`);
  const clearanceMm = first.role === "structure" || second.role === "structure" ? structure : soft;
  if (joined(firstId, secondId)) return out("unsupported", "The two are joined end to end, so the clash check leaves the pair out.");
  const r = (v: number) => Math.round(v * 100) / 100;
  if (!first.pieces || !second.pieces) {
    const boxed = [first, second].filter((b) => !b.pieces).map((b) => b.name).join(" and ");
    const a = boxOf(firstId), b = boxOf(secondId);
    const gapMm = a && b ? boxGapMm(a, b) : undefined;
    return out("broad_phase_only", `Only the box of ${boxed} is known, so the gap is between boxes: the real gap is at least that.`, { clearanceMm, ...(gapMm !== undefined ? { gapMm } : {}) });
  }
  const record = (id: string, pieces: readonly Convex[]): ReadBody | undefined => {
    const box = boxOf(id);
    return box ? { elementId: id, box, pieces: () => pieces, asItIs: byId.get(id)?.shape?.asItIs } : undefined;
  };
  const a = record(firstId, first.pieces), b = record(secondId, second.pieces);
  if (!a || !b) return out("unread", "Where one of the two stands could not be worked out, so the gap is not known. It is not clear.");
  const { gapMm, leastMm, overlapMm, thinWall, atLeast } = pairReading(elements, a, b, clearanceMm, false);
  const envelope = [first, second].filter((x) => x.read === "envelope").map((x) => x.name).join(" and ");
  if (envelope) {
    // An envelope encloses the part: a gap to it is the least the real gap can be, and an overlap with it proves none.
    // The opposite body can itself be sampled inside its true surface.
    return out("broad_phase_only", `${envelope} is measured on an envelope round its lofts, which the real part stands inside, so the real gap is at least ${r(leastMm)} mm.`, { clearanceMm, gapMm: leastMm });
  }
  if (overlapMm !== undefined && thinWall) {
    return out("measured", `The solids overlap. The clash check goes by ${r(overlapMm)} mm, more than the real depth, as it takes the wall beside a recess as a little thicker than it is.`, { clearanceMm, gapMm: 0, leastMm: 0, overlapMm, thinWall });
  }
  if (overlapMm !== undefined) {
    return out("measured", overlapMm > 0 ? `The solids overlap by ${r(overlapMm)} mm.` : "The solids touch.", { clearanceMm, gapMm: 0, leastMm: 0, ...(overlapMm > 0 ? { overlapMm } : {}) });
  }
  if (atLeast) return out("broad_phase_only", `A wall has more recesses than the clash check can follow, so some count as wall: the real gap is at least ${r(leastMm)} mm.`, { clearanceMm, gapMm: leastMm });
  const exact = !first.facetMm && !second.facetMm;
  if (thinWall) {
    const round = exact ? "" : " A round or oval section is measured on corners on its curve, so the real gap can be a little less.";
    return out("measured", `The gap is to the wall as it is. The clash check takes wall that a recess leaves thinner than 12.8 mm as that thick, so it goes by the least, ${r(leastMm)} mm.${round}`, { clearanceMm, gapMm, leastMm, thinWall });
  }
  return out("measured", exact ? "Measured on both solids: the gap is exact." : "A round or oval section is measured on corners on its curve, so the real gap is between the least and the measured gap.", { clearanceMm, gapMm, leastMm });
}
