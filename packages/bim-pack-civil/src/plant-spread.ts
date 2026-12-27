import { distance, distanceToOutline, elementsOfKind, pointInOutline, pointSegmentDistanceMm, type ModelState, type PartInstance, type Vec2 } from "@permitzip/bim-kernel";
import type { PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { LANDSCAPE_PART_TYPE_ID } from "./landscape-library";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, standardPlantCategory } from "./site-layout";
import { isZoneOfCivilClass, zoneOutlineOf } from "./site-zoning";

/**
 * Where plants' stored mature spreads meet each other or a parcel line. Each plant is a circle of its own
 * "Mature spread (ft)" value round its point. A plant with no usable spread is listed as unassessed: its spread is
 * never taken from the drawn symbol, the species or another plant. An overlap is a fact about the layout, not a fault.
 */

const FT_MM = 304.8;
// Match the explicit selection limit even for unfiltered reads. Refuse
// the first excess result instead of sorting and returning a partial list.
const LIMIT = 5000;
const tooMany = (what: string, keys: string) => ({
  refused: `More than ${LIMIT} ${what}. Narrow the selection with ${keys}.`,
});
/** The model keeps positions to the whole millimetre, so spreads this close to meeting exactly count as touching, mm. */
export const SPREAD_TOUCH_MM = 2;

export type PlantSpreadGap =
  /** No "Mature spread" value. */
  | "no_spread"
  /** The value isn't a length greater than zero. */
  | "bad_spread"
  /** One element stands for several plants, so where each one stands isn't known. */
  | "several_plants"
  /** A clipped hedge is a run, not a circle. */
  | "not_round"
  /** Its phase takes it out. */
  | "demolished";

export interface PlantSpreadPair {
  readonly a: string;
  readonly b: string;
  readonly centresMm: number;
  /** The two radii added. */
  readonly radiiMm: number;
  /** How far the spreads run into each other along the line between centres. Zero or slightly either side when touching. */
  readonly overlapMm: number;
}

export interface PlantBoundaryCrossing {
  readonly plantId: string;
  readonly parcelId: string;
  /** False when the plant stands outside the parcel and its spread reaches in. */
  readonly standsInside: boolean;
  readonly radiusMm: number;
  /** From the plant's centre to the nearest point of the parcel line. */
  readonly toBoundaryMm: number;
  /** How far the spread reaches past the line. */
  readonly beyondMm: number;
  /** The parcel's sides it crosses, counted from 1 at the outline's first corner. */
  readonly sides: readonly number[];
}

export interface PlantSpreadReview {
  /** Plants looked at, assessed or not. */
  readonly plants: number;
  readonly assessed: readonly { readonly plantId: string; readonly mark: string | null; readonly spreadMm: number }[];
  readonly unassessed: readonly { readonly plantId: string; readonly mark: string | null; readonly reason: PlantSpreadGap }[];
  /** Pairs on one level whose spreads overlap by more than `touchMm`, widest overlap first. */
  readonly overlaps: readonly PlantSpreadPair[];
  readonly touching: readonly PlantSpreadPair[];
  /** `no_parcel`: the model has no parcel outline, so no crossing could be looked for. */
  readonly boundary: { readonly status: "checked" | "no_parcel"; readonly parcelIds: readonly string[]; readonly crossings: readonly PlantBoundaryCrossing[] };
  readonly touchMm: number;
}

export interface PlantSpreadOptions {
  readonly plantIds?: readonly string[];
  readonly parcelIds?: readonly string[];
}

const LIBRARY_PLANTS = new Set<string>([
  LANDSCAPE_PART_TYPE_ID.royalPalm, LANDSCAPE_PART_TYPE_ID.sabalPalm, LANDSCAPE_PART_TYPE_ID.foxtailPalm, LANDSCAPE_PART_TYPE_ID.datePalm,
  LANDSCAPE_PART_TYPE_ID.clippedHedge, LANDSCAPE_PART_TYPE_ID.ornamentalGrass, LANDSCAPE_PART_TYPE_ID.tropicalShrub,
]);

/** A part the site treats as a plant: by its class, or by a planting type of the Civil add-on. */
export function isSitePlant(part: PartInstance): boolean {
  return part.classId === SITE_LAYOUT_CLASS.plant || standardPlantCategory(part.typeId) !== null || LIBRARY_PLANTS.has(part.typeId);
}

function spreadOf(part: PartInstance): number | PlantSpreadGap {
  if (part.phaseDemolished !== undefined) return "demolished";
  if (part.typeId === LANDSCAPE_PART_TYPE_ID.clippedHedge) return "not_round";
  const quantity = part.values?.[SITE_LAYOUT_PARAM.plantQuantity];
  if (typeof quantity === "number" && quantity > 1) return "several_plants";
  const feet = part.values?.[SITE_LAYOUT_PARAM.plantSpreadFt];
  if (feet === undefined || feet === null) return "no_spread";
  const spread = typeof feet === "number" ? feet * FT_MM : NaN;
  return Number.isFinite(spread) && spread > 0 ? spread : "bad_spread";
}

const mm = (v: number): number => Math.round(v * 10) / 10;

/** Refuses when an id names no plant or no parcel with an outline. */
export function reviewPlantSpread(model: Pick<ModelState, "elements">, options: PlantSpreadOptions = {}): PlantSpreadReview | { readonly refused: string } {
  const wanted = options.plantIds ? new Set(options.plantIds) : null;
  for (const id of wanted ?? []) {
    const part = model.elements[id];
    if (part?.kind !== "part" || !isSitePlant(part)) return { refused: `"${id}" isn't a plant in this model.` };
  }
  const parcelIds = options.parcelIds ? new Set(options.parcelIds) : null;
  for (const id of parcelIds ?? []) {
    const zone = model.elements[id];
    if (zone?.kind !== "zone" || !isZoneOfCivilClass(zone, SITE_LAYOUT_CLASS.parcel) || !zoneOutlineOf(zone)) return { refused: `"${id}" isn't a parcel with an outline in this model.` };
  }
  const parcels: { id: string; outline: readonly Vec2[] }[] = [];
  for (const zone of elementsOfKind(model.elements, "zone")) {
    if ((parcelIds && !parcelIds.has(zone.id)) || !isZoneOfCivilClass(zone, SITE_LAYOUT_CLASS.parcel)) continue;
    const outline = zoneOutlineOf(zone);
    if (!outline) continue;
    if (parcels.length >= LIMIT) return tooMany("parcels", "parcelIds");
    parcels.push({ id: zone.id, outline });
  }

  const assessed: { readonly part: PartInstance; readonly r: number }[] = [];
  const unassessed: PlantSpreadReview["unassessed"][number][] = [];
  for (const part of elementsOfKind(model.elements, "part")) {
    if ((wanted && !wanted.has(part.id)) || !isSitePlant(part)) continue;
    if (assessed.length + unassessed.length >= LIMIT) return tooMany("plants", "plantIds");
    const spread = spreadOf(part);
    if (typeof spread === "number") assessed.push({ part, r: spread / 2 });
    else unassessed.push({ plantId: part.id, mark: part.mark || null, reason: spread });
  }

  // Sweep along the longer direction of each level. A row down a north-south
  // street must not degenerate into an all-pairs comparison on its shared x.
  const levels = new Map<string, typeof assessed>();
  for (const plant of assessed) {
    const row = levels.get(plant.part.levelId);
    if (row) row.push(plant);
    else levels.set(plant.part.levelId, [plant]);
  }
  const overlaps: PlantSpreadPair[] = [];
  const touching: PlantSpreadPair[] = [];
  for (const row of levels.values()) {
    if (row.length < 2) continue;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const { part: { position: { x, y } } } of row) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const axis = maxX - minX >= maxY - minY ? "x" : "y";
    const other = axis === "x" ? "y" : "x";
    row.sort((p, q) => p.part.position[axis] - p.r - (q.part.position[axis] - q.r));
    for (const [i, p] of row.entries()) {
      const end = p.part.position[axis] + p.r + SPREAD_TOUCH_MM;
      for (let j = i + 1; j < row.length; j++) {
        const q = row[j];
        if (!q || q.part.position[axis] - q.r > end) break;
        if (Math.abs(q.part.position[other] - p.part.position[other]) > p.r + q.r + SPREAD_TOUCH_MM) continue;
        const centres = distance(p.part.position, q.part.position);
        const overlap = p.r + q.r - centres;
        if (overlap < -SPREAD_TOUCH_MM) continue;
        if (overlaps.length + touching.length >= LIMIT) return tooMany("plant pairs", "plantIds");
        const [a, b] = p.part.id < q.part.id ? [p.part.id, q.part.id] : [q.part.id, p.part.id];
        (overlap > SPREAD_TOUCH_MM ? overlaps : touching).push({ a, b, centresMm: mm(centres), radiiMm: mm(p.r + q.r), overlapMm: mm(overlap) });
      }
    }
  }
  const order = (p: PlantSpreadPair, q: PlantSpreadPair): number => q.overlapMm - p.overlapMm || p.a.localeCompare(q.a) || p.b.localeCompare(q.b);

  const crossings: PlantBoundaryCrossing[] = [];
  for (const { part, r } of assessed) {
    for (const parcel of parcels) {
      const to = distanceToOutline(part.position, parcel.outline);
      if (r - to <= SPREAD_TOUCH_MM) continue;
      if (crossings.length >= LIMIT) return tooMany("parcel crossings", "plantIds or parcelIds");
      crossings.push({
        plantId: part.id, parcelId: parcel.id, standsInside: pointInOutline(part.position, parcel.outline),
        radiusMm: mm(r), toBoundaryMm: mm(to), beyondMm: mm(r - to), sides: sidesWithin(part.position, r - SPREAD_TOUCH_MM, parcel.outline),
      });
    }
  }

  return {
    plants: assessed.length + unassessed.length,
    assessed: assessed.map(({ part, r }) => ({ plantId: part.id, mark: part.mark || null, spreadMm: mm(r * 2) })),
    unassessed,
    overlaps: overlaps.sort(order),
    touching: touching.sort(order),
    boundary: { status: parcels.length > 0 ? "checked" : "no_parcel", parcelIds: parcels.map((p) => p.id), crossings: crossings.sort((p, q) => q.beyondMm - p.beyondMm || p.plantId.localeCompare(q.plantId)) },
    touchMm: SPREAD_TOUCH_MM,
  };
}

function sidesWithin(at: Vec2, reach: number, outline: readonly Vec2[]): number[] {
  return outline.flatMap((a, i) => {
    const b = outline[(i + 1) % outline.length] ?? a;
    return pointSegmentDistanceMm(at, a, b) < reach ? [i + 1] : [];
  });
}

const ids = z.array(z.string().min(1)).min(1).max(LIMIT);
const plantSpreadInput = z.strictObject({ plantIds: ids.optional(), parcelIds: ids.optional() });

export const CIVIL_PLANT_SPREAD_READ: PackReadDef = {
  id: "civil.plant_spread",
  label: "Where plants' stored mature spreads overlap each other or cross a parcel line, and the plants with no usable spread",
  run(model, input, scope) {
    const parsed = plantSpreadInput.safeParse(input ?? {});
    if (!parsed.success) return { refused: parsed.error.issues[0]?.message ?? "Give plantIds and parcelIds as lists of ids." };
    // Plants or parcels the script didn't read would look like none, not like missing ones.
    if (!scope?.holdsAll("part") || !scope.holdsAll("zone")) return { refused: "This needs every plant and parcel. Set reads: { kinds: [\"part\", \"zone\"] } or { all: true }." };
    const { plantIds, parcelIds } = parsed.data;
    return reviewPlantSpread(model, { ...(plantIds ? { plantIds } : {}), ...(parcelIds ? { parcelIds } : {}) });
  },
};
