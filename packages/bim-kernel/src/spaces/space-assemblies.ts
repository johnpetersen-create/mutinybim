// SPDX-License-Identifier: Apache-2.0
import { ceilingsAlong } from "../ceilings/ceiling-index";
import { ceilingPlanPieces, isOpenToStructure } from "../ceilings/read";
import { MATERIAL_LAYER_SET_KEY } from "../elements/material-layers";
import { elementTypeValue } from "../elements/types";
import { layerSetIn } from "../materials/registry";
import { areaConvexPieces, convexIntersectionArea } from "../placement/area-pieces";
import { surfacesAt, type SurfaceAt } from "../surfaces/surfaces-at";
import type { BimElement, ElementId, MaterialLayerSet, ModelState } from "../types";
import { pointInside } from "./boundaries/face-walk";
import type { BoundaryFact } from "./boundary-facts";
import { roomBody, roomFloorPlacement } from "./room-body";
import { outlineAreaMm2, outlineFault, roomsOfSpace, spaceOutlines } from "./space-geometry";
import type { Space } from "./types";

/**
 * The assemblies around a room (#2265, assemblies slice): the layer sets of
 * the walls along its edges, of the slab under it, of the slab or roof over
 * it, and of any drawn ceiling over it, and how alike two rooms' assemblies
 * are. A layer set is compared by its layers' order, total thickness and
 * materials, nothing else. A read: it saves nothing.
 *
 * Nothing is guessed. A wall, slab, roof or ceiling that names no layer set,
 * or one the model and its add-ons don't have, makes that part missing, with
 * the element named, so a room is never compared on only some of its walls or
 * ceilings.
 */

export const SPACE_ASSEMBLY_PARTS = ["walls", "floor", "above", "ceiling"] as const;
export type SpaceAssemblyPart = (typeof SPACE_ASSEMBLY_PARTS)[number];

/** What a person calls each part. */
export const SPACE_ASSEMBLY_PART_LABELS: Readonly<Record<SpaceAssemblyPart, string>> = {
  walls: "walls",
  floor: "floor",
  above: "slab or roof above",
  ceiling: "ceiling",
};

/** One layer as compared: its material and thickness (layers of 0 mm are left out). */
export interface AssemblyLayer {
  readonly materialId: string;
  readonly thicknessMm: number;
}

/** One assembly around a room, with the share of the part it makes up. */
export interface SpaceAssembly {
  readonly layerSetId: string;
  /** The layer set's own name, else its id. */
  readonly name: string;
  readonly thicknessMm: number;
  /** Exterior or top first. */
  readonly layers: readonly AssemblyLayer[];
  /** The walls, slabs or roofs it was read from, sorted. */
  readonly elementIds: readonly ElementId[];
  /** Its share of the part, 0 to 1, three decimals: of the wall length along the edges, or of the floor area over (or under) it. */
  readonly share: number;
}

/** One part of a room's assemblies, or why it can't be read. `absent` marks an optional part (such as a ceiling) that no element defines over the room. */
export type SpaceAssemblyRead =
  | { readonly assemblies: readonly SpaceAssembly[]; readonly missing?: undefined; readonly absent?: undefined }
  | { readonly assemblies: null; readonly missing: string; readonly absent?: true };

export type SpaceAssemblies = Readonly<Record<SpaceAssemblyPart, SpaceAssemblyRead>>;

type Elements = Readonly<Record<string, BimElement>>;

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const ROUND_MM = 1000;

/** An element as a person finds it: its mark, else its id. */
function labelOf(el: BimElement): string {
  const mark = "mark" in el && typeof el.mark === "string" ? el.mark : (el as { readonly values?: Readonly<Record<string, unknown>> }).values?.mark;
  return typeof mark === "string" && mark.trim() ? `${mark.trim()} (${el.id})` : el.id;
}

const kindWord = (el: BimElement): string => (el.kind.split(".").pop() ?? el.kind).replace(/_/g, " ");

/** The layer set an element uses, or why it has none: its own value first, else its type's. */
export function elementLayerSet(elements: Elements, el: BimElement): { readonly set: MaterialLayerSet } | { readonly missing: string } {
  const typeId = "typeId" in el && typeof el.typeId === "string" ? el.typeId : undefined;
  const ref = elementTypeValue(elements, el, MATERIAL_LAYER_SET_KEY);
  if (ref === undefined || ref === null || (typeof ref === "string" && !ref.trim())) {
    if (typeId && !elements[typeId]) return { missing: `${kindWord(el)} ${labelOf(el)} names type ${typeId}, which is gone` };
    return { missing: `${kindWord(el)} ${labelOf(el)} names no layer set` };
  }
  if (typeof ref !== "string") return { missing: `${kindWord(el)} ${labelOf(el)} has a layer set value that isn't text` };
  const set = layerSetIn(elements, ref);
  if (!set) return { missing: `${kindWord(el)} ${labelOf(el)} names layer set ${ref.trim()}, which neither the model nor its add-ons have` };
  if (!set.layers.some((l) => Number.isFinite(l.thicknessMm) && l.thicknessMm > 0)) return { missing: `layer set ${set.id} of ${kindWord(el)} ${labelOf(el)} has no layer thicker than 0 mm` };
  return { set };
}

function layersOf(set: MaterialLayerSet): AssemblyLayer[] {
  return set.layers.filter((l) => Number.isFinite(l.thicknessMm) && l.thicknessMm > 0).map((l) => ({ materialId: l.materialId.trim(), thicknessMm: l.thicknessMm }));
}

/** Weighted assemblies by layer set id, shares summing to 1. */
function assembliesOf(entries: readonly { readonly set: MaterialLayerSet; readonly elementId: ElementId; readonly amount: number }[]): SpaceAssembly[] {
  const by = new Map<string, { set: MaterialLayerSet; ids: Set<ElementId>; amount: number }>();
  for (const e of entries) {
    const hit = by.get(e.set.id) ?? { set: e.set, ids: new Set<ElementId>(), amount: 0 };
    hit.ids.add(e.elementId);
    hit.amount += e.amount;
    by.set(e.set.id, hit);
  }
  const total = [...by.values()].reduce((s, v) => s + v.amount, 0);
  return [...by.values()]
    .map(({ set, ids, amount }) => {
      const layers = layersOf(set);
      return {
        layerSetId: set.id,
        name: set.name?.trim() || set.id,
        thicknessMm: Math.round(layers.reduce((s, l) => s + l.thicknessMm, 0) * ROUND_MM) / ROUND_MM,
        layers,
        elementIds: [...ids].sort(),
        share: total > 0 ? round3(amount / total) : round3(1 / by.size),
      };
    })
    .sort((a, b) => b.share - a.share || a.layerSetId.localeCompare(b.layerSetId));
}

const missingPart = (reason: string): SpaceAssemblyRead => ({ assemblies: null, missing: reason });
const absentPart = (reason: string): SpaceAssemblyRead => ({ assemblies: null, missing: reason, absent: true });

/** The layer sets of the walls along a bounded room's edges, by share of wall length. Separation lines carry none and are skipped. */
function wallAssemblies(elements: Elements, space: Space, facts: readonly BoundaryFact[]): SpaceAssemblyRead {
  const b = space.bounds;
  if (b.kind !== "bounded") return missingPart("not bounded by walls (make it with Room from walls)");
  if (b.open) return missingPart("room boundary is open");
  const gone = b.boundary.filter((ref) => !elements[ref.elementId]).length;
  if (gone > 0) return missingPart(`${gone} of its ${b.boundary.length} edges name an element that is gone`);
  const entries: { set: MaterialLayerSet; elementId: ElementId; amount: number }[] = [];
  const problems: string[] = [];
  for (const f of facts) {
    if (f.virtual) continue;
    const el = elements[f.elementId];
    if (!el) { problems.push(`edge element ${f.elementId} is gone`); continue; }
    const read = elementLayerSet(elements, el);
    if ("missing" in read) { if (!problems.includes(read.missing)) problems.push(read.missing); continue; }
    entries.push({ set: read.set, elementId: el.id, amount: Math.max(0, f.lengthMm) });
  }
  if (problems.length) return missingPart(problems.length > 2 ? `${problems.slice(0, 2).join("; ")}; and ${problems.length - 2} more` : problems.join("; "));
  if (!entries.length) return missingPart("no wall along its edges, only separation lines");
  return { assemblies: assembliesOf(entries) };
}

type Pick2 = "floor" | "above";

/** The slab under, or the slab or roof over, each outline of a room, read at one point inside it; by share of floor area. */
function surfaceAssemblies(elements: Elements, space: Space, part: Pick2): SpaceAssemblyRead {
  const b = space.bounds;
  if (b.kind === "bounded" && b.open) return missingPart("room boundary is open");
  if (b.kind === "none") return missingPart("not drawn yet");
  if (b.kind === "rooms" && b.roomIds.some((id) => elements[id]?.kind !== "room")) return missingPart("a room it follows is gone");
  const levelId = space.levelId;
  if (!levelId || elements[levelId]?.kind !== "level") return missingPart(levelId ? `its level ${levelId} is gone` : "it is on no level");
  // A single space can follow several rooms with different finish elevations.
  const outlines = b.kind === "rooms"
    ? roomsOfSpace(elements, space).map((room) => ({ outline: room.outline, level: roomFloorPlacement(room)?.levelId ?? levelId, offset: roomBody(room).floorOffsetMm }))
    : spaceOutlines(elements, space).map((outline) => ({ outline, level: levelId, offset: 0 }));
  if (!outlines.length) return missingPart("not drawn yet");
  const model = { elements } as Pick<ModelState, "elements"> as ModelState;
  const entries: { set: MaterialLayerSet; elementId: ElementId; amount: number }[] = [];
  for (const { outline, level, offset } of outlines) {
    const floor = elements[level];
    if (floor?.kind !== "level") return missingPart("a room's level is gone");
    if (outlineFault(outline, 0)) return missingPart("its outline can't be read");
    const at = pointInside(outline);
    if (!at) return missingPart("its outline has no inside");
    const read = surfacesAt(model, { point: at, levelId: level, elevationMm: floor.elevationMm + offset });
    if (!read.ok) return missingPart(read.reason);
    const hit: SurfaceAt | null = part === "floor" ? read.floor : read.structureAbove;
    if (!hit) return missingPart(part === "floor" ? "nothing under it" : "no slab or roof over it");
    const src = hit.source;
    if (src.kind === "level") return missingPart(part === "floor" ? "no slab under it, only its level" : "no slab or roof over it");
    if (src.kind !== "slab" && src.kind !== "element") return missingPart(`the ${part === "floor" ? "floor" : "surface over it"} is ${src.name}, which carries no layer set here`);
    const el = elements[src.id];
    if (!el) return missingPart(`${src.id} is gone`);
    const set = elementLayerSet(elements, el);
    if ("missing" in set) return missingPart(set.missing);
    entries.push({ set: set.set, elementId: el.id, amount: outlineAreaMm2(outline) });
  }
  return { assemblies: assembliesOf(entries) };
}

/** The layer sets of drawn ceilings over a room, by share of covered plan area. Open-to-structure areas carry no ceiling assembly. */
function ceilingAssemblies(elements: Elements, space: Space): SpaceAssemblyRead {
  const b = space.bounds;
  if (b.kind === "bounded" && b.open) return absentPart("room boundary is open");
  if (b.kind === "none") return absentPart("not drawn yet");
  if (b.kind === "rooms" && b.roomIds.some((id) => elements[id]?.kind !== "room")) return absentPart("a room it follows is gone");
  const levelId = space.levelId;
  if (!levelId || elements[levelId]?.kind !== "level") return absentPart(levelId ? `its level ${levelId} is gone` : "it is on no level");
  const outlines = spaceOutlines(elements, space);
  if (!outlines.length) return absentPart("not drawn yet");

  const entries: { set: MaterialLayerSet; elementId: ElementId; amount: number }[] = [];
  const problems: string[] = [];
  let foundCeiling = false;
  let sawOpenToStructure = false;

  for (const outline of outlines) {
    if (outline.length < 3 || outlineFault(outline, 0)) return missingPart("its outline can't be read");
    const xs = outline.map((p) => p.x);
    const ys = outline.map((p) => p.y);
    const left = Math.min(...xs);
    const right = Math.max(...xs);
    const low = Math.min(...ys);
    const high = Math.max(...ys);
    const y = (low + high) / 2;
    const nearby = ceilingsAlong(elements, levelId, { x: left, y }, { x: right, y }, (high - low) / 2);
    if (!nearby.length) continue;
    const floor = areaConvexPieces(outline);
    for (const ceiling of nearby) {
      let overlap = 0;
      for (const { ring } of ceilingPlanPieces(ceiling)) {
        for (const piece of floor) overlap += convexIntersectionArea(piece, ring);
      }
      if (overlap <= 1e-6) continue;
      if (isOpenToStructure(ceiling)) {
        sawOpenToStructure = true;
        continue;
      }
      foundCeiling = true;
      const read = elementLayerSet(elements, ceiling);
      if ("missing" in read) {
        if (!problems.includes(read.missing)) problems.push(read.missing);
        continue;
      }
      entries.push({ set: read.set, elementId: ceiling.id, amount: overlap });
    }
  }

  if (!foundCeiling) return absentPart(sawOpenToStructure ? "open to structure (no ceiling)" : "no ceiling over it");
  if (problems.length) return missingPart(problems.length > 2 ? `${problems.slice(0, 2).join("; ")}; and ${problems.length - 2} more` : problems.join("; "));
  return { assemblies: assembliesOf(entries) };
}

/**
 * The assemblies around one room: its walls' (bounded rooms only), the slab
 * under it, the slab or roof over it, and any drawn ceiling over it. Pass the
 * room's boundary facts when they are already read.
 */
export function spaceAssemblies(elements: Elements, space: Space, facts: readonly BoundaryFact[]): SpaceAssemblies {
  return {
    walls: wallAssemblies(elements, space, facts),
    floor: surfaceAssemblies(elements, space, "floor"),
    above: surfaceAssemblies(elements, space, "above"),
    ceiling: ceilingAssemblies(elements, space),
  };
}

/** How alike two layer sets are, part by part, each 0 to 1. */
export interface LayerSetCloseness {
  /** The order of the materials, layer by layer: the longest run they share in order over the longer list. */
  readonly layers: number;
  /** The thinner total over the thicker. */
  readonly thickness: number;
  /** Thickness of each material both have, the less of the two, over the more: same materials, same amounts, 1. */
  readonly materials: number;
  /** The mean of the three. */
  readonly close: number;
}

function sequenceShared(a: readonly string[], b: readonly string[]): number {
  const row = new Array<number>(b.length + 1).fill(0);
  for (const x of a) {
    let diag = 0;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j] ?? 0;
      row[j] = x === b[j - 1] ? diag + 1 : Math.max(up, row[j - 1] ?? 0);
      diag = up;
    }
  }
  return row[b.length] ?? 0;
}

/** Layer by layer, unrounded. */
function layerCloseness(a: readonly AssemblyLayer[], b: readonly AssemblyLayer[]): LayerSetCloseness {
  const longest = Math.max(a.length, b.length);
  const layers = longest ? sequenceShared(a.map((l) => l.materialId), b.map((l) => l.materialId)) / longest : 1;
  const ta = a.reduce((s, l) => s + l.thicknessMm, 0);
  const tb = b.reduce((s, l) => s + l.thicknessMm, 0);
  const thickness = Math.max(ta, tb) > 0 ? Math.min(ta, tb) / Math.max(ta, tb) : 1;
  const byMaterial = (ls: readonly AssemblyLayer[]) => {
    const m = new Map<string, number>();
    for (const l of ls) m.set(l.materialId, (m.get(l.materialId) ?? 0) + l.thicknessMm);
    return m;
  };
  const ma = byMaterial(a);
  const mb = byMaterial(b);
  let less = 0, more = 0;
  for (const id of new Set([...ma.keys(), ...mb.keys()])) {
    const x = ma.get(id) ?? 0, y = mb.get(id) ?? 0;
    less += Math.min(x, y);
    more += Math.max(x, y);
  }
  const materials = more > 0 ? less / more : 1;
  return { layers, thickness, materials, close: (layers + thickness + materials) / 3 };
}

/** How alike two assemblies' layer sets are: by layers, thickness and materials, three decimals. */
export function layerSetCloseness(a: Pick<SpaceAssembly, "layers">, b: Pick<SpaceAssembly, "layers">): LayerSetCloseness {
  const c = layerCloseness(a.layers, b.layers);
  return { layers: round3(c.layers), thickness: round3(c.thickness), materials: round3(c.materials), close: round3(c.close) };
}

/**
 * How alike two rooms' assemblies of one part are, 0 to 1 unrounded. Each
 * room's shares sum to 1; share is matched with share, the most alike pair of
 * layer sets first, until none is left: the sum of matched share times how
 * alike the pair is. Same build-ups in the same shares, 1; the same build-ups
 * in other shares count only the share they have in common, plus what the
 * rest is like.
 */
export function partCloseness(a: readonly SpaceAssembly[], b: readonly SpaceAssembly[]): number {
  if (!a.length || !b.length) return 0;
  const norm = (xs: readonly SpaceAssembly[]) => {
    const total = xs.reduce((s, x) => s + Math.max(0, x.share), 0);
    return xs.map((x) => (total > 0 ? Math.max(0, x.share) / total : 1 / xs.length));
  };
  const left = norm(a);
  const right = norm(b);
  const pairs: { i: number; j: number; close: number }[] = [];
  a.forEach((x, i) => b.forEach((y, j) => pairs.push({ i, j, close: layerCloseness(x.layers, y.layers).close })));
  // Tie-break on the compared layers, never the catalog row or its name.
  // Order the two ends symmetrically so swapping rooms gives the same score.
  const key = (x: SpaceAssembly) => JSON.stringify(x.layers.map(({ materialId, thicknessMm }) => [materialId, thicknessMm]));
  const ak = a.map(key);
  const bk = b.map(key);
  const compare = (x: string, y: string) => x < y ? -1 : x > y ? 1 : 0;
  const ends = ({ i, j }: { i: number; j: number }) => {
    const x = ak[i] ?? "";
    const y = bk[j] ?? "";
    return x < y ? [x, y] as const : [y, x] as const;
  };
  pairs.sort((p, q) => {
    if (p.close !== q.close) return q.close - p.close;
    const [u, v] = ends(p);
    const [x, y] = ends(q);
    return compare(u, x) || compare(v, y);
  });
  let sum = 0;
  for (const { i, j, close } of pairs) {
    const moved = Math.min(left[i] ?? 0, right[j] ?? 0);
    if (moved <= 0) continue;
    sum += moved * close;
    left[i] = (left[i] ?? 0) - moved;
    right[j] = (right[j] ?? 0) - moved;
  }
  return Math.min(1, sum);
}
