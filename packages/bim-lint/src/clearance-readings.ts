// SPDX-License-Identifier: Apache-2.0
/**
 * How close an element comes to what stands near it, read the way the soft
 * clash check reads it, for a sheet or a schedule to print. A round or oval
 * section is measured on corners that sit on its curve, so a gap is a range:
 * the least the real gap can be, and the gap measured on the corners.
 */
import { componentPlanOutline, elementValues, isLiveElement, kindBodyBox, levelOf, modelLevels, partGeometryEpoch, normalizeLevelName, resolveField, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { aabbOfPoints, clearanceGap, facetDepthMm, growAabb, type Aabb } from "./geometry/convex";
import { elementName, elementShape, isTangentJoint, partShapeBasis, type BodyRole, type ElementShape } from "./shapes";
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
  /** The least the real gap can be. Equal to `gapMm` when both bodies are exact. */
  readonly leastMm: number;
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
  const own = byId.get(id);
  if (!own?.shape) return { readings: [], unread: own || unplaced.includes(id) ? [id] : [] };
  const model = { elements, connections: [] };
  const unread = unplaced.filter(u => coexist(model, id, u));
  let pieces;
  try {
    pieces = own.shape.pieces();
    if (!pieces.length || partShapeBasis(pieces) === "features") return { readings: [], unread: isTangentJoint(elements, own.el) ? [] : [id] };
  } catch {
    // not skipped: the subject is the unread body, so its schedule cannot report a clear gap.
    return { readings: [], unread: [id] };
  }
  const reach: Aabb = growAabb(own.shape.box, Math.max(soft, structure) + facetDepthMm(pieces));
  const out: ClearanceReading[] = [];
  for (const slot of grid.query(reach)) {
    const other = placed[slot];
    if (!other || other === own || !coexist(model, id, other.el.id)) continue;
    if (!other.shape) { unread.push(other.el.id); continue; }
    const clearanceMm = STRUCTURE.has(other.shape.role) ? structure : soft;
    let theirs;
    try {
      if (joined(id, other.el.id)) continue;
      theirs = other.shape.pieces();
      if (!theirs.length || partShapeBasis(theirs) === "features") {
        if (!isTangentJoint(elements, other.el)) unread.push(other.el.id);
        continue;
      }
    } catch {
      // not skipped: flag this neighbor as unread while retaining measurements for the others.
      unread.push(other.el.id);
      continue;
    }
    const g = clearanceGap(pieces, theirs, clearanceMm);
    const gapMm = g.kind === "overlap" ? 0 : g.gapMm, leastMm = g.kind === "overlap" ? 0 : g.leastMm;
    if (leastMm >= clearanceMm) continue;
    out.push({ id: other.el.id, name: nameOf(elements, other.el), clearanceMm, gapMm, leastMm });
  }
  out.sort((a, b) => a.leastMm - b.leastMm || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { readings: out, unread: unread.sort() };
}
