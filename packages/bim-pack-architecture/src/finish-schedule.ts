// SPDX-License-Identifier: Apache-2.0
/**
 * A room finish schedule read from what is drawn: the material on top of each room's floor, on its wall faces and on
 * its ceiling, with areas. Nothing is typed into the room, so it can't disagree with the model.
 * A surface with no material stated is listed as not stated, never given a usual one.
 */
import {
  asElementId, ceilingHeightRange, ceilingsOnLevel, componentPlanOutline, elementLevel, elementsOfKind, elementTypeValue, hasElementTypeFields, layerSetIn, materialIn,
  planAreaCoverage, resolveElementFaceMaterials, roomWallFinishes, slabTopRange,
  MATERIAL_BOTTOM_ID_KEY, MATERIAL_ID_KEY, MATERIAL_LAYER_SET_KEY, MATERIAL_TOP_ID_KEY,
  type BimElement, type ElementId, type ModelState, type RoomFaceNotMeasured, type RoomNotRead, type Space, type Vec2,
} from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";

type Model = Pick<ModelState, "elements">;

/** A slab or finish whose top is farther than this from the room's level isn't its floor. */
const NEAR_FLOOR_MM = 300;
/** What the kernel calls a component nobody named. */
const UNNAMED = "Component";
/** Less than this much of a surface is a drafting sliver. */
const SLIVER_M2 = 0.01;

/** One finish of a floor, the walls or the ceiling. */
export interface RoomFinish {
  /** The material's name. With none, a floor finish's type name. Null when nothing says. */
  readonly name: string | null;
  readonly materialId: string | null;
  /** Plan area for a floor or ceiling. For walls, net of openings, and null when an opening can't be placed. */
  readonly areaM2: number | null;
  /** What it was read from. */
  readonly elementIds: readonly ElementId[];
}
export interface RoomCeilingFinish extends RoomFinish {
  /** Above the room's level, mm. They differ on a sloped ceiling. */
  readonly lowMm: number;
  readonly highMm: number;
}

export type RoomFinishProblemKind =
  | "floor_not_drawn" | "floor_not_stated" | "walls_not_stated" | "walls_not_read" | "ceiling_not_drawn" | "ceiling_not_stated" | "unknown_material" | "room_not_read";

export interface RoomFinishProblem {
  readonly problem: RoomFinishProblemKind;
  readonly elementIds: readonly ElementId[];
  readonly message: string;
}
export interface RoomFinishRow {
  readonly spaceId: ElementId;
  readonly number: string;
  readonly name: string;
  readonly areaM2: number;
  /** Largest first. What shows from above: a finish hides the slab under it. */
  readonly floor: readonly RoomFinish[];
  readonly walls: readonly RoomFinish[];
  /** Largest first. What shows from below: a cloud hides the ceiling over it. */
  readonly ceiling: readonly RoomCeilingFinish[];
  /** Plan area with nothing drawn over it. */
  readonly noCeilingM2: number;
  readonly problems: readonly RoomFinishProblem[];
}
export interface RoomFinishSchedule {
  readonly levelId: ElementId;
  readonly rooms: readonly RoomFinishRow[];
  readonly notChecked: readonly string[];
}

const NOT_CHECKED = [
  "Base, trim and door frames: no room states them. Two finishes on one wall face: a wall shows one material a side.",
  "Which phase a surface belongs to. Finish codes, ratings and slip resistance.",
];
const WALL_REASON: Record<RoomFaceNotMeasured, string> = {
  missing_element: "is no longer in the model", not_a_wall: "isn't a wall", no_wall_height: "has no height", outside_room_height: "isn't beside this room's height",
  sloped_ceiling: "meets a sloped ceiling", ceiling_varies: "has a ceiling over only part of it, or two heights",
};
const NOT_READ: Record<RoomNotRead, string> = {
  not_found: "it isn't in the model.", no_wall_edges: "its walls aren't known, because it was drawn by its outline. Place it inside its walls to list them.", walls_open: "its walls no longer close.",
};

interface Stated { readonly id: string | null; readonly name: string | null; readonly missing?: string }

/** The material stated for one face, from the element or its type. A ceiling's display default isn't one. */
function statedFace(model: Model, el: BimElement, face: "top" | "bottom"): Stated {
  const own = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined) : undefined;
  const typed = (key: string): unknown => (hasElementTypeFields(el) ? elementTypeValue(model.elements, el, key) : undefined);
  const faceKey = face === "top" ? MATERIAL_TOP_ID_KEY : MATERIAL_BOTTOM_ID_KEY;
  const keys = [faceKey, MATERIAL_LAYER_SET_KEY, MATERIAL_ID_KEY];
  // The order the kernel reads them in: the element's own first.
  const refs = [...keys.map((key) => [key, own?.[key]] as const), ...keys.map((key) => [key, typed(key)] as const)];
  let missing: string | undefined;
  for (const [key, ref] of refs) {
    if (typeof ref !== "string") continue;
    // As the drawing does, a reference nothing registers is passed over. Here it is also named.
    if ((key === MATERIAL_LAYER_SET_KEY ? layerSetIn(model.elements, ref) : materialIn(model.elements, ref)) === null) {
      missing ??= ref;
      continue;
    }
    const material = resolveElementFaceMaterials(model, el)[face];
    return { id: material?.id ?? null, name: material?.name ?? null, ...(missing === undefined ? {} : { missing }) };
  }
  return { id: null, name: null, ...(missing === undefined ? {} : { missing }) };
}

interface Layer extends Stated { readonly elementId: ElementId; readonly outline: readonly Vec2[]; readonly holes?: readonly (readonly Vec2[])[]; readonly topMm: number }

/** What could be a floor on this level, highest first. */
function floorLayers(model: Model, levelId: ElementId): Layer[] {
  const { elements } = model;
  const here = (el: BimElement): boolean => elementLevel(elements, el)?.id === levelId;
  const layers: Layer[] = [];
  for (const slab of elementsOfKind(elements, "slab")) {
    if (!here(slab)) continue;
    const { lowMm, highMm } = slabTopRange(slab);
    if (Math.min(Math.abs(lowMm), Math.abs(highMm)) > NEAR_FLOOR_MM) continue;
    const holes = slab.placement?.kind === "area" ? slab.placement.holes : undefined;
    layers.push({ ...statedFace(model, slab, "top"), elementId: slab.id, outline: slab.outline, ...(holes ? { holes } : {}), topMm: highMm });
  }
  for (const c of elementsOfKind(elements, "component")) {
    if (c.category !== "floor_finish" || !here(c)) continue;
    const p = c.placement;
    const topMm = p && "offsetMm" in p && typeof p.offsetMm === "number" ? p.offsetMm : 0;
    if (Math.abs(topMm) > NEAR_FLOOR_MM) continue;
    const said = statedFace(model, c, "top");
    const shape = p?.kind === "area" ? { outline: p.outline, ...(p.holes ? { holes: p.holes } : {}) } : { outline: componentPlanOutline(c) };
    layers.push({ ...said, name: said.name ?? (said.missing === undefined && c.typeName.trim() !== "" && c.typeName !== UNNAMED ? c.typeName : null), elementId: c.id, ...shape, topMm });
  }
  // A finish often shares its slab's height. It still lies on the slab.
  const finish = new Set<string>(elementsOfKind(elements, "component").filter((c) => c.category === "floor_finish").map((c) => c.id));
  return layers.sort((a, b) => b.topMm - a.topMm || Number(finish.has(b.elementId)) - Number(finish.has(a.elementId)) || a.elementId.localeCompare(b.elementId));
}

type Shape = Pick<Layer, "outline" | "holes">;
interface Shown<T> { readonly of: T; readonly areaM2: number }

/** How much of the room each layer shows, where the ones before it don't hide it. Null when a shape can't be read. */
function shown<T extends Shape>(room: Shape, layers: readonly T[]): { readonly parts: readonly Shown<T>[]; readonly restM2: number; readonly totalM2: number } | null {
  const xs = room.outline.map((p) => p.x), ys = room.outline.map((p) => p.y);
  const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  const near = layers.filter((l) => l.outline.some((p) => p.x > box.x0) && l.outline.some((p) => p.x < box.x1) && l.outline.some((p) => p.y > box.y0) && l.outline.some((p) => p.y < box.y1));
  const whole = planAreaCoverage(room, [], []);
  if (typeof whole === "string") return null;
  const totalM2 = measureIn(whole.expectedArea, "m2");
  let restM2 = totalM2;
  const parts: Shown<T>[] = [];
  const above: T[] = [];
  for (const layer of near) {
    if (restM2 <= SLIVER_M2) break;
    above.push(layer);
    const covered = planAreaCoverage(room, [], above);
    if (typeof covered === "string") return null;
    const left = measureIn(covered.uncoveredArea, "m2");
    if (restM2 - left > SLIVER_M2) parts.push({ of: layer, areaM2: restM2 - left });
    restM2 = left;
  }
  return { parts, restM2, totalM2 };
}

/** Adds up the parts that show the same thing, largest first. */
function grouped<T extends { readonly areaM2: number | null; readonly elementIds: readonly ElementId[] }>(parts: readonly T[], keyOf: (p: T) => string): T[] {
  const by = new Map<string, T>();
  for (const p of parts) {
    const was = by.get(keyOf(p));
    by.set(keyOf(p), was ? { ...was, areaM2: was.areaM2 === null || p.areaM2 === null ? null : was.areaM2 + p.areaM2, elementIds: [...new Set([...was.elementIds, ...p.elementIds])] } : p);
  }
  return [...by.values()].sort((a, b) => (b.areaM2 ?? 0) - (a.areaM2 ?? 0));
}

const byNumber = (a: Space, b: Space): number => a.number.localeCompare(b.number, "en", { numeric: true }) || a.id.localeCompare(b.id);

/** The rooms of one level, in number order. */
export const roomsOn = (elements: Model["elements"], levelId: ElementId): Space[] =>
  elementsOfKind(elements, "space").filter((s) => (s.bounds.kind === "bounded" ? s.bounds.levelId : elementLevel(elements, s)?.id) === levelId).sort(byNumber);

/** The finishes of a level's rooms. `numbers`: only these room numbers. */
export function roomFinishSchedule(model: Model, spec: { readonly levelId: string; readonly numbers?: readonly string[] }): RoomFinishSchedule | { readonly refused: string } {
  const { elements } = model;
  const level = elements[spec.levelId];
  if (level?.kind !== "level") return { refused: `${spec.levelId} is not a level.` };
  const all = roomsOn(elements, level.id);
  const absent = (spec.numbers ?? []).filter((n) => !all.some((s) => s.number === n));
  if (absent.length > 0) return { refused: `${level.name} has no room numbered ${absent.join(", ")}.` };
  const spaces = spec.numbers ? all.filter((s) => spec.numbers?.includes(s.number)) : all;

  const floors = floorLayers(model, level.id);
  const ceilings = ceilingsOnLevel(elements, level.id)
    .filter((c) => c.form !== "open_to_structure" && c.role !== "open_to_structure")
    .map((c) => ({ ...statedFace(model, c, "bottom"), elementId: c.id, outline: c.outline, ...(c.holes ? { holes: c.holes } : {}), ...ceilingHeightRange(c) }))
    .sort((a, b) => a.lowMm - b.lowMm || a.elementId.localeCompare(b.elementId));
  const walls = roomWallFinishes(model, { spaceIds: spaces.map((s) => s.id) });

  const rooms = spaces.map((space): RoomFinishRow => {
    const problems: RoomFinishProblem[] = [];
    const say = (problem: RoomFinishProblemKind, elementIds: readonly ElementId[], message: string): void => void problems.push({ problem, elementIds, message });
    const label = `${space.number} ${space.name}`.trim();
    const row = { spaceId: space.id, number: space.number, name: space.name };
    const bounds = space.bounds;
    const outline = bounds.kind === "outline" || bounds.kind === "bounded" ? { outline: bounds.outline } : null;
    const floor = outline && shown(outline, floors);
    const over = outline && shown(outline, ceilings);
    if (!floor || !over) {
      say("room_not_read", [space.id], `${label} has no outline this can read, so its finishes aren't listed.`);
      return { ...row, areaM2: 0, floor: [], walls: [], ceiling: [], noCeilingM2: 0, problems };
    }
    const unstated = (parts: readonly { readonly of: Stated & { readonly elementId: ElementId } }[], kind: "floor_not_stated" | "ceiling_not_stated", what: string): void => {
      const missing = parts.filter((p) => p.of.missing !== undefined);
      for (const p of missing) say("unknown_material", [p.of.elementId], `${label}: ${p.of.elementId} names material ${p.of.missing}, which isn't in the model or its add-ons.`);
      const none = parts.filter((p) => p.of.name === null && p.of.missing === undefined).map((p) => p.of.elementId);
      if (none.length > 0) say(kind, none, `${label}: no material is set on its ${what}, ${none.join(", ")}.`);
    };
    unstated(floor.parts, "floor_not_stated", "floor");
    if (floor.restM2 > SLIVER_M2) say("floor_not_drawn", [space.id], floor.parts.length === 0 ? `${label}: no floor is drawn.` : `${label}: nothing is drawn for ${Math.round((floor.restM2 / floor.totalM2) * 100)}% of its floor.`);
    unstated(over.parts, "ceiling_not_stated", "ceiling");
    if (over.restM2 > SLIVER_M2) say("ceiling_not_drawn", [space.id], over.parts.length === 0 ? `${label}: no ceiling is drawn.` : `${label}: no ceiling is drawn over ${Math.round((over.restM2 / over.totalM2) * 100)}% of it.`);

    const seen = walls.rooms.find((r) => r.spaceId === space.id);
    const notRead = walls.notRead.find((r) => r.spaceId === space.id);
    if (notRead) say("walls_not_read", [space.id], `${label}: ${NOT_READ[notRead.reason]}`);
    for (const reason of new Set(seen?.notMeasured.map((n) => n.reason))) {
      const ids = [...new Set((seen?.notMeasured ?? []).filter((n) => n.reason === reason).map((n) => n.elementId))];
      say("walls_not_read", ids, `${label}: a side ${WALL_REASON[reason]}, so its area is left out: ${ids.join(", ")}.`);
    }
    const bare = [...new Set((seen?.faces ?? []).filter((f) => !f.material).map((f) => f.wallId))];
    if (bare.length > 0) say("walls_not_stated", bare, `${label}: the finish facing it isn't known on ${bare.join(", ")}.`);

    return {
      ...row, areaM2: floor.totalM2,
      floor: grouped(floor.parts.map((p) => ({ name: p.of.name, materialId: p.of.id, areaM2: p.areaM2, elementIds: [p.of.elementId] })), (p) => `${p.materialId}|${p.name}`),
      walls: grouped((seen?.faces ?? []).map((f) => ({ name: f.material?.name ?? null, materialId: f.material?.materialId ?? null, areaM2: f.netM2, elementIds: [f.wallId] })), (p) => `${p.materialId}`),
      ceiling: grouped(over.parts.map((p) => ({ name: p.of.name, materialId: p.of.id, areaM2: p.areaM2, elementIds: [p.of.elementId], lowMm: p.of.lowMm, highMm: p.of.highMm })), (p) => `${p.materialId}|${p.name}|${p.lowMm}|${p.highMm}`),
      noCeilingM2: over.restM2, problems,
    };
  });
  return { levelId: asElementId(level.id), rooms, notChecked: NOT_CHECKED };
}
