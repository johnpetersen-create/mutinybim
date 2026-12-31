// SPDX-License-Identifier: Apache-2.0
import { existingPhaseReader } from "../cost/phase-work";
import { organizationOf, phaseDemolishedOf } from "../organization/model";
import { MATERIAL_LAYER_SET_KEY, isStudSpaceLayer, layerSetOf, layerFitForSet } from "../elements/material-layers";
import { elementTypeValue } from "../elements/types";
import { wallLayerVolumesM3 } from "../hosting/voids";
import { materialIn } from "../materials";
import { elementValues } from "../store";
import type { BimElement, MaterialLayer, MaterialLayerFunction, MaterialLayerSet } from "../types";
import { measureElement, measureRuleFor } from "./measure";

type Elements = Readonly<Record<string, BimElement>>;

/**
 * What a layer's space holds. `solid`: its material fills it. `framed`: framing members with open or insulated
 * space between them (`isStudSpaceLayer`), so the space is not a volume of any one material. `cavity`: an air gap.
 */
export type LayerSpace = "solid" | "framed" | "cavity";

export interface LayerTakeoffLine {
  readonly materialId: string;
  /** The material's name, or null when the model has no such material. */
  readonly material: string | null;
  readonly function: MaterialLayerFunction | null;
  readonly thicknessMm: number;
  /** The kind of the elements measured. */
  readonly kind: string;
  readonly space: LayerSpace;
  /** Layers counted: a material a set lists twice counts twice. */
  readonly layerCount: number;
  /** Area covered, m²: one net wall face, or a slab's or roof's top surface along its slope, once per layer. */
  readonly areaM2: number;
  /** Net face area (walls) or plan area (slabs and roofs) × thickness, m³. For `framed` and `cavity` it is the space, never the material in it. Null when `layersFit` is false. */
  readonly nominalVolumeM3: number | null;
  /** The material's own volume, m³: `nominalVolumeM3` for a `solid` layer, else null. */
  readonly solidVolumeM3: number | null;
  /** False: these elements' layers do not add up to their thickness, so no volume is given. */
  readonly layersFit: boolean;
  readonly elementIds: readonly string[];
}

export interface LayerThicknessMismatch {
  readonly elementId: string;
  readonly layerSet: string;
  readonly layersMm: number;
  readonly bodyMm: number;
  readonly toleranceMm: number;
}

/** `not_layered`: the element isn't a wall, slab, roof or other body that can have layers. */
export type LayerNotMeasuredReason = "not_found" | "not_layered" | "no_layer_set" | "unknown_layer_set" | "no_area" | "no_thickness";

export interface LayerTakeoff {
  readonly lines: readonly LayerTakeoffLine[];
  readonly thicknessMismatch: readonly LayerThicknessMismatch[];
  readonly notMeasured: readonly { readonly elementId: string; readonly reason: LayerNotMeasuredReason }[];
  /** Slabs with turned-down edges: that concrete, m³, is in no line. */
  readonly edgeThickening: readonly { readonly elementId: string; readonly volumeM3: number }[];
  /** How each figure was measured, in words. */
  readonly basis: readonly string[];
}

export interface LayerTakeoffOptions {
  /** Only these elements. Absent: every wall, slab and roof. */
  readonly elementIds?: readonly string[];
  /** Only layers with one of these functions. */
  readonly functions?: readonly MaterialLayerFunction[];
}

const BASIS: readonly string[] = [
  "Wall area is one face between the base and top profiles, less hosted doors and windows.",
  "Slab and roof area is the top surface along its slope, less openings. Volume is plan area × thickness, because their thickness is plumb.",
  "A layer covers its element's whole net face. Laps, waste, returns at openings and corner overlaps are not deducted or added.",
  "A wall recess is deducted from the material layers it reaches from its face when layer orientation is known (material.exterior_side or symmetric layers); otherwise that wall's layer volumes are withheld.",
  "A framed layer's volume is the space between its faces, not the framing or insulation in it. An air gap's is empty space.",
  "Where layers do not add up to an element's thickness within 10 mm or 2 %, whichever is more, its areas are given and its volumes withheld.",
];

/** A body whose layers lie across its thickness: a wall, a slab, or an add-on kind measured the way they are, by face or surface area and volume. */
function isLayeredBody(elements: Elements, el: BimElement): boolean {
  if (el.kind === "wall" || el.kind === "slab") return true;
  const keys = new Set(measureRuleFor(elements, el)?.measures.map((m) => m.key));
  return keys.has("qto.area") && keys.has("qto.area_surface") && keys.has("qto.volume");
}

function spaceOf(elements: Elements, layer: MaterialLayer): LayerSpace {
  if (layer.function === "air_gap") return "cavity";
  return isStudSpaceLayer(elements, layer) ? "framed" : "solid";
}

interface Body {
  readonly el: BimElement;
  readonly set: MaterialLayerSet;
  readonly areaM2: number;
  /** Net face area (wall) or plan area (slab, roof), m²: what a thickness multiplies. */
  readonly volumeAreaM2: number;
  readonly grossAreaM2: number;
  readonly lengthMm: number;
  readonly edgeThickeningM3: number;
  readonly fit: { readonly bodyMm: number; readonly layersMm: number; readonly toleranceMm: number; readonly fits: boolean };
}

function bodyOf(elements: Elements, el: BimElement): Body | LayerNotMeasuredReason {
  const set = layerSetOf(elements, el);
  // `layerSetOf` is null both when no set is named and when the named one is gone. Only the second is a broken reference.
  if (!set) return elementTypeValue(elements, el, MATERIAL_LAYER_SET_KEY) ? "unknown_layer_set" : "no_layer_set";
  const values = measureElement(elements, el)?.values ?? {};
  const volumeArea = values["qto.area_net"] ?? values["qto.area"];
  if (volumeArea === undefined || !Number.isFinite(volumeArea)) return "no_area";
  const { bodyMm, layersMm, toleranceMm, fits } = layerFitForSet(el, set);
  if (bodyMm === null || toleranceMm === null || fits === null) return "no_thickness";
  const areaM2 = values["qto.area_surface"] ?? volumeArea;
  const grossAreaM2 = values["qto.area_gross"] ?? volumeArea;
  const lengthMm = (values["qto.length"] ?? 0) * 1000;
  return { el, set, areaM2, volumeAreaM2: volumeArea, grossAreaM2, lengthMm, edgeThickeningM3: values["qto.volume_edge_thickening"] ?? 0, fit: { bodyMm, layersMm, toleranceMm, fits } };
}

/**
 * Measure each material layer of the model's walls, slabs and roofs, grouped by material, function, thickness and
 * element kind. It reads the areas the ordinary takeoff measures, so it follows the same openings and slopes, and it
 * changes nothing there: these lines overlap `takeoffTotals` and must never be added to it. Ceilings are left out.
 * Every element asked about is either in a line or in `notMeasured`.
 */
export function layerTakeoff(elements: Elements, options: LayerTakeoffOptions = {}): LayerTakeoff {
  return measureLayers(elements, options);
}

/** Measure only new material retained in the project. Count existing bodies even if their layer data is incomplete.
 * Filter before measuring geometry, keeping the full element map for openings, materials and type lookups.
 */
export function newWorkLayerTakeoff(elements: Elements, options: LayerTakeoffOptions = {}): { readonly takeoff: LayerTakeoff; readonly existingElementCount: number } {
  const org = organizationOf({ elements, connections: [] });
  const existing = existingPhaseReader(elements);
  let existingElementCount = 0;
  const takeoff = measureLayers(elements, options, (el) => {
    if (phaseDemolishedOf(org, el) !== null) return false;
    if (!existing(el.phaseCreated)) return true;
    existingElementCount += 1;
    return false;
  });
  return { takeoff, existingElementCount };
}

function measureLayers(elements: Elements, options: LayerTakeoffOptions, include?: (el: BimElement) => boolean): LayerTakeoff {
  const functions = options.functions ? new Set<string>(options.functions) : null;
  const lines = new Map<string, Omit<LayerTakeoffLine, "elementIds"> & { readonly elementIds: Set<string> }>();
  const thicknessMismatch: LayerThicknessMismatch[] = [];
  const notMeasured: { elementId: string; reason: LayerNotMeasuredReason }[] = [];
  const edgeThickening: { elementId: string; volumeM3: number }[] = [];

  const add = (body: Body): void => {
    const { el, set } = body;
    const { bodyMm, layersMm, toleranceMm, fits: layersFit } = body.fit;
    if (!layersFit) thicknessMismatch.push({ elementId: el.id, layerSet: set.id, layersMm, bodyMm, toleranceMm });
    if (body.edgeThickeningM3 > 0) edgeThickening.push({ elementId: el.id, volumeM3: body.edgeThickeningM3 });
    const wallVols = layersFit && el.kind === "wall"
      ? wallLayerVolumesM3(elements, el, set.layers, body.volumeAreaM2, body.grossAreaM2, body.lengthMm)
      : null;
    const hasVolume = layersFit && (wallVols === null || wallVols.ok);
    set.layers.forEach((layer, i) => {
      if (functions && !functions.has(layer.function ?? "")) return;
      const space = spaceOf(elements, layer);
      const key = JSON.stringify([el.kind, layer.materialId, layer.function ?? null, layer.thicknessMm, space, layersFit, hasVolume]);
      const prior = lines.get(key);
      const layerVolM3 = wallVols?.ok ? (wallVols.volumesM3[i] ?? 0) : (body.volumeAreaM2 * layer.thicknessMm) / 1000;
      const nominal = hasVolume ? (prior?.nominalVolumeM3 ?? 0) + layerVolM3 : null;
      lines.set(key, {
        materialId: layer.materialId,
        material: materialIn(elements, layer.materialId)?.name ?? null,
        function: layer.function ?? null,
        thicknessMm: layer.thicknessMm,
        kind: el.kind,
        space,
        layerCount: (prior?.layerCount ?? 0) + 1,
        areaM2: (prior?.areaM2 ?? 0) + body.areaM2,
        nominalVolumeM3: nominal,
        solidVolumeM3: space === "solid" ? nominal : null,
        layersFit,
        elementIds: (prior?.elementIds ?? new Set<string>()).add(el.id),
      });
    });
  };

  const take = (el: BimElement): void => {
    if (include && !include(el)) return;
    const body = bodyOf(elements, el);
    if (typeof body === "string") notMeasured.push({ elementId: el.id, reason: body });
    else add(body);
  };
  if (options.elementIds) {
    for (const id of new Set(options.elementIds)) {
      const el = elements[id];
      if (!el) notMeasured.push({ elementId: id, reason: "not_found" });
      else if (!isLayeredBody(elements, el)) notMeasured.push({ elementId: id, reason: "not_layered" });
      else take(el);
    }
  } else {
    for (const el of elementValues(elements)) if (isLayeredBody(elements, el)) take(el);
  }

  const byId = (a: { elementId: string }, b: { elementId: string }): number => (a.elementId < b.elementId ? -1 : a.elementId > b.elementId ? 1 : 0);
  return {
    lines: [...lines.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, line]) => ({ ...line, elementIds: [...line.elementIds].sort() })),
    thicknessMismatch: thicknessMismatch.sort(byId),
    notMeasured: notMeasured.sort(byId),
    edgeThickening: edgeThickening.sort(byId),
    basis: BASIS,
  };
}
