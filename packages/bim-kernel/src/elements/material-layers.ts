import { convert } from "@permitzip/bim-units";
import { KNOWN_MATERIAL_LAYER_FUNCTIONS, type BimElement, type MaterialLayer, type MaterialLayerSet } from "../types";
import { MATERIAL_EXTERIOR_SIDE_KEY, PROJECT_LAYER_SET_ENTRY_TYPE, PROJECT_MATERIAL_ENTRY_TYPE, layerSetIn, materialIn, materialLayerSetCatalogue, projectLayerSetRecordId, projectMaterialRecordId } from "../materials";
import { hasElementTypeFields, isCoreElement } from "./feature";
import { elementTypeValue } from "./types";

/**
 * Material layer sets (FOUNDATION-COVERAGE §2.1): a wall, slab or roof
 * build-up as ordered layers. Sets live in a catalogue (a pack's or a firm's
 * library data); elements reference one by id through a value, on the
 * element itself or on its type, so values stay scalars and one set serves
 * every wall of that type.
 */
export const MATERIAL_LAYER_SET_KEY = "material.layer_set";

export type MaterialLayerSetRead = { readonly ok: true; readonly set: MaterialLayerSet; readonly unknownFunctions: readonly string[] } | { readonly ok: false; readonly reason: string };

function isRecord(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A stored layer set: layers checked, a layer function this release doesn't know kept and listed, other fields kept on their objects. */
export function readMaterialLayerSet(raw: unknown): MaterialLayerSetRead {
  if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.length === 0) return { ok: false, reason: "a layer set needs an id" };
  if (!Array.isArray(raw.layers) || raw.layers.length === 0) return { ok: false, reason: `layer set ${raw.id} has no layers` };
  const layers: MaterialLayer[] = [];
  const unknownFunctions: string[] = [];
  for (const [i, l] of raw.layers.entries()) {
    if (!isRecord(l) || typeof l.materialId !== "string" || l.materialId.length === 0) return { ok: false, reason: `layer ${i + 1} of ${raw.id} names no material` };
    if (typeof l.thicknessMm !== "number" || !Number.isFinite(l.thicknessMm) || l.thicknessMm < 0) return { ok: false, reason: `layer ${i + 1} of ${raw.id} needs a thickness of 0 mm or more` };
    if (l.function !== undefined && typeof l.function !== "string") return { ok: false, reason: `layer ${i + 1} of ${raw.id} has a function that isn't text` };
    if (l.studSpace !== undefined && typeof l.studSpace !== "boolean") return { ok: false, reason: `layer ${i + 1} of ${raw.id} has a studSpace that isn't true or false` };
    if (typeof l.function === "string" && !(KNOWN_MATERIAL_LAYER_FUNCTIONS as readonly string[]).includes(l.function)) unknownFunctions.push(l.function);
    layers.push({ ...l, materialId: l.materialId, thicknessMm: l.thicknessMm, ...(typeof l.function === "string" ? { function: l.function } : {}) });
  }
  return { ok: true, set: { ...raw, id: raw.id, layers }, unknownFunctions };
}

export function layerSetThicknessMm(set: MaterialLayerSet): number {
  let t = 0;
  for (const l of set.layers) t += l.thicknessMm;
  return t;
}

/**
 * The layer set an element uses: its own `material.layer_set` value, else its
 * type's (an element-core type, or a part type's type values), looked up in
 * `catalogue`, then among the model's own project layer sets
 * (`materials/project.ts`). Null when it names none or neither has it.
 */
export function layerSetOf(
  elements: Readonly<Record<string, BimElement>>,
  el: BimElement,
  catalogue: ReadonlyMap<string, MaterialLayerSet> = materialLayerSetCatalogue(),
): MaterialLayerSet | null {
  const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  let ref: unknown = directValues?.[MATERIAL_LAYER_SET_KEY];
  if (ref === undefined && hasElementTypeFields(el)) {
    ref = elementTypeValue(elements, el, MATERIAL_LAYER_SET_KEY);
    if (ref === undefined && el.typeId !== undefined) {
      const type = elements[el.typeId];
      if (isCoreElement(type)) ref = type.values?.[MATERIAL_LAYER_SET_KEY];
    }
  }
  return layerSetIn(elements, ref, undefined, catalogue);
}

/** The material category that says a layer is framing members with space between them. */
export const FRAMING_MATERIAL_CATEGORY = "framing";
/** A layer read as stud space by its material alone is at least this deep, 1 1/2 in.: the least a stud is. A sheet called framing isn't hollow. */
const LEAST_STUD_MM = 38;

/**
 * Whether a layer is stud space: framing members with open or insulated space between them, where a post, a pipe or
 * a box can stand. The layer's own `studSpace` decides. Without it, a layer at least 1 1/2 in. deep whose material's
 * category is `framing` is. A layer's function says nothing of it: masonry, concrete and sheathing are `structure` too.
 */
export function isStudSpaceLayer(elements: Readonly<Record<string, BimElement>>, layer: MaterialLayer): boolean {
  return layer.studSpace ?? (layer.thicknessMm >= LEAST_STUD_MM && isFraming(elements, layer.materialId));
}

const isFraming = (elements: Readonly<Record<string, BimElement>>, materialId: string): boolean => materialIn(elements, materialId)?.category?.trim().toLowerCase() === FRAMING_MATERIAL_CATEGORY;

/** The project records that decide whether an element's layers hold stud space: its layer set, and the material of each layer that doesn't say so itself. */
export function studSpaceRecordIds(elements: Readonly<Record<string, BimElement>>, el: BimElement): readonly string[] {
  const set = layerSetOf(elements, el);
  if (!set) return [];
  const asked = set.layers.filter((layer) => layer.studSpace === undefined && layer.thicknessMm >= LEAST_STUD_MM);
  return [projectLayerSetRecordId(set.id), ...asked.map((layer) => projectMaterialRecordId(layer.materialId))];
}

/** Only these catalog entries can alter a wall's recesses or stud space. */
export function wallMaterialKey(record: BimElement | undefined): { type: typeof PROJECT_MATERIAL_ENTRY_TYPE | typeof PROJECT_LAYER_SET_ENTRY_TYPE; id: string } | null {
  const entry: object | null = record?.kind === "service_catalog" ? record.entry : null;
  if (!entry || !("type" in entry) || !("id" in entry) || typeof entry.id !== "string") return null;
  return entry.type === PROJECT_MATERIAL_ENTRY_TYPE || entry.type === PROJECT_LAYER_SET_ENTRY_TYPE
    ? { type: entry.type, id: entry.id }
    : null;
}

/** What a project material or layer set says of stud space: whether it is framing, or how deep each layer is and whether that is stud space. */
function studSpaceSaid(elements: Readonly<Record<string, BimElement>>, id: string): string | null {
  const entry = wallMaterialKey(elements[id]);
  if (!entry) return null;
  if (entry.type === PROJECT_MATERIAL_ENTRY_TYPE) return String(isFraming(elements, entry.id));
  return JSON.stringify(layerSetIn(elements, entry.id)?.layers.map((layer) => [layer.thicknessMm, isStudSpaceLayer(elements, layer)]));
}

/** Those of `ids` that say something else of stud space after an edit than before it. A new colour or name doesn't. */
export function studSpaceChanges(before: Readonly<Record<string, BimElement>>, after: Readonly<Record<string, BimElement>>, ids: readonly string[]): readonly string[] {
  return ids.filter((id) => studSpaceSaid(before, id) !== studSpaceSaid(after, id));
}

/** Layers fit an element when they and it differ by at most this, mm… */
export const LAYER_TOLERANCE_MM = 10;
/** …or this share of its thickness, whichever is more. */
export const LAYER_TOLERANCE_SHARE = 0.02;

const MICRONS_PER_MM = 1000;
/** Convert only when the input round-trips, so a finer measurement stays finer. */
function wholeMicrons(mm: number): number | null {
  const n = Math.round(mm * MICRONS_PER_MM);
  return Number.isSafeInteger(n) && n / MICRONS_PER_MM === mm ? n : null;
}

/** How far an element's layers may be from its body: 10 mm, or 2 % of its thickness when that is more. */
export function layerToleranceMm(thicknessMm: number): number {
  // Use the same grid as the difference. 502.65 * 0.02 rounds just below
  // 10.053 mm. Dividing 502650 by 50000 rounds once, to the exact limit.
  const body = Math.abs(thicknessMm);
  const microns = wholeMicrons(body);
  return Math.max(LAYER_TOLERANCE_MM, microns === null ? body * LAYER_TOLERANCE_SHARE : microns / (MICRONS_PER_MM / LAYER_TOLERANCE_SHARE));
}

/** An element's layer total beside the thickness of its body, mm. */
export interface LayerFit {
  readonly layerSet: string;
  /** Sum of its layers. */
  readonly layersMm: number;
  /** Its body's thickness, or null when it states none. The fields below are then null too. */
  readonly bodyMm: number | null;
  /** `layersMm` less `bodyMm`: positive when the layers are thicker than the body. */
  readonly differenceMm: number | null;
  readonly toleranceMm: number | null;
  readonly fits: boolean | null;
}

/** Sum and subtract in whole micrometres only when every input round-trips.
 * This keeps decimal layers exactly on either limit without rounding a finer measurement into range. */
function layerFitOnGrid(layers: readonly { readonly thicknessMm: number }[], bodyMm: number) {
  const body = wholeMicrons(bodyMm);
  if (body === null) return null;
  let total = 0;
  for (const { thicknessMm } of layers) {
    const width = wholeMicrons(thicknessMm);
    if (width === null || !Number.isSafeInteger(total + width)) return null;
    total += width;
  }
  return { layersMm: total / MICRONS_PER_MM, differenceMm: (total - body) / MICRONS_PER_MM };
}

/** What layers add up to, and that less a body's thickness, mm. Compare `differenceMm` with `layerToleranceMm`: a plain sum can land just past a limit the layers are exactly on. */
export function layerSumAgainst(layers: readonly { readonly thicknessMm: number }[], bodyMm: number): { readonly layersMm: number; readonly differenceMm: number } {
  const grid = layerFitOnGrid(layers, bodyMm);
  if (grid) return grid;
  const layersMm = layers.reduce((sum, l) => sum + l.thicknessMm, 0);
  return { layersMm, differenceMm: layersMm - bodyMm };
}

/** Whether an element's layers add up to its body within `layerToleranceMm`. Null when it names no layer set, or one the model doesn't have. */
export function layerFitOf(elements: Readonly<Record<string, BimElement>>, el: BimElement): LayerFit | null {
  const set = layerSetOf(elements, el);
  if (!set) return null;
  return layerFitForSet(el, set);
}

/** Compare a resolved layer set with its host once, using the same precision in lint and quantities. */
export function layerFitForSet(el: BimElement, set: MaterialLayerSet): LayerFit {
  const own: unknown = "thickness" in el ? el.thickness : "thicknessMm" in el ? el.thicknessMm : null;
  if (typeof own !== "number" || !Number.isFinite(own) || own <= 0) return { layerSet: set.id, layersMm: layerSetThicknessMm(set), bodyMm: null, differenceMm: null, toleranceMm: null, fits: null };
  const { layersMm, differenceMm } = layerSumAgainst(set.layers, own);
  const toleranceMm = layerToleranceMm(own);
  return { layerSet: set.id, layersMm, bodyMm: own, differenceMm, toleranceMm, fits: Math.abs(differenceMm) <= toleranceMm };
}

/** Two layer thicknesses this close (mm) are the same. */
const SAME_THICKNESS_MM = 0.01;

/**
 * An element's layers in order, exterior or top layer first, those of 0 mm left out. Null when it names no layer set or
 * they don't add up to `thicknessMm` (within `layerToleranceMm`, the check IFC import and export make).
 */
export function layerStackMm(elements: Readonly<Record<string, BimElement>>, el: BimElement, thicknessMm: number): readonly MaterialLayer[] | null {
  const layers = layerSetOf(elements, el)?.layers.filter((l) => l.thicknessMm > 0) ?? [];
  if (layers.length === 0) return null;
  return Math.abs(layerSumAgainst(layers, thicknessMm).differenceMm) > layerToleranceMm(thicknessMm) ? null : layers;
}

/** One material layer's place across a wall: `outerMm` is its exterior edge, `innerMm` its interior one, from the centre line, positive to the left of start → end. */
export interface LayerBand {
  readonly layer: MaterialLayer;
  readonly outerMm: number;
  readonly innerMm: number;
}

/**
 * Where a wall's material layers lie across it, exterior (first) layer first, layers of 0 mm left out. The one place
 * that says which way a wall's layers run: plans, sections and the clash checks all read it.
 *
 * Null when it can't be said without guessing: the wall names no layer set, the layers don't add up to `widthMm`
 * (within `layerToleranceMm`, the check IFC import and export make), or neither the wall nor its type says which
 * face the first layer is on (`material.exterior_side`). Layers as thick in the same order from both faces need no
 * side: `sided` is then false, and a layer may be the one at its mirrored place.
 */
export function layerBandsMm(elements: Readonly<Record<string, BimElement>>, el: BimElement, widthMm: number): { readonly bands: readonly LayerBand[]; readonly sided: boolean } | null {
  const layers = layerStackMm(elements, el, widthMm);
  if (!layers) return null;
  const { layersMm: total } = layerSumAgainst(layers, widthMm);
  const side = elementTypeValue(elements, el, MATERIAL_EXTERIOR_SIDE_KEY);
  const sided = side === "left" || side === "right";
  const inwards = [...layers].reverse();
  if (!sided && layers.some((l, i) => Math.abs(l.thicknessMm - (inwards[i]?.thicknessMm ?? 0)) > SAME_THICKNESS_MM)) return null;
  const towards = side === "right" ? -1 : 1;
  // From the stated face inward; with no side, the layers sit centred, so they read the same either way round.
  let from = sided ? widthMm / 2 : total / 2;
  const bands = layers.map((layer) => {
    const outerMm = towards * from;
    from -= layer.thicknessMm;
    return { layer, outerMm, innerMm: towards * from };
  });
  return { bands, sided };
}

/**
 * Where a wall's material layers meet, as distances from its centre line, positive to the left of start → end, the
 * exterior (first) layer's joint first: the inner edges of `layerBandsMm`. Empty when that is null.
 */
export function layerJointOffsetsMm(elements: Readonly<Record<string, BimElement>>, el: BimElement, widthMm: number): readonly number[] {
  const bands = layerBandsMm(elements, el, widthMm)?.bands ?? [];
  return bands.slice(0, -1).map((b) => b.innerMm).filter((offset) => Math.abs(offset) < widthMm / 2);
}

/** ISO 6946 / ASHRAE steady-state thermal summary for a layered building-envelope assembly. */
export interface AssemblyThermalSummary {
  readonly totalThicknessMm: number;
  /**
   * True when every layer thicker than 0 mm names a registered material with a
   * thermal conductivity. When false the resistances below are null: a sum
   * over the layers that do have one would understate R and is never reported.
   */
  readonly complete: boolean;
  /** Total thermal resistance including indoor (0.13) and outdoor (0.04) air films, m²·K/W. Null when `complete` is false. */
  readonly rSiM2KPerW: number | null;
  /** Imperial R-value, hr·ft²·°F/Btu. Null when `complete` is false. */
  readonly rImperial: number | null;
  /** Overall thermal transmittance U-value, W/(m²·K). Null when `complete` is false. */
  readonly uValueWPerM2K: number | null;
  /** Imperial U-factor, Btu/(hr·ft²·°F). Null when `complete` is false. */
  readonly uValueImperial: number | null;
  /** Layer material ids missing thermal conductivity data (or not registered at all). */
  readonly missingThermalMaterials: readonly string[];
  /** Each layer that stops the sum, in layer order, with what it lacks. */
  readonly missingLayers: readonly AssemblyMissingLayer[];
}

/** One layer of an assembly whose thermal data is not there. */
export interface AssemblyMissingLayer {
  /** 1-based position from the exterior face. */
  readonly layer: number;
  readonly materialId: string;
  readonly thicknessMm: number;
  /** `"material"` when the id is not a registered material, else the missing property. */
  readonly missing: "material" | "thermalConductivityWPerMK";
}

const R_SI_INTERIOR = 0.13;
const R_SE_EXTERIOR = 0.04;

/**
 * Compute steady-state R-value and U-value of a material layer set from
 * registered `kernel.material` conductivities, converting via
 * `@permitzip/bim-units` (`thermal_resistance_area`). A layer with no
 * conductivity makes the result incomplete: R and U are null and the layer is
 * listed, so no caller reports a resistance the layers do not support.
 * Pass elements to include the project materials alongside registered materials.
 */
export function assemblyThermalSummary(
  set: MaterialLayerSet,
  opts?: { readonly includeAirFilms?: boolean; readonly elements?: Readonly<Record<string, BimElement>> },
): AssemblyThermalSummary {
  const includeFilms = opts?.includeAirFilms ?? true;
  let rSi = includeFilms ? R_SI_INTERIOR + R_SE_EXTERIOR : 0;
  let totalThicknessMm = 0;
  const missingThermalMaterials: string[] = [];
  const missingLayers: AssemblyMissingLayer[] = [];
  set.layers.forEach((layer, i) => {
    totalThicknessMm += layer.thicknessMm;
    if (layer.thicknessMm <= 0) return;
    const mat = materialIn(opts?.elements, layer.materialId);
    const k = mat?.thermalConductivityWPerMK;
    if (typeof k === "number" && Number.isFinite(k) && k > 0) {
      rSi += (layer.thicknessMm / 1000) / k;
    } else {
      if (!missingThermalMaterials.includes(layer.materialId)) missingThermalMaterials.push(layer.materialId);
      missingLayers.push({ layer: i + 1, materialId: layer.materialId, thicknessMm: layer.thicknessMm, missing: mat ? "thermalConductivityWPerMK" : "material" });
    }
  });
  if (missingLayers.length > 0 || rSi <= 0) {
    return { totalThicknessMm, complete: false, rSiM2KPerW: null, rImperial: null, uValueWPerM2K: null, uValueImperial: null, missingThermalMaterials, missingLayers };
  }
  const rImp = convert(rSi, "m2.K/W", "h.ft2.degF/Btu");
  const uSi = 1 / rSi;
  const uImp = convert(uSi, "W/m2.K", "Btu/h.ft2.degF");
  return {
    totalThicknessMm,
    complete: true,
    rSiM2KPerW: Math.round(rSi * 1000) / 1000,
    rImperial: Math.round(rImp * 100) / 100,
    uValueWPerM2K: Math.round(uSi * 1000) / 1000,
    uValueImperial: Math.round(uImp * 1000) / 1000,
    missingThermalMaterials,
    missingLayers,
  };
}

/** Words for an incomplete assembly: "layer 3 <material id> has no thermal conductivity" (its thickness is in `thicknessMm`). */
export function assemblyMissingLayerWords(m: AssemblyMissingLayer): string {
  const what = m.missing === "material" ? "is not a registered material" : "has no thermal conductivity";
  return `layer ${m.layer} ${m.materialId} ${what}`;
}
