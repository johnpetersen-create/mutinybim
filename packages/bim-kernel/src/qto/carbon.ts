// SPDX-License-Identifier: Apache-2.0
import { sha384Digest, utf8Bytes } from "@permitzip/bim-authorship";
import { canonicalJson } from "../canonical";
import { existingPhaseReader } from "../cost/phase-work";
import { isCoreElement } from "../elements/feature";
import { layerSetOf, wallMaterialKey } from "../elements/material-layers";
import { wallLayerVolumesM3 } from "../hosting/voids";
import { elementTypeValue } from "../elements/types";
import { IFC_IMPORT_KIND } from "../import/import-record";
import { MATERIAL_ID_KEY, materialIn } from "../materials";
import { organizationOf } from "../organization/model";
import { defineExtensionPoint } from "../packs/contract";
import { activePackSet, withDefaultModelStatePacks } from "../packs/scope";
import { packSetReadsRecorded, type PackSet } from "../packs/set";
import { registerRevisionCarry } from "../revision-carry";
import { elementValues, isLiveElement } from "../store";
import type { BimElement, ModelState } from "../types";
import { measureElement } from "./measure";
import { elementsToRemeasure, warmReaders } from "./readers";

/**
 * Embodied carbon estimation (#2147) and incremental material-quantity tracking
 * for live design metrics (#2295).
 *
 * Factor sources stay in the reader's process (parallel to `CostSourceDef`):
 * no carbon factors are bundled in the kernel and none are written to model
 * state. The material-quantity index builds once per element record and pack
 * set, then carries revision by revision through `registerRevisionCarry` by
 * re-measuring only the elements an edit touched and their QTO readers
 * (`elementsToRemeasure`).
 *
 * EN 15978 honesty: A1–A3 (product stage) is the base total. Biogenic carbon
 * and Module D are reported in separate fields and are never netted into A1–A3.
 * Materials missing a factor, missing density for a per-kg factor, missing a
 * required quantity, or measured physical elements with no assigned material
 * are listed in `notEstimated` and never counted as zero.
 *
 * What was there before the job (the Existing phase, or one before it) and
 * stays is not made for it, so it adds no A1–A3 carbon and needs no factor.
 * `existingElementCount` says how many elements that is.
 */

type Elements = Readonly<Record<string, BimElement>>;

export const CARBON_MODULES = ["A1-A3", "A4", "A5", "C1-C4", "D"] as const;
export type CarbonModule = (typeof CARBON_MODULES)[number];

export const CARBON_DECLARED_UNITS = ["kg", "m3", "m2", "m", "ea"] as const;
export type CarbonDeclaredUnit = (typeof CARBON_DECLARED_UNITS)[number];

/** One material's embodied carbon factor from a reader-supplied source. */
export interface CarbonFactor {
  readonly id: string;
  /** Material id (`kernel.material` or project material id) this factor applies to. */
  readonly materialId: string;
  /** EN 15978 lifecycle module (default `"A1-A3"`). */
  readonly module?: CarbonModule;
  /** Non-negative kgCO2e per declared unit. */
  readonly kgCo2ePerUnit: number;
  /** Optional biogenic carbon (kgCO2e per declared unit), reported separately, never netted into A1–A3. */
  readonly biogenicKgCo2ePerUnit?: number;
  /** Optional Module D benefit/load (kgCO2e per declared unit), reported separately, never netted into A1–A3. */
  readonly moduleDKgCo2ePerUnit?: number;
  readonly declaredUnit: CarbonDeclaredUnit;
  /** Factor provenance: data source name and version. */
  readonly source: string;
  readonly sourceVersion: string;
}

/**
 * A reader-supplied embodied carbon factor source (parallel to `CostSourceDef`).
 * Kept in the reader's session or add-on; factors are never stored in model state.
 */
export interface CarbonFactorSourceDef {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  /** True for clearly labelled demo/placeholder sets (such as Showcase). */
  readonly illustrative?: boolean;
  readonly note?: string;
  factors(): readonly CarbonFactor[];
}

export const CARBON_FACTOR_SOURCE_POINT = defineExtensionPoint<CarbonFactorSourceDef>({
  id: "kernel.carbon_factor_source",
  version: 1,
  label: "Embodied carbon factor sources",
  idOf: (source) => source.id,
});

export interface DesignMetricsCarbonMaterialLine {
  readonly materialId: string;
  readonly material: string | null;
  readonly factorId: string;
  readonly factorSource: string;
  readonly factorVersion: string;
  readonly declaredUnit: CarbonDeclaredUnit;
  readonly quantity: number;
  readonly kgCo2e: number;
  readonly biogenicKgCo2e: number | null;
  readonly moduleDKgCo2e: number | null;
  readonly elementCount: number;
}

export interface DesignMetricsCarbonUncovered {
  /** Stable identity independent of display text or order. */
  readonly identity: string;
  readonly what: string;
  readonly reason: string;
  readonly elementCount: number;
}

export type DesignMetricsCarbon =
  | { readonly state: "not_bound"; readonly message: string }
  | {
      readonly state: "estimated";
      readonly source: {
        readonly id: string;
        readonly name: string;
        readonly version: string;
        readonly illustrative: boolean;
      };
      readonly module: "A1-A3";
      /** Deterministic fingerprint of the factor set for like-for-like delta checks. */
      readonly basisKey: string;
      /** Total A1–A3 embodied carbon, kgCO2e. Excludes uncovered elements and never nets biogenic or Module D. */
      readonly totalKgCo2e: number;
      /** Separately reported biogenic carbon (kgCO2e), or null when no estimated line supplies biogenic values. */
      readonly biogenicKgCo2e: number | null;
      /** Separately reported Module D (kgCO2e), or null when no estimated line supplies Module D values. */
      readonly moduleDKgCo2e: number | null;
      readonly coverage: "complete" | "partial" | "unestimated";
      readonly estimatedElementCount: number;
      readonly uncoveredElementCount: number;
      /** Measured physical elements there before the job, which stay: no new carbon, so in no other figure here. */
      readonly existingElementCount: number;
      readonly byMaterial: readonly DesignMetricsCarbonMaterialLine[];
      readonly notEstimated: readonly DesignMetricsCarbonUncovered[];
      readonly message: string;
    };

/* ----------------------------------------------------------- validation */

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** A problem with a carbon factor source, in plain words, or null when valid. */
export function carbonFactorSourceProblem(source: unknown): string | null {
  if (source === null || typeof source !== "object" || Array.isArray(source)) {
    return "give the carbon factor source as { id, name, version, factors() }";
  }
  const s = source as Partial<CarbonFactorSourceDef>;
  if (!isText(s.id)) return "the carbon factor source needs a non-empty id";
  if (!isText(s.name)) return "the carbon factor source needs a non-empty name";
  if (!isText(s.version)) return "the carbon factor source needs a non-empty version";
  if (typeof s.factors !== "function") return "the carbon factor source needs a factors() function";
  let list: readonly CarbonFactor[];
  try {
    list = s.factors();
  } catch (err) {
    return `reading carbon factors failed: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (!Array.isArray(list)) return "factors() must return a list of carbon factors";
  const seen = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const f = list[i] as unknown;
    const at = `factor ${i + 1}`;
    if (f === null || typeof f !== "object" || Array.isArray(f)) return `${at} must be an object`;
    const row = f as Partial<CarbonFactor>;
    if (!isText(row.id)) return `${at} needs a non-empty id`;
    if (!isText(row.materialId)) return `${at} (${row.id}) needs a non-empty materialId`;
    const mod = row.module ?? "A1-A3";
    if (!(CARBON_MODULES as readonly string[]).includes(mod)) {
      return `${at} (${row.id}) has unknown module "${String(mod)}"; use ${CARBON_MODULES.join(", ")}`;
    }
    if (typeof row.kgCo2ePerUnit !== "number" || !Number.isFinite(row.kgCo2ePerUnit) || row.kgCo2ePerUnit < 0) {
      return `${at} (${row.id}) kgCo2ePerUnit must be a finite number >= 0`;
    }
    if (row.biogenicKgCo2ePerUnit !== undefined && (typeof row.biogenicKgCo2ePerUnit !== "number" || !Number.isFinite(row.biogenicKgCo2ePerUnit))) {
      return `${at} (${row.id}) biogenicKgCo2ePerUnit must be a finite number`;
    }
    if (row.moduleDKgCo2ePerUnit !== undefined && (typeof row.moduleDKgCo2ePerUnit !== "number" || !Number.isFinite(row.moduleDKgCo2ePerUnit))) {
      return `${at} (${row.id}) moduleDKgCo2ePerUnit must be a finite number`;
    }
    if (typeof row.declaredUnit !== "string" || !(CARBON_DECLARED_UNITS as readonly string[]).includes(row.declaredUnit)) {
      return `${at} (${row.id}) declaredUnit must be one of ${CARBON_DECLARED_UNITS.join(", ")}`;
    }
    if (!isText(row.source)) return `${at} (${row.id}) needs a non-empty source`;
    if (!isText(row.sourceVersion)) return `${at} (${row.id}) needs a non-empty sourceVersion`;
    const dupKey = `${row.materialId}\u0000${mod}`;
    if (seen.has(dupKey)) return `duplicate factor for material "${row.materialId}" in module ${mod}`;
    seen.add(dupKey);
  }
  return null;
}

/* --------------------------------------------------- incremental index */

/** Kinds that represent air volumes rather than physical construction materials. */
const NON_PHYSICAL_KINDS = new Set<string>(["room", "space"]);

/** Integer micro-unit scales so edit + undo produces identical totals with zero float drift. */
const SCALE_MASS_G = 1_000; // kg -> g
const SCALE_VOL_CM3 = 1_000_000; // m³ -> cm³
const SCALE_AREA_MM2 = 1_000_000; // m² -> mm²
const SCALE_LEN_MM = 1_000; // m -> mm

interface MaterialContribution {
  /** `"material"` for an assigned material slice, or `"unassigned"` for a measured physical element with no material. */
  readonly state: "material" | "unassigned";
  /** Material id when `state === "material"`, else element kind when `state === "unassigned"`. */
  readonly key: string;
  readonly createdRaw: string | null;
  readonly demolishedRaw: string | null;
  readonly hasMass: boolean;
  readonly massG: number;
  readonly volCm3: number;
  readonly areaMm2: number;
  readonly lenMm: number;
  readonly elementCount: number;
  /** 1 on an element's first contribution, else 0: an element of several materials is one element. */
  readonly wholeElements: number;
}

interface ElementMaterialShare {
  readonly contributions: readonly MaterialContribution[];
}

interface MaterialLayer {
  readonly parent: MaterialLayer | null;
  readonly own: ReadonlyMap<string, ElementMaterialShare | null>;
  readonly depth: number;
}

interface MaterialBucket {
  readonly state: "material" | "unassigned";
  readonly key: string;
  readonly createdRaw: string | null;
  readonly demolishedRaw: string | null;
  readonly hasMass: boolean;
  readonly massG: number;
  readonly volCm3: number;
  readonly areaMm2: number;
  readonly lenMm: number;
  readonly elementCount: number;
  readonly wholeElements: number;
}

interface MaterialQuantityIndex {
  readonly set: PackSet;
  readonly shares: MaterialLayer;
  readonly buckets: ReadonlyMap<string, MaterialBucket>;
}

const MAX_DEPTH = 32;
const indexes = new WeakMap<Elements, MaterialQuantityIndex>();

const work = { builds: 0, carries: 0, elementsMeasured: 0 };

/** Work counters for tests and performance budgets: full builds, carried revisions, and elements measured. */
export function materialQuantitiesWork(): { readonly builds: number; readonly carries: number; readonly elementsMeasured: number } {
  return { ...work };
}

function shareOf(layer: MaterialLayer, id: string): ElementMaterialShare | null {
  for (let l: MaterialLayer | null = layer; l; l = l.parent) if (l.own.has(id)) return l.own.get(id) ?? null;
  return null;
}

function fold(layer: MaterialLayer): MaterialLayer {
  const chain: MaterialLayer[] = [];
  for (let l: MaterialLayer | null = layer; l; l = l.parent) chain.push(l);
  const own = new Map<string, ElementMaterialShare | null>();
  for (let i = chain.length - 1; i >= 0; i--) for (const [k, v] of chain[i]?.own ?? []) own.set(k, v);
  for (const [k, v] of own) if (v === null) own.delete(k);
  return { parent: null, own, depth: 0 };
}

function directMaterialIdOf(elements: Elements, el: BimElement): string | null {
  const directValues = (el as { readonly values?: Readonly<Record<string, unknown>> }).values;
  let ref: unknown = directValues?.[MATERIAL_ID_KEY];
  if (ref === undefined && isCoreElement(el)) {
    ref = elementTypeValue(elements, el, MATERIAL_ID_KEY);
    if (ref === undefined && el.typeId !== undefined) {
      const type = elements[el.typeId];
      if (isCoreElement(type)) ref = type.values?.[MATERIAL_ID_KEY];
    }
  }
  return typeof ref === "string" && ref.trim() !== "" ? ref.trim() : null;
}

function posFinite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

function bucketKey(c: MaterialContribution): string {
  return [c.state, c.key, c.hasMass ? "1" : "0", c.createdRaw ?? "", c.demolishedRaw ?? ""].join("\u0000");
}

function elementMaterialShare(elements: Elements, el: BimElement, set: PackSet): ElementMaterialShare | null {
  if (!isLiveElement(el) || String(el.kind) === IFC_IMPORT_KIND || NON_PHYSICAL_KINDS.has(el.kind)) return null;
  const measured = measureElement(elements, el, set);
  if (!measured) return null;
  work.elementsMeasured++;

  const createdRaw = typeof el.phaseCreated === "string" && el.phaseCreated !== "" ? el.phaseCreated : null;
  const demolishedRaw = typeof el.phaseDemolished === "string" && el.phaseDemolished !== "" ? el.phaseDemolished : null;
  const vals = measured.values;
  const layerSet = layerSetOf(elements, el);

  if (layerSet && layerSet.layers.length > 0) {
    const netAreaM2 = vals["qto.area_net"] ?? vals["qto.area"];
    const hasArea = posFinite(netAreaM2);
    const grossAreaM2 = posFinite(vals["qto.area_gross"]) ? vals["qto.area_gross"] : hasArea ? netAreaM2 : 0;
    const lengthMm = posFinite(vals["qto.length"]) ? vals["qto.length"] * 1000 : 0;
    const wallVols = hasArea && el.kind === "wall"
      ? wallLayerVolumesM3(elements, el, layerSet.layers, netAreaM2, grossAreaM2, lengthMm)
      : null;
    // Fallback ratio only when a recessed wall has asymmetric layers and no exterior side stated.
    const nominalFullWallVol = hasArea && el.kind === "wall" && posFinite(el.thickness) ? netAreaM2 * (el.thickness / 1000) : 0;
    const fallbackRatio = wallVols && !wallVols.ok && nominalFullWallVol > 0 && posFinite(vals["qto.volume"])
      ? Math.min(1, vals["qto.volume"] / nominalFullWallVol)
      : 1;
    const byMat = new Map<string, { hasMass: boolean; massG: number; volCm3: number; areaMm2: number }>();
    let anySolidLayer = false;
    layerSet.layers.forEach((layer, i) => {
      if (layer.thicknessMm <= 0 || layer.function === "air_gap") return;
      anySolidLayer = true;
      const volM3 = hasArea
        ? (wallVols?.ok ? (wallVols.volumesM3[i] ?? 0) : netAreaM2 * (layer.thicknessMm / 1000) * fallbackRatio)
        : 0;
      const density = materialIn(elements, layer.materialId)?.densityKgPerM3;
      const hasMass = hasArea && posFinite(density);
      const massG = hasMass ? Math.round(volM3 * density * SCALE_MASS_G) : 0;
      const volCm3 = hasArea ? Math.round(volM3 * SCALE_VOL_CM3) : 0;
      const areaMm2 = hasArea ? Math.round(netAreaM2 * SCALE_AREA_MM2) : 0;
      const prev = byMat.get(layer.materialId);
      if (prev) {
        prev.hasMass = prev.hasMass && hasMass;
        prev.massG += massG;
        prev.volCm3 += volCm3;
        prev.areaMm2 += areaMm2;
      } else {
        byMat.set(layer.materialId, { hasMass, massG, volCm3, areaMm2 });
      }
    });
    if (anySolidLayer) {
      const contributions: MaterialContribution[] = [...byMat].map(([materialId, v], i) => ({
        state: "material",
        key: materialId,
        createdRaw,
        demolishedRaw,
        hasMass: v.hasMass,
        massG: v.hasMass ? v.massG : 0,
        volCm3: v.volCm3,
        areaMm2: v.areaMm2,
        lenMm: 0,
        elementCount: 1,
        wholeElements: i === 0 ? 1 : 0,
      }));
      return { contributions };
    }
  }

  const matId = directMaterialIdOf(elements, el);
  if (matId !== null) {
    const volM3 = posFinite(vals["qto.volume"]) ? vals["qto.volume"] : 0;
    const areaM2 = posFinite(vals["qto.area_net"]) ? vals["qto.area_net"] : posFinite(vals["qto.area"]) ? vals["qto.area"] : 0;
    const lenM = posFinite(vals["qto.length"]) ? vals["qto.length"] : 0;
    const qtoMass = vals["qto.mass"];
    const density = materialIn(elements, matId)?.densityKgPerM3;
    const hasMass = posFinite(qtoMass) || (volM3 > 0 && posFinite(density));
    const massKg = posFinite(qtoMass) ? qtoMass : volM3 > 0 && posFinite(density) ? volM3 * density : 0;
    return {
      contributions: [
        {
          state: "material",
          key: matId,
          createdRaw,
          demolishedRaw,
          hasMass,
          massG: hasMass ? Math.round(massKg * SCALE_MASS_G) : 0,
          volCm3: Math.round(volM3 * SCALE_VOL_CM3),
          areaMm2: Math.round(areaM2 * SCALE_AREA_MM2),
          lenMm: Math.round(lenM * SCALE_LEN_MM),
          elementCount: 1,
          wholeElements: 1,
        },
      ],
    };
  }

  return {
    contributions: [
      {
        state: "unassigned",
        key: el.kind,
        createdRaw,
        demolishedRaw,
        hasMass: false,
        massG: 0,
        volCm3: 0,
        areaMm2: 0,
        lenMm: 0,
        elementCount: 1,
        wholeElements: 1,
      },
    ],
  };
}

function applyShare(buckets: Map<string, MaterialBucket>, share: ElementMaterialShare | null, sign: 1 | -1): void {
  if (!share) return;
  for (const c of share.contributions) {
    const k = bucketKey(c);
    const prior = buckets.get(k);
    const elementCount = (prior?.elementCount ?? 0) + sign * c.elementCount;
    if (elementCount <= 0) {
      buckets.delete(k);
    } else {
      buckets.set(k, {
        state: c.state,
        key: c.key,
        createdRaw: c.createdRaw,
        demolishedRaw: c.demolishedRaw,
        hasMass: c.hasMass,
        massG: (prior?.massG ?? 0) + sign * c.massG,
        volCm3: (prior?.volCm3 ?? 0) + sign * c.volCm3,
        areaMm2: (prior?.areaMm2 ?? 0) + sign * c.areaMm2,
        lenMm: (prior?.lenMm ?? 0) + sign * c.lenMm,
        elementCount,
        wholeElements: (prior?.wholeElements ?? 0) + sign * c.wholeElements,
      });
    }
  }
}

function sharesEqual(a: ElementMaterialShare | null, b: ElementMaterialShare | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.contributions.length !== b.contributions.length) return false;
  for (let i = 0; i < a.contributions.length; i++) {
    const x = a.contributions[i];
    const y = b.contributions[i];
    if (
      !x ||
      !y ||
      x.state !== y.state ||
      x.key !== y.key ||
      x.createdRaw !== y.createdRaw ||
      x.demolishedRaw !== y.demolishedRaw ||
      x.hasMass !== y.hasMass ||
      x.massG !== y.massG ||
      x.volCm3 !== y.volCm3 ||
      x.areaMm2 !== y.areaMm2 ||
      x.lenMm !== y.lenMm ||
      x.elementCount !== y.elementCount ||
      x.wholeElements !== y.wholeElements
    ) {
      return false;
    }
  }
  return true;
}

function buildIndex(elements: Elements, set: PackSet): MaterialQuantityIndex {
  work.builds++;
  const own = new Map<string, ElementMaterialShare | null>();
  const buckets = new Map<string, MaterialBucket>();
  for (const el of elementValues(elements)) {
    const share = elementMaterialShare(elements, el, set);
    if (!share) continue;
    own.set(el.id, share);
    applyShare(buckets, share, 1);
  }
  warmReaders(elements, set);
  return { set, shares: { parent: null, own, depth: 0 }, buckets };
}

function deriveIndex(index: MaterialQuantityIndex, from: Elements, to: Elements, changedIds: readonly string[]): MaterialQuantityIndex {
  // If a project material or layer set catalog record changed, densities or layer thicknesses
  // across many elements may have changed: rebuild safely so no cached share goes stale.
  for (const id of changedIds) {
    if (wallMaterialKey(from[id]) !== null || wallMaterialKey(to[id]) !== null) {
      return buildIndex(to, index.set);
    }
  }
  work.carries++;
  const buckets = new Map(index.buckets);
  const dirty = elementsToRemeasure(from, to, changedIds, index.set);
  const own = new Map<string, ElementMaterialShare | null>();
  for (const id of dirty) {
    const was = shareOf(index.shares, id);
    const el = to[id];
    const now = el ? elementMaterialShare(to, el, index.set) : null;
    if (sharesEqual(was, now)) continue;
    applyShare(buckets, was, -1);
    applyShare(buckets, now, 1);
    own.set(id, now);
  }
  const layer: MaterialLayer = { parent: index.shares, own, depth: index.shares.depth + 1 };
  return { set: index.set, shares: layer.depth > MAX_DEPTH ? fold(layer) : layer, buckets };
}

function indexFor(elements: Elements): MaterialQuantityIndex {
  const set = activePackSet();
  if (packSetReadsRecorded()) return buildIndex(elements, set);
  let index = indexes.get(elements);
  if (!index || index.set !== set) {
    index = buildIndex(elements, set);
    indexes.set(elements, index);
  }
  return index;
}

/** Carry the incremental material-quantity index from `from` to `to` for `changedIds`. */
export function carryMaterialQuantities(from: Elements, to: Elements, changedIds: readonly string[]): void {
  const index = indexes.get(from);
  if (!index || from === to || packSetReadsRecorded() || indexes.has(to)) return;
  indexes.set(to, deriveIndex(index, from, to, changedIds));
}

registerRevisionCarry("qto.material-quantities", (from, to, changedIds) => carryMaterialQuantities(from, to, changedIds));

/* ----------------------------------------------------------- evaluation */

const roundKg = (v: number): number => Math.round(v * 1000) / 1000 + 0;

function factorsBasisKey(source: CarbonFactorSourceDef, factors: readonly CarbonFactor[]): string {
  const rows = [...factors]
    .sort((a, b) => cmp(a.materialId, b.materialId) || cmp(a.module ?? "A1-A3", b.module ?? "A1-A3") || cmp(a.id, b.id))
    .map((f) => [
      f.id,
      f.materialId,
      f.module ?? "A1-A3",
      f.declaredUnit,
      f.kgCo2ePerUnit,
      f.biogenicKgCo2ePerUnit ?? null,
      f.moduleDKgCo2ePerUnit ?? null,
      f.source,
      f.sourceVersion,
    ]);
  return `carbon:${sha384Digest(utf8Bytes(canonicalJson([source.id, source.version, rows])))}`;
}

/**
 * Estimate live A1–A3 embodied carbon for `model` using a reader-supplied
 * factor source. Returns `{ state: "not_bound" }` when no source is bound.
 * Refreshes in O(|dirty| + |materials|) on edits via the edit-spine carry.
 */
export function designMetricsCarbon(
  model: Pick<ModelState, "modelId" | "elements" | "connections" | "settings">,
  source: CarbonFactorSourceDef | undefined,
): DesignMetricsCarbon {
  if (source === undefined) {
    return {
      state: "not_bound",
      message: "No embodied carbon factor source is bound in this session, so there is no carbon estimate. Bind a factor source to estimate A1–A3 kgCO2e.",
    };
  }
  const problem = carbonFactorSourceProblem(source);
  if (problem) throw new Error(`design metrics carbon: ${problem}.`);

  const factors = source.factors();
  const a1a3ByMaterial = new Map<string, CarbonFactor>();
  for (const f of factors) {
    if ((f.module ?? "A1-A3") === "A1-A3") a1a3ByMaterial.set(f.materialId, f);
  }

  return withDefaultModelStatePacks(model, () => {
    const index = indexFor(model.elements);
    let org: ReturnType<typeof organizationOf> | null = null;
    const demolished = (raw: string | null): boolean =>
      raw !== null && (org ??= organizationOf({ elements: model.elements, connections: model.connections })).phaseIndex.has(raw);

    let existingPhase: ReturnType<typeof existingPhaseReader> | null = null;
    const isExisting = (raw: string | null): boolean => (existingPhase ??= existingPhaseReader(model.elements))(raw);
    let existingElementCount = 0;

    // Collapse live buckets by (state, key) while preserving missing-mass splits.
    const matAgg = new Map<
      string,
      {
        massG: number;
        massCount: number;
        noMassCount: number;
        volCm3: number;
        areaMm2: number;
        lenMm: number;
        elementCount: number;
      }
    >();
    const unassignedByKind = new Map<string, number>();

    for (const b of index.buckets.values()) {
      if (demolished(b.demolishedRaw)) continue;
      if (isExisting(b.createdRaw)) {
        existingElementCount += b.wholeElements;
        continue;
      }
      if (b.state === "unassigned") {
        unassignedByKind.set(b.key, (unassignedByKind.get(b.key) ?? 0) + b.elementCount);
        continue;
      }
      const agg = matAgg.get(b.key) ?? { massG: 0, massCount: 0, noMassCount: 0, volCm3: 0, areaMm2: 0, lenMm: 0, elementCount: 0 };
      if (b.hasMass) {
        agg.massG += b.massG;
        agg.massCount += b.elementCount;
      } else {
        agg.noMassCount += b.elementCount;
      }
      agg.volCm3 += b.volCm3;
      agg.areaMm2 += b.areaMm2;
      agg.lenMm += b.lenMm;
      agg.elementCount += b.elementCount;
      matAgg.set(b.key, agg);
    }

    const byMaterial: DesignMetricsCarbonMaterialLine[] = [];
    const notEstimated: DesignMetricsCarbonUncovered[] = [];
    let totalKg = 0;
    let biogenicKg = 0;
    let hasBiogenic = false;
    let moduleDKg = 0;
    let hasModuleD = false;
    let estimatedElementCount = 0;
    let uncoveredElementCount = 0;

    for (const [materialId, agg] of [...matAgg.entries()].sort((a, b) => cmp(a[0], b[0]))) {
      const matName = materialIn(model.elements, materialId)?.name ?? null;
      const factor = a1a3ByMaterial.get(materialId);
      if (!factor) {
        uncoveredElementCount += agg.elementCount;
        notEstimated.push({
          identity: canonicalJson(["no_factor", materialId]),
          what: matName ?? materialId,
          reason: `no A1–A3 factor in ${source.name}`,
          elementCount: agg.elementCount,
        });
        continue;
      }

      let quantity = 0;
      let coveredCount = agg.elementCount;
      if (factor.declaredUnit === "kg") {
        if (agg.noMassCount > 0) {
          uncoveredElementCount += agg.noMassCount;
          notEstimated.push({
            identity: canonicalJson(["missing_density", materialId]),
            what: matName ?? materialId,
            reason: "missing material density (densityKgPerM3) or volume for a per-kg factor",
            elementCount: agg.noMassCount,
          });
        }
        quantity = agg.massG / SCALE_MASS_G;
        coveredCount = agg.massCount;
      } else if (factor.declaredUnit === "m3") {
        quantity = agg.volCm3 / SCALE_VOL_CM3;
        if (!(quantity > 0)) {
          uncoveredElementCount += agg.elementCount;
          notEstimated.push({
            identity: canonicalJson(["no_quantity", materialId, "m3"]),
            what: matName ?? materialId,
            reason: "no volume measured for a per-m³ factor",
            elementCount: agg.elementCount,
          });
          continue;
        }
      } else if (factor.declaredUnit === "m2") {
        quantity = agg.areaMm2 / SCALE_AREA_MM2;
        if (!(quantity > 0)) {
          uncoveredElementCount += agg.elementCount;
          notEstimated.push({
            identity: canonicalJson(["no_quantity", materialId, "m2"]),
            what: matName ?? materialId,
            reason: "no area measured for a per-m² factor",
            elementCount: agg.elementCount,
          });
          continue;
        }
      } else if (factor.declaredUnit === "m") {
        quantity = agg.lenMm / SCALE_LEN_MM;
        if (!(quantity > 0)) {
          uncoveredElementCount += agg.elementCount;
          notEstimated.push({
            identity: canonicalJson(["no_quantity", materialId, "m"]),
            what: matName ?? materialId,
            reason: "no length measured for a per-m factor",
            elementCount: agg.elementCount,
          });
          continue;
        }
      } else {
        quantity = agg.elementCount;
      }

      if (coveredCount <= 0 || !(quantity > 0)) continue;
      const kg = roundKg(quantity * factor.kgCo2ePerUnit);
      const bio = factor.biogenicKgCo2ePerUnit !== undefined ? roundKg(quantity * factor.biogenicKgCo2ePerUnit) : null;
      const modD = factor.moduleDKgCo2ePerUnit !== undefined ? roundKg(quantity * factor.moduleDKgCo2ePerUnit) : null;
      totalKg += kg;
      if (bio !== null) {
        biogenicKg += bio;
        hasBiogenic = true;
      }
      if (modD !== null) {
        moduleDKg += modD;
        hasModuleD = true;
      }
      estimatedElementCount += coveredCount;
      byMaterial.push({
        materialId,
        material: matName,
        factorId: factor.id,
        factorSource: factor.source,
        factorVersion: factor.sourceVersion,
        declaredUnit: factor.declaredUnit,
        quantity: roundKg(quantity),
        kgCo2e: kg,
        biogenicKgCo2e: bio,
        moduleDKgCo2e: modD,
        elementCount: coveredCount,
      });
    }

    for (const [kind, count] of [...unassignedByKind.entries()].sort((a, b) => cmp(a[0], b[0]))) {
      uncoveredElementCount += count;
      notEstimated.push({
        identity: canonicalJson(["no_material", kind]),
        what: `${kind.replace(/_/g, " ")} (no material)`,
        reason: "assign a material or layer set to estimate embodied carbon",
        elementCount: count,
      });
    }

    byMaterial.sort((a, b) => b.kgCo2e - a.kgCo2e || cmp(a.materialId, b.materialId));
    notEstimated.sort((a, b) => b.elementCount - a.elementCount || cmp(a.identity, b.identity));

    const coverage: "complete" | "partial" | "unestimated" =
      notEstimated.length === 0 ? "complete" : byMaterial.length === 0 ? "unestimated" : "partial";
    const basisKey = factorsBasisKey(source, factors);
    const n = existingElementCount;
    const left = n > 0 ? ` ${n.toLocaleString("en-US")} element${n === 1 ? " was" : "s were"} there before the job and ${n === 1 ? "adds" : "add"} no carbon.` : "";
    const words = coverage !== "complete"
      ? `${notEstimated.length} ${notEstimated.length === 1 ? "group has" : "groups have"} no carbon estimate in ${source.name}: left out of the total, never counted as zero.`
      : n > 0 && byMaterial.length === 0
        ? "The job builds nothing that is measured, so there is no carbon to estimate."
        : `Every measured physical element ${n > 0 ? "the job builds " : ""}is estimated (A1–A3) with ${source.name}.`;

    return {
      state: "estimated",
      source: {
        id: source.id,
        name: source.name,
        version: source.version,
        illustrative: source.illustrative === true,
      },
      module: "A1-A3",
      basisKey,
      totalKgCo2e: roundKg(totalKg),
      biogenicKgCo2e: hasBiogenic ? roundKg(biogenicKg) : null,
      moduleDKgCo2e: hasModuleD ? roundKg(moduleDKg) : null,
      coverage,
      estimatedElementCount,
      uncoveredElementCount,
      existingElementCount,
      byMaterial,
      notEstimated,
      message: words + left,
    };
  });
}

/** Carbon factor sources registered by active add-ons for `model` (empty unless an add-on contributes one). */
export function carbonFactorSourcesFor(model: Pick<ModelState, "modelId" | "elements" | "connections" | "settings"> | null): readonly CarbonFactorSourceDef[] {
  if (!model) return [];
  return withDefaultModelStatePacks(model, () => activePackSet().items(CARBON_FACTOR_SOURCE_POINT));
}

/** Like-for-like A1–A3 embodied carbon change between two reads. */
export function designMetricsCarbonChange(
  before: DesignMetricsCarbon | undefined,
  after: DesignMetricsCarbon | undefined,
  sameModel: boolean,
  notModelMessage: string,
): { readonly kgCo2e: number } | { readonly withheld: string } {
  if (!sameModel) return { withheld: notModelMessage };
  if (!before || !after || before.state !== "estimated" || after.state !== "estimated") {
    return { withheld: "Embodied carbon change needs a factor source bound on both sides." };
  }
  if (!before.basisKey || !after.basisKey || before.basisKey !== after.basisKey) {
    return { withheld: "The two were estimated with different carbon factor sets, so their difference isn't a change in the design." };
  }
  if (
    before.coverage !== after.coverage ||
    JSON.stringify(before.notEstimated.map((u) => u.identity).sort(cmp)) !== JSON.stringify(after.notEstimated.map((u) => u.identity).sort(cmp))
  ) {
    return { withheld: "What has no carbon estimate differs between the two, so the totals don't cover the same scope." };
  }
  return { kgCo2e: roundKg(after.totalKgCo2e - before.totalKgCo2e) };
}
