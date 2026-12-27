import { importedBodyGeometryKey } from "../part-model/bodies";
import type { ImportedBodyRef } from "../part-model/schema-2";
import { isSolidProgramModel } from "../part-model/schema-3";
import { partSymbolLines } from "../part-model/symbols";
import { placedGeometry, placedSymbol } from "../part-placed";
import { drawnShapeParams, localBounds, partToWorld, type PartTypeDefinition, type ResolvedSymbol } from "../parts";
import { activePackSet, withModelInForce } from "../packs/scope";
import type { PackSet } from "../packs/set";
import type { BimElement, Component, ModelState, PartInstance, PartTypeElement, Vec2 } from "../types";
import { growBox } from "./part-outline";
import { elementSolid } from "./solids";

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
    return !(Math.max(el.start.x, el.end.x) < box.minX || Math.min(el.start.x, el.end.x) > box.maxX || Math.max(el.start.y, el.end.y) < box.minY || Math.min(el.start.y, el.end.y) > box.maxY);
  }
  if ("position" in el) return within(el.position, 0, box) || bodyReaches(model, el, box);
  if ("outline" in el) {
    const area = nothing();
    for (const q of el.outline) growBox(area, q);
    return overlap(area, box);
  }
  return null;
}

/** False for a box with nothing in it, or one that isn't finite. */
function overlap(a: PlanBox, b: PlanBox): boolean {
  return a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY;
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
    case "component":
      return overlap(componentBox(model, el), box);
    case "run_fitting": {
      const ports = nothing();
      for (const port of el.ports) growBox(ports, port.position);
      growBox(ports, el.position);
      return overlap(ports, box);
    }
    default:
      return false;
  }
}

/** Records never change in place, so a box stands until its record, its type's or the add-ons drawing it are replaced. */
const COMPONENT_BOXES = new WeakMap<Component, { readonly type: BimElement | undefined; readonly packs: PackSet; readonly box: PlanBox }>();

/** A component: its size at any turn, with its class's body (a joined footing's outline reaches past its size). */
function componentBox(model: ModelState, el: Component): PlanBox {
  const type = el.typeId === undefined ? undefined : model.elements[el.typeId];
  const packs = activePackSet();
  const held = COMPONENT_BOXES.get(el);
  if (held && held.type === type && held.packs === packs) return held.box;
  const reach = Math.hypot(el.size.x, el.size.y) / 2;
  const box: Growing = { minX: el.position.x - reach, minY: el.position.y - reach, maxX: el.position.x + reach, maxY: el.position.y + reach };
  // Heights don't matter here, so neither does the floor.
  const solid = elementSolid(model, el, 0);
  for (const piece of solid?.pieces ?? []) for (const ring of [piece.r0, piece.r1]) for (const q of ring) growBox(box, q);
  const at = solid?.mesh?.positions;
  if (at) for (let i = 0; i + 2 < at.length; i += 3) {
    const x = at[i];
    const y = at[i + 1];
    if (x !== undefined && y !== undefined) growBox(box, { x, y });
  }
  COMPONENT_BOXES.set(el, { type, packs, box });
  return box;
}

/** A part's box in its own plan frame, and how far that is from its insertion point at any turn. */
interface PartSize {
  readonly box: PlanBox;
  readonly reach: number;
}

/** What one part type's sizes hang on, and the sizes measured so far. */
interface TypeSizes {
  readonly params: readonly string[];
  /** Body files it is shaped by: one that loads later is a new size. */
  readonly files: readonly ImportedBodyRef[];
  readonly sizes: Map<string, PartSize>;
}

const TYPE_SIZES = new WeakMap<PartTypeDefinition, TypeSizes>();
const SIZES_KEPT_PER_TYPE = 4096;

function typeSizesOf(def: PartTypeDefinition): TypeSizes {
  let held = TYPE_SIZES.get(def);
  if (!held) {
    const files = def.model && "features" in def.model ? def.model.features.flatMap((f) => (f.kind === "imported" ? [f.body] : [])) : [];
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
  for (const f of files) key += `\u0001${importedBodyGeometryKey(f, "medium")}`;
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
  return overlap(placed, box);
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
