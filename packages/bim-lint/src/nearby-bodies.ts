// SPDX-License-Identifier: Apache-2.0
/**
 * Every body in the model near a box, as the clash check measures it, and what
 * stands there that can't be measured. For a caller that has to say how much
 * room something leaves: a clash check with no findings doesn't say that, and
 * it passes over a body it can't read.
 */
import { elementKindsInForce, surfaceFaceKinds, type ElementKind, componentBaseMm, componentHeightMm, componentPlanOutline, elementValues, faceExtent, isLiveElement, kindBodyBox, kindHasBody, levelOf, modelLevels, normalizeLevelName, reachesPlanBox, surfaceFaceRow, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { aabbOfPoints, aabbOverlap, prismConvex, type Aabb, type Convex } from "./geometry/convex";
import { convexHull2, elementName, elementShape, isTangentJoint, partShapeBasis } from "./shapes";

export interface NearbyBody {
  readonly id: string;
  readonly name: string;
  readonly pieces: readonly Convex[];
  /** Only a shape round the body is known: far from it is far from the body, but near it may still be clear. */
  readonly outer: boolean;
}

export interface UnreadBody {
  readonly id: string;
  readonly name: string;
  readonly why: string;
}

export interface NearbyBodies {
  readonly bodies: readonly NearbyBody[];
  readonly unread: readonly UnreadBody[];
  /** Parts waiting to be placed, anywhere in the model: they have no position to measure. */
  readonly unplaced: readonly string[];
}

/** Kinds that stand somewhere even when no body could be made for them. */
const SOLID_KINDS: ReadonlySet<string> = new Set(["wall", "column", "beam", "slab", "duct_segment", "equipment"]);

/** Shape readers also depend on records outside the reported class. Resolve
 * add-on solids in the current model's pack set, never at module import. */
export function bodyReadKinds(): readonly ElementKind[] {
  const set = activePackSet();
  return set.memo("lint.body-read-kinds", () => [...new Set([
    ...SOLID_KINDS, "component", "opening", "level", "organization", "part_type", "element_type", "mep_system",
    ...elementKindsInForce(set).filter(kindHasBody),
    ...surfaceFaceKinds(set).filter(kind => surfaceFaceRow(kind, set)?.role === "roof"),
  ])] as ElementKind[]);
}

/** A missing shape for a physical record is uncertainty. A drawing or an
 * unplaced part, on the other hand, cannot yet obstruct the work. */
export function expectsBody(el: BimElement): boolean {
  return !(el.kind === "part" && el.planned !== undefined) &&
    (SOLID_KINDS.has(el.kind) || el.kind === "component" || kindHasBody(el.kind));
}

/** `box` is in world millimetres: plan, and height above project zero. */
export function bodiesNear(model: ModelState, box: Aabb, skip: ReadonlySet<string> = new Set()): NearbyBodies {
  const { elements } = model;
  const heights = new Map<string, number>();
  for (const l of modelLevels(model)) {
    heights.set(l.name, l.elevationMm);
    heights.set(`~${normalizeLevelName(l.name)}`, l.elevationMm);
  }
  const heightOf = (name: string) => heights.get(name) ?? heights.get(`~${normalizeLevelName(name)}`) ?? null;
  const plan = { minX: box.min.x, minY: box.min.y, maxX: box.max.x, maxY: box.max.y };
  const bodies: NearbyBody[] = [];
  const unread: UnreadBody[] = [];
  const unplaced: string[] = [];

  for (const el of elementValues(elements)) {
    if (!isLiveElement(el) || skip.has(el.id)) continue;
    if (el.kind === "part" && el.planned !== undefined) { unplaced.push(el.id); continue; }
    const missing = (why: string) => { if (reachesPlanBox(model, el, plan) !== false) unread.push({ id: el.id, name: elementName(elements, el), why }); };
    let pieces: readonly Convex[] | null = null;
    try {
      const shape = elementShape(elements, el, heightOf);
      if (shape) {
        if (shape.layer !== undefined) { missing(`its level "${shape.layer}" isn't in the model, so its height isn't known`); continue; }
        if (!aabbOverlap(shape.box, box)) continue;
        pieces = shape.pieces();
        if (!pieces.length && isTangentJoint(elements, el)) continue;
      } else if (el.kind === "component") {
        const drawn = componentPieces(model, el, box);
        if (drawn) { if (drawn.length) bodies.push({ id: el.id, name: elementName(elements, el), pieces: drawn, outer: true }); continue; }
      }
    } catch {
      // not skipped: it is returned in `unread`, which a caller must not read as clear
      missing("its shape can't be worked out");
      continue;
    }
    if (pieces?.length) {
      const basis = partShapeBasis(pieces);
      // Feature boxes, or a mesh file's plan hull before the geometry engine loads: not its shape.
      if (basis === "features" || basis === "mesh outline") missing("its modeled shape can't be worked out");
      else bodies.push({ id: el.id, name: elementName(elements, el), pieces, outer: basis !== undefined });
      continue;
    }
    const face = surfaceFaceRow(el.kind);
    if (face) {
      const extent = faceExtent(face, el, elements);
      if (extent && (extent.top < box.min.z || extent.underside > box.max.z)) continue;
      missing(`only the faces of this ${face.label.toLowerCase()} are known, not its body`);
    } else if (clearOfBody(model, el, box)) {
      continue;
    } else if (pieces || expectsBody(el)) {
      missing("it has no shape that can be measured");
    }
  }
  const order = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { bodies: bodies.sort(order), unread: unread.sort(order), unplaced: unplaced.sort() };
}

/** True when an add-on kind's own body, such as a grading surface, is known to stay out of the box. */
function clearOfBody(model: ModelState, el: BimElement, box: Aabb): boolean {
  try {
    const body = kindBodyBox(model.elements, el, levelOf(model.elements, el)?.elevationMm ?? 0);
    return body !== null && !aabbOverlap(body, box);
  } catch {
    // not skipped: the element is then returned in `unread`
    return false;
  }
}

/** The box a component is drawn as when its class gives no body. Empty when it is out of reach; null when it has no outline. */
function componentPieces(model: ModelState, el: Extract<BimElement, { kind: "component" }>, box: Aabb): readonly Convex[] | null {
  const outline = convexHull2(componentPlanOutline(el));
  if (outline.length < 3) return null;
  const floor = levelOf(model.elements, el)?.elevationMm;
  const height = componentHeightMm(el);
  // With no height or level of its own it may stand anywhere, so it fills the box asked about.
  const bottom = floor === undefined || height === null ? box.min.z : floor + componentBaseMm(el);
  const piece = prismConvex(outline, bottom, floor === undefined || height === null ? box.max.z : bottom + height);
  return aabbOverlap(aabbOfPoints(piece.points), box) ? [piece] : [];
}
