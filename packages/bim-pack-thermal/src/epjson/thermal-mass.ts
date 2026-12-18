// SPDX-License-Identifier: Apache-2.0

import {
  MATERIAL_ID_KEY,
  lengthText,
  materialIn,
  projectLayerSetOf,
  unitSystemOf,
  type AnalyticalSurface,
  type BimElement,
  type MaterialDef,
  type MaterialLayerSet,
  type ModelState,
} from "@permitzip/bim-kernel";

/**
 * Shared thermal-mass material & construction resolution primitives for opaque
 * building-envelope surfaces (permitzip/mutinybim#853).
 *
 * Pure TypeScript, zero Node-only imports. Converts authored kernel materials
 * (`MaterialDef` thermal conductivity, density, and specific heat) plus element
 * geometry thickness into physical mass-bearing EnergyPlus `Material` layers
 * (or 2-layer composite `Material` + residual `Material:NoMass` constructions
 * when an explicit target R/U-value exceeds the bare structural layer's R).
 *
 * Consumers (EnergyPlus epJSON compiler, envelope schedules, design-day solvers,
 * and future passive thermal-mass / environmental engines) share this single
 * resolution path so transient heat capacity and steady-state U-factor stay
 * aligned.
 */

export const R_AIR_FILMS_SI = 0.17; // 0.13 interior + 0.04 exterior
export const DEFAULT_EXTERIOR_WALL_R_SI = 2.6; // ~R-15 IP + air films
export const DEFAULT_INTERIOR_WALL_R_SI = 0.45;
export const DEFAULT_ROOF_R_SI = 5.1; // ~R-30 IP + air films
export const DEFAULT_CEILING_R_SI = 0.5;
export const DEFAULT_GROUND_FLOOR_R_SI = 1.5;
export const DEFAULT_INTERIOR_FLOOR_R_SI = 0.65;

/** EnergyPlus IDD minimum valid specific heat for `Material`, J/(kg·K). */
const MIN_SPECIFIC_HEAT_J_PER_KG_K = 100;
/**
 * EnergyPlus 26.1.0 IDD, Material N5 (Thermal Absorptance) allows (0, 0.99999].
 * https://github.com/NatLabRockies/EnergyPlus/blob/v26.1.0/idd/Energy%2B.idd.in#L4949-L4953
 */
const MAX_THERMAL_ABSORPTANCE = 0.99999;
/** Minimum residual thermal resistance to emit a separate `Material:NoMass` insulation layer, m²·K/W. */
const MIN_RESIDUAL_INSULATION_R_SI = 0.02;

const THICKNESS_VALUE_KEYS = [
  "thicknessMm",
  "thickness_mm",
  "architecture.thickness_mm",
  "wall.thickness",
  "slab.thickness",
  "roof.thickness",
] as const;

export type ThermalMassMode =
  | "layered_mass"
  | "material_mass"
  | "composite_mass"
  | "no_mass"
  | "default";

export type EnergyPlusRoughness =
  | "VeryRough"
  | "Rough"
  | "MediumRough"
  | "MediumSmooth"
  | "Smooth"
  | "VerySmooth";

export interface MassBearingMaterialProps {
  readonly material: MaterialDef;
  readonly conductivityWPerMK: number;
  readonly densityKgPerM3: number;
  readonly specificHeatJPerKgK: number;
  readonly solarAbsorptance: number;
  readonly visibleAbsorptance: number;
  readonly thermalAbsorptance: number;
  readonly roughness: EnergyPlusRoughness;
}

export interface ResolvedThermalMassLayer {
  readonly kind: "material" | "no_mass";
  readonly epMaterialName: string;
  /** Kernel material catalog id when backed by a `MaterialDef`. */
  readonly materialId?: string;
  /** Layer thickness in metres (present for mass-bearing `Material` layers). */
  readonly thicknessM?: number;
  /** Layer thermal resistance excluding surface air films, m²·K/W. */
  readonly rSiM2KPerW: number;
  /** Layer areal heat capacity (thickness × density × specific heat), J/(m²·K). Zero for `no_mass`. */
  readonly heatCapacityJPerM2K: number;
  /** Exact epJSON object body for `Material` or `Material:NoMass`. */
  readonly epObject: Record<string, unknown>;
}

export interface ResolvedSurfaceThermalAssembly {
  readonly constructionName: string;
  readonly thermalMassMode: ThermalMassMode;
  /** Ordered layers from exterior (`outside_layer`) to interior (`layer_N`). */
  readonly layers: readonly ResolvedThermalMassLayer[];
  /** Total assembly material resistance excluding surface air films, m²·K/W. */
  readonly materialRSiM2KPerW: number;
  /** Total assembly resistance including interior + exterior air films, m²·K/W. */
  readonly totalRSiM2KPerW: number;
  /** Effective overall thermal transmittance U-value including air films, W/(m²·K). */
  readonly uValueWPerM2K: number;
  /** Total areal heat capacity across all mass-bearing layers, J/(m²·K). */
  readonly heatCapacityJPerM2K: number;
  /** Total thickness of mass-bearing layers, mm (0 for massless / default constructions). */
  readonly massThicknessMm: number;
  /** Primary mass-bearing kernel material id, when present. */
  readonly primaryMaterialId?: string;
  /** Non-fatal diagnostics generated while resolving this surface assembly. */
  readonly warnings: readonly string[];
}

function roundN(v: number, digits: number): number {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

function sanitizeEpName(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_.: -]+/g, "_").replace(/\s+/g, " ").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 96) : "Unnamed";
}

function positiveFinite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function readValuesRecord(el: BimElement | undefined): Readonly<Record<string, unknown>> | undefined {
  if (!el || typeof el !== "object" || !("values" in el)) return undefined;
  const raw = (el as { readonly values?: unknown }).values;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Readonly<Record<string, unknown>>) : undefined;
}

function resolveTypeElement(model: Pick<ModelState, "elements">, el: BimElement | undefined): BimElement | undefined {
  if (!el || typeof el !== "object" || !("typeId" in el)) return undefined;
  const typeId = (el as { readonly typeId?: unknown }).typeId;
  return typeof typeId === "string" ? model.elements[typeId] : undefined;
}

function readMaterialIdFromRecord(rec: Readonly<Record<string, unknown>> | undefined): string | null {
  if (!rec) return null;
  const candidate = rec[MATERIAL_ID_KEY] ?? rec.material_id;
  if (typeof candidate === "string" && candidate.trim().length > 0) {
    return candidate.trim();
  }
  return null;
}

function readThicknessFromRecord(rec: Readonly<Record<string, unknown>> | undefined): number | null {
  if (!rec) return null;
  for (const key of THICKNESS_VALUE_KEYS) {
    const n = positiveFinite(rec[key]);
    if (n !== null) return n;
  }
  return null;
}

/** Map PBR surface roughness in [0, 1] to an EnergyPlus `Material` roughness enum. */
export function energyPlusRoughnessOf(roughness?: number): EnergyPlusRoughness {
  return (roughness ?? 0.8) > 0.7 ? "MediumRough" : "MediumSmooth";
}

const absorptance = (reflectance: number | undefined, fallback: number): number =>
  reflectance !== undefined ? roundN(Math.max(0.05, Math.min(0.98, 1 - reflectance)), 3) : fallback;

/**
 * EnergyPlus surface absorptances of a material: solar from its solar
 * reflectance (a cool roof's rated figure) when it has one, else from its
 * visible reflectance; visible from its visible reflectance; thermal from
 * its rated thermal emittance, else 0.9. A material with none of these keeps
 * the earlier defaults (0.7 / 0.7 / 0.9).
 */
function surfaceAbsorptances(mat: MaterialDef): { readonly solarAbs: number; readonly visibleAbs: number; readonly thermalAbs: number } {
  const visibleAbs = absorptance(mat.reflectance, 0.7);
  const solarAbs = mat.solarReflectance !== undefined ? absorptance(mat.solarReflectance, 0.7) : visibleAbs;
  // Keep the rated precision. Rounding can turn a valid emittance into 0 or 1.
  const emittance = mat.thermalEmittance ?? 0.9;
  const thermalAbs = emittance > 0 ? Math.min(emittance, MAX_THERMAL_ABSORPTANCE) : 0.05;
  return { solarAbs, visibleAbs, thermalAbs };
}

/**
 * Extract validated mass-bearing thermal properties from a kernel `MaterialDef`.
 * Returns null unless the material specifies all three physical properties needed
 * for transient conduction (`thermalConductivityWPerMK`, `densityKgPerM3`, and
 * `specificHeatJPerKgK >= 100`).
 */
export function extractMassBearingMaterialProps(mat: MaterialDef | null | undefined): MassBearingMaterialProps | null {
  if (!mat) return null;
  const k = positiveFinite(mat.thermalConductivityWPerMK);
  const rho = positiveFinite(mat.densityKgPerM3);
  const cp = positiveFinite(mat.specificHeatJPerKgK);
  if (k === null || rho === null || cp === null || cp < MIN_SPECIFIC_HEAT_J_PER_KG_K) {
    return null;
  }
  const { solarAbs, visibleAbs, thermalAbs } = surfaceAbsorptances(mat);
  return {
    material: mat,
    conductivityWPerMK: roundN(k, 4),
    densityKgPerM3: roundN(rho, 1),
    specificHeatJPerKgK: roundN(cp, 1),
    solarAbsorptance: solarAbs,
    visibleAbsorptance: visibleAbs,
    thermalAbsorptance: thermalAbs,
    roughness: energyPlusRoughnessOf(mat.roughness),
  };
}

/**
 * Resolve an explicitly authored `material.id` for an analytical surface from:
 * 1. `surface.materialId` (when attached directly on the analytical surface)
 * 2. `sourceElement.values["material.id"]`
 * 3. `sourceElement`'s `element_type` (`values["material.id"]`) or `part_type` (`definition.typeValues["material.id"]`)
 *
 * Returns null when no material id is explicitly authored (never synthesizes visual fallbacks).
 */
export function resolveSurfaceAuthoredMaterialId(
  model: Pick<ModelState, "elements">,
  surface: AnalyticalSurface,
): string | null {
  const directSurfaceMat = (surface as { readonly materialId?: unknown }).materialId;
  if (typeof directSurfaceMat === "string" && directSurfaceMat.trim().length > 0) {
    return directSurfaceMat.trim();
  }
  const el = surface.sourceElementId ? model.elements[surface.sourceElementId] : undefined;
  if (!el) return null;

  const ownId = readMaterialIdFromRecord(readValuesRecord(el));
  if (ownId) return ownId;

  const typeEl = resolveTypeElement(model, el);
  if (!typeEl) return null;
  if (typeEl.kind === "part_type") {
    return readMaterialIdFromRecord(typeEl.definition.typeValues);
  }
  return readMaterialIdFromRecord(readValuesRecord(typeEl));
}

/**
 * The caller's catalogue first, else the model's own project layer set
 * (`project.…`). An add-on's registered set still needs the catalogue, as
 * before, so authored R/U values on those types keep deciding the default compile.
 */
function layerSetOfSurface(model: Pick<ModelState, "elements">, id: string, layerSets?: ReadonlyMap<string, MaterialLayerSet>): MaterialLayerSet | undefined {
  return layerSets?.get(id) ?? projectLayerSetOf(model.elements, id) ?? undefined;
}

/**
 * Resolve structural thickness (mm) for an analytical surface from:
 * 1. Its `MaterialLayerSet` total layer thickness (when provided)
 * 2. Direct `surface.thicknessMm` (if present)
 * 3. `wall.thickness` / `slab.thickness`
 * 4. Add-on/element `size.thicknessMm` (e.g. `architecture.roof`)
 * 5. Element or type `values` thickness keys or `element_type.size.thicknessMm`
 */
export function resolveSurfaceThicknessMm(
  model: Pick<ModelState, "elements">,
  surface: AnalyticalSurface,
  layerSets?: ReadonlyMap<string, MaterialLayerSet>,
): number | null {
  if (surface.materialLayerSetId) {
    const set = layerSetOfSurface(model, surface.materialLayerSetId, layerSets);
    if (set && set.layers.length > 0) {
      let sum = 0;
      for (const l of set.layers) {
        if (Number.isFinite(l.thicknessMm) && l.thicknessMm > 0) sum += l.thicknessMm;
      }
      if (sum > 0) return sum;
    }
  }

  const directSurfaceThick = positiveFinite((surface as { readonly thicknessMm?: unknown }).thicknessMm);
  if (directSurfaceThick !== null) return directSurfaceThick;

  const el = surface.sourceElementId ? model.elements[surface.sourceElementId] : undefined;
  if (!el) return null;

  if (el.kind === "wall" || el.kind === "slab") {
    const t = positiveFinite(el.thickness);
    if (t !== null) return t;
  }

  if ("size" in el && el.size && typeof el.size === "object") {
    const t = positiveFinite((el.size as { readonly thicknessMm?: unknown }).thicknessMm);
    if (t !== null) return t;
  }

  const valThick = readThicknessFromRecord(readValuesRecord(el));
  if (valThick !== null) return valThick;

  const typeEl = resolveTypeElement(model, el);
  if (typeEl) {
    if (typeEl.kind === "element_type") {
      const typeSizeThick = positiveFinite(typeEl.size?.thicknessMm);
      if (typeSizeThick !== null) return typeSizeThick;
    }
    const typeValThick = readThicknessFromRecord(readValuesRecord(typeEl));
    if (typeValThick !== null) return typeValThick;
  }

  return null;
}

export function defaultConstructionForCategory(category: AnalyticalSurface["category"]): string {
  switch (category) {
    case "exterior_wall":
      return "Const_ExteriorWall_Default";
    case "interior_wall":
    case "air_wall":
      return "Const_InteriorWall_Default";
    case "floor_ground":
      return "Const_FloorGround_Default";
    case "floor_interior":
    case "floor_exterior":
      return "Const_FloorInterior_Default";
    case "roof":
      return "Const_Roof_Default";
    case "ceiling":
      return "Const_Ceiling_Default";
    case "shading":
      return "Const_ExteriorWall_Default";
  }
}

export function defaultMaterialRSiForCategory(category: AnalyticalSurface["category"]): number {
  switch (category) {
    case "exterior_wall":
    case "shading":
      return DEFAULT_EXTERIOR_WALL_R_SI;
    case "interior_wall":
    case "air_wall":
      return DEFAULT_INTERIOR_WALL_R_SI;
    case "floor_ground":
      return DEFAULT_GROUND_FLOOR_R_SI;
    case "floor_interior":
    case "floor_exterior":
      return DEFAULT_INTERIOR_FLOOR_R_SI;
    case "roof":
      return DEFAULT_ROOF_R_SI;
    case "ceiling":
      return DEFAULT_CEILING_R_SI;
  }
}

function formatThicknessTag(thicknessMm: number): string {
  const rounded = roundN(thicknessMm, 1);
  return String(rounded).replace(".", "_");
}

function buildEpMaterialLayer(
  matId: string,
  thicknessMm: number,
  props: {
    readonly conductivityWPerMK: number;
    readonly densityKgPerM3: number;
    readonly specificHeatJPerKgK: number;
    readonly solarAbsorptance: number;
    readonly visibleAbsorptance: number;
    readonly thermalAbsorptance: number;
    readonly roughness: EnergyPlusRoughness;
  },
): ResolvedThermalMassLayer {
  const thicknessM = roundN(Math.max(0.001, thicknessMm / 1000), 4);
  const epMaterialName = sanitizeEpName(`${matId}_t${formatThicknessTag(thicknessMm)}`);
  const rSi = thicknessM / props.conductivityWPerMK;
  const heatCapacity = thicknessM * props.densityKgPerM3 * props.specificHeatJPerKgK;
  return {
    kind: "material",
    epMaterialName,
    materialId: matId,
    thicknessM,
    rSiM2KPerW: roundN(rSi, 4),
    heatCapacityJPerM2K: roundN(heatCapacity, 1),
    epObject: {
      roughness: props.roughness,
      thickness: thicknessM,
      conductivity: props.conductivityWPerMK,
      density: props.densityKgPerM3,
      specific_heat: props.specificHeatJPerKgK,
      thermal_absorptance: props.thermalAbsorptance,
      solar_absorptance: props.solarAbsorptance,
      visible_absorptance: props.visibleAbsorptance,
    },
  };
}

function buildEpNoMassLayer(epMaterialName: string, thermalResistanceSi: number): ResolvedThermalMassLayer {
  const rClamped = roundN(Math.max(0.001, thermalResistanceSi), 4);
  return {
    kind: "no_mass",
    epMaterialName,
    rSiM2KPerW: rClamped,
    heatCapacityJPerM2K: 0,
    epObject: {
      roughness: "MediumRough",
      thermal_resistance: rClamped,
      thermal_absorptance: 0.9,
      solar_absorptance: 0.7,
      visible_absorptance: 0.7,
    },
  };
}

function extractExplicitTargetMaterialRSi(surface: AnalyticalSurface): number | null {
  if (surface.rValue?.parsedNumericSi !== undefined && surface.rValue.parsedNumericSi > 0) {
    return surface.rValue.parsedNumericSi;
  }
  if (surface.uValue?.parsedNumericSi !== undefined && surface.uValue.parsedNumericSi > 0) {
    return Math.max(0.05, 1 / surface.uValue.parsedNumericSi - R_AIR_FILMS_SI);
  }
  if (surface.assemblyThermal && surface.assemblyThermal.rSiM2KPerW > 0) {
    return Math.max(0.05, surface.assemblyThermal.rSiM2KPerW - R_AIR_FILMS_SI);
  }
  return null;
}

/**
 * Resolve an opaque analytical surface into a deterministic EnergyPlus
 * construction with explicit thermal-mass classification and areal heat capacity.
 *
 * Resolution precedence:
 * 1. Explicit `MaterialLayerSet` (`layered_mass`)
 * 2. Authored `material.id` with full catalog thermal properties (`k`, `density`,
 *    `specific_heat`) + known structural thickness:
 *    - bare or matching target R -> single-layer `Material` (`material_mass`)
 *    - higher target R/U -> 2-layer composite `Material` + residual `Material:NoMass` (`composite_mass`)
 *    - lower target R/U -> thickness-scaled `Material` preserving catalog `k/rho/cp` and exact target U (`material_mass`)
 * 3. Scalar R-value or U-value without mass-bearing material + thickness -> `Const_NoMass_R*` (`no_mass`)
 * 4. Category ASHRAE baseline fallback -> `Const_*_Default` (`default`)
 */
export function resolveSurfaceThermalAssembly(
  model: Pick<ModelState, "elements">,
  surface: AnalyticalSurface,
  opts?: { readonly layerSets?: ReadonlyMap<string, MaterialLayerSet> },
): ResolvedSurfaceThermalAssembly {
  const warnings: string[] = [];

  // 1. Explicit MaterialLayerSet
  if (surface.materialLayerSetId) {
    const set = layerSetOfSurface(model, surface.materialLayerSetId, opts?.layerSets);
    if (set && set.layers.length > 0) {
      const layers: ResolvedThermalMassLayer[] = [];
      let totalMaterialR = 0;
      let totalHeatCap = 0;
      let massThicknessMm = 0;
      let primaryMaterialId: string | undefined;
      let hasMassLayer = false;

      for (const layer of set.layers) {
        if (layer.thicknessMm <= 0) continue;
        const mat = materialIn(model.elements, layer.materialId);
        if (mat && typeof mat.thermalConductivityWPerMK === "number" && mat.thermalConductivityWPerMK > 0) {
          const { solarAbs, visibleAbs, thermalAbs } = surfaceAbsorptances(mat);
          const resolvedLayer = buildEpMaterialLayer(layer.materialId, layer.thicknessMm, {
            conductivityWPerMK: roundN(mat.thermalConductivityWPerMK, 4),
            densityKgPerM3: roundN(mat.densityKgPerM3 ?? 1600, 1),
            specificHeatJPerKgK: roundN(Math.max(MIN_SPECIFIC_HEAT_J_PER_KG_K, mat.specificHeatJPerKgK ?? 1000), 1),
            solarAbsorptance: solarAbs,
            visibleAbsorptance: visibleAbs,
            thermalAbsorptance: thermalAbs,
            roughness: energyPlusRoughnessOf(mat.roughness),
          });
          layers.push(resolvedLayer);
          totalMaterialR += resolvedLayer.rSiM2KPerW;
          totalHeatCap += resolvedLayer.heatCapacityJPerM2K;
          massThicknessMm += layer.thicknessMm;
          if (!primaryMaterialId) primaryMaterialId = mat.id;
          hasMassLayer = true;
        } else {
          const thicknessM = roundN(Math.max(0.001, layer.thicknessMm / 1000), 4);
          const safeMatId = sanitizeEpName(`${layer.materialId}_t${Math.round(layer.thicknessMm)}`);
          const fallbackName = `NoMass_${safeMatId}`;
          const rFallback = roundN(Math.max(0.05, thicknessM / 0.5), 4);
          layers.push(buildEpNoMassLayer(fallbackName, rFallback));
          totalMaterialR += rFallback;
          warnings.push(`Material "${layer.materialId}" has no thermalConductivityWPerMK; synthesized Material:NoMass "${fallbackName}".`);
        }
      }

      if (layers.length > 0) {
        const totalR = totalMaterialR + R_AIR_FILMS_SI;
        return {
          constructionName: sanitizeEpName(`Const_LayerSet_${set.id}`),
          thermalMassMode: hasMassLayer ? "layered_mass" : "no_mass",
          layers: layers.slice(0, 10),
          materialRSiM2KPerW: roundN(totalMaterialR, 4),
          totalRSiM2KPerW: roundN(totalR, 4),
          uValueWPerM2K: roundN(1 / totalR, 4),
          heatCapacityJPerM2K: roundN(totalHeatCap, 1),
          massThicknessMm: roundN(massThicknessMm, 1),
          ...(primaryMaterialId ? { primaryMaterialId } : {}),
          warnings,
        };
      }
    }
  }

  const targetMaterialRSi = extractExplicitTargetMaterialRSi(surface);

  // 2. Authored material.id with full physical thermal-mass properties + known thickness
  const authoredMatId = resolveSurfaceAuthoredMaterialId(model, surface);
  const catalogMat = authoredMatId ? materialIn(model.elements, authoredMatId) : null;
  const massProps = extractMassBearingMaterialProps(catalogMat);
  const thicknessMm = massProps ? resolveSurfaceThicknessMm(model, surface, opts?.layerSets) : null;

  if (massProps && thicknessMm !== null && thicknessMm > 0) {
    const thicknessM = roundN(Math.max(0.001, thicknessMm / 1000), 4);
    const bareRSi = thicknessM / massProps.conductivityWPerMK;

    // 2A. No explicit R/U target, or target R matches bare structural mass within tolerance
    if (targetMaterialRSi === null || Math.abs(targetMaterialRSi - bareRSi) <= MIN_RESIDUAL_INSULATION_R_SI) {
      const massLayer = buildEpMaterialLayer(massProps.material.id, thicknessMm, massProps);
      const totalR = massLayer.rSiM2KPerW + R_AIR_FILMS_SI;
      return {
        constructionName: sanitizeEpName(`Const_Mass_${massProps.material.id}_t${formatThicknessTag(thicknessMm)}`),
        thermalMassMode: "material_mass",
        layers: [massLayer],
        materialRSiM2KPerW: massLayer.rSiM2KPerW,
        totalRSiM2KPerW: roundN(totalR, 4),
        uValueWPerM2K: roundN(1 / totalR, 4),
        heatCapacityJPerM2K: massLayer.heatCapacityJPerM2K,
        massThicknessMm: roundN(thicknessMm, 1),
        primaryMaterialId: massProps.material.id,
        warnings,
      };
    }

    // 2B. Target R exceeds bare mass layer -> 2-layer composite (mass Material + residual NoMass insulation)
    if (targetMaterialRSi > bareRSi + MIN_RESIDUAL_INSULATION_R_SI) {
      const massLayer = buildEpMaterialLayer(massProps.material.id, thicknessMm, massProps);
      const residualRSi = roundN(targetMaterialRSi - bareRSi, 3);
      const residualTag = String(residualRSi).replace(".", "_");
      const insulLayer = buildEpNoMassLayer(`Mat_NoMass_Insul_R${residualTag}`, residualRSi);
      const targetTag = String(roundN(targetMaterialRSi, 3)).replace(".", "_");
      const totalMaterialR = massLayer.rSiM2KPerW + insulLayer.rSiM2KPerW;
      const totalR = totalMaterialR + R_AIR_FILMS_SI;
      return {
        constructionName: sanitizeEpName(`Const_Composite_${massProps.material.id}_t${formatThicknessTag(thicknessMm)}_R${targetTag}`),
        thermalMassMode: "composite_mass",
        layers: [massLayer, insulLayer],
        materialRSiM2KPerW: roundN(totalMaterialR, 4),
        totalRSiM2KPerW: roundN(totalR, 4),
        uValueWPerM2K: roundN(1 / totalR, 4),
        heatCapacityJPerM2K: massLayer.heatCapacityJPerM2K,
        massThicknessMm: roundN(thicknessMm, 1),
        primaryMaterialId: massProps.material.id,
        warnings,
      };
    }

    // 2C. Target R is lower than bare geometric thickness R -> scale effective mass thickness to preserve exact U & catalog k/rho/cp
    const effectiveThicknessMm = Math.max(1, targetMaterialRSi * massProps.conductivityWPerMK * 1000);
    const massLayer = buildEpMaterialLayer(massProps.material.id, effectiveThicknessMm, massProps);
    const totalR = massLayer.rSiM2KPerW + R_AIR_FILMS_SI;
    const displayUnits = unitSystemOf(model as Partial<ModelState>);
    warnings.push(
      `Surface ${surface.id} material "${massProps.material.id}" bare thickness (${lengthText(thicknessMm, displayUnits)}, R=${roundN(bareRSi, 3)} m²·K/W) exceeds explicit target R=${roundN(targetMaterialRSi, 3)} m²·K/W; scaled mass layer to ${lengthText(effectiveThicknessMm, displayUnits)} to preserve target U-factor.`,
    );
    return {
      constructionName: sanitizeEpName(`Const_Mass_${massProps.material.id}_t${formatThicknessTag(effectiveThicknessMm)}`),
      thermalMassMode: "material_mass",
      layers: [massLayer],
      materialRSiM2KPerW: massLayer.rSiM2KPerW,
      totalRSiM2KPerW: roundN(totalR, 4),
      uValueWPerM2K: roundN(1 / totalR, 4),
      heatCapacityJPerM2K: massLayer.heatCapacityJPerM2K,
      massThicknessMm: roundN(effectiveThicknessMm, 1),
      primaryMaterialId: massProps.material.id,
      warnings,
    };
  }

  // 3. Bare scalar R/U without complete mass-bearing material + thickness -> existing Material:NoMass path
  if (targetMaterialRSi !== null && Number.isFinite(targetMaterialRSi)) {
    const rRounded = roundN(Math.max(0.05, targetMaterialRSi), 3);
    const rTag = String(rRounded).replace(".", "_");
    const matName = `Mat_NoMass_R${rTag}`;
    const constName = `Const_NoMass_R${rTag}`;
    const noMassLayer = buildEpNoMassLayer(matName, rRounded);
    const totalR = rRounded + R_AIR_FILMS_SI;
    return {
      constructionName: constName,
      thermalMassMode: "no_mass",
      layers: [noMassLayer],
      materialRSiM2KPerW: rRounded,
      totalRSiM2KPerW: roundN(totalR, 4),
      uValueWPerM2K: roundN(1 / totalR, 4),
      heatCapacityJPerM2K: 0,
      massThicknessMm: 0,
      warnings,
    };
  }

  // 4. Category ASHRAE baseline fallback
  const defaultR = defaultMaterialRSiForCategory(surface.category);
  const totalR = defaultR + R_AIR_FILMS_SI;
  return {
    constructionName: defaultConstructionForCategory(surface.category),
    thermalMassMode: "default",
    layers: [],
    materialRSiM2KPerW: defaultR,
    totalRSiM2KPerW: roundN(totalR, 4),
    uValueWPerM2K: roundN(1 / totalR, 4),
    heatCapacityJPerM2K: 0,
    massThicknessMm: 0,
    warnings,
  };
}
