import { pointInOutline } from "../geometry";
import { isBuildingSurfaceSlab } from "../placement/building-floor";
import { inspectPlanRings } from "../placement/plan-rings";
import { levelOf } from "../fields/providers/level-room";
import { OutlineGrid } from "../outline-grid";
import { elementsOfKind } from "../store";
import type { BimElement, ModelState, Vec2 } from "../types";
import { MATERIAL_EXTERIOR_SIDE_KEY } from "./contract";

type Wall = Extract<BimElement, { readonly kind: "wall" }>;

interface Footprint {
  readonly floorMm: number;
  readonly outline: readonly Vec2[];
  readonly holes?: readonly (readonly Vec2[])[];
}

interface Footprints {
  readonly rooms: OutlineGrid<Footprint>;
  readonly spaces: OutlineGrid<Footprint>;
  readonly slabs: OutlineGrid<Footprint>;
}

const CELL_MM = 8000;
const cache = new WeakMap<ModelState["elements"], Footprints>();

/** The floor an element stands on; storeys nobody recorded an elevation for are told apart by their number. */
function floorMmOf(elements: ModelState["elements"], el: BimElement): number {
  const level = levelOf(elements, el);
  if (level) return level.elevationMm;
  return Math.max(0, Number(/\d+/.exec(el.partition?.level ?? "")?.[0] ?? 1) - 1) * 4200;
}

function footprintsOf(elements: ModelState["elements"]): Footprints {
  const hit = cache.get(elements);
  if (hit) return hit;
  const grid = () => new OutlineGrid<Footprint>(CELL_MM, (outline, at) => pointInOutline(at, outline));
  const out: Footprints = { rooms: grid(), spaces: grid(), slabs: grid() };
  const add = (to: OutlineGrid<Footprint>, el: BimElement, outline: readonly Vec2[] | null) => {
    if (outline && outline.length >= 3) to.add({ floorMm: floorMmOf(elements, el), outline });
  };
  for (const el of elementsOfKind(elements, "room")) add(out.rooms, el, el.outline);
  for (const el of elementsOfKind(elements, "space")) add(out.spaces, el, el.bounds.kind === "outline" || el.bounds.kind === "bounded" ? el.bounds.outline : null);
  for (const el of elementsOfKind(elements, "slab")) {
    if (!isBuildingSurfaceSlab(el)) continue;
    const holes = el.placement?.kind === "area" && el.placement.holes?.length ? inspectPlanRings(el)?.holes : undefined;
    out.slabs.add({ floorMm: floorMmOf(elements, el), outline: el.outline, holes });
  }
  cache.set(elements, out);
  return out;
}

/**
 * The side of a wall its exterior finish is on, looking from its start to its
 * end. `material.exterior_side` says it outright; else it is the side with no
 * room, space or building floor beside it, whichever way the wall was drawn.
 */
export function wallExteriorSide(model: Pick<ModelState, "elements">, wall: Wall): "left" | "right" {
  const stated = wall.values?.[MATERIAL_EXTERIOR_SIDE_KEY];
  if (stated === "left" || stated === "right") return stated;
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) return "right";
  const probe = Math.max(wall.thickness * 0.75, 300) / len;
  const mid = { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 };
  const left = { x: mid.x - dy * probe, y: mid.y + dx * probe };
  const right = { x: mid.x + dy * probe, y: mid.y - dx * probe };
  const floorMm = floorMmOf(model.elements, wall);
  const { rooms, spaces, slabs } = footprintsOf(model.elements);
  for (const [grid, tolerance] of [[rooms, 150], [spaces, 150], [slabs, 200]] as const) {
    const inside = (at: Vec2) => grid.at(at).some((f) => Math.abs(f.floorMm - floorMm) <= tolerance && !f.holes?.some((hole) => pointInOutline(at, hole)));
    const leftInside = inside(left);
    if (leftInside !== inside(right)) return leftInside ? "right" : "left";
  }
  return "right";
}
