// SPDX-License-Identifier: Apache-2.0
import { asElementId, isLiveElement, isPlaced, nearbyPlacements, reconcilePlacements, elementMarkText, elementsOfKind, outlineAreaMm2, pointInOutline, unitSystemOf, type BimElement, type ElementId, type ModelState, type PartInstance, type Vec2 } from "@permitzip/bim-kernel";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import type { PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { LANDSCAPE_PART_TYPE_ID } from "./landscape-library";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, standardPlantCategory } from "./site-layout";
import { isZoneOfCivilClass, zoneOutlineOf } from "./site-zoning";
import { plantSizeText } from "./units-text";

/**
 * The placed plants, counted by key, species and size, with the ids behind each count and what a plant list still
 * lacks. A name, size or container a plant doesn't state stays blank: it is never taken from the symbol.
 */

export type PlantListProblemKind = "no_name" | "no_size" | "no_container" | "no_key" | "key_shared" | "two_keys" | "same_place" | "counts_differ" | "not_placed" | "not_listed";

export interface PlantListRow {
  /** The plant's mark. Null when it has none. */
  readonly key: string | null;
  readonly botanicalName: string | null;
  readonly commonName: string | null;
  readonly caliperIn: number | null;
  readonly heightFt: number | null;
  readonly container: string | null;
  /** The quantities the plants state, added up. A plant that states none is one. */
  readonly quantity: number;
  /** Plants drawn. Fewer than `quantity` when one symbol stands for several. */
  readonly plantIds: readonly ElementId[];
  /** The beds they stand in, with how many. `bedId` is null for those in none. */
  readonly beds: readonly { readonly bedId: ElementId | null; readonly name: string | null; readonly quantity: number }[];
}

export interface PlantList {
  readonly rows: readonly PlantListRow[];
  readonly quantity: number;
  readonly problems: readonly { readonly problem: PlantListProblemKind; readonly plantIds: readonly ElementId[]; readonly message: string }[];
}

export interface PlantListOptions {
  /** Only plants standing in these beds. */
  readonly bedIds?: readonly string[];
  /** How many of each key there should be, to compare with what is placed. */
  readonly expected?: Readonly<Record<string, number>>;
}

/** Two plants this close stand on one spot, mm. */
const SAME_PLACE_MM = 25;
const PLANT_TYPES = new Set<string>([
  LANDSCAPE_PART_TYPE_ID.royalPalm, LANDSCAPE_PART_TYPE_ID.sabalPalm, LANDSCAPE_PART_TYPE_ID.foxtailPalm, LANDSCAPE_PART_TYPE_ID.datePalm,
  LANDSCAPE_PART_TYPE_ID.clippedHedge, LANDSCAPE_PART_TYPE_ID.ornamentalGrass, LANDSCAPE_PART_TYPE_ID.tropicalShrub,
]);

export const isPlant = (el: BimElement): el is PartInstance =>
  isLiveElement(el) && el.kind === "part" && (el.classId === SITE_LAYOUT_CLASS.plant || PLANT_TYPES.has(el.typeId) || standardPlantCategory(el.typeId) !== null);

const text = (el: PartInstance, key: string): string | null => {
  const v = el.values?.[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
};
const above0 = (el: PartInstance, key: string): number | null => {
  const v = el.values?.[key];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
};

interface Bed { readonly id: ElementId; readonly name: string | null; readonly levelId: string | undefined; readonly outline: readonly Vec2[]; readonly holes: readonly (readonly Vec2[])[]; readonly areaMm2: number }

const isGroundcover = (el: BimElement): boolean => el.kind === "slab" && el.values?.["material.id"] === "civil.groundcover";
const isBed = (el: BimElement): boolean => isGroundcover(el) || (el.kind === "zone" && isZoneOfCivilClass(el, SITE_LAYOUT_CLASS.landscapeBed));

/** Landscape bed zones and groundcover areas, smallest first: a bed inside another is the plant's own. */
function bedsIn(model: Pick<ModelState, "elements">): readonly Bed[] {
  const beds: Bed[] = [];
  for (const zone of elementsOfKind(model.elements, "zone")) {
    const outline = isLiveElement(zone) && isZoneOfCivilClass(zone, SITE_LAYOUT_CLASS.landscapeBed) ? zoneOutlineOf(zone) : null;
    if (outline) beds.push({ id: zone.id, name: zone.name, levelId: zone.bounds?.kind === "outline" ? zone.bounds.levelId : undefined, outline, holes: [], areaMm2: outlineAreaMm2(outline) });
  }
  for (const slab of elementsOfKind(model.elements, "slab")) {
    if (!isLiveElement(slab) || !isGroundcover(slab)) continue;
    const placement = slab.placement?.kind === "area" ? slab.placement : null;
    beds.push({ id: slab.id, name: elementMarkText(slab).trim() || null, levelId: placement?.levelId, outline: slab.outline, holes: placement?.holes ?? [], areaMm2: outlineAreaMm2(slab.outline) });
  }
  return beds.sort((a, b) => a.areaMm2 - b.areaMm2 || a.id.localeCompare(b.id));
}

const some = (ids: readonly string[]): string => `${ids.slice(0, 3).join(", ")}${ids.length > 3 ? ` and ${ids.length - 3} more` : ""}`;
const label = (row: Pick<PlantListRow, "key" | "botanicalName" | "commonName">): string => [row.key, row.botanicalName ?? row.commonName ?? "unnamed plant"].filter(Boolean).join(" ");

export function plantList(model: Pick<ModelState, "elements">, options: PlantListOptions = {}): PlantList | { readonly refused: string } {
  const beds = bedsIn(model);
  const unknown = (options.bedIds ?? []).filter((id) => !beds.some((b) => b.id === id));
  if (unknown.length > 0) return { refused: `${unknown.join(", ")} isn't a landscape bed or a groundcover area.` };
  const bedOf = (p: PartInstance): Bed | null =>
    beds.find((b) => (b.levelId === undefined || b.levelId === p.levelId) && pointInOutline(p.position, b.outline) && !b.holes.some((h) => pointInOutline(p.position, h))) ?? null;
  const placed = elementsOfKind(model.elements, "part").filter(plant => isPlant(plant) && isPlaced(plant)).map((plant) => ({ plant, bed: bedOf(plant) }))
    .filter(({ bed }) => options.bedIds === undefined || (bed !== null && options.bedIds.includes(bed.id)));

  const entries = options.expected ? Object.entries(options.expected) : undefined;
  const expected = entries ? new Map(entries.map(([key, count]) => [key.trim(), count])) : undefined;
  if (entries && expected?.size !== entries.length) return { refused: "Give each plant key once. Combine the quantities for repeated keys." };
  const counts = reconcilePlacements(placed.map(({ plant, bed }) => ({
    id: plant.id, mark: plant.mark?.trim() || null,
    quantity: Math.max(1, Math.round(above0(plant, SITE_LAYOUT_PARAM.plantQuantity) ?? 1)),
    location: bed ? { id: bed.id, label: bed.name } : null,
    item: {
      botanicalName: text(plant, SITE_LAYOUT_PARAM.botanicalName), commonName: text(plant, SITE_LAYOUT_PARAM.commonName),
      caliperIn: above0(plant, SITE_LAYOUT_PARAM.plantCaliperIn), heightFt: above0(plant, SITE_LAYOUT_PARAM.plantHeightFt), container: text(plant, SITE_LAYOUT_PARAM.plantContainer),
    },
  })), expected);
  if ("refused" in counts) return counts;
  const rows = counts.rows.map(({ mark, item, ids, quantity, locations }): PlantListRow => ({
    ...item, key: mark, quantity, plantIds: ids, beds: locations.map(({ id, label, quantity }) => ({ bedId: id, name: label, quantity })),
  }))
    .sort((a, b) => Number(a.key === null) - Number(b.key === null) || (a.key ?? "").localeCompare(b.key ?? "", "en", { numeric: true }) || label(a).localeCompare(label(b)) || (a.plantIds[0] ?? "").localeCompare(b.plantIds[0] ?? ""));

  const problems: PlantList["problems"][number][] = [];
  const say = (problem: PlantListProblemKind, plantIds: readonly ElementId[], message: string): void => void problems.push({ problem, plantIds, message });
  for (const row of rows) {
    const what = `${label(row)} (${some(row.plantIds)})`;
    if (row.key === null) say("no_key", row.plantIds, `${what} has no key.`);
    if (row.botanicalName === null) say("no_name", row.plantIds, `${what} has no botanical name.`);
    if (row.caliperIn === null && row.heightFt === null) say("no_size", row.plantIds, `${what} has no caliper or height.`);
    if (row.container === null) say("no_container", row.plantIds, `${what} doesn't say how it's supplied.`);
  }
  for (const [key, group] of counts.byMark) if (group.rows.length > 1)
    say("key_shared", group.ids, `Key ${key} stands for ${group.rows.length} different plants or sizes.`);
  for (const group of counts.multipleMarks) {
    const name = group[0]?.item.botanicalName;
    if (name) say("two_keys", group.flatMap(row => row.ids), `${name} in one size has ${group.length} keys: ${group.map(row => row.mark).join(", ")}.`);
  }
  for (const [other, plant] of nearbyPlacements(placed.map(({ plant }) => plant), SAME_PLACE_MM))
    say("same_place", [other.id, plant.id], `${other.id} and ${plant.id} stand on the same spot, so one is counted twice.`);
  for (const { kind, mark, ids, placed: n, expected: wanted } of counts.differences) {
    const are = n === 1 ? "is" : "are";
    if (kind === "not_placed") say(kind, ids, `The list has ${wanted} of ${mark}. None is placed.`);
    else if (kind === "counts_differ") say(kind, ids, `The list has ${wanted} of ${mark}. ${n} ${are} placed.`);
    else say(kind, ids, `${n} of ${mark} ${are} placed. The list doesn't have it.`);
  }
  return { rows, quantity: counts.quantity, problems };
}

export const PLANT_LIST_SHEET_ID = "civil.plant_list";
const HOW = 'Give expected as keys and counts with commas between: "QR=4, MC=36".';

/** A block's option holds one value, so the list to compare with is a line of text. */
function expectedOf(line: string): Record<string, number> | null {
  const out = new Map<string, number>();
  for (const item of line.split(",").map((x) => x.trim()).filter((x) => x !== "")) {
    const cut = item.lastIndexOf("=");
    const [key, value] = [item.slice(0, cut).trim(), item.slice(cut + 1).trim()];
    const count = Number(value);
    if (cut < 1 || key === "" || !/^\d+$/.test(value) || !Number.isSafeInteger(count) || out.has(key)) return null;
    out.set(key, count);
  }
  return out.size > 0 ? Object.fromEntries(out) : null;
}

const listOf = (v: string): readonly string[] => v.split(",").map((x) => x.trim()).filter((x) => x !== "");

export function plantListSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const o = request.options ?? {};
  const unknown = Object.keys(o).filter((k) => k !== "beds" && k !== "expected");
  if (unknown.length > 0) return { refused: `The plant list takes beds and expected; ${unknown.join(", ")} is not an option.` };
  if (o.beds !== undefined && typeof o.beds !== "string") return { refused: "beds must be ids with commas between." };
  const expected = o.expected === undefined ? undefined : typeof o.expected === "string" ? expectedOf(o.expected) : null;
  if (expected === null) return { refused: HOW };
  const bedIds = [...new Set([...(request.subjectId ? [String(request.subjectId)] : []), ...(o.beds === undefined ? [] : listOf(o.beds))])];
  const list = plantList(model, { ...(bedIds.length > 0 ? { bedIds } : {}), ...(expected ? { expected } : {}) });
  if ("refused" in list) return list;
  const units = unitSystemOf(model);
  const blank = (v: string | null): string => v ?? "Not given";
  return {
    template: PLANT_LIST_SHEET_ID,
    title: "Plant list",
    inputs: [
      { key: "quantity", label: "Plants", unit: "1", bind: { from: "typed", value: list.quantity }, basis: bedIds.length > 0 ? "in the beds named" : "in the model" },
      { key: "problems", label: "To sort out", unit: "1", bind: { from: "typed", value: list.problems.length }, basis: list.problems.length === 0 ? "nothing found" : "see below" },
    ],
    lookups: [], steps: [], checks: [],
    citations: [{ section: "Read from", note: "The placed plants and what each one states. A blank is never filled in from the drawn symbol." }],
    sections: [
      {
        title: "Plants", headers: ["Key", "Botanical name", "Common name", "Size", "Supplied", "Qty"],
        rows: list.rows.map((r) => [r.key ?? "None", blank(r.botanicalName), blank(r.commonName), r.caliperIn === null && r.heightFt === null ? "Not given" : plantSizeText(r.caliperIn, r.heightFt, "", units), blank(r.container), String(r.quantity)]),
      },
      {
        title: "Where they stand", headers: ["Key", "Bed", "Qty"],
        rows: list.rows.flatMap((r) => r.beds.map((b) => [r.key ?? "None", b.bedId === null ? "In no bed" : b.name ?? b.bedId, String(b.quantity)])),
      },
      ...(list.problems.length > 0 ? [{ title: "To sort out", headers: ["No.", "What"], rows: list.problems.map((p, i) => [String(i + 1), p.message]) }] : []),
    ],
    result: { key: "problems", label: "To sort out" },
    reads: [...new Set<ElementId>([...bedIds.map(asElementId), ...list.rows.flatMap((r) => [...r.plantIds, ...r.beds.flatMap((b) => (b.bedId === null ? [] : [b.bedId]))])])],
  };
}

export const PLANT_LIST_SHEET: CalcSheetTemplateRow = {
  id: PLANT_LIST_SHEET_ID,
  label: "Plant list",
  discipline: "civil",
  build: (model, request) => plantListSheetSpec(model, request),
  // Watch planned plants too. Placing one keeps its ID and changes the sheet.
  additionalReads: () => (el: BimElement) => isPlant(el) || isBed(el),
};

// Validate entries before reconstructing the object. A record parser can drop
// "__proto__" and collapse keys with different leading or trailing spaces.
const expectedInput = z.preprocess(value =>
  value !== null && typeof value === "object" && Object.prototype.toString.call(value) === "[object Object]" ? Object.entries(value) : null,
  z.array(z.tuple([z.string().refine(key => key.trim().length > 0 && key.trim().length <= 60), z.number().int().min(0)]))
    .transform(entries => Object.fromEntries(entries)),
);
const listInput = z.strictObject({ bedIds: z.array(z.string().trim().min(1).max(200)).max(500).optional(), expected: expectedInput.optional() });

export const CIVIL_PLANT_LIST_READ = {
  id: "civil.plant_list",
  label: "Count the placed plants by key, species and size, and say what the list lacks",
  run(model: ModelState, input: unknown, scope?: PackReadScope): PlantList | { readonly refused: string } {
    const parsed = listInput.safeParse(input);
    if (!parsed.success) return { refused: "civil.plant_list takes up to 500 bedIds, and expected as a whole count for each key." };
    const missing = scope?.complete ? [] : ["part", "zone", "slab"].filter((kind) => !scope?.holdsAll(kind));
    if (missing.length > 0) return { refused: `A plant list needs every ${missing.join(", ")} in the script's reads. Add them to reads.kinds, or use reads: { all: true }.` };
    const { bedIds, expected } = parsed.data;
    return plantList(model, { ...(bedIds ? { bedIds } : {}), ...(expected ? { expected } : {}) });
  },
} satisfies PackReadDef;
