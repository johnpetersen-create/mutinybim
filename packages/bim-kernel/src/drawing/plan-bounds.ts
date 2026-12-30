import { gridArcOf, gridCurveExtremes } from "../datums/grid-curve";
import { beamPlanOutline, hasBeamEndCuts } from "../elements/beam-prism";
import { beamDimensions } from "../elements/read";
import { kindRowOf } from "../kinds/rows";
import { fileShapeKeys, shapesFromFiles } from "../part-model/bodies";
import { isSolidProgramModel } from "../part-model/schema-3";
import { partSymbolLines } from "../part-model/symbols";
import { placedGeometry, placedSymbol } from "../part-placed";
import { drawnShapeParams, localBounds, partToWorld, type PartTypeDefinition, type ResolvedSymbol } from "../parts";
import { activePackSet, withModelInForce } from "../packs/scope";
import type { PackSet } from "../packs/set";
import { convexIntersectionArea } from "../placement/area-pieces";
import { drawnWidth } from "../routing/pipe/geometry";
import type { RunSize } from "../routing/types";
import { elementsOfKind } from "../store";
import type { BimElement, Component, ModelState, PartInstance, PartTypeElement, Vec2 } from "../types";
import { growBox } from "./part-outline";
import { elementSolid, hull2, planPointsOf, type ElementSolid } from "./solids";

/**
 * Where an element is in plan, for the test every drawing makes before it
 * builds a solid or a symbol: can any of this element reach the window? Plans,
 * sections, elevations and 3D views share it, so a part drawn in one is never
 * silently missing from another.
 *
 * An insertion point says where an element was put, not how far it reaches.
 * The point is tried first, as it settles what is near for four comparisons.
 * An element whose point is outside is judged by its size: a part's is worked
 * out once per type and set of sizes, never from its mesh, and most are ruled
 * out by how far that size could reach at any turn.
 *
 * An add-on's element is not always the straight line from its start to its
 * end: a curb or a railing turns corners, a stair turns at its landing. One
 * whose ends miss the window is judged by its path and its body.
 */

export interface PlanBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

type Growing = { -readonly [K in keyof PlanBox]: PlanBox[K] };

const nothing = (): Growing => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });

/** Can any of the element reach the box? Null for one with no place in plan (each drawing decides what that means). */
export function reachesPlanBox(model: ModelState, el: BimElement, box: PlanBox): boolean | null {
  if ("start" in el && "end" in el) {
    const between = !(Math.max(el.start.x, el.end.x) < box.minX || Math.min(el.start.x, el.end.x) > box.maxX || Math.max(el.start.y, el.end.y) < box.minY || Math.min(el.start.y, el.end.y) > box.maxY);
    if (between) return true;
    // The line can miss entirely while the cross section reaches the crop.
    // Bound each direction of a rolled section, including a plumb riser.
    if (el.kind === "run_segment" || el.kind === "wall" || el.kind === "beam") {
      if (el.kind === "beam" && hasBeamEndCuts(el)) {
        const outline = beamPlanOutline(el, model.elements);
        if (outline) {
          const area = nothing();
          for (const corner of outline) growBox(area, corner);
          if (planBoxesMeet(area, box)) return true;
        }
      }
      const extent = el.kind === "run_segment" ? runReach(el.size) :
        el.kind === "wall" ? el.thickness / 2 : beamDimensions(model.elements, el).widthMm / 2;
      const area = nothing();
      growBox(area, el.start);
      growBox(area, el.end);
      if (el.kind === "run_segment" && el.flex) for (const point of el.flex.path) growBox(area, point);
      if (planBoxesMeet(area, box, extent)) return true;
    }
    if (el.kind === "grid") {
      const arc = gridArcOf(el);
      if (!arc) return false;
      const area = nothing();
      for (const q of gridCurveExtremes(arc)) growBox(area, q);
      return planBoxesMeet(area, box);
    }
    return addOnReaches(model, el, box);
  }
  if ("position" in el) return within(el.position, 0, box) || bodyReaches(model, el, box);
  if ("outline" in el) {
    const area = nothing();
    for (const q of el.outline) growBox(area, q);
    return planBoxesMeet(area, box);
  }
  // A queryable surface can have neither an outline nor a placement point.
  // Its centroid may be far beyond a close-up that still cuts the surface.
  const row = kindRowOf(el.kind);
  const surface = row?.surfaceQuery?.(el, model.elements);
  if (surface) return planBoxesMeet(surface.boundsMm(), box);
  const body = row?.solid ? derivedBody(model, el) : null;
  return body ? planBoxesMeet(body, box) : null;
}

/** A model state's bodies that its records place only by naming another element, such as a strip along a line. */
const DERIVED_BOXES = new WeakMap<ModelState["elements"], { readonly packs: PackSet; readonly boxes: Map<BimElement, PlanBox | null> }>();

/** The plan box of a body worked out from other records. Kept per model state, since those can change when this record doesn't. */
function derivedBody(model: ModelState, el: BimElement): PlanBox | null {
  const packs = activePackSet();
  let held = DERIVED_BOXES.get(model.elements);
  if (held?.packs !== packs) DERIVED_BOXES.set(model.elements, (held = { packs, boxes: new Map() }));
  let box = held.boxes.get(el);
  if (box === undefined) {
    const solid = elementSolid(model, el, 0);
    held.boxes.set(el, (box = solid ? solidBox(solid) : null));
  }
  return box;
}

/** A partial bound could cull a visible body. Measure only complete rings and indexed mesh faces. */
function solidBox(solid: ElementSolid): Growing | null {
  const box = nothing();
  for (const piece of solid.pieces) for (const ring of [piece.r0, piece.r1]) {
    if (ring.length < 3) return null;
    for (const q of ring) {
      if (!Number.isFinite(q.x) || !Number.isFinite(q.y) || !Number.isFinite(q.z)) return null;
      growBox(box, q);
    }
  }
  if (solid.mesh) {
    const { positions, indices } = solid.mesh;
    if (!indices.length || indices.length % 3 !== 0) return null;
    for (const index of indices) {
      const x = positions[index * 3] ?? NaN;
      const y = positions[index * 3 + 1] ?? NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(positions[index * 3 + 2])) return null;
      growBox(box, { x, y });
    }
  }
  return box.minX <= box.maxX ? box : null;
}

/** The box round these points. One with none meets nothing. */
export function planBoxOf(points: readonly Vec2[]): PlanBox {
  const box = nothing();
  for (const q of points) growBox(box, q);
  return box;
}

/** False for a box with nothing in it, or one that isn't finite. */
export function planBoxesMeet(a: PlanBox, b: PlanBox, reach = 0): boolean {
  return a.maxX + reach >= b.minX && a.minX - reach <= b.maxX && a.maxY + reach >= b.minY && a.minY - reach <= b.maxY;
}

function runReach(size: RunSize): number {
  return (size.shape === "rect" || size.shape === "oval" ? Math.hypot(size.width, size.height) : drawnWidth(size)) / 2;
}

/** Could something this far from `c`, any way round, touch the box? */
function within(c: Vec2, reach: number, box: PlanBox): boolean {
  return c.x + reach >= box.minX && c.x - reach <= box.maxX && c.y + reach >= box.minY && c.y - reach <= box.maxY;
}

/** The same for an element placed by a point that is itself outside the box. */
function bodyReaches(model: ModelState, el: Extract<BimElement, { readonly position: unknown }>, box: PlanBox): boolean {
  switch (el.kind) {
    case "part":
      return partReaches(model, el, box);
    case "opening":
      // Its leaf can swing as far as it is wide.
      return within(el.position, el.width, box);
    case "column":
      return within(el.position, Math.hypot(el.size.x, el.size.y) / 2, box);
    case "component": {
      const measured = componentBox(model, el);
      return !measured || planBoxesMeet(measured, box);
    }
    case "run_fitting": {
      const ports = nothing();
      let reach = 0;
      for (const port of el.ports) {
        growBox(ports, port.position);
        reach = Math.max(reach, runReach(port.size));
      }
      growBox(ports, el.position);
      return planBoxesMeet(ports, box, reach);
    }
    default:
      return addOnReaches(model, el, box);
  }
}

/** An add-on's element outside the box by the points it was placed by: does its path or body reach in? The kernel's own rows have neither. */
function addOnReaches(model: ModelState, el: BimElement, box: PlanBox): boolean {
  const row = kindRowOf(el.kind);
  if (!row?.solid && !row?.shape?.points) return false;
  const measured = measuredBody(model, el, (own) => {
    for (const q of row.shape?.points?.(el) ?? []) growBox(own, q);
  });
  return !measured || planBoxesMeet(measured, box);
}

/**
 * Does the actual visible solid meet the window? A bounding box can include an empty
 * courtyard, and the placement path itself may be offset from the profile it carries.
 * Test the same phase, detail and geometry that will be projected on the sheet.
 */
export function solidInPlanBox(solid: ElementSolid, box: PlanBox): boolean {
  const window = [{ x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY }, { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY }];
  const inside = (ring: readonly Vec2[]) => convexIntersectionArea(ring, window) > 0;
  if (solid.pieces.some((piece) => inside(hull2([...piece.r0, ...piece.r1])))) return true;
  const mesh = solid.mesh;
  if (!mesh) return false;
  const corner = (i: number): Vec2 => ({ x: mesh.positions[3 * (mesh.indices[i] ?? 0)] ?? NaN, y: mesh.positions[3 * (mesh.indices[i] ?? 0) + 1] ?? NaN });
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) if (inside([corner(i), corner(i + 1), corner(i + 2)])) return true;
  return false;
}

/** Every level and its height, as one key: a stair is as long as the storey it climbs. */
const LEVEL_HEIGHTS = new WeakMap<ModelState["elements"], string>();

function levelHeights(elements: ModelState["elements"]): string {
  let key = LEVEL_HEIGHTS.get(elements);
  if (key === undefined) LEVEL_HEIGHTS.set(elements, (key = elementsOfKind(elements, "level").map((l) => `${l.id}=${l.elevationMm}`).join("\u0001")));
  return key;
}

/** Records never change in place, so a box stands until its record, its type's, a level's height or the add-ons drawing it change. */
const BODY_BOXES = new WeakMap<BimElement, { readonly type: BimElement | undefined; readonly packs: PackSet; readonly levels: string; readonly box: PlanBox | null }>();

/** An element's body in plan, and whatever `placed` adds to it from the record itself. */
function measuredBody(model: ModelState, el: BimElement, placed: (box: Growing) => void): PlanBox | null {
  const typeId = "typeId" in el ? el.typeId : undefined;
  const type = typeId === undefined ? undefined : model.elements[typeId];
  const packs = activePackSet();
  const levels = levelHeights(model.elements);
  const held = BODY_BOXES.get(el);
  if (held && held.type === type && held.packs === packs && held.levels === levels) return held.box;
  // Heights don't matter here, so neither does the floor.
  const solid = elementSolid(model, el, 0);
  // An incomplete solid may extend beyond all placement points. Only an absent
  // solid can safely rely on those points alone. Cache uncertainty as well.
  const box = solid ? solidBox(solid) : nothing();
  if (box) placed(box);
  BODY_BOXES.set(el, { type, packs, levels, box });
  return box;
}

/** A component: its size at any turn, with its class's body (a joined footing's outline reaches past its size). */
function componentBox(model: ModelState, el: Component): PlanBox | null {
  const reach = Math.hypot(el.size.x, el.size.y) / 2;
  return measuredBody(model, el, (box) => {
    growBox(box, { x: el.position.x - reach, y: el.position.y - reach });
    growBox(box, { x: el.position.x + reach, y: el.position.y + reach });
    // One placed along a path (a stationed centreline) draws the whole path, not only its start.
    if (el.placement?.kind !== "path") return;
    let from = el.placement.start;
    for (const segment of el.placement.segments) {
      const sagitta = segment.kind === "arc" ? (Math.abs(segment.bulge) * Math.hypot(segment.to.x - from.x, segment.to.y - from.y)) / 2 : 0;
      for (const end of [from, segment.to]) {
        growBox(box, { x: end.x - sagitta, y: end.y - sagitta });
        growBox(box, { x: end.x + sagitta, y: end.y + sagitta });
      }
      from = segment.to;
    }
  });
}

/** A part's box in its own plan frame, and how far that is from its insertion point at any turn. */
interface PartSize {
  readonly box: PlanBox;
  readonly reach: number;
}

/** What one part type's sizes hang on, and the sizes measured so far. */
interface TypeSizes {
  readonly params: readonly string[];
  /** What of it is shaped by a file: one that loads later is a new size. */
  readonly files: ReturnType<typeof shapesFromFiles>;
  readonly sizes: Map<string, PartSize>;
}

const TYPE_SIZES = new WeakMap<PartTypeDefinition, TypeSizes>();
const SIZES_KEPT_PER_TYPE = 4096;

function typeSizesOf(def: PartTypeDefinition): TypeSizes {
  let held = TYPE_SIZES.get(def);
  if (!held) {
    const files = shapesFromFiles(def.model?.features ?? []);
    TYPE_SIZES.set(def, (held = { params: drawnShapeParams(def), files, sizes: new Map() }));
  }
  return held;
}

function partSize(type: PartTypeElement, part: PartInstance): PartSize {
  const { params, files, sizes } = typeSizesOf(type.definition);
  // Every value the shape reads that this part sets itself; most parts set none.
  let key: string = part.mount ?? "";
  for (const name of params) {
    const v = part.values[name];
    if (v !== undefined) key += `\u0001${name}=${typeof v}:${v}`;
  }
  // A hood or louver sits on a connector, which reads values of its own.
  if (part.intakes) key += `\u0001${JSON.stringify([part.intakes, part.values])}`;
  for (const k of fileShapeKeys(files, "medium")) key += `\u0001${k}`;
  let size = sizes.get(key);
  if (!size) {
    if (sizes.size >= SIZES_KEPT_PER_TYPE) sizes.clear();
    const box = measuredPartBox(type, part);
    size = { box, reach: Math.hypot(Math.max(Math.abs(box.minX), Math.abs(box.maxX)), Math.max(Math.abs(box.minY), Math.abs(box.maxY))) };
    sizes.set(key, size);
  }
  return size;
}

function partReaches(model: ModelState, part: PartInstance, box: PlanBox): boolean {
  if (part.planned !== undefined) return false;
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return false;
  const { box: local, reach } = withModelInForce(model.modelId, () => partSize(type, part));
  if (!within(part.position, reach, box)) return false;
  const placed = nothing();
  for (const x of [local.minX, local.maxX]) for (const y of [local.minY, local.maxY]) growBox(placed, partToWorld(part, { x, y }));
  return planBoxesMeet(placed, box);
}

/** The box an element fills in plan: its body's where it is placed by a point, else round the points it was drawn by. Null for one with no place in plan. */
export function elementPlanBox(model: ModelState, el: BimElement): PlanBox | null {
  const box = nothing();
  if (el.kind === "part") {
    const type = model.elements[el.typeId];
    if (type?.kind !== "part_type") return null;
    const { box: local } = withModelInForce(model.modelId, () => partSize(type, el));
    for (const x of [local.minX, local.maxX]) for (const y of [local.minY, local.maxY]) growBox(box, partToWorld(el, { x, y }));
  } else if (el.kind === "component") {
    const solid = elementSolid(model, el, 0);
    const body = (solid ? solidBox(solid) : null) ?? componentBox(model, el);
    if (body) return body;
  }
  for (const q of planPointsOf(el)) growBox(box, q);
  if (box.minX <= box.maxX) return box;
  return kindRowOf(el.kind)?.solid ? derivedBody(model, el) : null;
}

/** The body's feature bounds and the plan symbol at model size. Paper-size symbols are left to the drawing's margin. */
function measuredPartBox(type: PartTypeElement, part: PartInstance): PlanBox {
  const box = nothing();
  const def = type.definition;
  try {
    const body = localBounds(placedGeometry(type, part));
    growBox(box, { x: body.min[0], y: body.min[1] });
    growBox(box, { x: body.max[0], y: body.max[1] });
    const own = def.model && isSolidProgramModel(def.model) ? (["coarse", "medium", "fine"] as const).flatMap((detail) => partSymbolLines(def, part.values, "plan", detail) ?? []) : [];
    const symbols = placedSymbol(own.length > 0 ? { ...type, definition: { ...def, symbol: [...own, ...def.symbol] } } : type, part);
    for (const s of symbols) if (s.units !== "paper") growSymbol(box, s);
  } catch {
    // A size that can't be worked out is reported where the type is checked. Here the part is as big as what was measured.
  }
  return box.minX <= box.maxX ? box : { minX: 0, minY: 0, maxX: 0, maxY: 0 };
}

function growSymbol(box: Growing, s: ResolvedSymbol): void {
  const about = (c: Vec2, hx: number, hy: number) => {
    growBox(box, { x: c.x - hx, y: c.y - hy });
    growBox(box, { x: c.x + hx, y: c.y + hy });
  };
  switch (s.kind) {
    case "rect":
      return about(s.center, s.size.x / 2, s.size.y / 2);
    case "circle":
    case "arc":
      return about(s.center, s.radius, s.radius);
    case "line":
      growBox(box, s.from);
      return growBox(box, s.to);
    case "polyline":
      for (const q of s.points) growBox(box, q);
      return;
    case "text":
      return growBox(box, s.at);
  }
}
